import './style.css';
import { LockfileError, analyzeLockfile } from './analyze.ts';
import type { Analysis } from './analyze.ts';
import { ApiError, describeApiError, mapLimit } from './api/http.ts';
import { createRegistryClient } from './api/npmRegistry.ts';
import { SEVERITY_ORDER } from './api/cvss.ts';
import { createOsvClient } from './api/osv.ts';
import { buildReport, buildSummaryText } from './export/report.ts';
import { renderDetail } from './ui/detailPanel.ts';
import { $, h } from './ui/dom.ts';
import { GraphView } from './ui/graphView.ts';
import type { LayoutName } from './ui/graphView.ts';
import { newHealth } from './ui/health.ts';
import type { HealthState } from './ui/health.ts';
import { buildIndexes } from './ui/indexes.ts';
import type { Indexes } from './ui/indexes.ts';
import { computeVisible } from './ui/visible.ts';
import type { ViewOptions } from './ui/visible.ts';

const MAX_FILE_BYTES = 150 * 1024 * 1024;
/** Graphs up to this size are drawn completely on load; bigger ones start collapsed. */
const SHOW_ALL_BELOW = 300;

interface Session {
  a: Analysis;
  idx: Indexes;
  opts: ViewOptions;
  layout: LayoutName;
  /** Packages the user expanded by double-click / "Show on graph". */
  revealed: Set<string>;
  selected: string | null;
  fileName: string;
  health: HealthState;
}

let session: Session | null = null;
let seq = 0; // guards against overlapping async refreshes
let hoverLabel = '';
let lastInfo = '';

// Clients live for the whole page visit, so their in-memory caches survive loading another file.
const osv = createOsvClient();
const registry = createRegistryClient();
/** The Health box in the left panel (rebuilt by renderHealth). */
let healthBox: HTMLElement = h('div');
let vulnCheck: HTMLInputElement | null = null;
/** Max packages looked up automatically on the registry after a scan. */
const AUTO_REGISTRY_LIMIT = 25;

const left = $('left');
const detail = $('detail');
const status = $('status');
const search = $<HTMLInputElement>('search');
const suggest = $('suggest');

const view = new GraphView($('cy'), {
  onSelect: (id) => select(id, false),
  onExpand: (id) => expand(id),
  onHover: (id) => {
    hoverLabel = id !== null && session ? labelOf(id) : '';
    renderStatus();
  },
});
new ResizeObserver(() => requestAnimationFrame(() => view.resize())).observe($('cy'));

// ---------------------------------------------------------------------------
// helpers

function labelOf(id: string): string {
  const n = session?.a.graph.nodeById.get(id);
  return n ? (n.isRoot ? n.name : `${n.name}@${n.version}`) : id;
}

function toast(message: string, kind: 'info' | 'warn' | 'error' = 'info'): void {
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('span', {}, message));
  const close = () => el.remove();
  el.append(h('button', { type: 'button', 'aria-label': 'Dismiss', onclick: close }, '×'));
  $('toasts').append(el);
  setTimeout(close, kind === 'info' ? 6000 : 15000);
}

function renderStatus(): void {
  status.hidden = !session;
  if (!session) return;
  status.textContent = hoverLabel ? `${lastInfo}  ·  ${hoverLabel}` : lastInfo;
}

function updateInfo(layoutMs?: number): void {
  if (!session) return;
  const c = view.counts();
  const total = session.a.stats.totalPackages;
  lastInfo =
    `Showing ${(c.nodes - 1).toLocaleString()} of ${total.toLocaleString()} packages, ${c.edges.toLocaleString()} links` +
    (layoutMs !== undefined ? ` (layout ${Math.round(layoutMs)} ms)` : '') +
    '. Click a package for its details; double-click to reveal its dependencies.';
  renderStatus();
}

// ---------------------------------------------------------------------------
// loading files

async function loadText(text: string, fileName: string): Promise<void> {
  try {
    const a = analyzeLockfile(text);
    startSession(a, fileName);
  } catch (err) {
    if (err instanceof LockfileError) {
      toast(`Could not open ${fileName}: ${err.message}`, 'error');
    } else {
      console.error(err);
      toast(`Could not analyze ${fileName}: something unexpected went wrong. Is it a complete package-lock.json?`, 'error');
    }
  }
}

async function loadFile(file: File): Promise<void> {
  if (file.size > MAX_FILE_BYTES) {
    toast(`${file.name} is ${(file.size / 1048576).toFixed(0)} MB, which is too large for the browser to handle comfortably.`, 'error');
    return;
  }
  try {
    await loadText(await file.text(), file.name);
  } catch {
    toast(`Could not read ${file.name}.`, 'error');
  }
}

function startSession(a: Analysis, fileName: string): void {
  const total = a.stats.totalPackages;
  const maxDepth = Math.max(1, a.stats.maxDepth);
  session = {
    a,
    idx: buildIndexes(a.graph),
    fileName,
    layout: 'fcose',
    revealed: new Set(),
    selected: null,
    health: newHealth(),
    opts: {
      hideDev: false,
      directOnly: false,
      duplicatesOnly: false,
      cyclesOnly: false,
      vulnerableOnly: false,
      // Big graphs start collapsed to the first two levels; the slider reveals more.
      depthLimit: total <= SHOW_ALL_BELOW ? maxDepth : Math.min(2, maxDepth),
    },
  };
  view.setVulnerable(new Set()); // clear red marks left over from a previous file
  $('empty').hidden = true;
  search.disabled = false;
  search.value = '';
  for (const id of ['btn-png', 'btn-json', 'btn-copy']) $<HTMLButtonElement>(id).disabled = false;
  buildSidebar();
  renderHealth();
  void refresh();
  if (total === 0) toast('This lockfile has no installed packages.');
}

// ---------------------------------------------------------------------------
// sidebar: summary, view controls, legend

function buildSidebar(): void {
  const s = session!;
  const { stats } = s.a;
  left.hidden = false;

  const check = (label: string, key: 'hideDev' | 'directOnly' | 'duplicatesOnly' | 'cyclesOnly' | 'vulnerableOnly') =>
    h('label', { class: 'field check' },
      h('input', {
        type: 'checkbox',
        onchange: (e: Event) => {
          s.opts[key] = (e.target as HTMLInputElement).checked;
          const focus = s.opts.duplicatesOnly || s.opts.cyclesOnly || s.opts.vulnerableOnly;
          slider.disabled = focus || stats.maxDepth <= 1;
          void refresh();
        },
      }),
      label,
    );

  const depthText = h('span', {});
  const setDepthText = () => {
    depthText.textContent = s.opts.depthLimit >= stats.maxDepth ? 'all' : `≤ ${s.opts.depthLimit}`;
  };
  let timer: number | undefined;
  const slider = h('input', {
    type: 'range', min: 1, max: Math.max(1, stats.maxDepth), step: 1, value: s.opts.depthLimit,
    'aria-label': 'Maximum depth to show',
    oninput: (e: Event) => {
      s.opts.depthLimit = Number((e.target as HTMLInputElement).value);
      setDepthText();
      clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 200); // wait until dragging pauses
    },
  });
  slider.disabled = stats.maxDepth <= 1;
  setDepthText();

  const layoutSelect = h('select', {
    'aria-label': 'Layout',
    onchange: (e: Event) => {
      s.layout = (e.target as HTMLSelectElement).value as LayoutName;
      void refresh();
    },
  },
    h('option', { value: 'fcose' }, 'Force-directed (fcose)'),
    h('option', { value: 'layers' }, 'Layers (fast, by depth)'),
  );

  const legendItem = (color: string, text: string, ring?: string) =>
    h('li', {}, h('span', { class: 'dot', style: `background:${color};${ring ? `box-shadow:0 0 0 2px var(--panel),0 0 0 4px ${ring}` : ''}` }), text);

  const vulnLabel = check('Vulnerable only', 'vulnerableOnly');
  vulnCheck = vulnLabel.querySelector('input');
  if (vulnCheck) vulnCheck.disabled = !s.health.scanned;
  healthBox = h('div', { class: 'health' });

  const stat = (k: string, v: number | string) => [h('dt', {}, k), h('dd', {}, typeof v === 'number' ? v.toLocaleString() : v)];

  left.replaceChildren(
    h('h3', {}, 'File'),
    h('p', { class: 'mono' }, s.fileName),
    h('p', { class: 'muted small-text' }, `${s.a.graph.nodeById.get('')?.name ?? ''} · lockfileVersion ${s.a.graph.lockfileVersion}`),
    h('h3', {}, 'Summary'),
    h('dl', { class: 'stats' },
      ...stat('Total packages', stats.totalPackages),
      ...stat('Direct', stats.direct),
      ...stat('Transitive', stats.transitive),
      ...stat('Dev only', stats.devOnly),
      ...stat('Max depth', stats.maxDepth),
      ...stat('Duplicated names', stats.duplicateNames),
      ...stat('Circular groups', stats.cycles),
    ),
    h('h3', {}, 'Health checks'),
    healthBox,
    h('h3', {}, 'View'),
    h('label', { class: 'field' }, h('span', {}, 'Depth shown: ', depthText), slider),
    check('Hide devDependencies', 'hideDev'),
    check('Direct dependencies only', 'directOnly'),
    check('Duplicates only', 'duplicatesOnly'),
    check('Cycles only', 'cyclesOnly'),
    vulnLabel,
    h('label', { class: 'field' }, h('span', { class: 'muted' }, 'Layout'), layoutSelect),
    h('div', { class: 'row' },
      h('button', { type: 'button', onclick: () => void relayout() }, 'Re-layout'),
      h('button', { type: 'button', onclick: () => view.fit() }, 'Fit to screen'),
    ),
    h('h3', {}, 'Legend'),
    h('ul', { class: 'legend' },
      legendItem('var(--node-root)', 'Your project'),
      legendItem('var(--node-direct)', 'Direct dependency'),
      legendItem('var(--node-transitive)', 'Transitive dependency'),
      legendItem('var(--node-dev)', 'Dev only'),
      legendItem('var(--mark-vuln)', 'Known vulnerability'),
      legendItem('var(--node-transitive)', 'Multiple versions installed', 'var(--mark-dup)'),
      legendItem('var(--node-transitive)', 'Part of a cycle', 'var(--mark-cycle)'),
      h('li', {}, h('span', { class: 'muted' }, 'Bigger dot = more dependents')),
    ),
    s.a.graph.warnings.length || stats.unreachable
      ? h('details', { class: 'warnings' },
          h('summary', {}, `Notes (${s.a.graph.warnings.length + (stats.unreachable ? 1 : 0)})`),
          h('ul', {},
            ...(stats.unreachable ? [h('li', {}, `${stats.unreachable} installed package(s) are not reachable from the project root.`)] : []),
            ...s.a.graph.warnings.map((w) => h('li', {}, w)),
          ),
        )
      : h('span'),
  );
}

// ---------------------------------------------------------------------------
// drawing + selection

async function refresh(): Promise<void> {
  const s = session;
  if (!s) return;
  const mine = ++seq;
  const path = s.selected ? (s.a.paths.shortestPath(s.selected) ?? [s.selected]) : [];
  const visible = computeVisible(s.a, s.opts, s.revealed, new Set(path), new Set(s.health.vulns.keys()));
  lastInfo = `Laying out ${visible.size.toLocaleString()} packages…`;
  renderStatus();
  let ms = 0;
  try {
    ms = await view.render(s.a, s.idx, visible, s.layout);
  } catch (err) {
    console.error(err);
    toast('The graph layout failed, so a simpler layout was used instead.', 'error');
    try {
      ms = await view.render(s.a, s.idx, visible, 'layers');
    } catch {
      return;
    }
  }
  if (mine !== seq) return; // a newer refresh superseded this one
  if (visible.size <= 1 && s.a.stats.totalPackages > 0) {
    toast('No packages match the current filters.');
  }
  applySelection(false);
  updateInfo(ms);
}

async function relayout(): Promise<void> {
  if (!session) return;
  lastInfo = 'Laying out…';
  renderStatus();
  await view.relayout(session.layout);
  updateInfo();
}

/** Apply highlight + side panel for the current selection. */
function applySelection(center: boolean): void {
  const s = session;
  if (!s) return;
  if (s.selected === null) {
    view.setPath(null);
    detail.hidden = true;
    return;
  }
  const path = s.a.paths.shortestPath(s.selected) ?? [s.selected];
  view.addNodes(path.filter((id) => !view.has(id)));
  view.setPath(path);
  detail.hidden = false;
  view.resize(); // the panel just changed the canvas width; measure before fitting
  renderDetail(detail, s.a, s.idx, s.selected, { select: (id) => select(id, true), reveal, checkRegistry: (id) => void checkRegistry([id]) }, s.health);
  if (center) view.focusPath(path);
}

function select(id: string | null, center: boolean): void {
  if (!session) return;
  session.selected = id;
  applySelection(center);
  updateInfo();
}

function reveal(ids: string[]): void {
  if (!session) return;
  for (const id of ids) session.revealed.add(id);
  view.addNodes(ids);
  if (session.selected) applySelection(false);
  updateInfo();
}

function expand(id: string): void {
  if (!session) return;
  const targets = (session.idx.out.get(id) ?? []).map((e) => e.to);
  if (targets.length === 0) {
    toast(`${labelOf(id)} has no dependencies.`);
  } else {
    reveal(targets);
  }
  select(id, false);
}

// ---------------------------------------------------------------------------
// online health checks (optional; the app works fully without them)

function renderHealth(): void {
  const s = session;
  if (!s) return;
  const hs = s.health;
  if (vulnCheck) vulnCheck.disabled = !hs.scanned;

  const button = h('button', { type: 'button', class: hs.scanned ? '' : 'primary', onclick: () => void scanVulnerabilities() },
    hs.running ? 'Checking…' : hs.scanned ? 'Check again' : 'Check for vulnerabilities');
  button.disabled = hs.running;
  const parts: (Node | null)[] = [button];

  if (!hs.scanned) {
    parts.push(h('p', { class: 'muted small-text' }, 'Sends only package names and versions to api.osv.dev (free, no account). Nothing is sent until you click.'));
  } else {
    const total = s.a.stats.totalPackages;
    if (hs.vulns.size === 0) {
      parts.push(h('p', {}, `No known vulnerabilities found in ${total.toLocaleString()} packages.`));
    } else {
      const counts = new Map<string, number>();
      for (const list of hs.vulns.values()) counts.set(list[0]!.severity, (counts.get(list[0]!.severity) ?? 0) + 1);
      parts.push(h('p', {}, h('strong', { class: 'danger' }, `${hs.vulns.size} vulnerable package(s)`), ' (worst severity each):'));
      parts.push(h('div', { class: 'chips' },
        ...SEVERITY_ORDER.filter((sev) => counts.has(sev)).map((sev) => h('span', { class: `badge sev-${sev.toLowerCase()}` }, `${counts.get(sev)} ${sev.toLowerCase()}`)),
      ));
      const worst = [...hs.vulns].sort((x, y) => SEVERITY_ORDER.indexOf(x[1][0]!.severity) - SEVERITY_ORDER.indexOf(y[1][0]!.severity)).slice(0, 8);
      parts.push(h('ul', { class: 'items' }, ...worst.map(([id, list]) =>
        h('li', {}, h('button', { class: 'link', type: 'button', onclick: () => select(id, true) }, labelOf(id)), h('span', { class: 'muted' }, ` ${list[0]!.severity.toLowerCase()}`)))));
    }
    const infos = [...hs.registry.values()].filter((i) => !i.notFound);
    if (infos.length) {
      const dep = infos.filter((i) => i.deprecated).length;
      const old = infos.filter((i) => i.possiblyAbandoned).length;
      parts.push(h('p', { class: 'muted small-text' }, `npm registry (${infos.length} checked): ${dep} deprecated, ${old} possibly abandoned.`));
    }
  }
  healthBox.replaceChildren(...parts.filter((p): p is Node => p !== null));
}

/** Show a notice for a failed online check, without ever interrupting the rest of the app. */
function networkNotice(err: unknown): void {
  if (!(err instanceof ApiError)) console.error(err);
  toast(describeApiError(err), 'warn');
}

async function scanVulnerabilities(): Promise<void> {
  const s = session;
  if (!s || s.health.running) return;
  s.health.running = true;
  renderHealth();
  try {
    const refs = s.a.graph.nodes.filter((n) => !n.isRoot).map((n) => ({ name: n.name, version: n.version }));
    const result = await osv.check(refs);
    if (session !== s) return; // user opened another file meanwhile
    s.health.vulns = new Map();
    for (const n of s.a.graph.nodes) {
      const list = result.get(`${n.name}@${n.version}`);
      if (!n.isRoot && list) s.health.vulns.set(n.id, list);
    }
    s.health.scanned = true;
    view.setVulnerable(new Set(s.health.vulns.keys()));
    // Flagged packages get a registry check too, worst first, capped to stay polite.
    const flagged = [...s.health.vulns.keys()].slice(0, AUTO_REGISTRY_LIMIT);
    s.health.running = false;
    renderHealth();
    if (s.selected) applySelection(false);
    void checkRegistry(flagged);
  } catch (err) {
    networkNotice(err);
  } finally {
    s.health.running = false;
    if (session === s) renderHealth();
  }
}

/** Registry lookups for the given packages (few at a time). Stops at the first network problem. */
async function checkRegistry(ids: string[]): Promise<void> {
  const s = session;
  if (!s) return;
  const todo = ids.filter((id) => !s.health.registry.has(id) && !s.health.pending.has(id));
  if (todo.length === 0) return;
  todo.forEach((id) => s.health.pending.add(id));
  if (s.selected) applySelection(false);
  let failed = false;
  await mapLimit(todo, 4, async (id) => {
    const n = s.a.graph.nodeById.get(id);
    if (!n || failed) {
      s.health.pending.delete(id);
      return;
    }
    try {
      s.health.registry.set(id, await registry.check(n.name, n.version));
    } catch (err) {
      if (!failed) networkNotice(err);
      failed = true;
    } finally {
      s.health.pending.delete(id);
    }
  });
  if (session !== s) return;
  renderHealth();
  if (s.selected) applySelection(false);
}

// ---------------------------------------------------------------------------
// search

let matches: { id: string; text: string; path: string }[] = [];
let active = 0;

function updateSuggestions(): void {
  const s = session;
  const q = search.value.trim().toLowerCase();
  if (!s || q === '') {
    suggest.hidden = true;
    return;
  }
  const scored: { id: string; text: string; path: string; rank: number }[] = [];
  for (const n of s.a.graph.nodes) {
    if (n.isRoot) continue;
    const name = n.name.toLowerCase();
    const at = name.indexOf(q);
    if (at < 0) continue;
    scored.push({ id: n.id, text: `${n.name}@${n.version}`, path: n.id, rank: (at === 0 ? 0 : 1) * 1000 + n.name.length });
  }
  scored.sort((x, y) => x.rank - y.rank || x.text.localeCompare(y.text));
  matches = scored.slice(0, 8);
  active = 0;
  suggest.replaceChildren(
    ...(matches.length
      ? matches.map((m, i) =>
          h('li', { role: 'option', 'aria-selected': i === active, onmousedown: (e: Event) => { e.preventDefault(); choose(m.id); } },
            h('span', {}, m.text),
            h('span', { class: 'path' }, m.path.split('node_modules/').length > 2 ? 'nested' : ''),
          ))
      : [h('li', { class: 'muted' }, `No package matches "${search.value.trim()}"`)]),
  );
  suggest.hidden = false;
}

function choose(id: string): void {
  suggest.hidden = true;
  search.blur();
  select(id, true);
}

function markActive(): void {
  [...suggest.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
}

search.addEventListener('input', updateSuggestions);
search.addEventListener('focus', updateSuggestions);
search.addEventListener('blur', () => setTimeout(() => (suggest.hidden = true), 100));
search.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (matches.length) active = (active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
    markActive();
  } else if (e.key === 'Enter') {
    const m = matches[active];
    if (m && !suggest.hidden) choose(m.id);
  } else if (e.key === 'Escape') {
    suggest.hidden = true;
    search.blur();
  }
});

// ---------------------------------------------------------------------------
// upload: file picker, drag and drop, examples

const fileInput = $<HTMLInputElement>('file');
$('btn-open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) void loadFile(f);
  fileInput.value = ''; // allow re-opening the same file
});
$('dropzone').addEventListener('click', () => fileInput.click());

// ---------------------------------------------------------------------------
// exports, sharing, theme

function download(filename: string, href: string): void {
  const a = h('a', { href, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
}

const baseName = () => (session?.fileName ?? 'depmap').replace(/\.json$/i, '').replace(/[^\w.-]+/g, '_');

$('btn-png').addEventListener('click', () => {
  if (!session) return;
  try {
    download(`${baseName()}-graph.png`, view.png());
  } catch (err) {
    console.error(err);
    toast('The graph is too large to export as one image. Try a smaller view (lower the depth or use a filter).', 'error');
  }
});

$('btn-json').addEventListener('click', () => {
  if (!session) return;
  const report = buildReport(session.a, session.health, session.fileName);
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  download(`${baseName()}-analysis.json`, url);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

$('btn-copy').addEventListener('click', async () => {
  if (!session) return;
  const ok = await copyText(buildSummaryText(session.a, session.health, session.fileName));
  if (ok) toast('Summary copied to the clipboard.');
  else toast('Could not copy automatically. Use "Export JSON" instead.', 'error');
});

/** Clipboard API first; the older execCommand route as a fallback. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* permission denied or insecure context: try the fallback */
  }
  const box = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0;top:0' });
  box.value = text;
  document.body.append(box);
  box.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    box.remove();
  }
}

function setTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('depmap-theme', theme);
  } catch {
    /* private mode: the choice just will not persist */
  }
  $('btn-theme').setAttribute('aria-pressed', String(theme === 'dark'));
  view.restyle(); // the graph reads its colours from CSS variables
}
$('btn-theme').setAttribute('aria-pressed', String(document.documentElement.dataset.theme === 'dark'));
$('btn-theme').addEventListener('click', () =>
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
);

const drop = $('drop');
const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true;
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) drop.hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) drop.hidden = true; });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.hidden = true;
  const f = e.dataTransfer?.files[0];
  if (f) void loadFile(f);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.activeElement === document.body) select(null, false);
});

// Last line of defence: the app should never white-screen.
window.addEventListener('error', (e) => {
  // Browsers fire this harmless notice when a layout change settles; not a real error.
  if (e.message.startsWith('ResizeObserver loop')) return;
  console.error(e.error ?? e.message);
  toast('Something went wrong. You can keep using the app or reload the page.', 'error');
});
window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast('Something went wrong. You can keep using the app or reload the page.', 'error');
});

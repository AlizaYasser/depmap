import type { Analysis } from '../analyze.ts';
import type { GraphEdge } from '../graph/types.ts';
import { nameFromPath, parentLocation } from '../parser/resolve.ts';
import { h } from './dom.ts';
import type { Indexes } from './indexes.ts';

export interface DetailHandlers {
  select(id: string): void;
  reveal(ids: string[]): void;
}

const LIST_LIMIT = 40;

/** Fill the side panel for one package. */
export function renderDetail(
  root: HTMLElement,
  a: Analysis,
  idx: Indexes,
  id: string,
  handlers: DetailHandlers,
): void {
  const node = a.graph.nodeById.get(id);
  root.replaceChildren();
  if (!node) return;
  const label = (nid: string) => {
    const n = a.graph.nodeById.get(nid)!;
    return n.isRoot ? n.name : `${n.name}@${n.version}`;
  };
  /** Nested copies get a hint ("in eslint") so two "strip-ansi@6.0.1" can be told apart. */
  const where = (nid: string) => {
    const parent = parentLocation(nid);
    return parent ? nameFromPath(parent) : null;
  };
  const link = (nid: string, extra?: string) => {
    const parent = where(nid);
    const hint = [parent ? `in ${parent}` : '', extra ?? ''].filter(Boolean).join(', ');
    return h('button', { class: 'link', type: 'button', onclick: () => handlers.select(nid) }, label(nid), hint ? h('span', { class: 'muted' }, ` (${hint})`) : null);
  };

  const dup = a.duplicates.find((d) => d.name === node.name);
  const cycle = a.cycles.find((c) => c.members.includes(id));

  const badges = h('div', { class: 'badges' });
  const badge = (text: string, cls: string) => badges.append(h('span', { class: `badge ${cls}` }, text));
  if (node.isRoot) badge('your project', 'root');
  else if (node.isDirect) badge('direct', 'direct');
  else badge('transitive', '');
  if (node.isDev) badge('dev only', 'dev');
  if (node.isOptional) badge('optional', '');
  if (dup) badge('duplicate', 'dup');
  if (cycle) badge('in a cycle', 'cycle');

  root.append(
    h('h2', {}, node.name),
    h('p', { class: 'muted' }, node.version ? `version ${node.version}` : ''),
    badges,
    h('dl', {},
      h('dt', {}, 'Install path'), h('dd', { class: 'mono' }, node.isRoot ? '(project root)' : node.id),
      h('dt', {}, 'Depth'), h('dd', {}, node.depth === null ? 'not reachable from the root' : String(node.depth)),
    ),
  );

  // ---- why is this installed? ----------------------------------------------
  if (!node.isRoot) {
    const routes = a.paths.allShortestPaths(id, 6);
    const section = h('section', {}, h('h3', {}, 'Why is this installed?'));
    if (routes.length === 0) {
      section.append(h('p', { class: 'muted' }, 'Nothing in the lockfile leads to this package (an extraneous entry).'));
    } else {
      routes.forEach((route, i) => {
        const chain = h('ol', { class: 'chain' });
        route.forEach((nid) => chain.append(h('li', {}, link(nid))));
        if (i === 0) section.append(h('p', { class: 'muted' }, 'Shortest chain from your project:'));
        section.append(chain);
        if (i === 0 && routes.length > 1) section.append(h('p', { class: 'muted' }, `Other equally short routes (${routes.length - 1}${routes.length >= 6 ? '+' : ''}):`));
      });
    }
    root.append(section);
  }

  // ---- dependents / dependencies -------------------------------------------
  const edgeList = (edges: GraphEdge[], pick: 'from' | 'to', title: string, revealLabel: string) => {
    const section = h('section', {}, h('h3', {}, `${title} (${edges.length})`));
    if (edges.length === 0) {
      section.append(h('p', { class: 'muted' }, 'None.'));
      return section;
    }
    const ul = h('ul', { class: 'items' });
    const fill = (limit: number) => {
      ul.replaceChildren();
      for (const e of edges.slice(0, limit)) {
        ul.append(h('li', {}, link(e[pick], e.kind === 'prod' ? '' : e.kind)));
      }
      if (edges.length > limit) {
        ul.append(h('li', {}, h('button', { class: 'link', type: 'button', onclick: () => fill(Infinity) }, `Show all ${edges.length}…`)));
      }
    };
    fill(LIST_LIMIT);
    section.append(
      ul,
      h('button', { type: 'button', class: 'small', onclick: () => handlers.reveal(edges.map((e) => e[pick])) }, revealLabel),
    );
    return section;
  };
  root.append(
    edgeList(idx.in.get(id) ?? [], 'from', 'Dependents', 'Show on graph'),
    edgeList(idx.out.get(id) ?? [], 'to', 'Dependencies', 'Show on graph'),
  );

  // ---- duplicates / cycle ----------------------------------------------------
  if (dup) {
    const ul = h('ul', { class: 'items' });
    for (const v of dup.versions) {
      for (const nid of v.nodeIds) ul.append(h('li', {}, link(nid, nid === id ? 'this one' : '')));
    }
    root.append(h('section', {}, h('h3', {}, `Also installed as…`), ul));
  }
  if (cycle) {
    root.append(
      h('section', {}, h('h3', {}, 'Circular dependency'),
        h('p', { class: 'muted' }, `${cycle.members.length} packages depend on each other, e.g.:`),
        h('p', { class: 'mono small-text' }, cycle.path.map(label).join(' → ')),
      ),
    );
  }
}

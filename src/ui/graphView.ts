import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import type { Analysis } from '../analyze.ts';
import type { Indexes } from './indexes.ts';

cytoscape.use(fcose);

export type LayoutName = 'fcose' | 'layers';

export interface ViewHandlers {
  onSelect(id: string | null): void;
  onExpand(id: string): void;
  onHover(id: string | null): void;
}

// Cytoscape ids must be non-empty, but our root project's id is "".
const nid = (id: string) => `p:${id}`;
const eid = (from: string, to: string) => `e:${from}>${to}`;

/**
 * Thin wrapper around Cytoscape. Performance choices for low-end machines:
 *  - only the packages the user asked to see are ever added to the canvas
 *  - cheap "haystack" edges (plain lines) except on the highlighted path
 *  - labels hidden when zoomed out, edges hidden while panning/zooming
 *  - pixelRatio 1 (no retina oversampling), no animation
 */
export class GraphView {
  private cy: cytoscape.Core;
  private a: Analysis | null = null;
  private idx: Indexes | null = null;
  private marks = { dup: new Set<string>(), cycle: new Set<string>() };
  private lastTap = { id: '', time: 0 };
  private vulnerable: ReadonlySet<string> = new Set();

  private handlers: ViewHandlers;

  constructor(container: HTMLElement, handlers: ViewHandlers) {
    this.handlers = handlers;
    this.cy = cytoscape({
      container,
      elements: [],
      style: this.stylesheet(),
      wheelSensitivity: 0.3,
      minZoom: 0.03,
      maxZoom: 4,
      pixelRatio: 1,
      textureOnViewport: true,
      hideEdgesOnViewport: true,
      boxSelectionEnabled: false,
      autounselectify: true,
    });

    this.cy.on('tap', (e) => {
      if (e.target === this.cy) {
        this.handlers.onSelect(null);
        return;
      }
      const node = e.target as cytoscape.NodeSingular;
      if (!node.isNode()) return;
      const id = node.data('pid') as string;
      // Cytoscape has no double-tap event, so detect it ourselves.
      const now = performance.now();
      if (this.lastTap.id === id && now - this.lastTap.time < 350) {
        this.lastTap = { id: '', time: 0 };
        this.handlers.onExpand(id);
      } else {
        this.lastTap = { id, time: now };
        this.handlers.onSelect(id);
      }
    });
    this.cy.on('mouseover', 'node', (e) => this.handlers.onHover(e.target.data('pid') as string));
    this.cy.on('mouseout', 'node', () => this.handlers.onHover(null));
  }

  /** Re-read CSS colours (call after switching light/dark theme). */
  restyle(): void {
    this.cy.style(this.stylesheet());
  }

  /** Mark packages with known vulnerabilities (drawn red). */
  setVulnerable(ids: ReadonlySet<string>): void {
    this.vulnerable = ids;
    this.cy.batch(() => {
      this.cy.nodes().forEach((n) => {
        n.toggleClass('vuln', ids.has(n.data('pid') as string));
      });
    });
  }

  counts(): { nodes: number; edges: number } {
    return { nodes: this.cy.nodes().length, edges: this.cy.edges().length };
  }

  has(id: string): boolean {
    return this.cy.getElementById(nid(id)).nonempty();
  }

  /** Replace everything on screen with `visible`, then lay it out. */
  async render(a: Analysis, idx: Indexes, visible: ReadonlySet<string>, layout: LayoutName): Promise<number> {
    this.a = a;
    this.idx = idx;
    this.marks.dup = new Set(a.duplicates.flatMap((d) => d.versions.flatMap((v) => v.nodeIds)));
    this.marks.cycle = new Set(a.cycles.flatMap((c) => c.members));

    const nodes = [...visible].map((id) => this.nodeDef(id));
    const edges = a.graph.edges
      .filter((e) => visible.has(e.from) && visible.has(e.to))
      .map((e) => this.edgeDef(e.from, e.to, e.kind));

    this.cy.batch(() => {
      this.cy.elements().remove();
      this.cy.add([...nodes, ...edges]);
    });
    // Let the browser paint "Laying out..." before the (blocking) layout starts.
    await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const t0 = performance.now();
    await this.runLayout(layout, nodes.length);
    return performance.now() - t0;
  }

  /** Add packages next to an already-drawn neighbour, without re-running the layout. */
  addNodes(ids: readonly string[]): void {
    const a = this.a;
    const idx = this.idx;
    if (!a || !idx) return;
    const ordered = ids
      .filter((id) => !this.has(id))
      .sort((x, y) => (a.graph.nodeById.get(x)?.depth ?? 99) - (a.graph.nodeById.get(y)?.depth ?? 99));
    this.cy.batch(() => {
      for (const id of ordered) {
        const neighbours = [...(idx.in.get(id) ?? []).map((e) => e.from), ...(idx.out.get(id) ?? []).map((e) => e.to)];
        const anchor = neighbours.map((n) => this.cy.getElementById(nid(n))).find((n) => n.nonempty());
        const base = anchor ? anchor.position() : { x: 0, y: 0 };
        // Push new nodes outwards, away from the middle of the drawing, so
        // they land in empty space instead of on top of existing packages.
        const mid = this.cy.nodes().boundingBox();
        const outward = Math.atan2(base.y - (mid.y1 + mid.y2) / 2, base.x - (mid.x1 + mid.x2) / 2);
        const angle = (anchor ? outward : 0) + (Math.random() - 0.5) * 1.6;
        const r = 120 + Math.random() * 80;
        const def = this.nodeDef(id);
        def.position = { x: base.x + Math.cos(angle) * r, y: base.y + Math.sin(angle) * r };
        this.cy.add(def);
        for (const e of idx.out.get(id) ?? []) {
          if (this.has(e.to)) this.cy.add(this.edgeDef(e.from, e.to, e.kind));
        }
        for (const e of idx.in.get(id) ?? []) {
          if (this.has(e.from) && e.from !== id) this.cy.add(this.edgeDef(e.from, e.to, e.kind));
        }
      }
    });
  }

  /** Highlight a root -> package chain and fade everything else. */
  setPath(path: readonly string[] | null): void {
    this.cy.batch(() => {
      this.cy.elements().removeClass('path faded target');
      if (!path || path.length === 0) return;
      this.cy.elements().addClass('faded');
      path.forEach((id, i) => {
        const n = this.cy.getElementById(nid(id));
        n.removeClass('faded').addClass('path');
        if (i === path.length - 1) n.addClass('target');
        const next = path[i + 1];
        if (next !== undefined) this.cy.getElementById(eid(id, next)).removeClass('faded').addClass('path');
      });
    });
  }

  /** Zoom so the whole root -> package chain is visible (but never zoom in too far). */
  focusPath(path: readonly string[]): void {
    let eles = this.cy.collection();
    for (const id of path) eles = eles.union(this.cy.getElementById(nid(id)));
    if (eles.empty()) return;
    this.cy.stop();
    this.cy.animate({ fit: { eles, padding: 70 } }, { duration: 250 });
    if (path.length === 1) this.cy.animate({ zoom: Math.min(1, this.cy.zoom()) }, { duration: 0 });
  }

  fit(): void {
    this.cy.fit(undefined, 40);
  }

  async relayout(layout: LayoutName): Promise<void> {
    await this.runLayout(layout, this.cy.nodes().length);
  }

  /** PNG of the current view (used by export in a later phase). */
  png(scale = 2): string {
    return this.cy.png({ full: true, scale, maxWidth: 4000, maxHeight: 4000, bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#ffffff' });
  }

  resize(): void {
    this.cy.resize();
  }

  // ---- internals -----------------------------------------------------------

  private nodeDef(id: string): cytoscape.NodeDefinition {
    const n = this.a!.graph.nodeById.get(id)!;
    const dependents = this.idx?.in.get(id)?.length ?? 0;
    const classes: string[] = [];
    if (n.isRoot) classes.push('root');
    else if (n.isDirect) classes.push('direct');
    if (n.isDev) classes.push('dev');
    if (n.isOptional) classes.push('optional');
    if (this.marks.dup.has(id)) classes.push('dup');
    if (this.marks.cycle.has(id)) classes.push('cycle');
    if (this.vulnerable.has(id)) classes.push('vuln');
    return {
      group: 'nodes',
      data: {
        id: nid(id),
        pid: id,
        label: n.isRoot ? n.name : `${n.name}@${n.version}`,
        // more dependents = bigger dot, so shared "hub" packages stand out
        size: n.isRoot ? 34 : Math.min(40, 12 + 4 * Math.sqrt(dependents)),
      },
      classes: classes.join(' '),
    };
  }

  private edgeDef(from: string, to: string, kind: string): cytoscape.EdgeDefinition {
    return { group: 'edges', data: { id: eid(from, to), source: nid(from), target: nid(to) }, classes: kind };
  }

  private async runLayout(name: LayoutName, count: number): Promise<void> {
    if (this.cy.nodes().length === 0) return;
    const options: cytoscape.LayoutOptions =
      name === 'layers'
        ? ({
            name: 'breadthfirst',
            directed: true,
            roots: this.cy.getElementById(nid('')),
            spacingFactor: 0.85,
            padding: 40,
            animate: false,
          } as cytoscape.LayoutOptions)
        : ({
            name: 'fcose',
            // "draft" skips the slow refinement step: much faster for big graphs
            quality: count > 600 ? 'draft' : 'default',
            randomize: true,
            animate: false,
            fit: true,
            padding: 40,
            nodeSeparation: 80,
            idealEdgeLength: () => 70,
            nodeRepulsion: () => 7000,
            numIter: 1500,
          } as cytoscape.LayoutOptions);
    const layout = this.cy.layout(options);
    await new Promise<void>((resolve) => {
      layout.one('layoutstop', () => resolve());
      layout.run();
    });
    this.cy.fit(undefined, 40);
  }

  private stylesheet(): cytoscape.StylesheetJson {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return [
      {
        selector: 'node',
        style: {
          'background-color': v('--node-transitive'),
          width: 'data(size)',
          height: 'data(size)',
          label: 'data(label)',
          'font-size': 9,
          color: v('--text'),
          'text-valign': 'bottom',
          'text-margin-y': 3,
          'min-zoomed-font-size': 9,
          'border-width': 0,
        },
      },
      { selector: 'node.direct', style: { 'background-color': v('--node-direct') } },
      { selector: 'node.root', style: { 'background-color': v('--node-root'), 'font-size': 12, 'font-weight': 'bold' } },
      { selector: 'node.dev', style: { 'background-color': v('--node-dev') } },
      { selector: 'node.vuln', style: { 'background-color': v('--mark-vuln') } },
      { selector: 'node.dup', style: { 'border-width': 3, 'border-color': v('--mark-dup') } },
      { selector: 'node.cycle', style: { 'border-width': 3, 'border-color': v('--mark-cycle'), 'border-style': 'double' } },
      {
        selector: 'edge',
        style: {
          'curve-style': 'haystack',
          'haystack-radius': 0,
          width: 0.8,
          'line-color': v('--edge'),
          opacity: 0.6,
        },
      },
      { selector: 'edge.dev', style: { 'line-style': 'dashed' } },
      { selector: '.faded', style: { opacity: 0.1 } },
      {
        selector: 'node.path',
        style: { 'border-width': 3, 'border-color': v('--accent'), 'min-zoomed-font-size': 0, 'z-index': 10, opacity: 1 },
      },
      { selector: 'node.target', style: { 'border-width': 5, 'font-weight': 'bold', 'font-size': 12 } },
      {
        selector: 'edge.path',
        style: {
          'curve-style': 'straight',
          'target-arrow-shape': 'triangle',
          'target-arrow-color': v('--accent'),
          'line-color': v('--accent'),
          width: 3,
          opacity: 1,
          'z-index': 10,
        },
      },
    ];
  }
}

import type { Analysis } from '../analyze.ts';

export interface ViewOptions {
  hideDev: boolean;
  directOnly: boolean;
  duplicatesOnly: boolean;
  cyclesOnly: boolean;
  vulnerableOnly: boolean;
  /** Show packages up to this depth (ignored while a "only ..." focus filter is on). */
  depthLimit: number;
}

/**
 * Decide which packages are drawn. Pure function (no DOM) so it can be tested.
 *
 * - Plain view: everything up to `depthLimit`, plus anything the user expanded.
 * - "Duplicates only" / "cycles only" / "vulnerable only": the matching packages plus the chain
 *   that leads to each from the root, so you can see why they are there.
 * - "Direct only": just the root and its direct dependencies.
 * - "Hide dev": drops dev-only packages.
 * - `pinned` (e.g. the path to the selected package) is always shown.
 */
export function computeVisible(
  a: Analysis,
  opts: ViewOptions,
  revealed: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
  vulnerable: ReadonlySet<string> = new Set(),
): Set<string> {
  const { graph } = a;
  const focus = opts.duplicatesOnly || opts.cyclesOnly || opts.vulnerableOnly;
  let set = new Set<string>();

  if (focus) {
    const seeds: string[] = [];
    if (opts.duplicatesOnly) for (const d of a.duplicates) for (const v of d.versions) seeds.push(...v.nodeIds);
    if (opts.cyclesOnly) for (const c of a.cycles) seeds.push(...c.members);
    if (opts.vulnerableOnly) seeds.push(...vulnerable);
    for (const id of seeds) for (const p of a.paths.shortestPath(id) ?? [id]) set.add(p);
  } else {
    for (const n of graph.nodes) if ((n.depth ?? Infinity) <= opts.depthLimit) set.add(n.id);
  }

  if (opts.directOnly) {
    set = new Set([...set].filter((id) => id === graph.rootId || graph.nodeById.get(id)?.isDirect));
  } else {
    for (const id of revealed) set.add(id);
  }

  if (opts.hideDev) {
    for (const id of [...set]) if (graph.nodeById.get(id)?.isDev) set.delete(id);
  }

  for (const id of pinned) if (graph.nodeById.has(id)) set.add(id);
  set.add(graph.rootId);
  return set;
}

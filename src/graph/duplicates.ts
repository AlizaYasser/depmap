import type { DepGraph } from './types.ts';

export interface DuplicatePackage {
  name: string;
  /** One entry per distinct version, with every install location of it. */
  versions: { version: string; nodeIds: string[] }[];
  /** Total number of installed copies across all versions. */
  copies: number;
}

/** Packages installed at more than one distinct version. */
export function findDuplicates(graph: DepGraph): DuplicatePackage[] {
  const byName = new Map<string, Map<string, string[]>>();
  for (const node of graph.nodes) {
    if (node.isRoot) continue;
    let versions = byName.get(node.name);
    if (!versions) byName.set(node.name, (versions = new Map()));
    const ids = versions.get(node.version);
    if (ids) ids.push(node.id);
    else versions.set(node.version, [node.id]);
  }
  const out: DuplicatePackage[] = [];
  for (const [name, versions] of byName) {
    if (versions.size < 2) continue;
    const list = [...versions].map(([version, nodeIds]) => ({ version, nodeIds }));
    out.push({ name, versions: list, copies: list.reduce((s, v) => s + v.nodeIds.length, 0) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

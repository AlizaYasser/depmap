import { findCycles } from './cycles.ts';
import { findDuplicates } from './duplicates.ts';
import type { DepGraph } from './types.ts';

export interface Stats {
  totalPackages: number;
  direct: number;
  transitive: number;
  devOnly: number;
  maxDepth: number;
  duplicateNames: number;
  cycles: number;
  /** Installed packages the root cannot reach (extraneous entries). */
  unreachable: number;
}

export function computeStats(graph: DepGraph): Stats {
  const pkgs = graph.nodes.filter((n) => !n.isRoot);
  const direct = pkgs.filter((n) => n.isDirect).length;
  return {
    totalPackages: pkgs.length,
    direct,
    transitive: pkgs.length - direct,
    devOnly: pkgs.filter((n) => n.isDev).length,
    maxDepth: pkgs.reduce((m, n) => Math.max(m, n.depth ?? 0), 0),
    duplicateNames: findDuplicates(graph).length,
    cycles: findCycles(graph).length,
    unreachable: pkgs.filter((n) => n.depth === null).length,
  };
}

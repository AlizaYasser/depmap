import { buildGraph } from './graph/buildGraph.ts';
import { findCycles } from './graph/cycles.ts';
import type { Cycle } from './graph/cycles.ts';
import { findDuplicates } from './graph/duplicates.ts';
import type { DuplicatePackage } from './graph/duplicates.ts';
import { buildPathIndex } from './graph/paths.ts';
import type { PathIndex } from './graph/paths.ts';
import { computeStats } from './graph/stats.ts';
import type { Stats } from './graph/stats.ts';
import type { DepGraph } from './graph/types.ts';
import { parseLockfile } from './parser/parseLockfile.ts';

export interface Analysis {
  graph: DepGraph;
  paths: PathIndex;
  duplicates: DuplicatePackage[];
  cycles: Cycle[];
  stats: Stats;
}

/** One call: lockfile text in, graph + all analyses out. */
export function analyzeLockfile(input: string | unknown): Analysis {
  const graph = buildGraph(parseLockfile(input));
  return {
    graph,
    paths: buildPathIndex(graph),
    duplicates: findDuplicates(graph),
    cycles: findCycles(graph),
    stats: computeStats(graph),
  };
}

export { LockfileError } from './parser/types.ts';

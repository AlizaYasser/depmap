import type { DepGraph } from './types.ts';

/**
 * Answers "why is this package installed?" by finding the shortest
 * dependency chains from the root project to a package.
 *
 * One breadth-first search from the root gives every node's distance and all
 * of its possible "previous steps" on a shortest route; each query then just
 * walks backwards, so asking about many packages stays cheap.
 */
export interface PathIndex {
  /** One shortest chain [root, ..., target], or null if unreachable. */
  shortestPath(targetId: string): string[] | null;
  /** Up to `limit` distinct shortest chains. */
  allShortestPaths(targetId: string, limit?: number): string[][];
}

export function buildPathIndex(graph: DepGraph): PathIndex {
  const out = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = out.get(e.from);
    if (list) list.push(e.to);
    else out.set(e.from, [e.to]);
  }

  const dist = new Map<string, number>([[graph.rootId, 0]]);
  const preds = new Map<string, string[]>();
  const queue = [graph.rootId];
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head]!;
    const d = dist.get(v)!;
    for (const w of out.get(v) ?? []) {
      if (!dist.has(w)) {
        dist.set(w, d + 1);
        queue.push(w);
      }
      if (dist.get(w) === d + 1) {
        const p = preds.get(w);
        if (p) p.push(v);
        else preds.set(w, [v]);
      }
    }
  }

  return {
    shortestPath(targetId) {
      if (!dist.has(targetId)) return null;
      const path = [targetId];
      let cur = targetId;
      while (cur !== graph.rootId) {
        cur = preds.get(cur)![0]!;
        path.push(cur);
      }
      return path.reverse();
    },
    allShortestPaths(targetId, limit = 20) {
      if (!dist.has(targetId)) return [];
      const results: string[][] = [];
      const suffix = [targetId];
      const walk = (id: string): void => {
        if (results.length >= limit) return;
        if (id === graph.rootId) {
          results.push([...suffix].reverse());
          return;
        }
        for (const p of preds.get(id) ?? []) {
          suffix.push(p);
          walk(p);
          suffix.pop();
        }
      };
      walk(targetId);
      return results;
    },
  };
}

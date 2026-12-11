import type { DepGraph, GraphEdge } from './types.ts';

export interface Cycle {
  /** All packages that can reach each other (a strongly connected component). */
  members: string[];
  /** One concrete loop through the component, e.g. [a, b, c, a]. */
  path: string[];
}

export interface CycleOptions {
  /**
   * Peer-dependency edges point "back up" by design (a plugin peers on its
   * host, the host depends on the plugin), so they create many harmless
   * loops. Excluded by default.
   */
  includePeer?: boolean;
}

/**
 * Find circular dependencies with Tarjan's strongly-connected-components
 * algorithm. A component with 2+ packages (or a self-loop) is a cycle.
 *
 * Written iteratively: real lockfiles can have chains thousands deep and a
 * recursive version would overflow the call stack.
 */
export function findCycles(graph: DepGraph, opts: CycleOptions = {}): Cycle[] {
  const keep = (e: GraphEdge) => opts.includePeer === true || e.kind !== 'peer';
  const ids = graph.nodes.map((n) => n.id);
  const indexOf = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const e of graph.edges) {
    if (!keep(e)) continue;
    const a = indexOf.get(e.from);
    const b = indexOf.get(e.to);
    if (a !== undefined && b !== undefined) adj[a]!.push(b);
  }

  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const pos = new Int32Array(n); // next neighbour to visit, per node
  const stack: number[] = [];
  const components: number[][] = [];
  let counter = 0;

  for (let s = 0; s < n; s++) {
    if (index[s] !== -1) continue;
    index[s] = low[s] = counter++;
    stack.push(s);
    onStack[s] = 1;
    const call = [s];
    while (call.length) {
      const v = call[call.length - 1]!;
      const nbrs = adj[v]!;
      if (pos[v]! < nbrs.length) {
        const w = nbrs[pos[v]!++]!;
        if (index[w] === -1) {
          index[w] = low[w] = counter++;
          stack.push(w);
          onStack[w] = 1;
          call.push(w);
        } else if (onStack[w]) {
          low[v] = Math.min(low[v]!, index[w]!);
        }
      } else {
        if (low[v] === index[v]) {
          const comp: number[] = [];
          let w: number;
          do {
            w = stack.pop()!;
            onStack[w] = 0;
            comp.push(w);
          } while (w !== v);
          if (comp.length > 1 || nbrs.includes(v)) components.push(comp);
        }
        call.pop();
        if (call.length) {
          const u = call[call.length - 1]!;
          low[u] = Math.min(low[u]!, low[v]!);
        }
      }
    }
  }

  return components
    .map((comp) => {
      const members = comp.map((i) => ids[i]!).sort();
      return { members, path: concreteLoop(members, adj, indexOf, ids) };
    })
    .sort((a, b) => (a.members[0]! < b.members[0]! ? -1 : 1));
}

/** Shortest loop that starts and ends at the first member (BFS inside the component). */
function concreteLoop(
  members: string[],
  adj: number[][],
  indexOf: Map<string, number>,
  ids: string[],
): string[] {
  const inside = new Set(members.map((m) => indexOf.get(m)!));
  const start = indexOf.get(members[0]!)!;
  const parent = new Map<number, number>();
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head]!;
    for (const w of adj[v]!) {
      if (!inside.has(w)) continue;
      if (w === start) {
        const loop = [start];
        for (let cur = v; cur !== start; cur = parent.get(cur)!) loop.push(cur);
        loop.push(start);
        return loop.reverse().map((i) => ids[i]!);
      }
      if (!parent.has(w)) {
        parent.set(w, v);
        queue.push(w);
      }
    }
  }
  return [];
}

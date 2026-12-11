import type { DepGraph, GraphEdge } from '../graph/types.ts';

/** Edges grouped by endpoint, so the UI can list dependencies/dependents fast. */
export interface Indexes {
  out: Map<string, GraphEdge[]>;
  in: Map<string, GraphEdge[]>;
}

export function buildIndexes(graph: DepGraph): Indexes {
  const out = new Map<string, GraphEdge[]>();
  const inc = new Map<string, GraphEdge[]>();
  const push = (m: Map<string, GraphEdge[]>, k: string, e: GraphEdge) => {
    const l = m.get(k);
    if (l) l.push(e);
    else m.set(k, [e]);
  };
  for (const e of graph.edges) {
    push(out, e.from, e);
    push(inc, e.to, e);
  }
  return { out, in: inc };
}

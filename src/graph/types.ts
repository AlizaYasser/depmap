import type { DepKind } from '../parser/types.ts';

export interface GraphNode {
  /** Unique id = install path ("" for the root project). */
  id: string;
  name: string;
  version: string;
  isRoot: boolean;
  isDev: boolean;
  isOptional: boolean;
  /** Declared directly by the root project (an edge root -> this). */
  isDirect: boolean;
  /** Shortest distance from the root (direct deps = 1); null if unreachable. */
  depth: number | null;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: DepKind;
  /** Version range requested, e.g. "^2.0.0". */
  range: string;
}

export interface DepGraph {
  rootId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  nodeById: Map<string, GraphNode>;
  lockfileVersion: 1 | 2 | 3;
  /** Non-fatal problems (unresolved dependencies, inferred roots, ...). */
  warnings: string[];
}

import { nameFromPath, resolveFrom } from '../parser/resolve.ts';
import type { DepKind, RawLockfile, RawPackage } from '../parser/types.ts';
import type { DepGraph, GraphEdge, GraphNode } from './types.ts';

const MAX_WARNINGS = 50;

/** Turn a parsed lockfile into nodes + edges, resolving deps Node-style. */
export function buildGraph(raw: RawLockfile): DepGraph {
  const warnings = [...raw.warnings];
  let unresolvedCount = 0;

  // ---- nodes -------------------------------------------------------------
  const nodes: GraphNode[] = [];
  const nodeById = new Map<string, GraphNode>();
  const addNode = (n: GraphNode) => {
    nodes.push(n);
    nodeById.set(n.id, n);
  };
  addNode({
    id: '',
    name: raw.name ?? '(root project)',
    version: raw.version ?? '',
    isRoot: true,
    isDev: false,
    isOptional: false,
    isDirect: false,
    depth: 0,
  });
  for (const [path, pkg] of raw.packages) {
    if (pkg.link) continue; // symlinks are not packages; edges follow them
    addNode({
      id: path,
      name: pkg.name ?? nameFromPath(path) ?? path.split('/').pop() ?? path,
      version: pkg.version,
      isRoot: false,
      isDev: pkg.dev,
      isOptional: pkg.optional,
      isDirect: false,
      depth: null,
    });
  }

  // ---- resolution helpers ------------------------------------------------
  const has = (p: string) => raw.packages.has(p);
  /** Follow workspace symlinks ("node_modules/foo" -> "packages/foo"). */
  const followLink = (path: string): string => {
    let cur = path;
    for (let i = 0; i < 5; i++) {
      const e = raw.packages.get(cur);
      if (!e?.link || !e.resolved || !has(e.resolved)) break;
      cur = e.resolved;
    }
    return cur;
  };

  // ---- edges -------------------------------------------------------------
  const edges: GraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const adj = new Map<string, string[]>();
  const addEdge = (from: string, to: string, kind: DepKind, range: string) => {
    const key = `${from}\0${to}`;
    if (edgeKeys.has(key)) return; // first dependency field wins
    edgeKeys.add(key);
    edges.push({ from, to, kind, range });
    const list = adj.get(from);
    if (list) list.push(to);
    else adj.set(from, [to]);
  };

  const label = (path: string) => {
    const n = nodeById.get(path);
    return n ? `${n.name}@${n.version}` : path || '(root)';
  };

  const addPackageEdges = (pkg: RawPackage) => {
    const fields: [Record<string, string>, DepKind][] =
      pkg.path === ''
        ? [
            [pkg.dependencies, 'prod'],
            [pkg.devDependencies, 'dev'],
            [pkg.optionalDependencies, 'optional'],
            [pkg.peerDependencies, 'peer'],
          ]
        : [
            // devDependencies of installed packages are never installed.
            [pkg.dependencies, 'prod'],
            [pkg.optionalDependencies, 'optional'],
            [pkg.peerDependencies, 'peer'],
          ];
    for (const [map, kind] of fields) {
      for (const [dep, range] of Object.entries(map)) {
        const found = resolveFrom(pkg.path, dep, has);
        if (found === null) {
          // Optional things (platform-specific binaries, optional peers) are
          // legitimately absent; only report the rest.
          const skippable = kind === 'optional' || (kind === 'peer' && pkg.optionalPeers.includes(dep));
          if (!skippable) {
            unresolvedCount++;
            if (warnings.length < MAX_WARNINGS) {
              warnings.push(`${label(pkg.path)} requires ${dep}@${range}, but it is not in the lockfile.`);
            }
          }
          continue;
        }
        addEdge(pkg.path, followLink(found), kind, range);
      }
    }
  };

  for (const pkg of raw.packages.values()) {
    if (!pkg.link) addPackageEdges(pkg);
  }

  if (raw.rootInferred) {
    inferRootEdges(raw, addEdge, adj);
  } else {
    addPackageEdges(raw.root);
    // Workspace members are linked into node_modules but are not listed in the
    // root's dependencies; treat them as direct.
    for (const [path, pkg] of raw.packages) {
      if (pkg.link && /^node_modules\/(@[^/]+\/)?[^/]+$/.test(path)) {
        addEdge('', followLink(path), 'workspace', pkg.resolved ?? '');
      }
    }
  }

  if (unresolvedCount > warnings.length - raw.warnings.length) {
    warnings.push(`...and ${unresolvedCount - (warnings.length - raw.warnings.length)} more unresolved dependencies.`);
  }

  // ---- direct flag + depth (BFS from the root) -----------------------------
  for (const t of adj.get('') ?? []) {
    const n = nodeById.get(t);
    if (n) n.isDirect = true;
  }
  const queue = [''];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head]!;
    const d = nodeById.get(id)!.depth!;
    for (const next of adj.get(id) ?? []) {
      const n = nodeById.get(next);
      if (n && n.depth === null) {
        n.depth = d + 1;
        queue.push(next);
      }
    }
  }

  return { rootId: '', nodes, edges, nodeById, lockfileVersion: raw.lockfileVersion, warnings };
}

/**
 * v1 lockfiles never list the root's own dependencies. Best guess: a top-level
 * package that nothing else depends on must have been requested by the project.
 * Anything still unreachable afterwards (e.g. a cycle nobody points into) is
 * attached too, so every installed package is reachable from the root.
 */
function inferRootEdges(
  raw: RawLockfile,
  addEdge: (from: string, to: string, kind: DepKind, range: string) => void,
  adj: Map<string, string[]>,
): void {
  const topLevel = [...raw.packages.values()].filter(
    (p) => (p.path.match(/node_modules\//g) ?? []).length === 1,
  );
  const hasIncoming = new Set<string>();
  for (const targets of adj.values()) for (const t of targets) hasIncoming.add(t);

  const attach = (p: RawPackage) =>
    addEdge('', p.path, p.dev ? 'dev' : p.optional ? 'optional' : 'prod', '');

  for (const p of topLevel) if (!hasIncoming.has(p.path)) attach(p);

  const reached = new Set<string>();
  const walk = (start: string) => {
    const stack = [start];
    while (stack.length) {
      const id = stack.pop()!;
      if (reached.has(id)) continue;
      reached.add(id);
      for (const t of adj.get(id) ?? []) stack.push(t);
    }
  };
  walk('');
  for (const p of topLevel) {
    if (!reached.has(p.path)) {
      attach(p);
      walk(p.path);
    }
  }
}

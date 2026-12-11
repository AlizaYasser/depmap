// Cross-checks DepMap's graph against what `npm ls` reports for a project whose
// dependencies are actually installed.
//
// Usage: node scripts/crosscheck.ts <projectDir> [path/to/package-lock.json]
//
// It compares three things:
//   1. packages (name@version) in the lockfile graph vs the installed tree
//   2. dependency edges (A@1 -> B@2) in both
//   3. "why is it installed": for every package, DepMap's shortest chain from the
//      root must be a real chain in npm's tree, and be exactly as short as the
//      shortest chain npm's own tree contains.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyzeLockfile } from '../src/analyze.ts';

const dir = resolve(process.argv[2] ?? '.');
const lockPath = process.argv[3] ? resolve(process.argv[3]) : join(dir, 'package-lock.json');
const ROOT = '<root>';

// ---- npm's view --------------------------------------------------------------
const t0 = performance.now();
const ls = spawnSync('npm', ['ls', '--all', '--json'], { cwd: dir, encoding: 'utf8', maxBuffer: 2 ** 30 });
if (!ls.stdout) throw new Error(`npm ls produced no output: ${ls.stderr}`);
const lsMs = performance.now() - t0;
type LsNode = { version?: string; dependencies?: Record<string, LsNode>; missing?: boolean };
const tree = JSON.parse(ls.stdout) as LsNode;

const npmEdges = new Map<string, Set<string>>();
const npmNodes = new Set<string>([ROOT]);
const walk = (node: LsNode, key: string) => {
  for (const [name, child] of Object.entries(node.dependencies ?? {})) {
    if (!child.version) continue; // missing optional/peer dependency: not installed
    const ck = `${name}@${child.version}`;
    npmNodes.add(ck);
    let set = npmEdges.get(key);
    if (!set) npmEdges.set(key, (set = new Set()));
    set.add(ck);
    walk(child, ck);
  }
};
walk(tree, ROOT);

// ---- DepMap's view -----------------------------------------------------------
const a = analyzeLockfile(readFileSync(lockPath, 'utf8'));
const keyOf = (id: string) => {
  const n = a.graph.nodeById.get(id)!;
  return n.isRoot ? ROOT : `${n.name}@${n.version}`;
};
const myNodes = new Set<string>();
const optionalOnly = new Map<string, boolean>(); // key -> every copy is optional
for (const n of a.graph.nodes) {
  const k = keyOf(n.id);
  myNodes.add(k);
  optionalOnly.set(k, (optionalOnly.get(k) ?? true) && n.isOptional);
}
const myEdges = new Set<string>(a.graph.edges.map((e) => `${keyOf(e.from)}\0${keyOf(e.to)}`));
const npmEdgeSet = new Set<string>();
for (const [from, tos] of npmEdges) for (const to of tos) npmEdgeSet.add(`${from}\0${to}`);

const diff = <T>(x: Set<T>, y: Set<T>) => [...x].filter((v) => !y.has(v));
const pretty = (e: string) => e.replace('\0', ' -> ');

// 1. packages
const onlyNpm = diff(npmNodes, myNodes);
const onlyMine = diff(myNodes, npmNodes);
// Optional packages for other platforms (e.g. fsevents on Linux) are in the lockfile
// but never installed, so npm cannot list them. That is expected, not an error.
const expectedMissing = onlyMine.filter((k) => optionalOnly.get(k));
const unexplainedMine = onlyMine.filter((k) => !optionalOnly.get(k));

// 2. edges (ignore edges touching expected-missing optional packages)
const skip = new Set(expectedMissing);
const touchesSkipped = (e: string) => e.split('\0').some((k) => skip.has(k));
const edgesOnlyNpm = diff(npmEdgeSet, myEdges);
const edgesOnlyMine = diff(myEdges, npmEdgeSet).filter((e) => !touchesSkipped(e));

// 3. why-installed paths
const npmDist = new Map<string, number>([[ROOT, 0]]);
const queue = [ROOT];
for (let i = 0; i < queue.length; i++) {
  const k = queue[i]!;
  for (const c of npmEdges.get(k) ?? []) {
    if (!npmDist.has(c)) {
      npmDist.set(c, npmDist.get(k)! + 1);
      queue.push(c);
    }
  }
}
let pathsChecked = 0;
let pathsValid = 0;
let pathsShortest = 0;
const badPaths: string[] = [];
// The same name@version can be installed in several places; npm ls merges them
// by name@version, so compare using the copy with the shortest chain.
const shallowest = new Map<string, string>(); // key -> node id
for (const n of a.graph.nodes) {
  if (n.isRoot || n.depth === null) continue;
  const k = keyOf(n.id);
  const cur = shallowest.get(k);
  if (cur === undefined || n.depth < a.graph.nodeById.get(cur)!.depth!) shallowest.set(k, n.id);
}
for (const [k, id] of shallowest) {
  if (!npmNodes.has(k)) continue;
  const chain = a.paths.shortestPath(id);
  if (!chain) continue;
  pathsChecked++;
  const keys = chain.map(keyOf);
  const valid = keys.every((c, i) => i === 0 || npmEdgeSet.has(`${keys[i - 1]}\0${c}`));
  if (valid) pathsValid++;
  const shortest = keys.length - 1 === npmDist.get(k);
  if (shortest) pathsShortest++;
  if ((!valid || !shortest) && badPaths.length < 5) badPaths.push(`${k}: ${keys.join(' > ')} (npm shortest: ${npmDist.get(k)})`);
}

// ---- report ------------------------------------------------------------------
const pct = (x: number, y: number) => (y === 0 ? 'n/a' : `${((100 * x) / y).toFixed(1)}%`);
console.log(`Project:          ${dir}`);
console.log(`Lockfile:         ${lockPath} (v${a.graph.lockfileVersion})`);
console.log(`npm ls:           ${npmNodes.size - 1} installed packages (name@version), ${npmEdgeSet.size} edges, ${lsMs.toFixed(0)} ms`);
console.log(`DepMap:           ${myNodes.size - 1} packages (name@version), ${myEdges.size} edges`);
console.log(`Packages:         only in npm ls: ${onlyNpm.length}; only in DepMap: ${unexplainedMine.length} (+${expectedMissing.length} optional, not installed on this OS)`);
console.log(`Edges:            only in npm ls: ${edgesOnlyNpm.length}; only in DepMap: ${edgesOnlyMine.length}`);
console.log(`Why-installed:    ${pathsValid}/${pathsChecked} chains exist in npm's tree (${pct(pathsValid, pathsChecked)}); ${pathsShortest}/${pathsChecked} are as short as npm's shortest (${pct(pathsShortest, pathsChecked)})`);
for (const [label, list] of [
  ['only in npm ls', onlyNpm],
  ['only in DepMap', unexplainedMine],
  ['edge only in npm ls', edgesOnlyNpm.map(pretty)],
  ['edge only in DepMap', edgesOnlyMine.map(pretty)],
  ['path problem', badPaths],
] as const) {
  for (const item of list.slice(0, 5)) console.log(`  ${label}: ${item}`);
}
const ok = onlyNpm.length + unexplainedMine.length + edgesOnlyNpm.length + edgesOnlyMine.length === 0 && pathsValid === pathsChecked && pathsShortest === pathsChecked;
console.log(ok ? 'RESULT: match' : 'RESULT: differences found');
process.exitCode = ok ? 0 : 1;

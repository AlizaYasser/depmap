// Usage: node scripts/bench.ts   (Node 22.18+/24 runs TypeScript directly)
import { readdirSync, readFileSync } from 'node:fs';
import { analyzeLockfile } from '../src/analyze.ts';

const dir = new URL('../test-data/', import.meta.url);
const RUNS = 10;
console.log('| Lockfile | Size | Packages | Edges | Depth | Dupes | Cycles | Median parse+analyze |');
console.log('|---|---|---|---|---|---|---|---|');
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const text = readFileSync(new URL(file, dir), 'utf8');
  analyzeLockfile(text); // warm-up (JIT)
  const times: number[] = [];
  let a = analyzeLockfile(text);
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    a = analyzeLockfile(text);
    times.push(performance.now() - t0);
  }
  times.sort((x, y) => x - y);
  const s = a.stats;
  console.log(
    `| ${file} | ${(text.length / 1024).toFixed(0)} KB | ${s.totalPackages} | ${a.graph.edges.length} | ${s.maxDepth} | ${s.duplicateNames} | ${s.cycles} | ${times[RUNS >> 1]!.toFixed(1)} ms |`,
  );
}

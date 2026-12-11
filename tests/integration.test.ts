import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeLockfile } from '../src/analyze.ts';

const dir = new URL('../test-data/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
const load = (f: string) => analyzeLockfile(readFileSync(new URL(f, dir), 'utf8'));

describe('real lockfiles in test-data/', () => {
  it('has lockfiles to test', () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
  });

  it.each(files)('%s parses and is internally consistent', (f) => {
    const t0 = performance.now();
    const a = load(f);
    console.log(`${f}: ${a.stats.totalPackages} packages, ${(performance.now() - t0).toFixed(1)} ms`);

    expect(a.stats.totalPackages).toBeGreaterThan(0);
    // Every non-optional dependency in a real lockfile must resolve.
    expect(a.graph.warnings.filter((w) => w.includes('not in the lockfile'))).toEqual([]);
    // npm only writes packages that are installed because of something.
    expect(a.stats.unreachable).toBe(0);
    // Every edge points at real nodes.
    for (const e of a.graph.edges) {
      expect(a.graph.nodeById.has(e.from)).toBe(true);
      expect(a.graph.nodeById.has(e.to)).toBe(true);
    }
    // Every package has a path back to the root.
    for (const n of a.graph.nodes) {
      const p = a.paths.shortestPath(n.id);
      expect(p?.[0]).toBe('');
      expect(p!.length - 1).toBe(n.depth);
    }
  });

  it('handles a large lockfile (1000+ packages) quickly', () => {
    const a = load('large-react-scripts-v3.json');
    expect(a.stats.totalPackages).toBeGreaterThan(1000);
    const t0 = performance.now();
    analyzeLockfile(readFileSync(new URL('large-react-scripts-v3.json', dir), 'utf8'));
    expect(performance.now() - t0).toBeLessThan(2000); // generous: CI machines vary
  });

  it('v1, v2 and v3 of the same project agree', () => {
    const [v1, v2, v3] = ['v1', 'v2', 'v3'].map((v) => load(`small-express-${v}.json`));
    const ids = (a: ReturnType<typeof load>) =>
      a.graph.nodes.map((n) => `${n.name}@${n.version}`).sort();
    expect(ids(v1!)).toEqual(ids(v3!));
    expect(ids(v2!)).toEqual(ids(v3!));
    const edges = (a: ReturnType<typeof load>) =>
      a.graph.edges
        .filter((e) => e.kind !== 'peer')
        .map((e) => {
          const f = a.graph.nodeById.get(e.from)!;
          const t = a.graph.nodeById.get(e.to)!;
          return `${f.name}@${f.version} -> ${t.name}@${t.version}`;
        })
        .sort();
    expect(edges(v1!)).toEqual(edges(v3!));
  });
});

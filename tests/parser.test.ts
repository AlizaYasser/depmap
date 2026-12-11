import { describe, expect, it } from 'vitest';
import { LockfileError, analyzeLockfile } from '../src/analyze.ts';
import { parseLockfile } from '../src/parser/parseLockfile.ts';
import { edgeSet, fixture } from './helpers.ts';

describe('simple chain (v3)', () => {
  const a = fixture('chain-v3.json');
  it('builds the right nodes and edges', () => {
    expect(a.graph.nodes.map((n) => n.name)).toEqual(['chain', 'a', '@s/b', 'c']);
    expect(edgeSet(a)).toEqual(
      new Set(['<root> -> node_modules/a', 'node_modules/a -> node_modules/@s/b', 'node_modules/@s/b -> node_modules/c']),
    );
  });
  it('computes depth and direct/transitive', () => {
    const depth = (id: string) => a.graph.nodeById.get(id)!.depth;
    expect(depth('node_modules/a')).toBe(1);
    expect(depth('node_modules/c')).toBe(3);
    expect(a.stats).toMatchObject({ totalPackages: 3, direct: 1, transitive: 2, maxDepth: 3, cycles: 0 });
  });
  it('explains why a package is installed', () => {
    expect(a.paths.shortestPath('node_modules/c')).toEqual([
      '', 'node_modules/a', 'node_modules/@s/b', 'node_modules/c',
    ]);
  });
});

describe('cycles', () => {
  const a = fixture('cycle-v3.json');
  it('detects the a -> b -> c -> a loop and nothing else', () => {
    expect(a.cycles).toHaveLength(1);
    expect(a.cycles[0]!.members).toEqual(['node_modules/a', 'node_modules/b', 'node_modules/c']);
    expect(a.cycles[0]!.path).toEqual([
      'node_modules/a', 'node_modules/b', 'node_modules/c', 'node_modules/a',
    ]);
  });
  it('still computes depth and paths through a cycle', () => {
    expect(a.graph.nodeById.get('node_modules/d')!.depth).toBe(4);
    expect(a.paths.shortestPath('node_modules/d')!.length).toBe(5);
  });
});

describe('duplicates', () => {
  const a = fixture('duplicates-v3.json');
  it('finds a package installed at two versions', () => {
    expect(a.duplicates).toEqual([
      {
        name: 'a',
        copies: 2,
        versions: [
          { version: '1.0.0', nodeIds: ['node_modules/a'] },
          { version: '2.0.0', nodeIds: ['node_modules/b/node_modules/a'] },
        ],
      },
    ]);
  });
  it('points each dependent at the right copy', () => {
    const e = edgeSet(a);
    expect(e.has('node_modules/b -> node_modules/b/node_modules/a')).toBe(true);
    expect(e.has('node_modules/c -> node_modules/a')).toBe(true);
    expect(e.has('node_modules/b -> node_modules/a')).toBe(false);
  });
});

describe('nested node_modules resolution', () => {
  const a = fixture('nested-v3.json');
  const e = edgeSet(a);
  it('prefers the dependent\'s own nested copy', () => {
    expect(e.has('node_modules/a -> node_modules/a/node_modules/c')).toBe(true);
    expect(e.has('node_modules/a -> node_modules/c')).toBe(false);
  });
  it('falls back to the hoisted copy for other packages', () => {
    expect(e.has('node_modules/b -> node_modules/c')).toBe(true);
  });
  it('walks up one level to find a sibling\'s nested package', () => {
    // c@2 lives in a/node_modules and needs e, which is a/node_modules/e
    expect(e.has('node_modules/a/node_modules/c -> node_modules/a/node_modules/e')).toBe(true);
  });
  it('walks up two levels to the root', () => {
    expect(e.has('node_modules/a/node_modules/c -> node_modules/d')).toBe(true);
  });
  it('reports no unresolved dependencies', () => {
    expect(a.graph.warnings).toEqual([]);
  });
});

describe('dev vs prod vs optional', () => {
  const a = fixture('devprod-v3.json');
  const node = (id: string) => a.graph.nodeById.get(id)!;
  it('uses the lockfile flags', () => {
    expect(node('node_modules/t').isDev).toBe(true);
    expect(node('node_modules/u').isDev).toBe(true);
    expect(node('node_modules/q').isDev).toBe(false); // also needed by prod package p
    expect(node('node_modules/o').isOptional).toBe(true);
  });
  it('marks root edges by field', () => {
    const kind = (to: string) => a.graph.edges.find((e) => e.from === '' && e.to === to)!.kind;
    expect(kind('node_modules/p')).toBe('prod');
    expect(kind('node_modules/t')).toBe('dev');
    expect(kind('node_modules/o')).toBe('optional');
  });
  it('counts direct and dev packages', () => {
    expect(a.stats).toMatchObject({ totalPackages: 5, direct: 3, devOnly: 2 });
  });
});

describe('lockfileVersion 1', () => {
  const a = fixture('nested-v1.json');
  it('flattens the nested tree and resolves like Node', () => {
    const e = edgeSet(a);
    expect(e.has('node_modules/a -> node_modules/b')).toBe(true);
    expect(e.has('node_modules/d -> node_modules/d/node_modules/b')).toBe(true);
    expect(e.has('node_modules/d -> node_modules/b')).toBe(false);
  });
  it('infers direct dependencies and says so', () => {
    const direct = a.graph.nodes.filter((n) => n.isDirect).map((n) => n.id).sort();
    expect(direct).toEqual(['node_modules/a', 'node_modules/d']);
    expect(a.graph.warnings.join(' ')).toMatch(/inferred/);
  });
  it('detects duplicates across nested copies', () => {
    expect(a.duplicates.map((d) => d.name)).toEqual(['b']);
  });
});

describe('workspaces', () => {
  const a = fixture('workspace-v3.json');
  it('follows symlinks to the real package and treats members as direct', () => {
    expect(a.graph.nodes.map((n) => n.id)).toEqual(['', 'packages/lib', 'packages/lib/node_modules/x']);
    expect(edgeSet(a)).toEqual(
      new Set(['<root> -> packages/lib', 'packages/lib -> packages/lib/node_modules/x']),
    );
    expect(a.graph.nodeById.get('packages/lib')!.name).toBe('lib');
  });
});

describe('extraneous entries', () => {
  const a = fixture('extraneous-v3.json');
  it('ignores packages npm marks as extraneous (they are not installed)', () => {
    expect(a.graph.nodes.map((n) => n.id)).toEqual(['', 'node_modules/a', 'node_modules/b']);
    expect(a.graph.warnings.join(' ')).toMatch(/2 extraneous/);
  });
  it('does not resolve dependencies to an extraneous copy', () => {
    // a's peer dependency must land on the hoisted b@1, not the extraneous nested b@2
    expect(edgeSet(a).has('node_modules/a -> node_modules/b')).toBe(true);
    expect(a.graph.nodes.some((n) => n.version === '2.0.0')).toBe(false);
  });
});

describe('robustness', () => {
  it('allShortestPaths returns every equally short route', () => {
    const a = fixture('duplicates-v3.json');
    // a@1 is reachable directly from the root; that is the only shortest route
    expect(a.paths.allShortestPaths('node_modules/a')).toEqual([['', 'node_modules/a']]);
    expect(a.paths.shortestPath('nope')).toBeNull();
  });
  it('reports unresolved required dependencies without crashing', () => {
    const a = analyzeLockfile({
      lockfileVersion: 3,
      packages: { '': { dependencies: { missing: '^1' } } },
    });
    expect(a.graph.warnings[0]).toMatch(/missing@\^1/);
  });
  it('accepts a project with no dependencies', () => {
    expect(analyzeLockfile({ lockfileVersion: 1 }).stats.totalPackages).toBe(0);
    expect(analyzeLockfile({ lockfileVersion: 3, packages: { '': {} } }).stats.totalPackages).toBe(0);
  });
  it.each([
    ['', /empty/],
    ['not json {', /not valid JSON/],
    ['# yarn lockfile v1\nfoo@^1:\n  version "1"', /yarn/],
    ['[]', /JSON object/],
    ['{"name":"x"}', /lockfileVersion/],
    ['{"lockfileVersion":9}', /not supported/],
    ['{"lockfileVersion":3}', /packages/],
  ])('gives a friendly error for %j', (input, message) => {
    expect(() => parseLockfile(input)).toThrow(LockfileError);
    expect(() => parseLockfile(input)).toThrow(message);
  });
});

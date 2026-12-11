import { describe, expect, it } from 'vitest';
import { computeVisible } from '../src/ui/visible.ts';
import type { ViewOptions } from '../src/ui/visible.ts';
import { fixture } from './helpers.ts';

const base: ViewOptions = { hideDev: false, directOnly: false, duplicatesOnly: false, cyclesOnly: false, vulnerableOnly: false, depthLimit: 99 };
const none = new Set<string>();
const show = (f: string, o: Partial<ViewOptions>, revealed = none, pinned = none) =>
  [...computeVisible(fixture(f), { ...base, ...o }, revealed, pinned)].sort();

describe('computeVisible', () => {
  it('shows everything by default', () => {
    expect(show('chain-v3.json', {})).toHaveLength(4);
  });
  it('limits by depth, then lets expanded and pinned nodes through', () => {
    expect(show('chain-v3.json', { depthLimit: 1 })).toEqual(['', 'node_modules/a']);
    expect(show('chain-v3.json', { depthLimit: 1 }, new Set(['node_modules/@s/b']))).toContain('node_modules/@s/b');
    expect(show('chain-v3.json', { depthLimit: 1 }, none, new Set(['node_modules/c']))).toContain('node_modules/c');
  });
  it('hides dev-only packages', () => {
    const v = show('devprod-v3.json', { hideDev: true });
    expect(v).not.toContain('node_modules/t');
    expect(v).not.toContain('node_modules/u');
    expect(v).toContain('node_modules/q');
  });
  it('shows only direct dependencies', () => {
    expect(show('chain-v3.json', { directOnly: true })).toEqual(['', 'node_modules/a']);
    // expanding is ignored in direct-only mode
    expect(show('chain-v3.json', { directOnly: true }, new Set(['node_modules/c']))).toEqual(['', 'node_modules/a']);
  });
  it('duplicates only: the duplicates plus the chain that installs them', () => {
    expect(show('duplicates-v3.json', { duplicatesOnly: true })).toEqual([
      '', 'node_modules/a', 'node_modules/b', 'node_modules/b/node_modules/a',
    ]);
  });
  it('cycles only: the loop plus the chain leading to it', () => {
    expect(show('cycle-v3.json', { cyclesOnly: true })).toEqual([
      '', 'node_modules/a', 'node_modules/b', 'node_modules/c',
    ]);
  });
  it('vulnerable only: the flagged packages plus the chain that installs them', () => {
    const a = fixture('chain-v3.json');
    const v = [...computeVisible(a, { ...base, vulnerableOnly: true }, none, none, new Set(['node_modules/@s/b']))].sort();
    expect(v).toEqual(['', 'node_modules/@s/b', 'node_modules/a']);
  });
  it('ignores the depth limit while a focus filter is on', () => {
    expect(show('cycle-v3.json', { cyclesOnly: true, depthLimit: 1 })).toHaveLength(4);
  });
});

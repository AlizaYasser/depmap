import { readFileSync } from 'node:fs';
import { analyzeLockfile } from '../src/analyze.ts';

export function fixture(name: string) {
  return analyzeLockfile(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

/** Set of "from -> to" strings, handy for asserting exact edges. */
export function edgeSet(a: ReturnType<typeof fixture>): Set<string> {
  return new Set(a.graph.edges.map((e) => `${e.from || '<root>'} -> ${e.to}`));
}

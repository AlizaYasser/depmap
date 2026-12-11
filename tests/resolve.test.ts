import { describe, expect, it } from 'vitest';
import { nameFromPath, parentLocation, resolveFrom } from '../src/parser/resolve.ts';

describe('parentLocation', () => {
  it('walks up one node_modules level at a time', () => {
    expect(parentLocation('node_modules/a/node_modules/b')).toBe('node_modules/a');
    expect(parentLocation('node_modules/a')).toBe('');
    expect(parentLocation('')).toBeNull();
  });
  it('handles scoped packages', () => {
    expect(parentLocation('node_modules/@s/a/node_modules/@t/b')).toBe('node_modules/@s/a');
    expect(parentLocation('node_modules/@s/a')).toBe('');
  });
  it('sends workspace packages straight to the root', () => {
    expect(parentLocation('packages/lib')).toBe('');
    expect(parentLocation('packages/lib/node_modules/x')).toBe('packages/lib');
  });
});

describe('resolveFrom', () => {
  const installed = new Set([
    'node_modules/x',
    'node_modules/a/node_modules/x',
    'node_modules/a/node_modules/b/node_modules/y',
    'node_modules/a/node_modules/z',
  ]);
  const has = (p: string) => installed.has(p);

  it('prefers the nearest node_modules', () => {
    expect(resolveFrom('node_modules/a/node_modules/b', 'x', has)).toBe('node_modules/a/node_modules/x');
    expect(resolveFrom('node_modules/b', 'x', has)).toBe('node_modules/x');
  });
  it('looks in the package\'s own node_modules first', () => {
    expect(resolveFrom('node_modules/a/node_modules/b', 'y', has)).toBe(
      'node_modules/a/node_modules/b/node_modules/y',
    );
  });
  it('does not see siblings\' nested packages', () => {
    expect(resolveFrom('node_modules/b', 'z', has)).toBeNull();
    expect(resolveFrom('', 'z', has)).toBeNull();
  });
});

describe('nameFromPath', () => {
  it('extracts plain, scoped and nested names', () => {
    expect(nameFromPath('node_modules/a')).toBe('a');
    expect(nameFromPath('node_modules/@s/b')).toBe('@s/b');
    expect(nameFromPath('node_modules/a/node_modules/@s/b')).toBe('@s/b');
    expect(nameFromPath('packages/lib')).toBeNull();
  });
});

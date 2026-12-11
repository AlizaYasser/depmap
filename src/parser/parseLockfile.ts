import { LockfileError } from './types.ts';
import type { RawLockfile, RawPackage } from './types.ts';

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Keep only string values; lockfiles in the wild are sometimes malformed. */
function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObject(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === 'string') out[k] = val;
  }
  return out;
}

function toRawPackage(path: string, e: Json): RawPackage {
  const meta = isObject(e.peerDependenciesMeta) ? e.peerDependenciesMeta : {};
  const optionalPeers = Object.entries(meta)
    .filter(([, m]) => isObject(m) && m.optional === true)
    .map(([name]) => name);
  const pkg: RawPackage = {
    path,
    version: typeof e.version === 'string' ? e.version : '0.0.0',
    dev: e.dev === true,
    optional: e.optional === true,
    extraneous: e.extraneous === true,
    link: e.link === true,
    dependencies: stringMap(e.dependencies),
    devDependencies: stringMap(e.devDependencies),
    optionalDependencies: stringMap(e.optionalDependencies),
    peerDependencies: stringMap(e.peerDependencies),
    optionalPeers,
  };
  if (typeof e.name === 'string') pkg.name = e.name;
  if (typeof e.resolved === 'string') pkg.resolved = e.resolved;
  return pkg;
}

/** v2/v3: flat "packages" map, keys are install paths. */
function fromPackagesMap(data: Json, version: 2 | 3): RawLockfile {
  const map = data.packages;
  if (!isObject(map)) {
    throw new LockfileError(
      `This lockfile says lockfileVersion ${version} but has no "packages" section.`,
    );
  }
  const packages = new Map<string, RawPackage>();
  const warnings: string[] = [];
  let root: RawPackage | undefined;
  let extraneous = 0;
  for (const [path, entry] of Object.entries(map)) {
    if (!isObject(entry)) continue;
    const pkg = toRawPackage(path, entry);
    if (path === '') root = pkg;
    else if (pkg.extraneous) extraneous++; // npm does not install these, so nothing can depend on them
    else packages.set(path, pkg);
  }
  if (extraneous > 0) {
    warnings.push(`${extraneous} extraneous package(s) marked by npm as not installed were ignored.`);
  }
  const rootEntry = isObject(map['']) ? map[''] : {};
  const name =
    typeof rootEntry.name === 'string'
      ? rootEntry.name
      : typeof data.name === 'string'
        ? data.name
        : undefined;
  const lock: RawLockfile = {
    lockfileVersion: version,
    root: root ?? toRawPackage('', {}),
    packages,
    rootInferred: false,
    warnings,
  };
  if (name) lock.name = name;
  if (typeof rootEntry.version === 'string') lock.version = rootEntry.version;
  return lock;
}

/**
 * v1: nested "dependencies" tree. We flatten it into the same
 * path-keyed map v2/v3 uses: a dependency `b` nested under `a` becomes
 * "node_modules/a/node_modules/b".
 */
function fromNestedTree(data: Json): RawLockfile {
  const packages = new Map<string, RawPackage>();
  const walk = (deps: unknown, parentPath: string): void => {
    if (!isObject(deps)) return;
    for (const [name, entry] of Object.entries(deps)) {
      if (!isObject(entry)) continue;
      const path = `${parentPath ? parentPath + '/' : ''}node_modules/${name}`;
      // v1 calls the dependency list "requires"
      const pkg = toRawPackage(path, { ...entry, dependencies: entry.requires });
      packages.set(path, pkg);
      walk(entry.dependencies, path);
    }
  };
  walk(data.dependencies, '');

  const lock: RawLockfile = {
    lockfileVersion: 1,
    root: toRawPackage('', {}),
    packages,
    rootInferred: true,
    warnings: [
      'lockfileVersion 1 does not record the root project\'s own dependencies, so "direct" dependencies are inferred.',
    ],
  };
  if (typeof data.name === 'string') lock.name = data.name;
  if (typeof data.version === 'string') lock.version = data.version;
  return lock;
}

/**
 * Parse package-lock.json text (or an already-parsed object).
 * Throws LockfileError with a friendly message for anything unusable.
 */
export function parseLockfile(input: string | unknown): RawLockfile {
  let data: unknown = input;
  if (typeof input === 'string') {
    const text = input.replace(/^﻿/, '').trim();
    if (text === '') throw new LockfileError('The file is empty.');
    try {
      data = JSON.parse(text);
    } catch {
      const hint = /^(# yarn lockfile|__metadata:|lockfileVersion: ['"]?\d)/m.test(text)
        ? ' This looks like a yarn.lock or pnpm-lock.yaml, which is not supported yet; please use package-lock.json.'
        : '';
      throw new LockfileError(`This file is not valid JSON.${hint}`);
    }
  }
  if (!isObject(data)) {
    throw new LockfileError('Expected a JSON object at the top level of package-lock.json.');
  }
  const v = data.lockfileVersion;
  if (v === undefined) {
    throw new LockfileError(
      'No "lockfileVersion" field found, so this does not look like a package-lock.json (or it was written by npm 4 or older).',
    );
  }
  if (v === 1) return fromNestedTree(data);
  if (v === 2 || v === 3) return fromPackagesMap(data, v);
  throw new LockfileError(
    `lockfileVersion ${String(v)} is not supported. DepMap supports versions 1, 2 and 3.`,
  );
}

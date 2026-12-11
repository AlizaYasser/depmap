/**
 * Node-style dependency resolution on a lockfile's path map.
 *
 * When code in `node_modules/a/node_modules/b` does require("x"), Node looks for:
 *   1. node_modules/a/node_modules/b/node_modules/x
 *   2. node_modules/a/node_modules/x
 *   3. node_modules/x
 * i.e. the package's own node_modules first, then each parent directory's.
 * npm lays out the lockfile so that the same walk finds what npm installed.
 */

/** The directory that contains `path`'s own node_modules folder, one level up. */
export function parentLocation(path: string): string | null {
  if (path === '') return null;
  const idx = path.lastIndexOf('node_modules/');
  // Not inside node_modules (a workspace package): next stop is the root.
  if (idx <= 0) return '';
  // "node_modules/a/node_modules/b" -> "node_modules/a"
  return path.slice(0, idx).replace(/\/$/, '');
}

/**
 * Find where `depName` is installed for the package at `fromPath`.
 * Returns the install path, or null when nothing on the walk provides it.
 */
export function resolveFrom(
  fromPath: string,
  depName: string,
  has: (path: string) => boolean,
): string | null {
  let dir: string | null = fromPath;
  while (dir !== null) {
    const candidate = `${dir ? dir + '/' : ''}node_modules/${depName}`;
    if (has(candidate)) return candidate;
    dir = parentLocation(dir);
  }
  return null;
}

/** Package name implied by an install path, or null for workspace paths. */
export function nameFromPath(path: string): string | null {
  const idx = path.lastIndexOf('node_modules/');
  if (idx < 0) return null;
  return path.slice(idx + 'node_modules/'.length);
}

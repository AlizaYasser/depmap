/**
 * Version-independent view of a lockfile.
 *
 * v1 stores a nested tree, v2/v3 store a flat map keyed by install path.
 * Both are converted into this one shape so the graph builder (and the
 * Node-style resolution) only has to be written once.
 */

/** Why an edge exists. Mirrors the dependency field it came from. */
export type DepKind = 'prod' | 'dev' | 'optional' | 'peer' | 'workspace';

export interface RawPackage {
  /**
   * Install location, e.g. "node_modules/a/node_modules/b".
   * "" is the root project. Workspace packages live outside node_modules
   * (e.g. "packages/foo").
   */
  path: string;
  /** Real package name when it differs from the folder name (npm aliases). */
  name?: string;
  version: string;
  dev: boolean;
  optional: boolean;
  /** npm marks leftovers that are not installed as "extraneous"; we ignore them. */
  extraneous: boolean;
  /** v2/v3: entry is a symlink; `resolved` is the path of its target. */
  link: boolean;
  resolved?: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  /** Names of peer dependencies marked optional in peerDependenciesMeta. */
  optionalPeers: string[];
}

export interface RawLockfile {
  lockfileVersion: 1 | 2 | 3;
  name?: string;
  version?: string;
  /** The root project (path ""). For v1 its dependency lists are empty. */
  root: RawPackage;
  /** Every installed package keyed by path, root excluded. */
  packages: Map<string, RawPackage>;
  /**
   * True for v1: the lockfile does not record the root's own dependencies,
   * so the graph builder has to infer which packages are direct.
   */
  rootInferred: boolean;
  warnings: string[];
}

/** Thrown for input we cannot read. The message is safe to show to users. */
export class LockfileError extends Error {}

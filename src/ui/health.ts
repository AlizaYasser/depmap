import type { RegistryInfo } from '../api/npmRegistry.ts';
import type { Vuln } from '../api/osv.ts';

/** Online check results for the loaded lockfile, keyed by package id (install path). */
export interface HealthState {
  /** True once a vulnerability scan has completed successfully. */
  scanned: boolean;
  running: boolean;
  vulns: Map<string, Vuln[]>;
  registry: Map<string, RegistryInfo>;
  /** Registry lookups in flight. */
  pending: Set<string>;
}

export const newHealth = (): HealthState => ({
  scanned: false,
  running: false,
  vulns: new Map(),
  registry: new Map(),
  pending: new Set(),
});

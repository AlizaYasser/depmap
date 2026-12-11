import { ApiError, fetchJson } from './http.ts';
import type { HttpOptions } from './http.ts';

const SERVICE = 'the npm registry';
/** No registry update for this long -> flagged as possibly abandoned. */
export const ABANDONED_AFTER_YEARS = 2;

export interface RegistryInfo {
  name: string;
  version: string;
  /** Deprecation message from the maintainers, if the installed version is deprecated. */
  deprecated: string | null;
  latest: string | null;
  latestIsNewer: boolean;
  /** ISO date of the package's last change on the registry. */
  modified: string | null;
  yearsSinceModified: number | null;
  possiblyAbandoned: boolean;
  /** Not on the public registry (private, git or local package). */
  notFound: boolean;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True if numeric version a is greater than b (ignores pre-release tags). */
export function isNewer(a: string, b: string): boolean {
  const parse = (v: string) => v.split('-')[0]!.split('.').map((n) => parseInt(n, 10) || 0);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

export function createRegistryClient(opts: HttpOptions & { now?: () => number } = {}) {
  const cache = new Map<string, RegistryInfo>();
  const now = opts.now ?? Date.now;

  return {
    /**
     * Look up one package. Uses npm's "abbreviated" metadata (smaller than the
     * full document) and is only ever called on demand.
     */
    async check(name: string, version: string): Promise<RegistryInfo> {
      const k = `${name}@${version}`;
      const hit = cache.get(k);
      if (hit) return hit;

      // Scoped names need the slash encoded: @scope/name -> @scope%2Fname
      const url = `https://registry.npmjs.org/${name.replace('/', '%2F')}`;
      const doc = await fetchJson(SERVICE, url, { headers: { accept: 'application/vnd.npm.install-v1+json' } }, opts);

      const base = { name, version, deprecated: null, latest: null, latestIsNewer: false, modified: null, yearsSinceModified: null, possiblyAbandoned: false };
      if (doc === null) {
        const info: RegistryInfo = { ...base, notFound: true };
        cache.set(k, info);
        return info;
      }
      if (!isObj(doc)) throw new ApiError('bad-response', SERVICE, 'unexpected shape');

      const tags = isObj(doc['dist-tags']) ? doc['dist-tags'] : {};
      const latest = typeof tags.latest === 'string' ? tags.latest : null;
      const versions = isObj(doc.versions) ? doc.versions : {};
      const mine = versions[version];
      const deprecated = isObj(mine) && typeof mine.deprecated === 'string' && mine.deprecated ? mine.deprecated : null;
      const modified = typeof doc.modified === 'string' ? doc.modified : null;
      const t = modified ? Date.parse(modified) : NaN;
      const years = Number.isNaN(t) ? null : (now() - t) / (365.25 * 24 * 3600 * 1000);

      const info: RegistryInfo = {
        name,
        version,
        deprecated,
        latest,
        latestIsNewer: latest !== null && isNewer(latest, version),
        modified,
        yearsSinceModified: years,
        possiblyAbandoned: years !== null && years >= ABANDONED_AFTER_YEARS,
        notFound: false,
      };
      cache.set(k, info);
      return info;
    },
  };
}

export type RegistryClient = ReturnType<typeof createRegistryClient>;

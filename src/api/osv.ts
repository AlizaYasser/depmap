import { cvss3Score, severityFromScore, SEVERITY_ORDER } from './cvss.ts';
import type { Severity } from './cvss.ts';
import { ApiError, fetchJson, mapLimit } from './http.ts';
import type { HttpOptions } from './http.ts';

const SERVICE = 'OSV (api.osv.dev)';
const API = 'https://api.osv.dev/v1';
/** OSV accepts at most 1000 queries per batch request. */
export const BATCH_SIZE = 1000;
const DETAIL_CONCURRENCY = 6;
const MAX_PAGES = 3;

export interface Vuln {
  id: string;
  summary: string;
  severity: Severity;
  /** CVSS base score when OSV gave us a vector we could read. */
  score: number | null;
  aliases: string[];
  url: string;
}

export interface PackageRef {
  name: string;
  version: string;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const key = (p: PackageRef) => `${p.name}@${p.version}`;

export function advisoryUrl(id: string): string {
  const safe = encodeURIComponent(id);
  return id.startsWith('GHSA-') ? `https://github.com/advisories/${safe}` : `https://osv.dev/vulnerability/${safe}`;
}

/** Turn an OSV vulnerability record into our small Vuln shape. */
export function parseVuln(id: string, data: unknown): Vuln {
  const fallback: Vuln = { id, summary: '', severity: 'UNKNOWN', score: null, aliases: [], url: advisoryUrl(id) };
  if (!isObj(data)) return fallback;
  let score: number | null = null;
  if (Array.isArray(data.severity)) {
    for (const s of data.severity) {
      if (isObj(s) && typeof s.score === 'string') {
        score = cvss3Score(s.score);
        if (score !== null) break;
      }
    }
  }
  // GitHub advisories carry a ready-made label; prefer it, else derive from CVSS.
  const label = isObj(data.database_specific) ? String(data.database_specific.severity ?? '').toUpperCase() : '';
  let severity: Severity = SEVERITY_ORDER.includes(label as Severity) ? (label as Severity) : 'UNKNOWN';
  if (severity === 'UNKNOWN' && score !== null) severity = severityFromScore(score);
  return {
    id,
    summary: typeof data.summary === 'string' ? data.summary : '',
    severity,
    score,
    aliases: Array.isArray(data.aliases) ? data.aliases.filter((a): a is string => typeof a === 'string') : [],
    url: advisoryUrl(id),
  };
}

/**
 * Looks packages up in the free OSV database.
 *
 * Results are cached in memory by "name@version", so scanning the same
 * lockfile twice (or a lockfile with many copies of one version) costs
 * nothing extra. Only the unique name@version pairs are ever sent.
 */
export function createOsvClient(opts: HttpOptions = {}) {
  const found = new Map<string, string[]>(); // name@version -> vuln ids
  const details = new Map<string, Vuln>(); // vuln id -> record

  async function queryBatch(pkgs: PackageRef[]): Promise<void> {
    const queries = pkgs.map((p) => ({ package: { name: p.name, ecosystem: 'npm' }, version: p.version }));
    const body = await fetchJson(SERVICE, `${API}/querybatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ queries }),
    }, opts);
    const results = isObj(body) && Array.isArray(body.results) ? body.results : null;
    if (!results || results.length !== pkgs.length) {
      throw new ApiError('bad-response', SERVICE, 'unexpected batch shape');
    }
    for (let i = 0; i < pkgs.length; i++) {
      const pkg = pkgs[i]!;
      const r = results[i];
      const ids: string[] = [];
      let token: string | undefined;
      const take = (res: unknown) => {
        if (!isObj(res)) return;
        if (Array.isArray(res.vulns)) for (const v of res.vulns) if (isObj(v) && typeof v.id === 'string') ids.push(v.id);
        token = typeof res.next_page_token === 'string' ? res.next_page_token : undefined;
      };
      take(r);
      // A package with a very long advisory list is split over several pages.
      for (let page = 1; token && page < MAX_PAGES; page++) {
        const next = await fetchJson(SERVICE, `${API}/query`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ package: { name: pkg.name, ecosystem: 'npm' }, version: pkg.version, page_token: token }),
        }, opts);
        take(next);
      }
      found.set(key(pkg), [...new Set(ids)]);
    }
  }

  async function loadDetails(ids: string[]): Promise<void> {
    const missing = ids.filter((id) => !details.has(id));
    await mapLimit(missing, DETAIL_CONCURRENCY, async (id) => {
      try {
        const data = await fetchJson(SERVICE, `${API}/vulns/${encodeURIComponent(id)}`, {}, opts);
        details.set(id, parseVuln(id, data));
      } catch {
        // One failed detail lookup must not hide that the package IS vulnerable.
        details.set(id, parseVuln(id, null));
      }
    });
  }

  return {
    /**
     * Returns only the packages that have known vulnerabilities, keyed by
     * "name@version". Throws ApiError if OSV cannot be reached at all.
     */
    async check(packages: readonly PackageRef[], onProgress?: (done: number, total: number) => void): Promise<Map<string, Vuln[]>> {
      const unique = new Map(packages.map((p) => [key(p), p]));
      const todo = [...unique.values()].filter((p) => !found.has(key(p)));
      for (let i = 0; i < todo.length; i += BATCH_SIZE) {
        await queryBatch(todo.slice(i, i + BATCH_SIZE));
        onProgress?.(Math.min(i + BATCH_SIZE, todo.length), todo.length);
      }
      const vulnerable = [...unique.keys()].filter((k) => (found.get(k)?.length ?? 0) > 0);
      await loadDetails([...new Set(vulnerable.flatMap((k) => found.get(k)!))]);
      const out = new Map<string, Vuln[]>();
      for (const k of vulnerable) {
        const list = found.get(k)!.map((id) => details.get(id)!);
        list.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
        out.set(k, list);
      }
      return out;
    },
  };
}

export type OsvClient = ReturnType<typeof createOsvClient>;

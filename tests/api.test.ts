import { describe, expect, it, vi } from 'vitest';
import { cvss3Score, severityFromScore } from '../src/api/cvss.ts';
import { ApiError, describeApiError, fetchJson, mapLimit } from '../src/api/http.ts';
import { createRegistryClient, isNewer } from '../src/api/npmRegistry.ts';
import { BATCH_SIZE, createOsvClient, parseVuln } from '../src/api/osv.ts';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const noSleep = () => Promise.resolve();

describe('cvss3Score', () => {
  it('matches known scores', () => {
    expect(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
    expect(cvss3Score('CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:H/A:H')).toBe(7.4);
    expect(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N')).toBe(6.1);
    expect(cvss3Score('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N')).toBe(0);
  });
  it('rejects things that are not v3 vectors', () => {
    expect(cvss3Score('CVSS:2.0/AV:N')).toBeNull();
    expect(cvss3Score('CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBeNull();
    expect(cvss3Score('nonsense')).toBeNull();
  });
  it('maps scores to labels', () => {
    expect([9.8, 7.4, 5, 2, 0].map(severityFromScore)).toEqual(['CRITICAL', 'HIGH', 'MODERATE', 'LOW', 'UNKNOWN']);
  });
});

describe('fetchJson', () => {
  it('returns parsed JSON and null for 404', async () => {
    expect(await fetchJson('x', 'u', {}, { fetchFn: async () => json({ a: 1 }) })).toEqual({ a: 1 });
    expect(await fetchJson('x', 'u', {}, { fetchFn: async () => json({}, 404) })).toBeNull();
  });
  it('retries a rate limit once, then succeeds', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json({}, 429, { 'retry-after': '1' })).mockResolvedValueOnce(json({ ok: true }));
    expect(await fetchJson('x', 'u', {}, { fetchFn, sleep: noSleep })).toEqual({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it('reports rate limiting, outages and offline as typed errors', async () => {
    const kind = async (fetchFn: typeof fetch) => {
      try { await fetchJson('svc', 'u', {}, { fetchFn, sleep: noSleep }); } catch (e) { return (e as ApiError).kind; }
    };
    expect(await kind(async () => json({}, 429))).toBe('rate-limited');
    expect(await kind(async () => json({}, 503))).toBe('server');
    expect(await kind(async () => { throw new TypeError('Failed to fetch'); })).toBe('offline');
    expect(await kind(async () => new Response('<html>', { status: 200 }))).toBe('bad-response');
  });
  it('has a readable message for each kind', () => {
    expect(describeApiError(new ApiError('offline', 'OSV', ''))).toMatch(/internet/);
    expect(describeApiError(new Error('x'))).toMatch(/unexpectedly/);
  });
});

describe('mapLimit', () => {
  it('keeps order and respects the concurrency limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});

describe('OSV client', () => {
  /** Fake OSV: lodash@4.17.15 has two advisories, nothing else does. */
  function fakeOsv() {
    const calls: { url: string; body?: any }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.endsWith('/querybatch')) {
        return json({
          results: body.queries.map((q: any) =>
            q.package.name === 'lodash' && q.version === '4.17.15' ? { vulns: [{ id: 'GHSA-1' }, { id: 'GHSA-2' }] } : {},
          ),
        });
      }
      if (url.endsWith('/vulns/GHSA-1')) return json({ id: 'GHSA-1', summary: 'Prototype pollution', database_specific: { severity: 'HIGH' }, aliases: ['CVE-1'] });
      if (url.endsWith('/vulns/GHSA-2')) return json({ id: 'GHSA-2', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] });
      return json({}, 404);
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  }

  it('finds vulnerable packages and sorts worst first', async () => {
    const { fetchFn } = fakeOsv();
    const osv = createOsvClient({ fetchFn });
    const res = await osv.check([{ name: 'lodash', version: '4.17.15' }, { name: 'express', version: '4.21.2' }]);
    expect([...res.keys()]).toEqual(['lodash@4.17.15']);
    const v = res.get('lodash@4.17.15')!;
    expect(v.map((x) => [x.id, x.severity])).toEqual([['GHSA-2', 'CRITICAL'], ['GHSA-1', 'HIGH']]);
    expect(v[1]!.url).toBe('https://github.com/advisories/GHSA-1');
  });
  it('sends each unique name@version once, in one request, with the npm ecosystem', async () => {
    const { calls, fetchFn } = fakeOsv();
    await createOsvClient({ fetchFn }).check([
      { name: 'a', version: '1.0.0' }, { name: 'a', version: '1.0.0' }, { name: 'a', version: '2.0.0' },
    ]);
    const batches = calls.filter((c) => c.url.endsWith('/querybatch'));
    expect(batches).toHaveLength(1);
    expect(batches[0]!.body.queries).toEqual([
      { package: { name: 'a', ecosystem: 'npm' }, version: '1.0.0' },
      { package: { name: 'a', ecosystem: 'npm' }, version: '2.0.0' },
    ]);
  });
  it('splits big lists into batches of at most 1000', async () => {
    const { calls, fetchFn } = fakeOsv();
    const pkgs = Array.from({ length: BATCH_SIZE * 2 + 5 }, (_, i) => ({ name: `p${i}`, version: '1.0.0' }));
    await createOsvClient({ fetchFn }).check(pkgs);
    const sizes = calls.filter((c) => c.url.endsWith('/querybatch')).map((c) => c.body.queries.length);
    expect(sizes).toEqual([1000, 1000, 5]);
  });
  it('caches: a second scan makes no requests', async () => {
    const { calls, fetchFn } = fakeOsv();
    const osv = createOsvClient({ fetchFn });
    const pkgs = [{ name: 'lodash', version: '4.17.15' }];
    await osv.check(pkgs);
    const n = calls.length;
    const again = await osv.check(pkgs);
    expect(calls.length).toBe(n);
    expect(again.size).toBe(1);
  });
  it('still reports a package as vulnerable when its detail lookup fails', async () => {
    const fetchFn = (async (url: string) =>
      url.endsWith('/querybatch') ? json({ results: [{ vulns: [{ id: 'GHSA-9' }] }] }) : json({}, 500)) as unknown as typeof fetch;
    const res = await createOsvClient({ fetchFn, sleep: noSleep }).check([{ name: 'x', version: '1.0.0' }]);
    expect(res.get('x@1.0.0')![0]).toMatchObject({ id: 'GHSA-9', severity: 'UNKNOWN' });
  });
  it('throws a typed error when offline, and a retry after recovery works', async () => {
    let online = false;
    const { fetchFn: good } = fakeOsv();
    const fetchFn = (async (u: string, i?: RequestInit) => {
      if (!online) throw new TypeError('Failed to fetch');
      return (good as any)(u, i);
    }) as unknown as typeof fetch;
    const osv = createOsvClient({ fetchFn, sleep: noSleep });
    await expect(osv.check([{ name: 'lodash', version: '4.17.15' }])).rejects.toMatchObject({ kind: 'offline' });
    online = true;
    expect((await osv.check([{ name: 'lodash', version: '4.17.15' }])).size).toBe(1);
  });
  it('rejects answers with the wrong shape', async () => {
    const fetchFn = (async () => json({ results: [] })) as unknown as typeof fetch;
    await expect(createOsvClient({ fetchFn }).check([{ name: 'x', version: '1' }])).rejects.toMatchObject({ kind: 'bad-response' });
  });
  it('parseVuln tolerates junk', () => {
    expect(parseVuln('GHSA-x', 'nope')).toMatchObject({ id: 'GHSA-x', severity: 'UNKNOWN', score: null });
  });
});

describe('npm registry client', () => {
  const NOW = Date.parse('2026-12-01T00:00:00Z');
  const doc = (modified: string, versions: Record<string, unknown>, latest = '2.0.0') => ({
    modified, 'dist-tags': { latest }, versions,
  });
  const client = (body: unknown, status = 200) => {
    const urls: string[] = [];
    const fetchFn = (async (u: string) => { urls.push(u); return json(body, status); }) as unknown as typeof fetch;
    return { urls, c: createRegistryClient({ fetchFn, now: () => NOW }) };
  };

  it('reads deprecation and newer-version info', async () => {
    const { c } = client(doc('2026-06-01T00:00:00Z', { '1.0.0': { deprecated: 'use foo instead' }, '2.0.0': {} }));
    expect(await c.check('bar', '1.0.0')).toMatchObject({ deprecated: 'use foo instead', latest: '2.0.0', latestIsNewer: true, possiblyAbandoned: false });
  });
  it('flags packages untouched for 2+ years', async () => {
    const { c } = client(doc('2023-01-01T00:00:00Z', { '2.0.0': {} }));
    const r = await c.check('old', '2.0.0');
    expect(r.possiblyAbandoned).toBe(true);
    expect(r.yearsSinceModified).toBeGreaterThan(3.8);
    expect(r.latestIsNewer).toBe(false);
  });
  it('encodes scoped names and caches results', async () => {
    const { c, urls } = client(doc('2026-06-01T00:00:00Z', { '1.0.0': {} }, '1.0.0'));
    await c.check('@scope/pkg', '1.0.0');
    await c.check('@scope/pkg', '1.0.0');
    expect(urls).toEqual(['https://registry.npmjs.org/@scope%2Fpkg']);
  });
  it('handles packages that are not on the registry', async () => {
    const { c } = client({}, 404);
    expect((await c.check('private-thing', '1.0.0')).notFound).toBe(true);
  });
  it('compares versions numerically', () => {
    expect(isNewer('10.0.0', '9.9.9')).toBe(true);
    expect(isNewer('1.2.3', '1.2.3')).toBe(false);
    expect(isNewer('1.2.3', '1.10.0')).toBe(false);
  });
});

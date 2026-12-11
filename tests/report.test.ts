import { describe, expect, it } from 'vitest';
import { buildReport, buildSummaryText } from '../src/export/report.ts';
import { newHealth } from '../src/ui/health.ts';
import { fixture } from './helpers.ts';

describe('report export', () => {
  const a = fixture('duplicates-v3.json');

  it('includes stats, duplicates and a why-installed chain per package', () => {
    const r = buildReport(a, newHealth(), 'package-lock.json', new Date('2026-01-01T00:00:00Z'));
    expect(r.generatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(r.stats.totalPackages).toBe(4);
    expect(r.duplicates[0]).toMatchObject({ name: 'a' });
    const nested = r.packages.find((p) => p.installedAt === 'node_modules/b/node_modules/a')!;
    expect(nested.whyInstalled).toEqual(['dups', 'b@1.0.0', 'a@2.0.0']);
    expect(r.vulnerabilities).toBeNull(); // not scanned
  });
  it('is valid JSON', () => {
    expect(() => JSON.parse(JSON.stringify(buildReport(a, newHealth(), 'x')))).not.toThrow();
  });
  it('writes a readable summary, with vulnerabilities only after a scan', () => {
    expect(buildSummaryText(a, newHealth(), 'x')).toMatch(/4 packages: 3 direct, 1 transitive/);
    expect(buildSummaryText(a, newHealth(), 'x')).not.toMatch(/Vulnerabilities/);
    const h = newHealth();
    h.scanned = true;
    h.vulns.set('node_modules/a', [{ id: 'GHSA-1', summary: '', severity: 'HIGH', score: 7.5, aliases: [], url: '' }]);
    expect(buildSummaryText(a, h, 'x')).toMatch(/1 affected packages \(worst severity: 1 high\)/);
  });
});

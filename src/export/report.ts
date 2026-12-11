import { SEVERITY_ORDER } from '../api/cvss.ts';
import type { Analysis } from '../analyze.ts';
import type { HealthState } from '../ui/health.ts';

/** Link included in shared summaries. */
export const PROJECT_URL = 'https://alizayasser.github.io/depmap/';

const label = (a: Analysis, id: string) => {
  const n = a.graph.nodeById.get(id)!;
  return n.isRoot ? n.name : `${n.name}@${n.version}`;
};

/**
 * Everything DepMap knows, as plain JSON (for the "Export JSON" button).
 * "whyInstalled" is the shortest chain from the project to each package.
 */
export function buildReport(a: Analysis, health: HealthState, fileName: string, now: Date = new Date()) {
  return {
    tool: 'DepMap',
    generatedAt: now.toISOString(),
    file: fileName,
    project: a.graph.nodeById.get(a.graph.rootId)?.name ?? null,
    lockfileVersion: a.graph.lockfileVersion,
    stats: a.stats,
    duplicates: a.duplicates.map((d) => ({
      name: d.name,
      versions: d.versions.map((v) => ({ version: v.version, installedAt: v.nodeIds })),
    })),
    cycles: a.cycles.map((c) => ({ members: c.members.map((id) => label(a, id)), example: c.path.map((id) => label(a, id)) })),
    vulnerabilities: health.scanned
      ? [...health.vulns].map(([id, list]) => ({
          package: label(a, id),
          installedAt: id,
          advisories: list.map((v) => ({ id: v.id, severity: v.severity, score: v.score, summary: v.summary, url: v.url })),
        }))
      : null,
    packages: a.graph.nodes
      .filter((n) => !n.isRoot)
      .map((n) => ({
        name: n.name,
        version: n.version,
        installedAt: n.id,
        direct: n.isDirect,
        dev: n.isDev,
        optional: n.isOptional,
        depth: n.depth,
        whyInstalled: (a.paths.shortestPath(n.id) ?? []).map((id) => label(a, id)),
      })),
    warnings: a.graph.warnings,
  };
}

/** A short plain-text summary that is easy to paste into a chat or issue. */
export function buildSummaryText(a: Analysis, health: HealthState, fileName: string): string {
  const s = a.stats;
  const n = (x: number) => x.toLocaleString('en-US');
  const project = a.graph.nodeById.get(a.graph.rootId)?.name || fileName;
  const lines = [
    `DepMap summary for ${project}`,
    `- ${n(s.totalPackages)} packages: ${n(s.direct)} direct, ${n(s.transitive)} transitive (deepest chain: ${s.maxDepth})`,
    `- ${n(s.duplicateNames)} packages installed at more than one version; ${n(s.cycles)} circular dependency group(s)`,
  ];
  const top = [...a.duplicates].sort((x, y) => y.copies - x.copies).slice(0, 3);
  if (top.length) lines.push(`- Most duplicated: ${top.map((d) => `${d.name} (${d.versions.length} versions)`).join(', ')}`);
  if (health.scanned) {
    if (health.vulns.size === 0) lines.push('- Vulnerabilities (OSV): none found');
    else {
      const counts = new Map<string, number>();
      for (const list of health.vulns.values()) counts.set(list[0]!.severity, (counts.get(list[0]!.severity) ?? 0) + 1);
      const parts = SEVERITY_ORDER.filter((sev) => counts.has(sev)).map((sev) => `${counts.get(sev)} ${sev.toLowerCase()}`);
      lines.push(`- Vulnerabilities (OSV): ${health.vulns.size} affected packages (worst severity: ${parts.join(', ')})`);
    }
  }
  lines.push(`Made with DepMap: ${PROJECT_URL}`);
  return lines.join('\n');
}

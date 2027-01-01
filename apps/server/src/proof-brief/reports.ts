import type { BriefReportView } from '@corral/client';
import { type ChecksCompareBlock, VerificationReport } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { resolvedChecks, SHOWN_VERIFICATION } from '../background-checks/queue-read.ts';
import { reportMetrics } from './metrics.ts';

export function briefReportDetails(
  db: Db,
  sessionId: string,
  checks: ChecksCompareBlock,
): BriefReportView[] {
  const ids = new Set<string>();
  for (const { base, head } of checks.rows) {
    for (const { provenance } of [base, head]) {
      if (
        (provenance.kind === 'observed' || provenance.kind === 'stale') &&
        provenance.sourceKind === 'verification_report'
      )
        ids.add(provenance.sourceId);
    }
  }
  if (!ids.size) return [];
  const rows = db
    .prepare<
      [string, string],
      Omit<BriefReportView, 'report'> & { sourceHead: string | null }
    >(`WITH visible AS (
        SELECT id FROM verifications WHERE session_id=? AND ${SHOWN_VERIFICATION}
        ORDER BY started_at DESC, rowid DESC LIMIT 50
      )
      SELECT id verificationId, duration_ms durationMs, output_tail output,
        json_extract(report_json,'$.sourceHead') sourceHead
      FROM verifications WHERE id IN visible AND id IN (SELECT value FROM json_each(?))
      ORDER BY started_at DESC, rowid DESC`)
    .all(sessionId, JSON.stringify([...ids]));
  return rows.map(({ sourceHead, ...entry }) => ({
    ...entry,
    report: sourceHead ? { sourceHead } : null,
  }));
}

export function proofReports(
  db: Db,
  sessionId: string,
  baseTree: string,
  headTree: string,
  scope: 'brief' | 'comparison',
  runId?: string,
) {
  const params = {
    sessionId,
    baseTree,
    headTree,
    full: Number(scope === 'brief'),
    runId: runId ?? null,
  };
  const rows = db
    .prepare<
      typeof params,
      { name: string; commandKey: string; report: string }
    >(`WITH ${resolvedChecks}
      SELECT json_extract(command_json,'$.name') name,
        json_extract(command_json,'$.argv','$.timeoutMs') commandKey,
        CASE WHEN @full AND instr(report_json,'corralMetrics') > 0
          THEN report_json ELSE json_set(report_json,'$.output.text','') END report
      FROM verifications
      WHERE session_id=@sessionId AND (@full OR tree IN (@baseTree, @headTree))
        AND (@runId IS NULL OR json_extract(report_json,'$.owner.runId')=@runId OR
          (json_extract(report_json,'$.owner.kind')='manual' AND tree IN (@baseTree, @headTree)) OR
          (json_extract(report_json,'$.owner.kind')='background' AND tree=@headTree AND EXISTS (
            SELECT 1 FROM resolved_checks q JOIN run_check_revisions USING (run_id, config_revision)
            JOIN runs owner ON owner.id=json_extract(report_json,'$.owner.runId')
            WHERE q.run_id=@runId AND q.session_id=@sessionId AND q.tree=@headTree
              AND owner.session_id=q.session_id AND owner.rowid<(SELECT rowid FROM runs WHERE id=@runId)
              AND q.state='done' AND q.verification_id=verifications.id
              AND q.command_id=verifications.command_id
              AND q.config_revision=json_extract(report_json,'$.configRevision')
              AND q.fingerprint=json_extract(report_json,'$.fingerprint')
          )))
        AND json_extract(report_json,'$.owner.kind') IS NOT 'direct_snapshot'
        AND (json_extract(report_json,'$.owner.base') IS NOT 1 OR (tree=@baseTree AND tree<>@headTree))
        AND json_extract(report_json,'$.state') IN ('completed','error')
        AND json_extract(report_json,'$.endedAt') IS NOT NULL
        AND (json_extract(report_json,'$.state')<>'error' OR json_extract(report_json,'$.owner.kind')<>'background'
          OR id IN (SELECT verification_id FROM background_checks))
      ORDER BY started_at DESC, rowid DESC`)
    .iterate(params);
  const reports = [];
  for (const row of rows) {
    const report = VerificationReport.parse(JSON.parse(row.report));
    const measurements = reportMetrics(report);
    report.output.text = '';
    const baseOnly = report.owner.kind === 'background' && report.owner.base === true;
    reports.push({ name: row.name, commandKey: row.commandKey, report, measurements, baseOnly });
  }
  return reports;
}

import { VerificationReport } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { reportMetrics } from './metrics.ts';

export function proofReports(
  db: Db,
  sessionId: string,
  baseTree: string,
  headTree: string,
  scope: 'brief' | 'comparison',
) {
  const params = { sessionId, baseTree, headTree, full: Number(scope === 'brief') };
  const rows = db
    .prepare<
      typeof params,
      { name: string; commandKey: string; report: string }
    >(`SELECT json_extract(command_json,'$.name') name,
        json_extract(command_json,'$.argv','$.timeoutMs') commandKey,
        CASE WHEN @full AND instr(report_json,'corralMetrics') > 0
          THEN report_json ELSE json_set(report_json,'$.output.text','') END report
      FROM verifications
      WHERE session_id=@sessionId AND (@full OR tree IN (@baseTree, @headTree))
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

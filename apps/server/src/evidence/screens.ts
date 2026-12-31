import type {
  BriefPlan,
  CaptureLaunch,
  ProofBriefAutoCapture,
  ScreenProposal,
} from '@corral/contracts';
import { validatedScreenReport } from '@corral/core';
import { type Db, SqliteEvidenceStore } from '@corral/storage-sqlite';
import { parseJson } from '../proof-brief/fences.ts';

export function readScreenReport(
  db: Db,
  runId: string,
  changed?: ReadonlySet<string>,
): {
  status: NonNullable<ProofBriefAutoCapture['screenReport']>;
  screens: ScreenProposal[];
  noVisibleChange?: string;
  launch?: CaptureLaunch;
  brief?: BriefPlan;
} {
  const run = db
    .prepare<[string], { offered: number | null; toolCallId: string | null }>(
      `SELECT json_extract(r.projection_json,'$.screenReportOffered') AS offered,
         (SELECT c.key FROM json_each(r.projection_json,'$.toolCalls') c
           WHERE json_extract(c.value,'$.name')='show_screens'
             AND json_extract(c.value,'$.phase')='finished'
             AND json_extract(c.value,'$.reason') IS NULL
           ORDER BY json_extract(c.value,'$.completedSeq') DESC LIMIT 1) AS toolCallId
       FROM runs r WHERE r.id=?`,
    )
    .get(runId);
  if (!run?.toolCallId) return { status: run?.offered ? 'missing' : 'not_offered', screens: [] };
  const stored = new SqliteEvidenceStore(db).toolArgs(runId, run.toolCallId);
  const report = stored && !stored.truncated && validatedScreenReport(parseJson(stored.json));
  if (!report) return { status: 'unavailable', screens: [] };
  const brief = report.brief && { brief: report.brief };
  if (!report.screens)
    return report.noVisibleChange === undefined
      ? { status: 'missing', screens: [], ...brief }
      : {
          status: 'no_visible_change',
          screens: [],
          noVisibleChange: report.noVisibleChange,
          ...brief,
        };
  return {
    status: 'present',
    ...brief,
    ...(report.launch ? { launch: report.launch } : {}),
    screens: report.screens.map((screen) => ({
      ...screen,
      files: screen.files.filter((path) => !changed || changed.has(path)),
    })),
  };
}

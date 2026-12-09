import type { IntegrationReviewDecision, RunIntegrationRevert } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

const withdrawn = `SELECT i.decision_id FROM run_integrations r JOIN integrations i ON i.id=r.id
  WHERE json_extract(r.revert_json,'$.state') IN ('reverted','partial','uncertain')
    AND EXISTS (SELECT 1 FROM json_each(r.revert_json,'$.files') f
      WHERE json_extract(f.value,'$.outcome')='reverted')`;

export const effectiveReviewDecisions = `(
  SELECT d.rowid AS rowid, d.* FROM review_decisions d WHERE d.id NOT IN (${withdrawn})
)`;

export function withdrawApplyDecision(
  db: Db,
  sessionId: string,
  integrationId: string,
  decisionId: string,
): NonNullable<RunIntegrationRevert['approval']> {
  const priorDecision = db
    .prepare<[string, string, string], IntegrationReviewDecision>(`
    SELECT id AS decisionId,decision FROM review_decisions
    WHERE session_id=? AND rowid<(SELECT rowid FROM review_decisions WHERE id=?)
      AND id NOT IN (${withdrawn} AND
        (SELECT MAX(seq) FROM run_integration_baselines WHERE integration_id=r.id)
        < (SELECT MIN(seq) FROM run_integration_baselines WHERE integration_id=?))
    ORDER BY created_at DESC,rowid DESC LIMIT 1`)
    .get(sessionId, decisionId, integrationId);
  const effectiveDecision = db
    .prepare<[string, string], IntegrationReviewDecision>(`
    SELECT id AS decisionId,decision FROM ${effectiveReviewDecisions}
    WHERE session_id=? AND id<>? ORDER BY created_at DESC,rowid DESC LIMIT 1`)
    .get(sessionId, decisionId);
  return {
    withdrawnDecisionId: decisionId,
    priorDecision: priorDecision ?? null,
    effectiveDecision: effectiveDecision ?? null,
  };
}

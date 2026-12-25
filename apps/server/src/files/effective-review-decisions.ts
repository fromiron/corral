import type { IntegrationReviewDecision, RunIntegrationRevert } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

const withdrawn = `SELECT i.decision_id FROM run_integrations r JOIN integrations i ON i.id=r.id
  WHERE json_extract(r.revert_json,'$.state') IN ('reverted','partial','uncertain')
    AND EXISTS (SELECT 1 FROM json_each(r.revert_json,'$.files') f
      WHERE json_extract(f.value,'$.outcome')='reverted')`;

export const effectiveReviewDecisions = `(
  SELECT d.rowid AS rowid, d.* FROM review_decisions d WHERE d.id NOT IN (${withdrawn})
)`;

export const recordedCopyApplication = `(
  SELECT w.session_id, w.copy_generation, w.removed_at,
    CASE WHEN i.id IS NULL THEN CASE WHEN l.session_id IS NULL THEN w.base_tree ELSE l.common_tree END
      WHEN i.state='applied' AND i.decision_id NOT IN (${withdrawn}) THEN i.to_tree
    END AS original_tree, i.to_tree AS attempted_tree, i.decision_id
  FROM session_worktrees w
  LEFT JOIN result_copy_lineage l ON l.session_id=w.session_id AND l.generation=w.copy_generation
  LEFT JOIN integrations i ON i.rowid=(
    SELECT a.rowid FROM integrations a
    LEFT JOIN run_integration_decisions g ON g.decision_id=a.decision_id
    WHERE a.session_id=w.session_id AND
      (g.generation=w.copy_generation OR (g.generation IS NULL AND a.created_at>=w.created_at))
    ORDER BY a.rowid DESC LIMIT 1
  )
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

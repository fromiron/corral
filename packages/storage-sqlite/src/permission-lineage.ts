import type { Db } from './database.ts';

export function hasReviewOrigin(db: Db, sessionId: string): boolean {
  return Boolean(
    db
      .prepare(`WITH RECURSIVE lineage(id,parent,review) AS (
      SELECT id,parent_session_id,review_pr_origin_json IS NOT NULL OR permission_review_copy
      FROM work_sessions WHERE id=?
      UNION
      SELECT s.id,s.parent_session_id,s.review_pr_origin_json IS NOT NULL OR s.permission_review_copy
      FROM work_sessions s JOIN lineage l ON s.id=l.parent
    ) SELECT 1 FROM lineage WHERE review LIMIT 1`)
      .get(sessionId),
  );
}

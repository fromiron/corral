import type { Db } from './database.ts';

export function recordSessionTriageActivity(
  db: Db,
  sessionId: string,
  reason: 'failure' | 'pr_attention',
  at: string,
) {
  db.prepare(`
    INSERT INTO session_triage_activity (session_id, sequence, recorded_at, reason)
    VALUES (?, 1, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET sequence=sequence+1,
      recorded_at=excluded.recorded_at, reason=excluded.reason
  `).run(sessionId, at, reason);
}

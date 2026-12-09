import type { Clock } from '@corral/contracts';
import { type GoalRecord, type GoalStore, planSessionEntry } from '@corral/core';
import type { SqliteCorralRepository } from './corral-repository.ts';
import type { Db } from './database.ts';

export class SqliteGoalStore implements GoalStore {
  private readonly db: Db;
  private readonly sessions: SqliteCorralRepository;
  private readonly clock: Clock;
  constructor(db: Db, sessions: SqliteCorralRepository, clock: Clock) {
    this.db = db;
    this.sessions = sessions;
    this.clock = clock;
  }
  get(sessionId: string, goalId?: string): GoalRecord | null {
    const row =
      goalId === undefined
        ? this.db
            .prepare(
              'SELECT record FROM conversation_goals WHERE session_id=? ORDER BY rowid DESC LIMIT 1',
            )
            .pluck()
            .get(sessionId)
        : this.db
            .prepare('SELECT record FROM conversation_goals WHERE session_id=? AND goal_id=?')
            .pluck()
            .get(sessionId, goalId);
    return typeof row === 'string' ? JSON.parse(row) : null;
  }
  active(): GoalRecord[] {
    return this.db
      .prepare<[], string>(
        "SELECT record FROM conversation_goals WHERE json_extract(record,'$.head.phase')<>'stopped'",
      )
      .pluck()
      .all()
      .map((s) => JSON.parse(s));
  }
  put(goal: GoalRecord) {
    this.db
      .prepare(
        'INSERT INTO conversation_goals (session_id,goal_id,record) VALUES (?,?,?) ON CONFLICT(session_id,goal_id) DO UPDATE SET record=excluded.record',
      )
      .run(goal.sessionId, goal.head.goalId, JSON.stringify(goal));
  }
  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }
  enqueue(goal: GoalRecord, commandId: string, text: string) {
    const current = this.sessions.session(goal.sessionId);
    const result = planSessionEntry(
      current,
      goal.sessionId,
      { text, commandId, intent: 'queue', state: 'queued', start: goal.start },
      { entryId: commandId, now: this.clock.nowIso() },
    );
    if (!result.ok) throw new Error(result.message);
    const entry = result.session.entries.find((e) => e.commandId === commandId);
    if (!entry) throw new Error('Goal continuation entry unavailable');
    entry.goalContinuation = goal.head.goalId;
    this.sessions.saveSession(result);
  }
  dismiss(sessionId: string, commandId: string) {
    const session = this.sessions.session(sessionId);
    const entry = session?.entries.find((e) => e.commandId === commandId && e.state === 'queued');
    if (!session || !entry) return;
    entry.state = 'dismissed';
    session.revision++;
    session.updatedAt = this.clock.nowIso();
    this.sessions.saveSession({ ok: true, session });
  }
}

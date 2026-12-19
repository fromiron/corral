import type { GoalRecord, GoalStore } from '@corral/core';
import type { Db } from './database.ts';

export class SqliteGoalStore implements GoalStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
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
}

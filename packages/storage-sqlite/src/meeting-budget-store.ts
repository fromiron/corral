import type { MeetingBudgetState, MeetingBudgetStop, MeetingBudgetStore } from '@corral/core';
import type { Db } from './database.ts';

export class SqliteMeetingBudgetStore implements MeetingBudgetStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  reserve(
    sessionId: string,
    messageId: string,
    update: (state: MeetingBudgetState | null) => MeetingBudgetState,
  ) {
    return this.db
      .transaction(() => {
        const saved = this.db
          .prepare('SELECT state FROM meeting_budgets WHERE session_id=? AND message_id=?')
          .pluck()
          .get(sessionId, messageId) as string | undefined;
        const next = update(saved ? JSON.parse(saved) : null);
        this.db
          .prepare(`INSERT INTO meeting_budgets(session_id, message_id, state) VALUES(?, ?, ?)
        ON CONFLICT(session_id, message_id) DO UPDATE SET state=excluded.state`)
          .run(sessionId, messageId, JSON.stringify(next));
        return next;
      })
      .immediate();
  }

  release(sessionId: string, messageId: string) {
    if (!this.db.open) return;
    this.db
      .prepare(`UPDATE meeting_budgets SET state=json_set(state,'$.active',json_extract(state,'$.active') - 1)
      WHERE session_id=? AND message_id=? AND json_extract(state,'$.active') > 0`)
      .run(sessionId, messageId);
  }

  stops(sessionId: string) {
    const rows = this.db
      .prepare(`SELECT message_id, json_extract(state,'$.stop') AS stop
      FROM meeting_budgets WHERE session_id=? AND json_extract(state,'$.stop') IS NOT NULL`)
      .all(sessionId) as { message_id: string; stop: string }[];
    return new Map<string, MeetingBudgetStop>(
      rows.map((row) => [row.message_id, JSON.parse(row.stop)]),
    );
  }
}

import { createHash } from 'node:crypto';
import { Schedule, ScheduledOccurrence, type ScheduleTarget } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import type { PreparedScheduleCopy } from '../files/service.ts';

type JsonRow = { value: string };
const occurrence = (row: JsonRow) => ScheduledOccurrence.parse(JSON.parse(row.value));

export class ScheduleStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  atomic<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  list(): Schedule[] {
    return this.db
      .prepare<[], JsonRow>(
        "SELECT definition_json AS value FROM run_schedules WHERE json_extract(definition_json,'$.deletedAt') IS NULL ORDER BY rowid",
      )
      .all()
      .map((row) => Schedule.parse(JSON.parse(row.value)));
  }

  get(id: string): Schedule | null {
    const row = this.db
      .prepare<[string], JsonRow>('SELECT definition_json AS value FROM run_schedules WHERE id=?')
      .get(id);
    return row ? Schedule.parse(JSON.parse(row.value)) : null;
  }

  creation(commandId: string) {
    return this.db
      .prepare<[string], { hash: string; scheduleId: string }>(
        `SELECT payload_hash AS hash, json_extract(receipt_json,'$.scheduleId') AS scheduleId
         FROM commands WHERE scope='@schedule-create' AND command_id=?`,
      )
      .get(commandId);
  }

  recordCreation(commandId: string, hash: string, scheduleId: string) {
    this.db
      .prepare(
        `INSERT INTO commands(scope,command_id,payload_hash,receipt_json)
         VALUES('@schedule-create',?,?,?)`,
      )
      .run(commandId, hash, JSON.stringify({ scheduleId }));
  }

  insert(schedule: Schedule) {
    this.db
      .prepare('INSERT INTO run_schedules(id,revision,definition_json) VALUES(?,?,?)')
      .run(schedule.id, schedule.revision, JSON.stringify(schedule));
  }

  replace(schedule: Schedule, revision: number) {
    return (
      this.db
        .prepare('UPDATE run_schedules SET definition_json=?,revision=? WHERE id=? AND revision=?')
        .run(JSON.stringify(schedule), schedule.revision, schedule.id, revision).changes === 1
    );
  }

  getOccurrence(id: string) {
    const row = this.db
      .prepare<[string], JsonRow>(
        'SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE id=?',
      )
      .get(id);
    return row ? occurrence(row) : null;
  }

  manual(commandId: string) {
    const row = this.db
      .prepare<[string], JsonRow>(
        'SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE manual_id=?',
      )
      .get(commandId);
    return row ? occurrence(row) : null;
  }

  page(id: string, limit: number, before?: string) {
    const rows = this.db
      .prepare<[string, string | null, string | null, string, number], JsonRow>(
        `SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE schedule_id=?
        AND (? IS NULL OR rowid < (SELECT rowid FROM scheduled_run_occurrences WHERE id=? AND schedule_id=?))
        ORDER BY rowid DESC LIMIT ?`,
      )
      .all(id, before ?? null, before ?? null, id, limit + 1);
    const occurrences = rows.slice(0, limit).map(occurrence);
    return { occurrences, nextCursor: rows.length > limit ? occurrences.at(-1)!.id : null };
  }

  pending() {
    return this.db
      .prepare<[], JsonRow>(
        "SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE json_extract(occurrence_json,'$.outcome') IS NULL ORDER BY rowid",
      )
      .all()
      .map(occurrence);
  }

  snapshot(id: string) {
    const row = this.db
      .prepare<[string], JsonRow>(
        'SELECT definition_json AS value FROM scheduled_run_occurrences WHERE id=?',
      )
      .get(id);
    if (!row) throw new Error('Missing schedule occurrence');
    return Schedule.parse(JSON.parse(row.value));
  }

  admit(id: string, target: ScheduleTarget) {
    const row = this.db
      .prepare(
        "UPDATE scheduled_run_occurrences SET admitted_target=? WHERE id=? AND admitted_target IS NULL AND json_extract(occurrence_json,'$.outcome') IS NULL",
      )
      .run(target, id);
    if (!row.changes) throw new Error('Occurrence is no longer awaiting admission.');
  }
  admission(commandId: string) {
    return this.db
      .prepare<[string], { target: ScheduleTarget; sessionId: string }>(
        `SELECT admitted_target AS target,COALESCE(json_extract(definition_json,'$.destination.sessionId'),'session_'||id) AS sessionId
       FROM scheduled_run_occurrences WHERE command_id=? AND admitted_target IS NOT NULL`,
      )
      .get(commandId);
  }

  rememberCopy(id: string, copy: PreparedScheduleCopy) {
    const result = this.db
      .prepare(
        "UPDATE scheduled_run_occurrences SET preparation_json=? WHERE id=? AND json_extract(occurrence_json,'$.outcome') IS NULL",
      )
      .run(JSON.stringify(copy), id);
    if (!result.changes) throw new Error('The schedule occurrence is closed.');
  }
  preparedCopy(id: string): PreparedScheduleCopy | null {
    const row = this.db
      .prepare<[string], { value: string | null }>(
        'SELECT preparation_json AS value FROM scheduled_run_occurrences WHERE id=?',
      )
      .get(id);
    return row?.value ? (JSON.parse(row.value) as PreparedScheduleCopy) : null;
  }
  clearCopy(id: string) {
    this.db
      .prepare('UPDATE scheduled_run_occurrences SET preparation_json=NULL WHERE id=?')
      .run(id);
  }
  unpublishedCopies() {
    return this.db
      .prepare<[], JsonRow>(
        "SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE preparation_json IS NOT NULL AND json_extract(occurrence_json,'$.outcome') <> 'started'",
      )
      .all()
      .map(occurrence);
  }

  lastStarted(id: string) {
    const row = this.db
      .prepare<[string], JsonRow>(
        "SELECT occurrence_json AS value FROM scheduled_run_occurrences WHERE schedule_id=? AND json_extract(occurrence_json,'$.outcome')='started' ORDER BY rowid DESC LIMIT 1",
      )
      .get(id);
    return row ? occurrence(row) : null;
  }

  setBasis(id: string, basis: string) {
    this.db
      .prepare(
        "UPDATE scheduled_run_occurrences SET occurrence_json=json_set(occurrence_json,'$.basis',?) WHERE id=?",
      )
      .run(basis, id);
  }

  pendingConflict(o: ScheduledOccurrence, sessionId: string | null) {
    return this.db
      .prepare<[string, string, string | null, string | null], { scheduleId: string }>(
        `SELECT schedule_id AS scheduleId FROM scheduled_run_occurrences WHERE rowid < (SELECT rowid FROM scheduled_run_occurrences WHERE id=?)
       AND json_extract(occurrence_json,'$.outcome') IS NULL AND (schedule_id=? OR
         (? IS NOT NULL AND json_extract(definition_json,'$.destination.sessionId')=?)) ORDER BY rowid LIMIT 1`,
      )
      .get(o.id, o.scheduleId, sessionId, sessionId);
  }

  finish(o: ScheduledOccurrence) {
    return (
      this.db
        .prepare(
          "UPDATE scheduled_run_occurrences SET occurrence_json=? WHERE id=? AND json_extract(occurrence_json,'$.outcome') IS NULL",
        )
        .run(JSON.stringify(o), o.id).changes === 1
    );
  }

  claim(
    s: Schedule,
    dueAt: string,
    now: string,
    options: { manualId?: string; nextAt?: string | null; missedThrough?: string } = {},
  ) {
    return this.atomic(() => {
      const current = this.get(s.id);
      if (
        !current ||
        current.deletedAt ||
        current.revision !== s.revision ||
        (!options.manualId && (!current.enabled || current.nextAt !== dueAt))
      )
        return null;
      const key = options.manualId ? 'manual:' + options.manualId : `due:${s.revision}:${dueAt}`;
      const digest = createHash('sha256')
        .update(JSON.stringify([s.id, key]))
        .digest('hex');
      const o: ScheduledOccurrence = {
        id: 'occ_' + digest,
        scheduleId: s.id,
        revision: s.revision,
        commandId: 'schedule_run_' + digest,
        manual: !!options.manualId,
        dueAt,
        firedAt: now,
        missedThrough: options.missedThrough ?? null,
        outcome: options.missedThrough ? 'skipped' : null,
        reason: options.missedThrough ? 'missed_window' : null,
        errorCode: null,
        runId: null,
        sessionId: null,
        permissionMode: null,
        permissionModeSource: null,
        target: null,
        basis: null,
      };
      const inserted = this.db
        .prepare(`INSERT INTO scheduled_run_occurrences(id,schedule_id,occurrence_key,command_id,manual_id,definition_json,occurrence_json)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .run(
          o.id,
          s.id,
          key,
          o.commandId,
          options.manualId ?? null,
          JSON.stringify(s),
          JSON.stringify(o),
        );
      if (!inserted.changes) return null;
      if (options.nextAt !== undefined)
        this.replace({ ...current, nextAt: options.nextAt }, s.revision);
      return o;
    });
  }
}

import {
  ConversationGrant,
  type RunEvent,
  type RunStatus,
  TERMINAL_WORK_PHASES,
  ToolGrantTarget,
  type WorkRequest,
} from '@corral/contracts';
import {
  type GrantRetirement,
  type RunListScope,
  type RunProjection,
  type RunStore,
  type RunSummary,
  type StoredCommand,
  type StoredConversationGrant,
  type StoredConversationSummary,
  type StoredConversationTurn,
  type StoredRun,
  TIER_B_BODY_PREFIXES,
  workIndicator,
} from '@corral/core';
import type { Db } from './database.ts';

const StoredTarget = ToolGrantTarget.extend({
  summary: ConversationGrant.shape.summary.optional(),
});

/** RunStore over SQLite. Every method runs inside the caller's transaction. */
export class SqliteRunStore implements RunStore {
  private readonly db: Db;
  private readonly sql;

  constructor(db: Db) {
    this.db = db;
    const summaries = `SELECT id, status, runs.request_id, round, started_at, project_id, runs.session_id, indicator_json,
           COALESCE(json_extract(snapshot_json, '$.aside'), 0) AS is_aside
         FROM runs LEFT JOIN work_requests w ON w.request_id=runs.request_id AND w.current_run_id=runs.id`;
    const newest = 'ORDER BY started_at DESC, runs.rowid DESC';
    this.sql = {
      getSummary: db.prepare(
        'SELECT summary_json FROM conversation_summaries WHERE run_id=? AND scope_hash=?',
      ),
      publicProof: db.prepare(
        'SELECT proof_json AS proof FROM run_public_proofs WHERE run_id=? ORDER BY id DESC LIMIT 1',
      ),
      getConversation: db.prepare('SELECT turn_json FROM conversation_turns WHERE run_id=?'),
      insertConversation: db.prepare('INSERT OR IGNORE INTO conversation_turns VALUES (?,?)'),
      getWorkRequest: db.prepare<[string], { record_json: string }>(
        'SELECT record_json FROM work_requests WHERE request_id=?',
      ),
      putWorkRequest: db.prepare(
        `INSERT INTO work_requests (request_id, session_id, record_json, pending, current_run_id, indicator_json) VALUES (?,?,?,?,?,?)
         ON CONFLICT(request_id) DO UPDATE SET session_id=excluded.session_id, record_json=excluded.record_json,
         pending=excluded.pending, current_run_id=excluded.current_run_id, indicator_json=excluded.indicator_json`,
      ),
      pendingWork: db.prepare<[], { record_json: string }>(
        'SELECT record_json FROM work_requests WHERE pending=1 ORDER BY rowid DESC',
      ),
      pendingInSession: db.prepare<[string], { record_json: string }>(
        'SELECT record_json FROM work_requests WHERE session_id=? AND pending=1 ORDER BY rowid DESC',
      ),
      listWorkRequests: db.prepare<[], { record_json: string }>(
        'SELECT record_json FROM work_requests ORDER BY rowid DESC',
      ),
      insertRun: db.prepare(
        `INSERT INTO runs (id, request_id, round, spec_hash, snapshot_json, status, last_seq,
           projection_json, started_at, project_id, session_id)
         VALUES (@id, @requestId, @round, @specHash, @snapshot, @status, @lastSeq, @projection,
           @startedAt, COALESCE((SELECT project_id FROM work_sessions WHERE id = @sessionId), 'default'),
           @sessionId)`,
      ),
      saveProjection: db.prepare(
        'UPDATE runs SET projection_json = ?, status = ?, last_seq = ? WHERE id = ?',
      ),
      upsertEffect: db.prepare(
        `INSERT INTO effect_intents (effect_id, run_id, kind, scope, epoch, status, outcome)
         VALUES (@effectId, @runId, @kind, @scope, @epoch, @status, @outcome)
         ON CONFLICT (effect_id) DO UPDATE SET status = excluded.status,
           outcome = excluded.outcome
         WHERE effect_intents.run_id = excluded.run_id`,
      ),
      lastSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS last FROM run_events WHERE run_id = ?'),
      insertEvent: db.prepare(
        'INSERT INTO run_events (run_id, seq, event_id, type, event_json) VALUES (?, ?, ?, ?, ?)',
      ),
      insertCommand: db.prepare(
        `INSERT INTO commands (scope, command_id, run_id, payload_hash, receipt_json, directive_id, original_request_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ),
      insertArtifact: db.prepare(
        'INSERT INTO artifact_texts (run_id, artifact_version_id, text_body) VALUES (?, ?, ?)',
      ),
      getRun: db.prepare(
        'SELECT snapshot_json, projection_json, session_id FROM runs WHERE id = ?',
      ),
      listRuns: db.prepare(`${summaries} ${newest}`),
      sessionRuns: db.prepare(`${summaries} WHERE runs.session_id=? ${newest}`),
      runSummary: db.prepare(`${summaries} WHERE runs.id=?`),
      hasRunResumedFrom: db.prepare(
        "SELECT 1 FROM runs WHERE json_extract(snapshot_json, '$.resumedFrom.runId')=? LIMIT 1",
      ),
      readEvents: db.prepare(
        'SELECT event_json FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?',
      ),
      readEventsByType: db.prepare<[string, number, string], { event_json: string }>(
        `SELECT event_json FROM run_events
         WHERE run_id=? AND seq>? AND type IN (SELECT value FROM json_each(?)) ORDER BY seq`,
      ),
      getCommand: db.prepare(
        `SELECT scope, command_id, run_id, payload_hash, receipt_json, directive_id, original_request_hash
         FROM commands WHERE scope = ? AND command_id = ?`,
      ),
      getArtifact: db.prepare(
        'SELECT text_body FROM artifact_texts WHERE run_id = ? AND artifact_version_id = ?',
      ),
      retainedBodies: db.prepare<[string], { retained_json: string }>(
        'SELECT retained_json FROM artifact_body_retention WHERE run_id=?',
      ),
      saveRetention: db.prepare(
        'INSERT INTO artifact_body_retention VALUES (?,?) ON CONFLICT(run_id) DO UPDATE SET retained_json=excluded.retained_json',
      ),
      releaseText: db.prepare(
        'DELETE FROM artifact_texts WHERE run_id=? AND artifact_version_id NOT IN (SELECT value FROM json_each(?))',
      ),
      releaseMedia: db.prepare(
        'DELETE FROM generated_media WHERE run_id=? AND version_id NOT IN (SELECT value FROM json_each(?))',
      ),
      clearSearchCursor: db.prepare('DELETE FROM session_search_state_v1 WHERE id=?'),
      // substr avoids trigram LIKE optimization on the FTS table's UNINDEXED id column.
      clearEventCopies: db.prepare(
        "DELETE FROM session_search_v1 WHERE run_id=? AND substr(id,1,6)='event:'",
      ),
      // The FTS run_id column is unindexed, so clear recovered runs in one scan.
      clearEventCopiesBatch: db.prepare(
        `DELETE FROM session_search_v1 WHERE run_id IN (SELECT value FROM json_each(?))
         AND substr(id,1,6)='event:'`,
      ),
    };
  }

  listConversationGrants(sessionId: string, fingerprint?: string): StoredConversationGrant[] {
    const rows = this.db
      .prepare<string[], Omit<StoredConversationGrant, 'target'> & { targetJson: string }>(`
      SELECT session_id AS sessionId, origin_run_id AS originRunId, approval_id AS approvalId,
        origin_event_id AS originEventId, purpose, policy_identity AS policyIdentity,
        target_identity AS targetIdentity, fingerprint, target_json AS targetJson, granted_at AS grantedAt
      FROM conversation_grants WHERE session_id=? AND state='active' ${fingerprint ? 'AND fingerprint=?' : ''}`)
      .all(...(fingerprint ? [sessionId, fingerprint] : [sessionId]));
    return rows.map(({ targetJson, ...row }) => {
      const { summary, ...target } = StoredTarget.parse(JSON.parse(targetJson));
      return { ...row, target, ...(summary ? { summary } : {}) };
    });
  }

  putConversationGrant(grant: StoredConversationGrant) {
    this.db
      .prepare(`INSERT INTO conversation_grants(session_id,origin_run_id,approval_id,origin_event_id,
      purpose,policy_identity,target_identity,fingerprint,target_json,granted_at,state)
      VALUES(?,?,?,?,?,?,?,?,?,?,'active')`)
      .run(
        grant.sessionId,
        grant.originRunId,
        grant.approvalId,
        grant.originEventId,
        grant.purpose,
        grant.policyIdentity,
        grant.targetIdentity,
        grant.fingerprint,
        JSON.stringify({ ...grant.target, summary: grant.summary }),
        grant.grantedAt,
      );
  }

  retireConversationGrant(
    sessionId: string,
    originRunId: string,
    approvalId: string,
    reason: GrantRetirement,
  ) {
    return (
      this.db
        .prepare(`UPDATE conversation_grants SET state=CASE WHEN state='active' THEN ? ELSE state END
      WHERE session_id=? AND origin_run_id=? AND approval_id=?`)
        .run(reason, sessionId, originRunId, approvalId).changes === 1
    );
  }

  transaction<T>(write: () => T): T {
    return this.db.transaction(write)();
  }

  getWorkRequest(requestId: string): WorkRequest | null {
    const row = this.sql.getWorkRequest.get(requestId);
    return row ? JSON.parse(row.record_json) : null;
  }

  putWorkRequest(request: WorkRequest) {
    this.sql.putWorkRequest.run(
      request.requestId,
      request.sessionId ?? null,
      JSON.stringify(request),
      Number(!TERMINAL_WORK_PHASES.has(request.phase)),
      request.currentRunId,
      JSON.stringify(workIndicator(request)) ?? null,
    );
  }

  pendingWorkRequests(sessionId?: string): WorkRequest[] {
    const rows = sessionId ? this.sql.pendingInSession.all(sessionId) : this.sql.pendingWork.all();
    return rows.map((row) => JSON.parse(row.record_json));
  }

  listWorkRequests(): WorkRequest[] {
    return this.sql.listWorkRequests.all().map((row) => JSON.parse(row.record_json));
  }

  insertRun(run: StoredRun) {
    this.sql.insertRun.run({
      id: run.runId,
      requestId: run.snapshot.requestId,
      round: run.snapshot.round,
      specHash: run.snapshot.specHash,
      snapshot: JSON.stringify(run.snapshot),
      status: run.projection.status,
      lastSeq: run.projection.lastSeq,
      projection: JSON.stringify(run.projection),
      startedAt: run.snapshot.startedAt,
      sessionId: run.sessionId ?? null,
    });
  }

  saveProjection(runId: string, projection: RunProjection) {
    const result = this.sql.saveProjection.run(
      JSON.stringify(projection),
      projection.status,
      projection.lastSeq,
      runId,
    );
    if (result.changes !== 1) throw new Error(`run ${runId} does not exist`);
    for (const effect of Object.values(projection.effects)) {
      this.sql.upsertEffect.run({ ...effect, runId });
    }
  }

  appendEvents(runId: string, events: readonly RunEvent[]) {
    let last = (this.sql.lastSeq.get(runId) as { last: number }).last;
    for (const event of events) {
      if (event.runId !== runId || event.runSeq !== last + 1) {
        throw new Error(`runSeq ${event.runSeq} is not next for ${runId}`);
      }
      this.sql.insertEvent.run(
        runId,
        event.runSeq,
        event.eventId,
        event.type,
        JSON.stringify(event),
      );
      last = event.runSeq;
    }
  }

  putCommand(command: StoredCommand) {
    this.sql.insertCommand.run(
      command.scope,
      command.commandId,
      command.runId,
      command.payloadHash,
      JSON.stringify(command.receipt),
      command.directiveId,
      command.originalRequestHash ?? null,
    );
  }

  confirmCancelCommand(command: StoredCommand) {
    const updated = this.db
      .prepare(
        "UPDATE commands SET receipt_json=? WHERE scope=? AND command_id=? AND payload_hash=? AND json_extract(receipt_json,'$.status')='accepted' AND json_extract(receipt_json,'$.commandType')='cancel' AND json_extract(receipt_json,'$.target')=?",
      )
      .run(
        JSON.stringify(command.receipt),
        command.scope,
        command.commandId,
        command.payloadHash,
        command.receipt.target,
      );
    if (updated.changes !== 1) throw new Error('Cancel receipt changed');
  }

  getPublicProof(runId: string) {
    return (this.sql.publicProof.get(runId) as { proof: string | null } | undefined)?.proof ?? null;
  }
  putArtifactText(runId: string, artifactVersionId: string, text: string) {
    this.sql.insertArtifact.run(runId, artifactVersionId, text);
  }

  private applyRetention(runId: string, retainedIds: readonly string[]) {
    const previous = this.retainedArtifactBodies(runId);
    const before = previous ? new Set(previous) : null;
    const json = JSON.stringify(before ? retainedIds.filter((id) => before.has(id)) : retainedIds);
    this.sql.saveRetention.run(runId, json);
    this.sql.releaseText.run(runId, json);
    this.sql.releaseMedia.run(runId, json);
    this.sql.clearSearchCursor.run(`run:${runId}`);
  }

  retainArtifactBodies(runId: string, retainedIds: readonly string[]) {
    this.applyRetention(runId, retainedIds);
    this.sql.clearEventCopies.run(runId);
  }

  retainArtifactBodiesBatch(byRun: ReadonlyMap<string, readonly string[]>) {
    for (const [runId, retainedIds] of byRun) this.applyRetention(runId, retainedIds);
    if (byRun.size) this.sql.clearEventCopiesBatch.run(JSON.stringify([...byRun.keys()]));
  }

  retainedArtifactBodies(runId: string): readonly string[] | null {
    const row = this.sql.retainedBodies.get(runId);
    return row ? (JSON.parse(row.retained_json) as string[]) : null;
  }

  listTierBBodies(runId: string): { id: string; bytes: number }[] {
    const ranges = TIER_B_BODY_PREFIXES.map(
      () => '(artifact_version_id >= ? AND artifact_version_id < ?)',
    );
    return this.db
      .prepare(
        `SELECT artifact_version_id AS id, octet_length(text_body) AS bytes FROM artifact_texts WHERE run_id=? AND (${ranges.join(' OR ')})`,
      )
      .all(
        runId,
        ...TIER_B_BODY_PREFIXES.flatMap((prefix) => [
          prefix,
          prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1),
        ]),
      ) as { id: string; bytes: number }[];
  }

  getConversationSummary(runId: string, scopeHash: string): StoredConversationSummary | null {
    const row = this.sql.getSummary.get(runId, scopeHash) as { summary_json: string } | undefined;
    return row ? JSON.parse(row.summary_json) : null;
  }

  putConversationSummary(runId: string, scopeHash: string, value: StoredConversationSummary) {
    this.db
      .prepare(
        'INSERT INTO conversation_summaries (run_id, scope_hash, summary_json) VALUES (?,?,?) ON CONFLICT DO NOTHING',
      )
      .run(runId, scopeHash, JSON.stringify(value));
  }

  getConversationFiles(runId: string): StoredConversationSummary['ledger']['files'] {
    const row = this.db
      .prepare('SELECT files_json FROM conversation_files WHERE run_id=?')
      .get(runId) as { files_json: string } | undefined;
    return row ? JSON.parse(row.files_json) : [];
  }

  putConversationFiles(runId: string, files: StoredConversationSummary['ledger']['files']) {
    this.db
      .prepare('INSERT INTO conversation_files VALUES (?,?) ON CONFLICT DO NOTHING')
      .run(runId, JSON.stringify(files));
  }

  putConversationTurn(runId: string, turn: StoredConversationTurn) {
    this.sql.insertConversation.run(runId, JSON.stringify(turn));
  }

  getConversationTurn(runId: string): StoredConversationTurn | null {
    const row = this.sql.getConversation.get(runId) as { turn_json: string } | undefined;
    return row ? (JSON.parse(row.turn_json) as StoredConversationTurn) : null;
  }

  getRun(runId: string): StoredRun | null {
    const row = this.sql.getRun.get(runId) as
      | { snapshot_json: string; projection_json: string; session_id: string | null }
      | undefined;
    if (!row) return null;
    const snapshot = JSON.parse(row.snapshot_json) as StoredRun['snapshot'];
    const projection = JSON.parse(row.projection_json) as RunProjection;
    return {
      runId,
      snapshot,
      projection,
      sessionId: row.session_id,
    };
  }

  listRuns(scope?: RunListScope): RunSummary[] {
    const rows = (
      !scope
        ? this.sql.listRuns.all()
        : 'runId' in scope
          ? this.sql.runSummary.all(scope.runId)
          : this.sql.sessionRuns.all(scope.sessionId)
    ) as {
      id: string;
      status: RunStatus;
      request_id: string;
      round: number;
      indicator_json: string | null;
      started_at: string;
      project_id: string | null;
      session_id: string | null;
      is_aside: number;
    }[];
    return rows.map((row) => ({
      runId: row.id,
      status: row.status,
      requestId: row.request_id,
      round: row.round,
      ...(row.indicator_json ? { work: JSON.parse(row.indicator_json) } : {}),
      startedAt: row.started_at,
      projectId: row.project_id ?? 'default',
      sessionId: row.session_id,
      ...(row.is_aside ? { aside: true as const } : {}),
    }));
  }

  hasRunResumedFrom(runId: string): boolean {
    return !!this.sql.hasRunResumedFrom.get(runId);
  }

  readEvents(runId: string, afterSeq: number, limit = -1): RunEvent[] {
    const rows = this.sql.readEvents.all(runId, afterSeq, limit) as { event_json: string }[];
    return rows.map((row) => JSON.parse(row.event_json) as RunEvent);
  }

  readEventsByType(runId: string, types: readonly RunEvent['type'][], afterSeq = 0): RunEvent[] {
    return this.sql.readEventsByType
      .all(runId, afterSeq, JSON.stringify(types))
      .map((row) => JSON.parse(row.event_json) as RunEvent);
  }

  getCommand(scope: string, commandId: string): StoredCommand | null {
    const row = this.sql.getCommand.get(scope, commandId) as
      | {
          scope: string;
          command_id: string;
          run_id: string | null;
          payload_hash: string;
          receipt_json: string;
          directive_id: string | null;
          original_request_hash: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      scope: row.scope,
      commandId: row.command_id,
      runId: row.run_id,
      payloadHash: row.payload_hash,
      receipt: JSON.parse(row.receipt_json),
      directiveId: row.directive_id,
      ...(row.original_request_hash ? { originalRequestHash: row.original_request_hash } : {}),
    };
  }

  getArtifactText(runId: string, artifactVersionId: string): string | null {
    const row = this.sql.getArtifact.get(runId, artifactVersionId) as
      | { text_body: string }
      | undefined;
    return row?.text_body ?? null;
  }
  getArtifactBinary(runId: string, artifactVersionId: string): Uint8Array | null {
    const row = this.db
      .prepare('SELECT body FROM generated_media WHERE run_id=? AND version_id=?')
      .get(runId, artifactVersionId) as { body: Buffer } | undefined;
    return row?.body ?? null;
  }
}

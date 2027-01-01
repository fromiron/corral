import {
  type EvidenceRead,
  type RunEvidence,
  type RunObservationLevels,
  TIER_B_BODY_PREFIXES,
} from '@corral/contracts';
import type { Db } from './database.ts';

export type EvidenceRow =
  | { kind: 'runtime_context'; runId: string; texts: readonly [string, string][] }
  | { kind: 'tool_args'; runId: string; toolCallId: string; argsJson: string; truncated: boolean }
  | {
      kind: 'file_read';
      runId: string;
      toolCallId: string | null;
      path: string;
      contentHash: string;
    };

export interface RunEvidenceFacts {
  status: string;
  sessionId: string | null;
  mock: boolean;
  external: boolean;
  commands: number;
  checkpointSkipped: boolean;
  interrupted: boolean;
}

export interface FinishedEvidence {
  runId: string;
  sessionId: string | null;
  levels: RunObservationLevels;
  tierBBytes: number;
  at: string;
  refusedBytes: number | null;
}

export interface EvidenceReleaseTarget {
  runId: string;
  sessionId: string;
  bytes: number;
}

const TIER_B = (column: string) =>
  `(${TIER_B_BODY_PREFIXES.map((prefix) => `substr(${column},1,${prefix.length})='${prefix}'`).join(' OR ')})`;

export class SqliteEvidenceStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  write(rows: readonly EvidenceRow[]) {
    const args = this.db.prepare(
      'INSERT OR IGNORE INTO run_tool_args (run_id,tool_call_id,args_json,truncated) VALUES (?,?,?,?)',
    );
    const read = this.db.prepare(
      "INSERT OR IGNORE INTO run_file_reads (run_id,tool_call_id,path,content_hash,level) VALUES (?,?,?,?,'observed')",
    );
    const text = this.db.prepare(
      'INSERT OR IGNORE INTO artifact_texts (run_id,artifact_version_id,text_body) VALUES (?,?,?)',
    );
    this.db.transaction(() => {
      for (const row of rows)
        if (row.kind === 'runtime_context') {
          for (const [id, body] of row.texts) text.run(row.runId, id, body);
        } else if (row.kind === 'tool_args')
          args.run(row.runId, row.toolCallId, row.argsJson, Number(row.truncated));
        else read.run(row.runId, row.toolCallId, row.path, row.contentHash);
    })();
  }

  reportedTools(runId: string): NonNullable<RunEvidence['reported']> {
    const counts = this.db
      .prepare<
        [string, string],
        Omit<NonNullable<RunEvidence['reported']>, 'authority'>
      >(`WITH calls AS (
        SELECT json_extract(event_json, '$.payload.name') AS name FROM run_events
        WHERE run_id=? AND type='tool.requested' AND json_extract(event_json, '$.payload.toolCallId') IN (
          SELECT json_extract(event_json, '$.payload.toolCallId') FROM run_events
          WHERE run_id=? AND type='tool.started' AND json_extract(event_json, '$.payload.management')='driver_reported'
        )
      )
      SELECT nullif(count(*) FILTER (WHERE name='external_read'),0) AS reads,
        nullif(count(*) FILTER (WHERE name IN ('external_edit','external_delete','external_move')),0) AS writes,
        nullif(count(*) FILTER (WHERE name='external_execute'),0) AS commands
      FROM calls`)
      .get(runId, runId);
    return {
      authority: 'driver_reported',
      ...(counts ?? { reads: null, writes: null, commands: null }),
    };
  }

  facts(runId: string): RunEvidenceFacts | null {
    const row = this.db
      .prepare<
        [string],
        {
          status: string;
          sessionId: string | null;
          mode: string | null;
          external: number;
          commands: number;
          skipped: number;
          interrupted: number;
        }
      >(`SELECT status, session_id AS sessionId, json_extract(snapshot_json,'$.mode') AS mode,
        json_extract(snapshot_json,'$.main.externalAgentId') IS NOT NULL AS external,
        (SELECT count(*) FROM command_operations c
          WHERE c.session_id=runs.session_id AND c.run_id=runs.id) AS commands,
        EXISTS (SELECT 1 FROM run_events e
          WHERE e.run_id=runs.id AND e.type='runtime.checkpoint_skipped') AS skipped,
        EXISTS (SELECT 1 FROM run_events e
          WHERE e.run_id=runs.id AND e.type='run.interrupted') AS interrupted
        FROM runs WHERE id=?`)
      .get(runId);
    return row
      ? {
          status: row.status,
          sessionId: row.sessionId,
          mock: row.mode === 'mock',
          external: row.external === 1,
          commands: row.commands,
          checkpointSkipped: row.skipped === 1,
          interrupted: row.interrupted === 1,
        }
      : null;
  }

  tierBDecision(runId: string): boolean | undefined {
    const kept = this.db
      .prepare(`SELECT 0 FROM evidence_releases WHERE run_id=?
      UNION ALL SELECT 1 FROM run_observations WHERE run_id=? AND tier_b_bytes>0 LIMIT 1`)
      .pluck()
      .get(runId, runId);
    return kept === undefined ? undefined : kept === 1;
  }

  finish(run: FinishedEvidence) {
    this.db.transaction(() => {
      const recorded = this.db
        .prepare(
          `INSERT INTO run_observations (run_id,session_id,levels_json,tier_b_bytes,recorded_at) VALUES (?,?,?,?,?)
           ON CONFLICT(run_id) DO UPDATE SET tier_b_bytes=excluded.tier_b_bytes
           WHERE run_observations.tier_b_bytes=0 AND (excluded.tier_b_bytes>0 OR ? IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM evidence_releases WHERE run_id=excluded.run_id)`,
        )
        .run(
          run.runId,
          run.sessionId,
          JSON.stringify(run.levels),
          run.tierBBytes,
          run.at,
          run.refusedBytes,
        ).changes;
      if (!recorded || !run.sessionId) return;
      this.db
        .prepare(`INSERT INTO session_evidence_bytes (session_id,tier_b_bytes,last_activity_at)
          SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM work_sessions WHERE id=?)
          ON CONFLICT(session_id) DO UPDATE SET
            tier_b_bytes=tier_b_bytes+excluded.tier_b_bytes,
            last_activity_at=max(last_activity_at,excluded.last_activity_at)`)
        .run(run.sessionId, run.tierBBytes, run.at, run.sessionId);
      if (run.refusedBytes === null) return;
      this.db
        .prepare(`INSERT OR IGNORE INTO evidence_releases
          (id,session_id,run_id,artifact_ids_json,released_bytes,released_at,reason)
          SELECT ?,?,?,coalesce((SELECT json_group_array(id) FROM (
            SELECT key AS id FROM runs, json_each(runs.projection_json,'$.artifacts') WHERE runs.id=?
            UNION SELECT json_extract(value,'$.contextRef') FROM runs,
              json_each(runs.projection_json,'$.runtimeCheckpoints') WHERE runs.id=?
            UNION SELECT 'runtime_' || key FROM runs,
              json_each(runs.projection_json,'$.modelCalls') WHERE runs.id=?
              AND json_extract(value,'$.observedContext.bytes') IS NOT NULL
            UNION SELECT json_extract(value,'$.manifestRef') FROM runs,
              json_each(runs.projection_json,'$.runtimeCheckpoints') WHERE runs.id=?
          ) WHERE id IS NOT NULL AND ${TIER_B('id')}
            AND NOT EXISTS (SELECT 1 FROM artifact_texts t WHERE t.run_id=? AND t.artifact_version_id=id)),'[]'),
          ?,?,'evidence_budget' WHERE EXISTS (SELECT 1 FROM work_sessions WHERE id=?)`)
        .run(
          `release_${run.runId}`,
          run.sessionId,
          run.runId,
          run.runId,
          run.runId,
          run.runId,
          run.runId,
          run.runId,
          run.refusedBytes,
          run.at,
          run.sessionId,
        );
    })();
  }

  observation(runId: string): RunObservationLevels | null {
    const row = this.db
      .prepare<[string], { levels: string }>(
        'SELECT levels_json AS levels FROM run_observations WHERE run_id=?',
      )
      .get(runId);
    return row ? (JSON.parse(row.levels) as RunObservationLevels) : null;
  }

  toolArgs(runId: string, toolCallId: string) {
    return this.db
      .prepare<[string, string], { json: string; truncated: number }>(
        'SELECT args_json AS json, truncated FROM run_tool_args WHERE run_id=? AND tool_call_id=?',
      )
      .get(runId, toolCallId);
  }

  fileToolPaths(runId: string) {
    return this.db
      .prepare<[string, string], { toolCallId: string; path: string }>(`
      SELECT a.tool_call_id toolCallId,json_extract(a.args_json,'$.path') path
      FROM run_events e JOIN run_tool_args a
        ON a.run_id=e.run_id AND a.tool_call_id=json_extract(e.event_json,'$.payload.toolCallId')
      WHERE e.run_id=? AND e.type='tool.requested'
        AND json_extract(e.event_json,'$.payload.name') IN
         ('read','read_file','read_hashline','list_files','edit','edit_hashline','write','write_file','delete_file','move_file')
        AND a.truncated=0 AND json_valid(a.args_json)
        AND json_type(a.args_json,'$.path')='text'
      UNION ALL
      SELECT tool_call_id,path FROM file_operations
      WHERE run_id=? AND state='applied' AND tool_call_id IS NOT NULL
      GROUP BY tool_call_id HAVING count(DISTINCT path)=1
    `)
      .all(runId, runId);
  }

  previewActions(runId: string) {
    return this.db
      .prepare<[string], { toolCallId: string; argsJson: string; failed: number }>(`
      SELECT a.tool_call_id toolCallId, a.args_json argsJson,
        coalesce(instr(t.text_body,'"isError":true')>0,0) failed
      FROM run_events e JOIN run_tool_args a
        ON a.run_id=e.run_id AND a.tool_call_id=json_extract(e.event_json,'$.payload.toolCallId')
      LEFT JOIN run_events f ON f.run_id=e.run_id AND f.type='tool.finished'
        AND json_extract(f.event_json,'$.payload.toolCallId')=a.tool_call_id
      LEFT JOIN artifact_texts t ON t.run_id=e.run_id
        AND t.artifact_version_id=json_extract(f.event_json,'$.payload.resultRef')
      WHERE e.run_id=? AND e.type='tool.requested'
        AND json_extract(e.event_json,'$.payload.name')='preview_action'
        AND a.truncated=0
      ORDER BY e.seq`)
      .all(runId);
  }

  reads(runId: string): EvidenceRead[] {
    return this.db
      .prepare<[string], EvidenceRead>(
        'SELECT path, content_hash AS contentHash, tool_call_id AS toolCallId, level FROM run_file_reads WHERE run_id=? ORDER BY id',
      )
      .all(runId);
  }

  releasedAt(runId: string): string | null {
    return (
      (this.db
        .prepare('SELECT max(released_at) FROM evidence_releases WHERE run_id=?')
        .pluck()
        .get(runId) as string | null) ?? null
    );
  }

  tierBTotal(): number {
    return this.db
      .prepare('SELECT coalesce(sum(tier_b_bytes),0) FROM session_evidence_bytes')
      .pluck()
      .get() as number;
  }

  nextRelease(
    idleBefore: string,
    canContinueMeeting?: (runId: string) => boolean,
  ): EvidenceReleaseTarget | null {
    const candidates = this.db
      .prepare<
        [string],
        EvidenceReleaseTarget
      >(`SELECT o.run_id AS runId, o.session_id AS sessionId,
          o.tier_b_bytes AS bytes
        FROM session_evidence_bytes s
        JOIN run_observations o ON o.session_id=s.session_id AND o.tier_b_bytes > 0
        WHERE s.last_activity_at < ? AND s.tier_b_bytes > 0
          AND s.session_id NOT IN (SELECT x.session_id FROM run_interruptions i
            JOIN runs x ON x.id=i.source_run_id WHERE i.status='pending' AND x.session_id IS NOT NULL)
        ORDER BY s.last_activity_at, o.rowid`)
      .all(idleBefore);
    const participant = this.db.prepare<
      [string],
      { participant: string | null; at: number; started: string }
    >(
      "SELECT json_extract(snapshot_json,'$.meeting.participantId') AS participant, rowid AS at,started_at AS started FROM runs WHERE id=?",
    );
    const later = this.db.prepare<[string, string, number, string, string], { id: string }>(`
      SELECT r.id FROM runs r
      WHERE r.session_id=? AND (r.started_at,r.rowid)>(?,?)
        AND r.status='succeeded'
        AND json_extract(r.snapshot_json,'$.meeting.sessionId')=?
        AND json_extract(r.snapshot_json,'$.meeting.participantId')=?
        AND NOT coalesce(json_extract(r.snapshot_json,'$.meeting.blind'),0)
        AND EXISTS (
          SELECT 1 FROM json_each(r.projection_json,'$.runtimeCheckpoints') cp
          JOIN artifact_texts context ON context.run_id=r.id AND context.artifact_version_id=json_extract(cp.value,'$.contextRef')
          JOIN artifact_texts manifest ON manifest.run_id=r.id AND manifest.artifact_version_id=json_extract(cp.value,'$.manifestRef')
        )
      ORDER BY r.started_at DESC,r.rowid DESC`);
    return (
      candidates.find((candidate) => {
        const run = participant.get(candidate.runId);
        if (!run?.participant) return true;
        for (const next of later.iterate(
          candidate.sessionId,
          run.started,
          run.at,
          candidate.sessionId,
          run.participant,
        ))
          if (!canContinueMeeting || canContinueMeeting(next.id)) return true;
        return false;
      }) ?? null
    );
  }

  release(target: EvidenceReleaseTarget, at: string) {
    this.db.transaction(() => {
      const ids = JSON.stringify(
        this.db
          .prepare(
            `SELECT artifact_version_id FROM artifact_texts WHERE run_id=? AND ${TIER_B('artifact_version_id')}`,
          )
          .pluck()
          .all(target.runId),
      );
      this.db
        .prepare(`INSERT INTO artifact_body_retention (run_id,retained_json)
          SELECT ?, (SELECT json_group_array(artifact_version_id) FROM artifact_texts WHERE run_id=?)
          WHERE NOT EXISTS (SELECT 1 FROM artifact_body_retention WHERE run_id=?)`)
        .run(target.runId, target.runId, target.runId);
      this.db
        .prepare(`UPDATE artifact_body_retention SET retained_json=(
          SELECT json_group_array(value) FROM json_each(retained_json)
          WHERE value NOT IN (SELECT value FROM json_each(?))) WHERE run_id=?`)
        .run(ids, target.runId);
      this.db
        .prepare(
          'DELETE FROM artifact_texts WHERE run_id=? AND artifact_version_id IN (SELECT value FROM json_each(?))',
        )
        .run(target.runId, ids);
      this.db
        .prepare('UPDATE run_observations SET tier_b_bytes=0 WHERE run_id=?')
        .run(target.runId);
      this.db
        .prepare(
          'UPDATE session_evidence_bytes SET tier_b_bytes=max(tier_b_bytes-?,0) WHERE session_id=?',
        )
        .run(target.bytes, target.sessionId);
      this.db
        .prepare(`INSERT OR IGNORE INTO evidence_releases
          (id,session_id,run_id,artifact_ids_json,released_bytes,released_at,reason)
          VALUES (?,?,?,?,?,?,'evidence_budget')`)
        .run(`release_${target.runId}`, target.sessionId, target.runId, ids, target.bytes, at);
    })();
  }
}

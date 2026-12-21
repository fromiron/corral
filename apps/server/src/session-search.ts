import { createHash } from 'node:crypto';
import {
  type RunEvent,
  type SessionSearchHit,
  SessionSearchRequest,
  type SessionSearchResult,
  type SessionSearchSource,
  type SessionTriageView,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { canReadArtifactBody, type RunProjection, type StoredConversationTurn } from '@corral/core';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();
const sourceHash = (text: string) => createHash('sha256').update(text).digest('hex');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const metadataJoins = `LEFT JOIN session_worktrees w ON w.session_id=s.id AND w.removed_at IS NULL
  LEFT JOIN pull_request_watches pr ON pr.session_id=s.id`;
const prMetadata = (number: number | null, url: string | null) => (url ? `#${number}\n${url}` : '');

function sourceExcerpt(text: string, normalized: string, query: string) {
  const match = normalized.indexOf(query);
  if (match < 0) throw new Error('search source does not contain the normalized query');
  const from = Math.max(0, match - 70);
  const to = Math.min(normalized.length, Math.max(from + 240, match + query.length));
  // Decomposed lengths stay additive when NFKC composes across raw graphemes (e.g. ㄱㅏ).
  const decomposedFrom = normalized.slice(0, from).normalize('NFKD').length;
  const decomposedTo = decomposedFrom + normalized.slice(from, to).normalize('NFKD').length;
  const segments: { start: number; end: number; rawStart: number; rawEnd: number }[] = [];
  let offset = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const end = offset + segment.normalize('NFKD').toLowerCase().normalize('NFKD').length;
    if (end > decomposedFrom)
      segments.push({ start: offset, end, rawStart: index, rawEnd: index + segment.length });
    offset = end;
    if (offset >= decomposedTo) break;
  }
  const start = segments[0]?.rawStart ?? 0;
  const excerpt = text.slice(start, segments.at(-1)?.rawEnd ?? 240);
  const excerptMatches: { start: number; end: number }[] = [];
  for (
    let at = normalized.indexOf(query, from);
    at >= 0 && at + query.length <= to;
    at = normalized.indexOf(query, at + query.length)
  ) {
    const matchStart = decomposedFrom + normalized.slice(from, at).normalize('NFKD').length;
    const matchEnd = matchStart + normalized.slice(at, at + query.length).normalize('NFKD').length;
    const first = segments.find((segment) => segment.end > matchStart);
    const last = segments.findLast((segment) => segment.start < matchEnd);
    if (first && last) {
      const range = { start: first.rawStart - start, end: last.rawEnd - start };
      const previous = excerptMatches.at(-1);
      if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
      else excerptMatches.push(range);
    }
  }
  return { excerpt, excerptMatches };
}

const asideRun = (table: string) => `COALESCE(json_extract(${table}.snapshot_json,'$.aside'),0)=1`;

/** Derived, local-only search data. Rebuilding never changes the source sessions or history. */
export class SessionSearch {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  rebuild() {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM session_search_v1').run();
      this.db.prepare('DELETE FROM session_recalls').run();
      this.db.prepare('DELETE FROM session_search_state_v1').run();
    })();
  }

  private sync(includeTranscript: boolean) {
    this.db.transaction(() => {
      const mark = this.db.prepare(
        'INSERT INTO session_search_state_v1 VALUES (?,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor',
      );
      const add = this.db.prepare(
        'INSERT INTO session_search_v1(id,session_id,run_id,entry_id,artifact_id,sequence,kind,normalized,source_text,source_hash) VALUES (?,?,?,?,?,?,?,?,?,?)',
      );
      const sessions = this.db
        .prepare(
          `SELECT s.id,s.title,s.objective,s.revision,p.name AS project_name,p.revision AS project_revision,
            w.last_observed_branch,w.copy_generation,pr.number AS pr_number,pr.url AS pr_url,
            meta.cursor AS indexed,
            CASE WHEN ? AND entries.cursor IS NOT CAST(s.revision AS TEXT) THEN s.entries_json END AS entries_json
           FROM ${publishedWorkSessions} s JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL ${metadataJoins}
           LEFT JOIN session_search_state_v1 meta ON meta.id='metadata:'||s.id
           LEFT JOIN session_search_state_v1 entries ON entries.id='entries:'||s.id`,
        )
        .all(Number(includeTranscript)) as {
        id: string;
        title: string;
        objective: string;
        revision: number;
        project_name: string;
        project_revision: number;
        indexed: string | null;
        entries_json: string | null;
        last_observed_branch: string | null;
        copy_generation: number | null;
        pr_number: number | null;
        pr_url: string | null;
      }[];
      const metadata = new Map<string, string>();
      const entriesToReplace: string[] = [];
      for (const session of sessions) {
        const cursor = JSON.stringify([
          3,
          session.revision,
          session.project_revision,
          session.copy_generation,
          session.last_observed_branch,
          session.pr_number,
          session.pr_url,
        ]);
        if (session.indexed !== cursor) metadata.set(`metadata:${session.id}`, cursor);
        if (session.entries_json !== null) entriesToReplace.push(session.id);
      }
      this.db
        .prepare(`DELETE FROM session_search_v1
        WHERE session_id NOT IN (SELECT id FROM work_sessions)
           OR id IN (SELECT value FROM json_each(?))
           OR (kind='entry' AND session_id IN (SELECT value FROM json_each(?)))`)
        .run(JSON.stringify([...metadata.keys()]), JSON.stringify(entriesToReplace));
      for (const session of sessions) {
        const id = `metadata:${session.id}`;
        const cursor = metadata.get(id);
        if (cursor !== undefined) {
          const text = [
            session.project_name,
            session.title,
            session.objective,
            session.last_observed_branch,
            prMetadata(session.pr_number, session.pr_url),
          ]
            .filter(Boolean)
            .join('\n');
          add.run(
            id,
            session.id,
            null,
            null,
            null,
            null,
            'session',
            normalize(text),
            text,
            sourceHash(text),
          );
          mark.run(id, cursor);
        }
        if (session.entries_json !== null) {
          const entries = JSON.parse(session.entries_json) as {
            entryId: string;
            text: string;
            runId?: string;
            attachments?: { text: string; name: string }[];
          }[];
          for (const entry of entries) {
            const text = [
              entry.text,
              ...(entry.attachments ?? []).map((item) => `${item.name}\n${item.text}`),
            ].join('\n');
            add.run(
              `entry:${session.id}:${entry.entryId}`,
              session.id,
              entry.runId ?? null,
              entry.entryId,
              null,
              null,
              'entry',
              normalize(text),
              text,
              sourceHash(text),
            );
          }
          mark.run(`entries:${session.id}`, String(session.revision));
        }
      }
      if (!includeTranscript) return;
      const runs = this.db
        .prepare(
          `SELECT r.id,r.session_id,r.last_seq,r.projection_json,t.turn_json,
            coalesce(CAST(events.cursor AS INTEGER),0) AS cursor
           FROM runs r
           LEFT JOIN session_search_state_v1 events ON events.id='run:'||r.id
           LEFT JOIN session_search_state_v1 conversation ON conversation.id='conversation:'||r.id
           LEFT JOIN conversation_turns t ON conversation.id IS NULL AND t.run_id=r.id
           WHERE r.session_id IN (SELECT id FROM work_sessions)
             AND CASE WHEN coalesce(CAST(events.cursor AS INTEGER),0)<>r.last_seq OR t.run_id IS NOT NULL
               THEN NOT ${asideRun('r')} END`,
        )
        .all() as {
        id: string;
        session_id: string;
        last_seq: number;
        projection_json: string;
        turn_json: string | null;
        cursor: number;
      }[];
      for (const run of runs) {
        if (run.turn_json !== null) {
          const conversationKey = `conversation:${run.id}`;
          const turn = JSON.parse(run.turn_json) as StoredConversationTurn;
          if (turn?.runId === run.id) {
            const conversation = [turn.request, turn.answer ?? ''].join('\n');
            add.run(
              conversationKey,
              run.session_id,
              run.id,
              null,
              null,
              null,
              'response',
              normalize(conversation),
              conversation,
              sourceHash(conversation),
            );
            mark.run(conversationKey, '1');
          }
        }
        if (run.cursor === run.last_seq) continue;
        const projection = JSON.parse(run.projection_json) as RunProjection;
        const rows = this.db
          .prepare('SELECT event_json FROM run_events WHERE run_id=? AND seq>? ORDER BY seq')
          .all(run.id, run.cursor) as { event_json: string }[];
        for (const row of rows) {
          const event = JSON.parse(row.event_json) as RunEvent;
          let ref: string | undefined,
            body: string | undefined,
            kind: SessionSearchHit['kind'] = 'interaction';
          if (event.type === 'artifact.version_created') {
            ref = event.payload.artifactVersionId;
            kind = 'artifact';
          } else if (event.type === 'model.finished') {
            const responseRef = event.payload.responseRef;
            if (!responseRef) continue;
            if (TERMINAL_RUN_STATUSES.has(projection.status) && !projection.artifacts[responseRef])
              continue;
            ref = responseRef;
            kind = 'response';
          } else if (
            event.type === 'user_input.requested' ||
            event.type === 'extension.ui_requested'
          )
            ref = event.payload.bodyRef;
          else if (event.type === 'user_input.answered' || event.type === 'extension.ui_answered')
            ref = event.payload.answerRef;
          else if (event.type === 'directive.accepted') {
            body = event.payload.text;
            if (event.payload.origin === 'corral') continue;
          } else continue;
          if (ref) {
            if (!canReadArtifactBody(projection, ref)) continue;
            body = (
              this.db
                .prepare(
                  'SELECT text_body FROM artifact_texts WHERE run_id=? AND artifact_version_id=?',
                )
                .get(run.id, ref) as { text_body: string } | undefined
            )?.text_body;
          }
          if (body === undefined) throw new Error('private search source is incomplete');
          add.run(
            `event:${run.id}:${event.runSeq}`,
            run.session_id,
            run.id,
            null,
            kind === 'artifact' ? ref : null,
            event.runSeq,
            kind,
            normalize(body),
            body,
            sourceHash(body),
          );
        }
        mark.run(`run:${run.id}`, String(run.last_seq));
      }
    })();
  }

  search(raw: SessionSearchRequest): SessionSearchResult {
    const request = SessionSearchRequest.parse(raw),
      query = normalize(request.query);
    this.sync(request.includeTranscript);
    const indexed = [...query].length >= 3;
    const match = indexed
      ? 'session_search_v1 MATCH ? AND instr(d.normalized,?)>0'
      : 'instr(d.normalized,?)>0';
    const parameters = [
      ...(indexed ? [`"${query.replaceAll('"', '""')}"`, query] : [query]),
      Number(request.includeTranscript),
      Number(request.includeArchived),
      request.projectId ?? null,
      request.projectId ?? null,
    ];
    const from = `FROM session_search_v1 d JOIN ${publishedWorkSessions} s ON s.id=d.session_id JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL
      WHERE ${match} AND (?=1 OR d.kind='session') AND (?=1 OR (s.archived_at IS NULL AND p.archived_at IS NULL)) AND (? IS NULL OR s.project_id=?)
        AND NOT EXISTS (SELECT 1 FROM runs aside WHERE aside.id=d.run_id AND ${asideRun('aside')})`;
    const group = `CASE WHEN d.run_id IS NULL THEN json_array(d.id) ELSE json_array(d.session_id,d.run_id,d.source_hash) END`;
    const rows = this.db
      .prepare(
        `WITH page AS (
          SELECT max(d.rowid) AS newest, count(*) OVER () AS total,
            CASE d.kind WHEN 'session' THEN 0 ELSE 1 END AS priority, s.updated_at,
            json_group_array(json_object('kind',d.kind,'runId',d.run_id,'entryId',d.entry_id,'artifactVersionId',d.artifact_id,'sequence',d.sequence)) AS sources
          ${from} GROUP BY ${group}
          ORDER BY priority, s.updated_at DESC, newest DESC LIMIT 50 OFFSET ?
        )
        SELECT d.*,page.total,page.sources,s.title,s.project_id,s.archived_at,p.archived_at AS project_archived,
          s.triage_json,w.last_observed_branch,pr.number AS pr_number,pr.url AS pr_url,
          (SELECT count(*) FROM runs older JOIN runs current ON current.id=d.run_id
            WHERE older.session_id=current.session_id AND NOT ${asideRun('older')} AND
              (older.started_at<current.started_at OR (older.started_at=current.started_at AND older.rowid<=current.rowid))) AS run_number
        FROM page JOIN session_search_v1 d ON d.rowid=page.newest
        JOIN work_sessions s ON s.id=d.session_id JOIN projects p ON p.id=s.project_id ${metadataJoins}
        ORDER BY page.priority, page.updated_at DESC, page.newest DESC`,
      )
      .all(...parameters, request.offset) as {
      total: number;
      session_id: string;
      title: string;
      project_id: string;
      kind: SessionSearchHit['kind'];
      run_id: string | null;
      entry_id: string | null;
      artifact_id: string | null;
      sequence: number | null;
      normalized: string;
      source_text: string;
      sources: string;
      run_number: number;
      archived_at: string | null;
      project_archived: string | null;
      triage_json: string | null;
      last_observed_branch: string | null;
      pr_number: number | null;
      pr_url: string | null;
    }[];
    const total =
      rows[0]?.total ??
      (request.offset === 0
        ? 0
        : (this.db
            .prepare<unknown[], { n: number }>(
              `SELECT count(*) AS n FROM (SELECT 1 ${from} GROUP BY ${group})`,
            )
            .get(...parameters)?.n ?? 0));
    return {
      indexVersion: 1,
      scope: request.includeTranscript ? 'private_transcript' : 'metadata',
      total,
      hits: rows.map((row) => {
        const sources = (JSON.parse(row.sources) as SessionSearchSource[]).sort(
          (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0),
        );
        const branch =
          row.kind === 'session' &&
          row.last_observed_branch &&
          normalize(row.last_observed_branch).includes(query)
            ? row.last_observed_branch
            : null;
        const pr =
          row.kind === 'session' &&
          row.pr_number !== null &&
          row.pr_url &&
          normalize(prMetadata(row.pr_number, row.pr_url)).includes(query)
            ? { number: row.pr_number, url: row.pr_url }
            : null;
        return {
          sessionId: row.session_id,
          title: row.title,
          projectId: row.project_id,
          kind: row.kind,
          runId: row.run_id,
          entryId: row.entry_id,
          artifactVersionId: row.artifact_id,
          sequence: row.sequence === null ? null : Number(row.sequence),
          ...sourceExcerpt(row.source_text, row.normalized, query),
          ...(row.run_number ? { runNumber: row.run_number } : {}),
          ...(sources.length > 1 ? { sources } : {}),
          archived: Boolean(row.archived_at || row.project_archived),
          ...(branch ? { branch } : {}),
          ...(pr ? { pullRequest: pr } : {}),
          ...(row.triage_json ? { triage: JSON.parse(row.triage_json) as SessionTriageView } : {}),
        };
      }),
    };
  }
}

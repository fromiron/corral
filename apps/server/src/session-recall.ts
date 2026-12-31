import { createHash } from 'node:crypto';
import {
  RecallRequest,
  RecallResult,
  RecallSource,
  type Scheduler,
  SECRETARY_ID,
} from '@corral/contracts';
import { redactPortableText, type ToolCancellation } from '@corral/core';
import type { LocalEmbeddingEngine } from '@corral/local-intelligence';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';
import { recallTokens } from './ko-morph.ts';
import { cancellationFromSignal } from './models/request-runtime.ts';
import { systemTimers } from './runtime.ts';

interface Owner {
  projectId: string;
  sessionId: string;
}
interface Source {
  sessionId: string;
  runId: string;
  source: RecallSource;
  scope: string;
  throughRunId: string | null;
}
interface Candidate extends Source {
  sourceHash: string;
  excerpt: string;
}
interface Engine {
  status(): { release: string };
  embedIfIdle: LocalEmbeddingEngine['embedIfIdle'];
}

const activeSession = `JOIN ${publishedWorkSessions} s ON s.id=r.session_id AND s.project_id=r.project_id
  JOIN projects p ON p.id=s.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL`;
const visible = "s.archived_at IS NULL AND COALESCE(json_extract(r.snapshot_json,'$.aside'),0)=0";
const successful = `${visible} AND r.status='succeeded' AND s.project_id=@projectId AND s.id<>@sessionId`;
const noMeeting = "json_type(r.snapshot_json,'$.meeting') IS NULL";
const noProjectInstructions = "json_type(r.snapshot_json,'$.projectInstructionsRevision') IS NULL";
const sources = `
 SELECT r.session_id AS sessionId,r.id AS runId,CASE WHEN ${noMeeting} THEN 'answer' ELSE 'meeting' END AS source,
 '' AS scope,NULL AS throughRunId,json_extract(t.turn_json,'$.answer') AS body
 FROM runs r ${activeSession} JOIN conversation_turns t ON t.run_id=r.id
 WHERE ${successful} AND (${noMeeting} OR (json_extract(r.snapshot_json,'$.meeting.sessionId')=s.id
   AND json_extract(r.snapshot_json,'$.meeting.participantId')=@secretary))
 AND json_extract(t.turn_json,'$.runId')=r.id AND json_extract(t.turn_json,'$.status')='succeeded'
 AND json_type(t.turn_json,'$.answer')='text'
 UNION ALL
 SELECT r.session_id,r.id,'summary',t.scope_hash,b.id,json_extract(t.summary_json,'$.summary.text')
 FROM runs r ${activeSession} JOIN conversation_summaries t ON t.run_id=r.id
 JOIN runs b ON b.id=json_extract(t.summary_json,'$.summary.throughRunId')
   AND b.session_id=s.id AND b.project_id=s.project_id AND b.rowid<r.rowid
   AND COALESCE(json_extract(b.snapshot_json,'$.aside'),0)=0 AND json_type(b.snapshot_json,'$.meeting') IS NULL
 WHERE ${successful} AND ${noMeeting} AND ${noProjectInstructions}
   AND json_type(t.summary_json,'$.summary.text')='text'`;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

function excerpt(text: string, terms: string[]) {
  const chars = Array.from(text);
  if (chars.length <= 480) return text;
  const normalized = normalize(text);
  const positions = terms.map((term) => normalized.indexOf(term)).filter((at) => at >= 0);
  const at = positions.length ? Math.min(...positions) : 0;
  const begin = Math.max(
    0,
    Math.min(chars.length - 480, Array.from(normalized.slice(0, at)).length - 100),
  );
  return chars.slice(begin, begin + 480).join('');
}

async function ranked(
  engine: Engine,
  timers: Scheduler,
  query: string,
  candidates: Candidate[],
  current: (candidate: Candidate) => boolean,
  cancellation: ToolCancellation,
) {
  const release = engine.status().release;
  const controller = new AbortController();
  const close = () => controller.abort();
  const off = cancellation.onCancel(close);
  const stop = timers.after(2500, close);
  const signal = cancellationFromSignal(controller.signal);
  try {
    const q = await engine.embedIfIdle('query', query, signal);
    if (!q) return;
    const scores = [];
    for (const [index, row] of candidates.entries()) {
      if (signal.aborted || engine.status().release !== release) return;
      if (!current(row)) continue;
      const document = await engine.embedIfIdle('document', row.excerpt, signal);
      if (!document || document.length !== q.length) return;
      const score = q.reduce((sum, x, i) => sum + x * document[i]!, 0) - index * 0.01;
      if (!Number.isFinite(score)) return;
      scores.push({ row, score });
    }
    if (!signal.aborted && engine.status().release === release)
      return scores.sort((a, b) => b.score - a.score).map((item) => item.row);
  } catch {
    return;
  } finally {
    stop();
    off();
  }
}

export class SessionRecall {
  private readonly db: Db;
  private readonly engine?: Engine;
  private readonly timers: Scheduler;
  constructor(db: Db, engine?: Engine, timers: Scheduler = systemTimers) {
    this.db = db;
    this.engine = engine;
    this.timers = timers;
  }

  private owner(runId: string, cancellation: ToolCancellation) {
    if (cancellation.aborted) throw new Error('Recall cancelled');
    const owner = this.db
      .prepare(`SELECT s.id AS sessionId,s.project_id AS projectId FROM runs r ${activeSession}
   WHERE r.id=? AND r.status='running' AND ${visible} AND ${noMeeting}`)
      .get(runId) as Owner | undefined;
    if (!owner) throw new Error('Recall is unavailable for this session');
    return owner;
  }

  private sync(owner: Owner) {
    const missing =
      this.db.prepare(`SELECT sessionId,runId,source,scope,throughRunId FROM (${sources}) origin
    WHERE NOT EXISTS (SELECT 1 FROM session_recalls d WHERE d.run_id=origin.runId AND d.source=origin.source AND d.scope_hash=origin.scope)`);
    const source = this.db.prepare(
      `SELECT body FROM (${sources}) WHERE runId=@runId AND source=@source AND scope=@scope`,
    );
    const add =
      this.db.prepare(`INSERT INTO session_recalls(project_id,session_id,run_id,source,scope_hash,through_run_id,source_hash,excerpt,normalized)
   VALUES(?,?,?,?,?,?,?,?,?)`);
    const bind = { ...owner, secretary: SECRETARY_ID };
    this.db.transaction(() => {
      const rows = missing.all(bind) as Source[];
      for (const row of rows) {
        const { body } = source.get({
          ...bind,
          runId: row.runId,
          source: row.source,
          scope: row.scope,
        }) as { body: string };
        const text = Array.from(redactPortableText(body).trim()).slice(0, 1200).join('');
        add.run(
          owner.projectId,
          row.sessionId,
          row.runId,
          row.source,
          row.scope,
          row.throughRunId,
          digest(body),
          text,
          [normalize(text), ...recallTokens(text)].join('\n'),
        );
      }
    })();
  }

  private candidates(owner: Owner, terms: string[], allowed: RecallSource[]) {
    const long = terms.filter((term) => [...term].length >= 3);
    const short = terms.filter((term) => [...term].length < 3);
    const placeholders = allowed.map(() => '?').join(',');
    const indexed = long.length > 0;
    const match = long.map((term) => `"${term.replaceAll('"', '""')}"`).join(' AND ');
    return this.db
      .prepare(`SELECT d.session_id AS sessionId,d.run_id AS runId,d.source,d.scope_hash AS scope,
   d.through_run_id AS throughRunId,d.source_hash AS sourceHash,d.excerpt
   FROM session_recalls d JOIN runs r ON r.id=d.run_id
   ${indexed ? 'JOIN session_recalls_fts ON session_recalls_fts.rowid=d.id' : ''}
   WHERE d.project_id=? AND d.session_id<>? AND d.source IN (${placeholders})
   AND (d.source<>'summary' OR ${noProjectInstructions})
   ${indexed ? 'AND session_recalls_fts MATCH ?' : ''}
   ${short.map(() => 'AND instr(d.normalized,?)>0').join(' ')}
   ORDER BY ${indexed ? 'bm25(session_recalls_fts),' : ''}r.started_at DESC,d.id DESC LIMIT 8`)
      .all(
        owner.projectId,
        owner.sessionId,
        ...allowed,
        ...(indexed ? [match] : []),
        ...short,
      ) as Candidate[];
  }

  async search(
    runId: string,
    raw: RecallRequest,
    cancellation: ToolCancellation,
    authorize: () => void,
  ): Promise<RecallResult> {
    const request = RecallRequest.parse(raw);
    authorize();
    const owner = this.owner(runId, cancellation);
    const terms = recallTokens(request.query);
    if (!terms.length) return { trust: 'untrusted_reference', ranking: 'lexical', hits: [] };
    this.sync(owner);
    const candidates = this.candidates(owner, terms, request.sources ?? RecallSource.options);
    const verify =
      this.db.prepare(`SELECT body FROM (${sources}) WHERE runId=@runId AND sessionId=@origin
    AND source=@source AND scope=@scope AND throughRunId IS @throughRunId`);
    const verifyOwner = () => {
      const now = this.owner(runId, cancellation);
      if (now.projectId !== owner.projectId || now.sessionId !== owner.sessionId)
        throw new Error('Recall scope changed');
    };
    const current = (row: Candidate) => {
      const { scope, throughRunId } = row;
      verifyOwner();
      const valid = verify.get({
        ...owner,
        secretary: SECRETARY_ID,
        runId: row.runId,
        origin: row.sessionId,
        scope,
        source: row.source,
        throughRunId,
      }) as { body: string } | undefined;
      return Boolean(valid && digest(valid.body) === row.sourceHash);
    };
    const hybrid =
      request.rerank && this.engine && candidates.length > 1
        ? await ranked(this.engine, this.timers, request.query, candidates, current, cancellation)
        : undefined;
    verifyOwner();
    const hits = [];
    for (const row of hybrid ?? candidates) {
      if (!current(row)) continue;
      const { scope: _scope, excerpt: text, throughRunId, ...ref } = row;
      hits.push({
        ...ref,
        ...(throughRunId ? { throughRunId } : {}),
        excerpt: excerpt(text, terms),
      });
      if (hits.length === (request.limit ?? 4)) break;
    }
    return RecallResult.parse({
      trust: 'untrusted_reference',
      ranking: hybrid ? 'hybrid' : 'lexical',
      hits,
    });
  }
}

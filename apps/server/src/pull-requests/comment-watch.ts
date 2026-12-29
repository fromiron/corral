import type {
  PullRequestCommentEvent,
  PullRequestCommentWatch,
  PullRequestRemarkSource,
  TextAttachment,
} from '@corral/contracts';
import {
  createTextAttachment,
  type NewSessionEntry,
  redactCredentialsAndPaths,
  type WorkSession,
} from '@corral/core';
import { type CommentRead, isReviewAcknowledgement, type Remark } from './remarks.ts';
import type { PullRequestWatcherDeps, WatchedPr } from './watch.ts';

type Stop = NonNullable<PullRequestCommentWatch['stopReason']>;
export interface CommentTarget {
  session_id: string;
  number: number;
  head_sha: string;
  ended_at: string | null;
  repository: string | null;
  base: string;
  comment_watch_json: string | null;
  pending_entry: string | null;
}
interface Cursor {
  enabled: boolean;
  startedAt: string;
  through: string;
  ids: string[];
  wakes: number;
  failures: number;
  stopReason: Stop | null;
}
interface Batch {
  state: Cursor;
  sources: PullRequestRemarkSource[];
  text: TextAttachment;
  commentsOnly: boolean;
}
type EventRow = { at: string; number: number; head_sha: string } & (
  | { kind: 'wake'; entry_id: string; attachment_sha: string; sources_json: string }
  | { kind: 'skipped'; reason: 'no_start'; sources_json: string }
  | { kind: 'stopped'; reason: Stop }
);
const cursor = (row: CommentTarget | null): Cursor | null =>
  row?.comment_watch_json ? JSON.parse(row.comment_watch_json) : null;
const attachmentName = (number: number) => 'PR-' + number + '-remarks.md';

function excerpt(remark: Remark) {
  const text = redactCredentialsAndPaths(remark.body.replace(/<!--[\s\S]*?-->/g, ' '), [])
    .replace(/[\p{Cc}\p{Cs}\s]+/gu, ' ')
    .trim();
  if (text.length <= 200) return text;
  return text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(196)) ? 196 : 197) + '...';
}

export function attachRemarks(entry: NewSessionEntry, batch: Batch): NewSessionEntry {
  const { permissionMode: _mode, harness: _harness, start, ...other } = entry;
  const { permissionMode: _priorMode, harness: _priorHarness, ...selection } = start!;
  return { ...other, start: selection, attachments: [batch.text] };
}

export class CommentWatches {
  private readonly deps: PullRequestWatcherDeps;

  constructor(deps: PullRequestWatcherDeps) {
    this.deps = deps;
  }

  startedAt(row: CommentTarget | null) {
    const state = cursor(row);
    return !row?.ended_at && state?.enabled ? state.startedAt : null;
  }

  read(session: WorkSession, row: CommentTarget | null): PullRequestCommentWatch {
    const state = cursor(row);
    const db = this.deps.db;
    const history = db
      .prepare<[string], EventRow>(
        'SELECT * FROM pull_request_comment_events WHERE session_id=? ORDER BY id DESC LIMIT 50',
      )
      .all(session.sessionId);
    const entries = new Map(session.entries.map((e) => [e.entryId, e]));
    const read = db.prepare<[string, string], { found: number }>(`
      SELECT 1 AS found FROM run_events e, json_each(e.event_json,'$.payload.attachments') a
      WHERE e.run_id=? AND e.type='model.attachments_sent' AND json_extract(a.value,'$.sha256')=? LIMIT 1`);
    const events: PullRequestCommentEvent[] = history.map((e) => {
      const observed = { at: e.at, number: e.number, headSha: e.head_sha };
      if (e.kind === 'stopped') return { ...observed, kind: e.kind, reason: e.reason };
      const sources: PullRequestRemarkSource[] = JSON.parse(e.sources_json);
      if (e.kind === 'skipped') return { ...observed, kind: e.kind, reason: 'no_start', sources };
      const entry = entries.get(e.entry_id);
      const runId = entry?.runId ?? null;
      const readByRunId = runId && read.get(runId, e.attachment_sha) ? runId : null;
      return { ...observed, kind: e.kind, sources, entryId: e.entry_id, runId, readByRunId };
    });
    return {
      enabled: !session.archivedAt && !row?.ended_at && state?.enabled === true,
      number: row && !row.ended_at ? row.number : null,
      stopReason: state?.stopReason ?? null,
      events,
    };
  }

  async set(row: CommentTarget, session: WorkSession, enabled: boolean) {
    const state = cursor(row);
    if ((state?.enabled ?? false) === enabled && !(state?.stopReason && !enabled)) return;
    await this.dismiss(row, session, 'watch_ended', row.pending_entry);
    const at = this.deps.now();
    this.save(
      row,
      enabled
        ? { enabled, startedAt: at, through: at, ids: [], wakes: 0, failures: 0, stopReason: null }
        : null,
    );
  }

  async dismiss(
    row: CommentTarget,
    session: WorkSession,
    reason: 'newer_push' | 'base_changed' | 'watch_ended',
    keep?: string | null,
  ) {
    if (!row.comment_watch_json) return;
    for (const entry of session.entries) {
      if (
        entry.state === 'queued' &&
        entry.entryId !== keep &&
        entry.pullRequest?.number === row.number
      )
        await this.deps.dismissEntry(row.session_id, entry.entryId, reason);
    }
  }

  private save(row: CommentTarget, state: Cursor | null) {
    const value = state ? JSON.stringify(state) : null;
    if (value === row.comment_watch_json) return;
    this.deps.db
      .prepare(
        'UPDATE pull_request_watches SET comment_watch_json=? WHERE session_id=? AND number=?',
      )
      .run(value, row.session_id, row.number);
  }

  private record(
    row: CommentTarget,
    head: string,
    kind: EventRow['kind'],
    reason: Stop | 'no_start' | null,
    batch?: Batch,
    entryId?: string,
  ) {
    const db = this.deps.db;
    db.prepare(`INSERT INTO pull_request_comment_events
      (session_id,number,head_sha,at,kind,reason,sources_json,entry_id,attachment_sha) VALUES(?,?,?,?,?,?,?,?,?)`).run(
      row.session_id,
      row.number,
      head,
      this.deps.now(),
      kind,
      reason,
      batch ? JSON.stringify(batch.sources) : null,
      entryId ?? null,
      batch?.text.sha256 ?? null,
    );
    db.prepare(`DELETE FROM pull_request_comment_events WHERE session_id=? AND id NOT IN
      (SELECT id FROM pull_request_comment_events WHERE session_id=? ORDER BY id DESC LIMIT 50)`).run(
      row.session_id,
      row.session_id,
    );
  }

  private stop(row: CommentTarget, state: Cursor, head: string, reason: Stop) {
    state.enabled = false;
    state.stopReason = reason;
    this.record(row, head, 'stopped', reason);
  }

  end(row: CommentTarget, reason: Stop) {
    const state = cursor(row);
    if (!state?.enabled) return;
    this.stop(row, state, row.head_sha, reason);
    this.save(row, state);
  }

  headChanged(row: CommentTarget) {
    const state = cursor(row);
    if (!state?.enabled || !state.wakes) return;
    state.wakes = 0;
    this.save(row, state);
  }

  failed(row: CommentTarget | null, progress = false) {
    const state = cursor(row);
    if (!row || row.ended_at || !state?.enabled) return;
    state.failures++;
    if (progress) state.wakes = 0;
    this.deps.db.transaction(() => {
      if (state.failures >= 8) this.stop(row, state, row.head_sha, 'read_failure_limit');
      this.save(row, state);
    })();
  }

  inspect(
    row: CommentTarget,
    pr: WatchedPr,
    checksChanged: boolean,
    read?: CommentRead,
  ): Batch | null {
    const state = cursor(row);
    if (!read || !state?.enabled || !row.repository || state.startedAt !== read.startedAt)
      return null;
    const observed = read.result;
    const progress = row.head_sha !== pr.headRefOid || checksChanged;
    if (!observed) {
      this.failed(row, progress);
      return null;
    }
    if (observed.head !== pr.headRefOid) return null;
    state.failures = 0;
    if (progress) state.wakes = 0;
    const through = Date.parse(state.through);
    const fresh = observed.remarks.filter((remark) => {
      const at = Date.parse(remark.revisionAt);
      return (
        (at > through || (at === through && !state.ids.includes(remark.id))) &&
        remark.author?.toLowerCase() !== observed.own
      );
    });
    const latest = fresh.reduce((last, r) => Math.max(last, Date.parse(r.revisionAt)), through);
    const last = fresh.filter((r) => Date.parse(r.revisionAt) === latest);
    if (latest !== through) {
      state.through = last[0]!.revisionAt;
      state.ids = [];
    }
    state.ids.push(...last.map((r) => r.id));
    const news = fresh.filter((remark) => !isReviewAcknowledgement(remark));
    if (!news.length) {
      this.save(row, state);
      return null;
    }
    const sources = news.map(({ body: _body, createdAt: _createdAt, ...source }, index) => ({
      ...source,
      included: index < 10,
    }));
    const listed = news.slice(0, 10);
    const lines = listed.map(
      (r) => `${r.kind} · ${r.author ?? 'unknown'} · ${r.url}\n${excerpt(r)}`,
    );
    if (news.length > listed.length) lines.push(`(${news.length - listed.length} more)`);
    const text = createTextAttachment(
      attachmentName(row.number),
      'text/markdown',
      lines.join('\n\n'),
      {
        kind: 'pull_request',
        repository: row.repository,
        number: row.number,
        headSha: pr.headRefOid,
        baseRefName: pr.baseRefName ?? row.base,
        observedAt: this.deps.now(),
        truncated: news.length > listed.length || listed.some((r) => r.body.length > 200),
      },
    );
    return { state, sources, text, commentsOnly: !checksChanged };
  }

  finish(row: CommentTarget, head: string, batch: Batch, entryId?: string) {
    const { state } = batch;
    this.deps.db.transaction(() => {
      this.record(
        row,
        head,
        entryId ? 'wake' : 'skipped',
        entryId ? null : 'no_start',
        batch,
        entryId,
      );
      if (entryId && batch.commentsOnly && ++state.wakes >= 10)
        this.stop(row, state, head, 'comment_limit');
      this.save(row, state);
    })();
  }
}

import type { PullRequestWakeEvent, Scheduler, SessionResultReview } from '@corral/contracts';
import type { NewSessionEntry, SessionResult, WorkSession } from '@corral/core';
import {
  evaluatePullRequestWatch,
  type PullRequestWatchChange,
  type PullRequestWatchState,
  pullRequestWakeEntry,
  pullRequestWakeText,
  redactCredentialsAndPaths,
  type WatchedCheck,
} from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { checkFailed, currentChecks } from './checks.ts';
import { attachRemarks, CommentWatches } from './comment-watch.ts';
import type { CommentRead } from './remarks.ts';

export const PULL_REQUEST_SWEEP_MS = 2 * 60_000;
const WAKE_LOG_KEPT = 50;
const WAKE_LOG_CHECKS = 10;
const WAKE_LOG_CHECK_CHARS = 120;

type EndReason = 'pr_closed' | 'branch_changed' | 'pr_replaced' | 'session_archived';

const checkName = (name: string) =>
  redactCredentialsAndPaths(name, []).slice(0, WAKE_LOG_CHECK_CHARS);

type WakeRecord = Pick<PullRequestWakeEvent, 'outcome' | 'reason' | 'headSha'> & {
  nextHeadSha?: string;
  changes?: readonly PullRequestWatchChange[];
  entryId?: string | null;
};

interface WakeRow {
  number: number;
  at: string;
  outcome: PullRequestWakeEvent['outcome'];
  reason: PullRequestWakeEvent['reason'];
  head_sha: string;
  next_head_sha: string | null;
  changes_json: string;
  checks_json: string;
}

export interface WatchedPr {
  number: number;
  url: string;
  state: string;
  baseRefName?: string;
  headRefOid: string;
  mergedAt?: string | null;
  statusCheckRollup?: {
    __typename?: string;
    name?: string;
    context?: string;
    status?: string;
    conclusion?: string;
    state?: string;
    detailsUrl?: string;
    targetUrl?: string;
    workflowName?: string;
    startedAt?: string;
    completedAt?: string;
  }[];
  reviewDecision?: string;
  mergeable?: string;
  comments?: unknown[];
  reviews?: unknown[];
}

export function readWatchedPullRequest(
  db: Db,
  sessionId: string,
): SessionResultReview['pullRequest'] {
  return (
    db
      .prepare<[string], NonNullable<SessionResultReview['pullRequest']>>(`
    SELECT w.number, w.head_sha AS headSha, w.url, w.needs AS reason
    FROM pull_request_watches w JOIN work_sessions s ON s.id=w.session_id
    WHERE w.session_id=? AND w.ended_at IS NULL AND s.review_pr_origin_json IS NULL
  `)
      .get(sessionId) ?? null
  );
}

export interface PullRequestWatchContext {
  branch: string;
  base: string;
  repo: string;
  head: string;
  copyGeneration: number;
}

interface Row {
  comment_watch_json: string | null;
  session_id: string;
  branch: string;
  number: number;
  url: string;
  base: string;
  head_sha: string;
  failed_checks_json: string;
  conflicting: number;
  review: string | null;
  remarks_seen: number;
  remarks_now: number;
  pending_entry: string | null;
  needs: string | null;
  ended_at: string | null;
  copy_generation: number | null;
  repository: string | null;
  associated_head_sha: string | null;
}

export interface PullRequestWatcherDeps {
  db: Db;
  now(): string;
  timers: Scheduler;
  getSession(sessionId: string): Promise<WorkSession | null>;
  addEntry(sessionId: string, entry: NewSessionEntry): Promise<SessionResult>;
  dismissEntry(
    sessionId: string,
    entryId: string,
    reason: 'newer_push' | 'base_changed' | 'watch_ended',
  ): Promise<boolean>;
  read(sessionId: string): Promise<void | boolean>;
  branch(sessionId: string): Promise<string | null>;
  queued(sessionId: string): void;
  body?(
    sessionId: string,
    target: { number: number; repo: string; base: string; branch: string; headSha: string },
  ): void;
}

export function watchedChecks(pr: WatchedPr): WatchedCheck[] {
  return currentChecks(pr.statusCheckRollup ?? []).map((check) => ({
    name: check.name ?? check.context ?? 'check',
    url: check.detailsUrl || check.targetUrl || null,
    failed: checkFailed(check),
  }));
}

const remarksOf = (pr: WatchedPr) => (pr.comments?.length ?? 0) + (pr.reviews?.length ?? 0);
const reviewOf = (pr: WatchedPr) =>
  pr.reviewDecision === 'APPROVED' || pr.reviewDecision === 'CHANGES_REQUESTED'
    ? pr.reviewDecision
    : null;
const sameCopy = (row: Row, context: PullRequestWatchContext) =>
  row.branch === context.branch &&
  row.copy_generation === context.copyGeneration &&
  row.repository === context.repo;
const repoFromPrUrl = (url: string) => {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/\d+(?:[/?#].*)?$/i.exec(
      url.trim(),
    );
  return match?.[1] && match[2] ? `${match[1]}/${match[2]}`.toLowerCase() : null;
};
const watchState = (row: Row): PullRequestWatchState => ({
  headSha: row.head_sha,
  failedChecks: JSON.parse(row.failed_checks_json) as string[],
  conflicting: row.conflicting === 1,
});

export class PullRequestWatcher {
  private readonly deps: PullRequestWatcherDeps;
  private readonly comments: CommentWatches;
  private cancelSweep: (() => void) | null = null;
  private closed = false;
  private readonly turns = new Map<string, Promise<void>>();

  constructor(deps: PullRequestWatcherDeps) {
    this.deps = deps;
    this.comments = new CommentWatches(deps);
  }

  commentWatchStartedAt(sessionId: string, context: PullRequestWatchContext, number: number) {
    const row = this.row(sessionId);
    return row && row.number === number && sameCopy(row, context)
      ? this.comments.startedAt(row)
      : null;
  }

  commentHistory(session: WorkSession) {
    return this.comments.read(session, this.row(session.sessionId));
  }

  setCommentWatch(session: WorkSession, number: number, enabled: boolean) {
    return this.inTurn(session.sessionId, async () => {
      const row = this.row(session.sessionId);
      const latest = await this.deps.getSession(session.sessionId);
      if (
        !row ||
        row.ended_at ||
        row.number !== number ||
        !latest ||
        (enabled &&
          (latest.archivedAt ||
            latest.reviewPrOrigin ||
            (await this.deps.branch(session.sessionId)) !== row.branch))
      )
        return null;
      await this.comments.set(row, latest, enabled);
      return this.commentHistory(latest);
    });
  }

  observe(
    sessionId: string,
    context: PullRequestWatchContext,
    prs: readonly WatchedPr[],
    source: 'screen' | 'server',
    chosen?: WatchedPr | null,
    comments?: CommentRead,
  ): Promise<{ source: string; at: string } | undefined> {
    return this.inTurn(sessionId, () =>
      this.transition(sessionId, context, prs, source, chosen, comments),
    );
  }

  leave(sessionId: string, branch: string | null): Promise<void> {
    return this.inTurn(sessionId, async () => {
      if ((await this.deps.branch(sessionId)) !== branch || this.closed) return;
      const row = this.row(sessionId);
      if (row && !row.ended_at && row.branch !== branch) await this.end(row, 'branch_changed');
    });
  }

  archive(sessionId: string): Promise<void> {
    return this.inTurn(sessionId, async () => {
      const row = this.row(sessionId);
      if (row && !row.ended_at) await this.end(row, 'session_archived');
    });
  }

  canStart(sessionId: string, entryId: string, wake: { number: number; headSha: string }) {
    return this.inTurn(sessionId, async () => {
      if (this.closed) return false;
      const row = this.row(sessionId);
      if (row && !row.ended_at && row.number === wake.number && row.head_sha === wake.headSha) {
        if (row.branch === (await this.deps.branch(sessionId))) return !this.closed;
        await this.end(row, 'branch_changed');
      }
      const entry = (await this.deps.getSession(sessionId))?.entries.find(
        (e) => e.entryId === entryId,
      );
      if (
        entry?.state === 'queued' &&
        (await this.deps.dismissEntry(
          sessionId,
          entryId,
          row && !row.ended_at && row.number === wake.number && row.head_sha !== wake.headSha
            ? 'newer_push'
            : 'watch_ended',
        ))
      )
        this.deps.queued(sessionId);
      return false;
    });
  }

  private inTurn<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(sessionId) ?? Promise.resolve()).then(work);
    const settled = turn.then(
      () => {},
      () => {},
    );
    this.turns.set(sessionId, settled);
    void settled.then(() => {
      if (this.turns.get(sessionId) === settled) this.turns.delete(sessionId);
    });
    return turn;
  }

  private async transition(
    sessionId: string,
    context: PullRequestWatchContext,
    prs: readonly WatchedPr[],
    source: 'screen' | 'server',
    chosen?: WatchedPr | null,
    comments?: CommentRead,
  ): Promise<{ source: string; at: string } | undefined> {
    if (this.closed || (await this.deps.branch(sessionId)) !== context.branch) return;
    const session = await this.deps.getSession(sessionId);
    if (this.closed || session?.reviewPrOrigin) return;
    const found = this.row(sessionId);
    const row = found && !found.ended_at ? found : null;
    if (!session || session.archivedAt) {
      if (row) await this.end(row, 'session_archived');
      return;
    }
    const open = chosen === undefined ? (prs.find((pr) => pr.state === 'OPEN') ?? null) : chosen;
    if (!open) {
      const watched =
        found && sameCopy(found, context) ? prs.find((pr) => pr.number === found.number) : null;
      if (watched && watched.url !== found?.url)
        this.deps.db
          .prepare('UPDATE pull_request_watches SET url=? WHERE session_id=?')
          .run(watched.url, sessionId);
      if (row) await this.end(row, row.branch !== context.branch ? 'branch_changed' : 'pr_closed');
      const mergedAt = watched?.mergedAt ? Date.parse(watched.mergedAt) : NaN;
      if (
        watched?.state === 'MERGED' &&
        watched.headRefOid === context.head &&
        found?.associated_head_sha === context.head &&
        Number.isFinite(mergedAt)
      )
        return {
          source: `${context.repo}#${watched.number}:${context.head}`,
          at: new Date(mergedAt).toISOString(),
        };
      return;
    }
    const legacyRepo = row ? repoFromPrUrl(row.url) : null;
    if (
      row?.copy_generation === null &&
      row.repository === null &&
      row.branch === context.branch &&
      row.number === open.number &&
      legacyRepo !== null &&
      legacyRepo === context.repo.toLowerCase()
    ) {
      const head = open.headRefOid === context.head ? context.head : null;
      this.deps.db
        .prepare(`
        UPDATE pull_request_watches SET copy_generation=?, repository=?, associated_head_sha=?
        WHERE session_id=?
      `)
        .run(context.copyGeneration, context.repo, head, sessionId);
      row.copy_generation = context.copyGeneration;
      row.repository = context.repo;
      row.associated_head_sha = head;
    }
    if (!row || !sameCopy(row, context) || row.number !== open.number) {
      if (row)
        await this.end(row, row.branch !== context.branch ? 'branch_changed' : 'pr_replaced');
      this.start(sessionId, context, open);
      return;
    }
    const base = open.baseRefName ?? row.base;
    const current = base !== row.base ? await this.retarget(row, open, base) : row;
    const associatedHead =
      open.headRefOid === context.head ? context.head : current.associated_head_sha;
    const pending = await this.currentPending(current, session, open);
    if (source === 'screen') {
      if (open.headRefOid !== current.head_sha) {
        this.comments.headChanged(current);
        this.deps.db
          .prepare(
            "UPDATE pull_request_watches SET head_sha=?, failed_checks_json='[]', conflicting=0 WHERE session_id=?",
          )
          .run(open.headRefOid, sessionId);
      }
      this.deps.db
        .prepare(
          `UPDATE pull_request_watches SET url=?, associated_head_sha=?, remarks_seen=?, remarks_now=?, review=?, pending_entry=?,
             needs=CASE WHEN needs IN ('review','remarks') THEN NULL ELSE needs END
           WHERE session_id=?`,
        )
        .run(
          open.url,
          associatedHead,
          remarksOf(open),
          remarksOf(open),
          reviewOf(open),
          pending?.entryId ?? null,
          sessionId,
        );
      return;
    }
    await this.evaluate(current, context, open, session, pending, comments);
  }

  private async retarget(row: Row, pr: WatchedPr, base: string): Promise<Row> {
    await this.dismissComments(row, 'base_changed');
    await this.dropPending(row, 'base_changed');
    const baseline = evaluatePullRequestWatch(null, {
      headSha: pr.headRefOid,
      checks: watchedChecks(pr),
      mergeable: pr.mergeable ?? 'UNKNOWN',
    }).next;
    const failed = JSON.stringify(baseline.failedChecks);
    this.deps.db
      .prepare(
        `UPDATE pull_request_watches SET base=?, head_sha=?, failed_checks_json=?, conflicting=?
         WHERE session_id=?`,
      )
      .run(base, baseline.headSha, failed, baseline.conflicting ? 1 : 0, row.session_id);
    return {
      ...row,
      base,
      head_sha: baseline.headSha,
      failed_checks_json: failed,
      conflicting: baseline.conflicting ? 1 : 0,
      pending_entry: null,
    };
  }

  onRunEnded(sessionId: string): Promise<void> {
    return this.refresh(sessionId);
  }

  private async refresh(sessionId: string) {
    if (this.closed) return;
    const session = await this.deps.getSession(sessionId);
    if (this.closed || session?.reviewPrOrigin) return;
    if (!session || session.archivedAt) return this.archive(sessionId);
    const before = this.row(sessionId);
    const startedAt = this.comments.startedAt(before);
    const read = await this.deps.read(sessionId).catch(() => false);
    if (read !== false || !startedAt || !before) return;
    await this.inTurn(sessionId, async () => {
      if (this.closed) return;
      const current = this.row(sessionId);
      if (current?.number === before.number && this.comments.startedAt(current) === startedAt)
        this.comments.failed(current);
    });
  }

  onPersonRequest(sessionId: string) {
    this.deps.db
      .prepare("UPDATE pull_request_watches SET needs=NULL WHERE session_id=? AND needs='no_start'")
      .run(sessionId);
  }

  watched(sessionId: string): { branch: string; number: number } | null {
    const row = this.row(sessionId);
    return row && !row.ended_at ? { branch: row.branch, number: row.number } : null;
  }

  bodyTarget(
    sessionId: string,
  ): { number: number; repo: string; base: string; branch: string } | null {
    const row = this.row(sessionId);
    return row && !row.ended_at && row.repository
      ? { number: row.number, repo: row.repository, base: row.base, branch: row.branch }
      : null;
  }

  wakeLog(sessionId: string, number: number): PullRequestWakeEvent[] {
    const rows = this.deps.db
      .prepare(
        `SELECT number, at, outcome, reason, head_sha, next_head_sha, changes_json, checks_json
           FROM pull_request_wake_events WHERE session_id=? AND number=? ORDER BY event_id DESC`,
      )
      .all(sessionId, number) as WakeRow[];
    return rows.map((row) => ({
      at: row.at,
      number: row.number,
      outcome: row.outcome,
      reason: row.reason,
      headSha: row.head_sha,
      nextHeadSha: row.next_head_sha,
      changes: JSON.parse(row.changes_json) as PullRequestWakeEvent['changes'],
      checks: (JSON.parse(row.checks_json) as string[]).slice(0, WAKE_LOG_CHECKS).map(checkName),
    }));
  }

  resume() {
    this.arm();
  }

  close() {
    this.closed = true;
    this.cancelSweep?.();
    this.cancelSweep = null;
  }

  private row(sessionId: string): Row | null {
    return (
      (this.deps.db
        .prepare('SELECT * FROM pull_request_watches WHERE session_id=?')
        .get(sessionId) as Row | undefined) ?? null
    );
  }

  private start(sessionId: string, context: PullRequestWatchContext, pr: WatchedPr) {
    const baseline = evaluatePullRequestWatch(null, {
      headSha: pr.headRefOid,
      checks: watchedChecks(pr),
      mergeable: pr.mergeable ?? 'UNKNOWN',
    }).next;
    this.deps.db
      .prepare(
        `INSERT OR REPLACE INTO pull_request_watches (session_id, branch, number, url, base,
           head_sha, failed_checks_json, conflicting, review, remarks_seen, remarks_now,
           pending_entry, needs, started_at, ended_at, copy_generation, repository, associated_head_sha)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, ?, ?)`,
      )
      .run(
        sessionId,
        context.branch,
        pr.number,
        pr.url,
        pr.baseRefName ?? context.base,
        baseline.headSha,
        JSON.stringify(baseline.failedChecks),
        baseline.conflicting ? 1 : 0,
        reviewOf(pr),
        remarksOf(pr),
        remarksOf(pr),
        this.deps.now(),
        context.copyGeneration,
        context.repo,
        pr.headRefOid === context.head ? context.head : null,
      );
    this.arm();
  }

  private record(row: Row, number: number, event: WakeRecord) {
    const checks = (event.changes ?? [])
      .flatMap((change) => (change.kind === 'checks_failed' ? change.failed : []))
      .slice(0, WAKE_LOG_CHECKS)
      .map((check) => checkName(check.name));
    this.deps.db
      .prepare(
        `INSERT INTO pull_request_wake_events (session_id, number, at, outcome, reason, head_sha,
           next_head_sha, changes_json, checks_json, entry_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.session_id,
        number,
        this.deps.now(),
        event.outcome,
        event.reason,
        event.headSha,
        event.nextHeadSha ?? null,
        JSON.stringify((event.changes ?? []).map((change) => change.kind)),
        JSON.stringify(checks),
        event.entryId ?? null,
      );
    this.deps.db
      .prepare(
        `DELETE FROM pull_request_wake_events WHERE session_id=? AND event_id NOT IN (
           SELECT event_id FROM pull_request_wake_events WHERE session_id=?
           ORDER BY event_id DESC LIMIT ?)`,
      )
      .run(row.session_id, row.session_id, WAKE_LOG_KEPT);
  }

  private async dismissComments(row: Row, reason: 'watch_ended' | 'base_changed') {
    if (!row.comment_watch_json) return;
    const session = await this.deps.getSession(row.session_id);
    if (session) await this.comments.dismiss(row, session, reason, row.pending_entry);
  }

  private async end(row: Row, reason: EndReason) {
    await this.dismissComments(row, 'watch_ended');
    await this.dropPending(row, reason);
    this.deps.db.transaction(() => {
      this.comments.end(row, reason);
      this.deps.db
        .prepare('UPDATE pull_request_watches SET ended_at=?, needs=NULL WHERE session_id=?')
        .run(this.deps.now(), row.session_id);
    })();
  }

  private async dropPending(row: Row, reason: EndReason | 'base_changed') {
    if (!row.pending_entry) return;
    const session = await this.deps.getSession(row.session_id);
    const entry = session?.entries.find((item) => item.entryId === row.pending_entry);
    if (
      entry?.state === 'queued' &&
      (await this.deps.dismissEntry(
        row.session_id,
        entry.entryId,
        reason === 'base_changed' ? reason : 'watch_ended',
      ))
    ) {
      this.record(row, row.number, {
        outcome: 'discarded',
        reason,
        headSha: entry.pullRequest?.headSha ?? row.head_sha,
        entryId: entry.entryId,
      });
    }
    this.deps.db
      .prepare('UPDATE pull_request_watches SET pending_entry=NULL WHERE session_id=?')
      .run(row.session_id);
  }

  private async currentPending(row: Row, session: WorkSession, pr: WatchedPr) {
    if (pr.headRefOid !== row.head_sha)
      await this.comments.dismiss(row, session, 'newer_push', row.pending_entry);
    let pending = row.pending_entry
      ? (session.entries.find((item) => item.entryId === row.pending_entry) ?? null)
      : null;
    if (pending && pending.state !== 'queued') pending = null;
    if (pending && pending.pullRequest?.headSha !== pr.headRefOid) {
      if (await this.deps.dismissEntry(row.session_id, pending.entryId, 'newer_push'))
        this.record(row, pr.number, {
          outcome: 'discarded',
          reason: 'newer_push',
          headSha: pending.pullRequest?.headSha ?? row.head_sha,
          nextHeadSha: pr.headRefOid,
          entryId: pending.entryId,
        });
      pending = null;
    }
    return pending;
  }

  private async evaluate(
    row: Row,
    context: PullRequestWatchContext,
    pr: WatchedPr,
    session: WorkSession,
    pending: WorkSession['entries'][number] | null,
    comments?: CommentRead,
  ) {
    const observation = {
      headSha: pr.headRefOid,
      checks: watchedChecks(pr),
      mergeable: pr.mergeable ?? 'UNKNOWN',
    };
    const report = evaluatePullRequestWatch(watchState(row), observation);
    let batch = this.comments.inspect(row, pr, report.changes.length > 0, comments);
    let pendingEntry = pending?.entryId ?? null;
    let needs = row.needs;
    const seen = { headSha: pr.headRefOid, changes: report.changes };
    if (report.changes.length > 0 && pending)
      this.record(row, pr.number, {
        ...seen,
        outcome: 'skipped',
        reason: 'pending_wake',
        entryId: pending.entryId,
      });
    if (report.changes.length > 0 && !pending) {
      const entry = pullRequestWakeEntry(session, {
        number: pr.number,
        headSha: pr.headRefOid,
        text: pullRequestWakeText({
          number: pr.number,
          url: pr.url,
          base: pr.baseRefName ?? row.base,
          headSha: pr.headRefOid,
          changes: report.changes,
        }),
      });
      if (!entry) {
        needs = 'no_start';
        this.record(row, pr.number, { ...seen, outcome: 'skipped', reason: 'no_start' });
      } else {
        const saved = await this.deps.addEntry(
          row.session_id,
          batch ? attachRemarks(entry, batch) : entry,
        );
        if (!saved.ok) return;
        pendingEntry = saved.session.entries.at(-1)?.entryId ?? null;
        if (batch && pendingEntry) {
          this.comments.finish(row, pr.headRefOid, batch, pendingEntry);
          batch = null;
        }
        this.record(row, pr.number, {
          ...seen,
          outcome: 'woke',
          reason: 'new_change',
          entryId: pendingEntry,
        });
        this.deps.queued(row.session_id);
      }
    }
    if (batch) {
      const entry = pullRequestWakeEntry(session, {
        number: pr.number,
        headSha: pr.headRefOid,
        text: `Note from Corral, not from the person: review the attached feedback on pull request #${pr.number} (${pr.url}) in the context of the current task.`,
      });
      if (entry) {
        const saved = await this.deps.addEntry(row.session_id, attachRemarks(entry, batch));
        if (saved.ok) {
          this.comments.finish(row, pr.headRefOid, batch, saved.session.entries.at(-1)!.entryId);
          this.deps.queued(row.session_id);
        }
      } else {
        needs = 'no_start';
        this.comments.finish(row, pr.headRefOid, batch);
      }
    }
    const review = reviewOf(pr);
    const remarks = remarksOf(pr);
    if (review !== row.review && review !== null && needs === null) needs = 'review';
    if (remarks > row.remarks_seen && needs === null) needs = 'remarks';
    this.deps.db.transaction(() => {
      const current = this.row(row.session_id);
      if (
        !current ||
        current.ended_at ||
        current.number !== pr.number ||
        !sameCopy(current, context)
      )
        return;
      this.deps.db
        .prepare(
          `UPDATE pull_request_watches SET url=?, base=?, associated_head_sha=?, head_sha=?, failed_checks_json=?, conflicting=?,
           review=?, remarks_now=?, pending_entry=?, needs=? WHERE session_id=?`,
        )
        .run(
          pr.url,
          pr.baseRefName ?? row.base,
          pr.headRefOid === context.head ? context.head : current.associated_head_sha,
          report.next.headSha,
          JSON.stringify(report.next.failedChecks),
          report.next.conflicting ? 1 : 0,
          review,
          remarks,
          pendingEntry,
          needs,
          row.session_id,
        );
    })();
    try {
      this.deps.body?.(row.session_id, {
        number: pr.number,
        repo: context.repo,
        base: pr.baseRefName ?? row.base,
        branch: context.branch,
        headSha: pr.headRefOid,
      });
    } catch {
      return;
    }
  }

  private arm() {
    if (this.closed || this.cancelSweep) return;
    const active = this.deps.db
      .prepare(
        'SELECT count(*) AS n FROM pull_request_watches w JOIN work_sessions s ON s.id=w.session_id WHERE w.ended_at IS NULL AND s.review_pr_origin_json IS NULL',
      )
      .get() as { n: number };
    if (!active.n) return;
    this.cancelSweep = this.deps.timers.after(PULL_REQUEST_SWEEP_MS, () => {
      this.cancelSweep = null;
      void this.sweep();
    });
  }

  private async sweep() {
    const rows = this.deps.db
      .prepare(
        'SELECT session_id FROM pull_request_watches w JOIN work_sessions s ON s.id=w.session_id WHERE w.ended_at IS NULL AND s.review_pr_origin_json IS NULL',
      )
      .all() as { session_id: string }[];
    for (const row of rows) await this.refresh(row.session_id);
    this.arm();
  }
}

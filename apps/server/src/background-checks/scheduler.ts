import { randomUUID } from 'node:crypto';
import { PARSER_VERSION } from '@corral/code-intelligence';
import type { CheckQueueReason, Clock, Scheduler, WorkCheck, WorkRequest } from '@corral/contracts';
import { StructuralPair, VerificationReport } from '@corral/contracts';
import { comparableVerifications, verificationReason } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { type RunEvidenceRow, retainedRunStart } from '../files/run-end-evidence.ts';
import type {
  BackgroundCheckEnd,
  BackgroundCheckEntry,
  BackgroundCheckPlan,
  WorkspaceService,
} from '../files/service.ts';
import type { AutomaticCapture } from '../proof-brief/auto-capture.ts';
import {
  directRunTree,
  isBaseCheck,
  queueReason,
  repeatedRunTree,
  resolvedChecks,
} from './queue-read.ts';
import type { ScanTarget } from './scan-trees.ts';

const SETTLE_MS = 3000;

const replaceBaseCheck = `ON CONFLICT(session_id,tree,command_id,config_revision) DO UPDATE SET
  id=excluded.id, run_id=excluded.run_id, state='waiting', attempts=0,
  reason=NULL, verification_id=NULL, fingerprint=excluded.fingerprint,
  enqueued_at=excluded.enqueued_at, updated_at=excluded.updated_at
  WHERE ${isBaseCheck('background_checks')}`;

interface QueueRow {
  id: string;
  session_id: string;
  run_id: string | null;
  tree: string;
  command_id: string;
  config_revision: number;
  attempts: number;
  base_for: string | null;
}

export interface BackgroundCheckOptions {
  db: Db;
  files: Pick<
    WorkspaceService,
    | 'scanStructural'
    | 'automaticChecks'
    | 'planBackgroundCheck'
    | 'retainedDirectory'
    | 'backgroundCheckSlots'
    | 'stopBackgroundChecks'
  >;
  clock: Clock;
  timers: Scheduler;
  liveRuns: () => boolean;
  newId?: () => string;
}

export class BackgroundChecks {
  private readonly db: Db;
  private readonly files: BackgroundCheckOptions['files'];
  private readonly clock: Clock;
  private readonly timers: Scheduler;
  private readonly liveRuns: () => boolean;
  private readonly newId: () => string;
  private readonly enqueuing = new Map<string, Promise<void>>();
  private readonly comparisons = new Set<() => void>();
  private captures?: AutomaticCapture;
  private draining = false;
  private again = false;
  private held = false;
  private closed = false;
  private scan?: { controller: AbortController; done: Promise<void> };

  constructor(options: BackgroundCheckOptions) {
    this.db = options.db;
    this.files = options.files;
    this.clock = options.clock;
    this.timers = options.timers;
    this.liveRuns = options.liveRuns;
    this.newId = options.newId ?? (() => 'bgcheck_' + randomUUID().replaceAll('-', ''));
  }

  start(captures?: AutomaticCapture) {
    this.captures = captures;
    this.db
      .prepare(
        "UPDATE structural_scans SET state='waiting',attempt=attempt+1 WHERE state='running'",
      )
      .run();
    this.db
      .prepare("UPDATE structural_scans SET state='skipped' WHERE state='waiting' AND parser<>?")
      .run(PARSER_VERSION);
    this.db
      .prepare(
        "UPDATE background_checks SET state='waiting', reason=NULL, verification_id=NULL, attempts=attempts+1, updated_at=? WHERE state='running'",
      )
      .run(this.clock.nowIso());
    this.kick();
  }

  runEnded(runId: string) {
    if (this.enqueuing.has(runId)) return;
    const queued = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.enqueue(runId))
      .finally(() => {
        this.enqueuing.delete(runId);
        this.kick();
      });
    this.enqueuing.set(runId, queued);
    void queued.catch(() => {});
  }

  waitForQueue(runId: string) {
    return this.enqueuing.get(runId);
  }

  compareStart(work: WorkRequest) {
    const controller = new AbortController();
    return {
      result: this.startVerdicts(work, controller.signal),
      cancel: () => controller.abort(),
    };
  }

  private async startVerdicts(work: WorkRequest, signal: AbortSignal) {
    const { currentRunId: runId, sessionId } = work;
    const verdicts = new Map<string, 'pass' | 'fail'>();
    if (!sessionId || !work.target?.tree) return verdicts;
    this.runEnded(runId);
    try {
      await this.waitForQueue(runId);
    } catch (error) {
      if (error instanceof Error && error.name === 'SqliteError') throw error;
      return verdicts;
    }
    if (signal.aborted || this.closed) return verdicts;
    const row = this.db
      .prepare<[string, string, string], RunEvidenceRow>(
        `WITH RECURSIVE starts(id) AS (
           VALUES (?)
           UNION ALL
           SELECT json_extract(w.record_json,'$.runIds[0]') FROM starts
           JOIN run_interruptions i ON i.successor_run_id=starts.id AND i.status='continued'
           JOIN runs r ON r.id=i.source_run_id
           JOIN work_requests w ON w.request_id=r.request_id
         )
         SELECT first.* FROM starts JOIN result_run_targets first ON first.run_id=starts.id
         JOIN result_run_targets current
           ON current.session_id=first.session_id AND current.copy_identity=first.copy_identity
         WHERE first.session_id=? AND current.run_id=?
           AND NOT EXISTS (SELECT 1 FROM run_interruptions WHERE successor_run_id=starts.id)`,
      )
      .get(work.runIds[0]!, sessionId, runId);
    if (!row) return verdicts;
    const tree = await retainedRunStart(
      this.db,
      row,
      this.files.retainedDirectory(sessionId, row.original_id),
    );
    if (!tree || signal.aborted || this.closed) return verdicts;
    const failures =
      work.checks?.filter((check) => check.runId === runId && check.verdict === 'fail') ?? [];
    await Promise.all(
      failures.map(async (check) => {
        if (!check.tree || !check.configRevision || !check.verificationId) return;
        if (check.tree === tree) {
          verdicts.set(check.commandId, 'fail');
          return;
        }
        const head = await this.settledCheck(sessionId, check, check.tree, signal);
        if (!head || signal.aborted || this.closed) return;
        if (this.compareFailure(head, tree)) this.kick();
        const base = await this.settledCheck(sessionId, check, tree, signal);
        if (!base || signal.aborted || this.closed) return;
        const reports = this.db
          .prepare<[string, string], { base: string; head: string }>(
            `WITH ${resolvedChecks}
          SELECT json_set(b.report_json,'$.output.text','') base, json_set(h.report_json,'$.output.text','') head
          FROM resolved_checks q
          JOIN verifications b ON b.id=q.verification_id AND b.tree=q.tree AND b.session_id=q.session_id
          JOIN verifications h ON h.id=? AND h.session_id=q.session_id AND h.command_id=q.command_id
            AND json_extract(h.command_json,'$.argv','$.timeoutMs','$.preparation')=json_extract(b.command_json,'$.argv','$.timeoutMs','$.preparation')
          WHERE q.id=? AND q.state='done'`,
          )
          .get(check.verificationId, base);
        if (!reports) return;
        const before = VerificationReport.safeParse(JSON.parse(reports.base)).data;
        const after = VerificationReport.safeParse(JSON.parse(reports.head)).data;
        if (
          !before ||
          !after ||
          after.verdict !== 'fail' ||
          [before, after].some(
            (r) =>
              r.state !== 'completed' ||
              !r.targetUnchanged ||
              !r.cleanupConfirmed ||
              verificationReason(r),
          ) ||
          !comparableVerifications({ report: before }, { report: after })
        )
          return;
        if (before.verdict === 'pass' || before.verdict === 'fail')
          verdicts.set(check.commandId, before.verdict);
      }),
    );
    return verdicts;
  }

  private settledCheck(sessionId: string, check: WorkCheck, tree: string, signal: AbortSignal) {
    const read = this.db.prepare<
      [string, string, string, number, string],
      { id: string; state: string }
    >(
      `WITH ${resolvedChecks}
       SELECT id,state FROM resolved_checks WHERE session_id=? AND tree=? AND command_id=? AND config_revision=?
       ORDER BY run_id=? DESC, seq DESC LIMIT 1`,
    );
    return new Promise<string | null>((resolve) => {
      const inspect = () => {
        const row =
          !this.closed && !signal.aborted
            ? read.get(sessionId, tree, check.commandId, check.configRevision!, check.runId)
            : null;
        if (row?.state === 'waiting' || row?.state === 'running') return;
        this.comparisons.delete(inspect);
        signal.removeEventListener('abort', inspect);
        resolve(row?.state === 'done' ? row.id : null);
      };
      this.comparisons.add(inspect);
      signal.addEventListener('abort', inspect);
      inspect();
    });
  }

  runStarted() {
    this.scan?.controller.abort();
  }

  async pause() {
    this.held = true;
    this.scan?.controller.abort();
    const stopped = this.files.stopBackgroundChecks();
    this.guarded(() => this.requeue(stopped.map((check) => check.id)));
    if (!stopped.length && !this.scan) return;
    let cancel = () => {};
    await Promise.race([
      Promise.allSettled([...stopped.map((check) => check.completion), this.scan?.done]),
      new Promise<void>((resolve) => {
        cancel = this.timers.after(SETTLE_MS, resolve);
      }),
    ]);
    cancel();
  }

  resume() {
    this.held = false;
    this.kick();
  }

  async close() {
    this.closed = true;
    for (const inspect of this.comparisons) inspect();
    this.scan?.controller.abort();
    await Promise.allSettled([this.scan?.done, this.captures?.close(), ...this.enqueuing.values()]);
  }

  private get stopped() {
    return this.held || this.closed;
  }

  kick() {
    void this.drain().catch(() => {});
  }

  private guarded(write: () => void) {
    if (this.closed) return;
    try {
      write();
    } catch {}
  }

  private async enqueue(runId: string) {
    if (this.closed) return;
    const checks = await this.files.automaticChecks(runId);
    if (!checks || this.closed) return;
    if (this.db.prepare('SELECT 1 FROM run_check_revisions WHERE run_id=?').get(runId)) return;
    const prior = this.db.prepare(
      'SELECT 1 FROM background_checks WHERE session_id=? AND tree=? AND command_id=? AND config_revision=?',
    );
    const entries: { id: string; commandId: string; plan: BackgroundCheckPlan | null }[] = [];
    for (const commandId of checks.commandIds) {
      const id = this.newId();
      const plan =
        checks.tree && prior.get(checks.sessionId, checks.tree, commandId, checks.revision)
          ? await this.plan({
              id,
              runId,
              commandId,
              tree: checks.tree,
              sessionId: checks.sessionId,
              revision: checks.revision,
              attempt: 0,
              baseFor: null,
            })
          : null;
      if (this.closed) return;
      entries.push({ id, commandId, plan });
    }
    const now = this.clock.nowIso();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO background_checks
        (id, session_id, run_id, tree, command_id, config_revision, fingerprint, state, reason, enqueued_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ${replaceBaseCheck}`,
    );
    this.db
      .transaction(() => {
        if (checks.structural) {
          const target = checks.structural;
          this.db
            .prepare(`INSERT OR IGNORE INTO structural_scans
             (id,session_id,run_id,binding_id,generation,base_tree,head_tree,parser,state)
             VALUES (?,?,?,?,?,?,?,?,'waiting')`)
            .run(
              this.newId(),
              target.sessionId,
              runId,
              target.bindingId,
              target.generation,
              target.baseTree,
              target.headTree,
              PARSER_VERSION,
            );
        }
        const selected = this.db
          .prepare(
            'INSERT OR IGNORE INTO run_check_revisions (run_id, config_revision) VALUES (?, ?)',
          )
          .run(runId, checks.revision);
        if (!selected.changes) return;
        for (const { id, commandId, plan } of entries) {
          const enqueue = (tree: string) =>
            insert.run(
              id,
              checks.sessionId,
              runId,
              tree,
              commandId,
              checks.revision,
              plan && 'fingerprint' in plan ? plan.fingerprint : null,
              checks.tree ? 'waiting' : 'skipped',
              checks.tree ? null : 'direct_mode',
              now,
              now,
            );
          if (!enqueue(checks.tree ?? directRunTree(runId)).changes && checks.tree)
            enqueue(repeatedRunTree(runId));
          if (plan && !('start' in plan)) this.finishPlan(id, plan);
        }
      })
      .immediate();
  }

  private async drain() {
    if (this.stopped) return;
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = true;
    try {
      do {
        this.again = false;
        await this.pass();
      } while (this.again && !this.stopped);
    } finally {
      this.draining = false;
      for (const inspect of this.comparisons) inspect();
    }
  }

  private async pass() {
    this.beginScan();
    this.captures?.pass(false);
    const waiting = this.db
      .prepare<[], QueueRow>(
        `WITH ${resolvedChecks}
         SELECT q.*, h.verification_id base_for FROM resolved_checks q
          LEFT JOIN result_run_targets t ON t.run_id=q.run_id AND t.end_tree<>q.tree
          LEFT JOIN resolved_checks h ON h.run_id=t.run_id AND h.tree=t.end_tree
            AND h.command_id=q.command_id AND h.config_revision=q.config_revision
          WHERE q.state='waiting' ORDER BY base_for IS NOT NULL, q.enqueued_at, q.seq`,
      )
      .all();
    for (const row of waiting) {
      if (this.stopped) return;
      const blocked = this.blocked();
      if (blocked) return this.wait(blocked);
      await this.begin(row);
    }
    if (
      !this.stopped &&
      this.captures &&
      !this.enqueuing.size &&
      !this.blocked() &&
      !this.db.prepare("SELECT 1 FROM background_checks WHERE state IN ('running','waiting')").get()
    )
      this.captures.pass(true);
  }

  private beginScan() {
    if (this.stopped || this.scan || this.liveRuns()) return;
    const target = this.db
      .prepare<
        [string],
        ScanTarget & { id: string; attempt: number }
      >(`SELECT id,run_id runId,session_id sessionId,binding_id bindingId,
      generation,base_tree baseTree,head_tree headTree,attempt FROM structural_scans WHERE state='waiting' AND parser=? ORDER BY rowid LIMIT 1`)
      .get(PARSER_VERSION);
    if (!target) return;
    const claim = this.db
      .prepare(
        "UPDATE structural_scans SET state='running' WHERE id=? AND state='waiting' AND attempt=?",
      )
      .run(target.id, target.attempt);
    if (!claim.changes) return;
    const controller = new AbortController();
    const done = this.files
      .scanStructural(target, controller.signal)
      .then((pair) => {
        if (!pair) return null;
        return StructuralPair.parse({
          ...pair,
          baseTree: target.baseTree,
          headTree: target.headTree,
          sourceId: target.id,
          recordedAt: this.clock.nowIso(),
        });
      })
      .catch(() => null)
      .then((pair) => {
        const suspended = controller.signal.aborted || this.stopped || this.liveRuns();
        this.db
          .prepare(`UPDATE structural_scans SET state=?,result_json=?,attempt=attempt+?
        WHERE id=? AND state='running' AND attempt=?`)
          .run(
            suspended ? 'waiting' : pair ? 'done' : 'skipped',
            suspended || !pair ? null : JSON.stringify(pair),
            Number(suspended),
            target.id,
            target.attempt,
          );
      })
      .finally(() => {
        delete this.scan;
        this.kick();
      });
    this.scan = { controller, done };
    void done.catch(() => {});
  }

  private blocked(): CheckQueueReason | null {
    const free = this.files.backgroundCheckSlots();
    if (free <= 0) return 'slots_held';
    return free === 1 && this.liveRuns() ? 'run_live' : null;
  }

  private wait(reason: CheckQueueReason) {
    this.db
      .prepare(
        "UPDATE background_checks SET reason=?, updated_at=? WHERE state='waiting' AND reason IS NOT ?",
      )
      .run(reason, this.clock.nowIso(), reason);
  }

  private settle(
    id: string,
    state: 'done' | 'skipped' | 'running',
    more: {
      reason?: CheckQueueReason;
      missingCommand?: string;
      verificationId?: string;
      fingerprint?: string;
    },
  ) {
    this.db
      .prepare(
        `UPDATE background_checks SET state=?, reason=?, verification_id=?,
          fingerprint=coalesce(?, fingerprint), updated_at=? WHERE id=? AND state='waiting'`,
      )
      .run(
        state,
        queueReason(more.reason ?? null, more.missingCommand),
        more.verificationId ?? null,
        more.fingerprint ?? null,
        this.clock.nowIso(),
        id,
      );
  }

  private compareFailure(id: string, startTree: string | null = null) {
    const now = this.clock.nowIso();
    const queued = this.db
      .prepare(`
      WITH ${resolvedChecks}
      INSERT OR IGNORE INTO background_checks
        (id, session_id, run_id, tree, command_id, config_revision, state, enqueued_at, updated_at)
      SELECT ?, q.session_id, q.run_id, coalesce(?,w.base_tree), q.command_id, q.config_revision, 'waiting', ?, ?
      FROM resolved_checks q JOIN verifications v ON v.id=q.verification_id
      JOIN result_run_targets t ON t.run_id=q.run_id AND t.end_tree=q.tree
      JOIN session_worktrees w ON w.session_id=q.session_id AND w.removed_at IS NULL
        AND w.copy_generation=json_extract(t.target_json,'$.copyGeneration')
        AND w.binding_id=json_extract(t.target_json,'$.bindingId')
      WHERE q.id=? AND q.state='done' AND coalesce(?,w.base_tree)<>q.tree
        AND json_extract(v.report_json,'$.state')='completed' AND json_extract(v.report_json,'$.verdict')='fail'
      ${replaceBaseCheck} AND background_checks.state IN ('done','skipped') AND ? IS NULL`)
      .run(this.newId(), startTree, now, now, id, startTree, startTree);
    if (queued.changes) this.again = true;
    return queued.changes;
  }

  private requeue(verificationIds: string[]) {
    const back = this.db.prepare(
      "UPDATE background_checks SET state='waiting', reason=NULL, verification_id=NULL, attempts=attempts+1, updated_at=? WHERE state='running' AND verification_id=?",
    );
    const now = this.clock.nowIso();
    for (const id of verificationIds) back.run(now, id);
  }

  private plan(entry: BackgroundCheckEntry) {
    return this.files
      .planBackgroundCheck(entry)
      .catch((): BackgroundCheckPlan => ({ skip: 'start_failed' }));
  }

  private finishPlan(id: string, plan: Exclude<BackgroundCheckPlan, { start: unknown }>) {
    if ('skip' in plan)
      return this.settle(id, 'skipped', {
        reason: plan.skip,
        missingCommand: plan.missingCommand,
      });
    this.settle(id, 'done', { verificationId: plan.reuse, fingerprint: plan.fingerprint });
    this.compareFailure(id);
  }

  private async begin(row: QueueRow) {
    if (!row.run_id || !row.tree) return this.settle(row.id, 'skipped', { reason: 'start_failed' });
    const plan = await this.plan({
      id: row.id,
      attempt: row.attempts,
      sessionId: row.session_id,
      runId: row.run_id,
      tree: row.tree,
      commandId: row.command_id,
      revision: row.config_revision,
      baseFor: row.base_for,
    });
    if (this.closed) return;
    if (!('start' in plan)) return this.finishPlan(row.id, plan);
    if (this.stopped) return;
    if (
      this.db
        .prepare(`WITH ${resolvedChecks}
        SELECT 1 FROM resolved_checks WHERE state='running' AND session_id=? AND tree=?
          AND command_id=? AND config_revision=? AND fingerprint=?`)
        .get(row.session_id, row.tree, row.command_id, row.config_revision, plan.fingerprint)
    )
      return;
    const blocked = this.blocked();
    if (blocked) return this.wait(blocked);
    let started: ReturnType<typeof plan.start>;
    try {
      started = plan.start();
    } catch {
      return this.settle(row.id, 'skipped', { reason: 'start_failed' });
    }
    this.settle(row.id, 'running', {
      verificationId: started.id,
      fingerprint: plan.fingerprint,
    });
    void started.completion.then((end) => this.ended(row.id, started.id, end));
  }

  private ended(rowId: string, verificationId: string, end: BackgroundCheckEnd) {
    this.guarded(() => {
      if (end.report?.state === 'cancelled') this.requeue([verificationId]);
      else
        this.db
          .prepare(
            `UPDATE background_checks SET state=?, reason=?, verification_id=?, updated_at=?
              WHERE id=? AND state='running' AND verification_id=?`,
          )
          .run(
            end.skip ? 'skipped' : 'done',
            queueReason(end.skip, end.missingCommand),
            end.report ? verificationId : null,
            this.clock.nowIso(),
            rowId,
            verificationId,
          );
      if (
        end.report?.state === 'completed' &&
        end.report.verdict === 'fail' &&
        !verificationReason(end.report)
      )
        this.compareFailure(rowId);
    });
    this.kick();
  }
}

import { randomUUID } from 'node:crypto';
import { PARSER_VERSION } from '@corral/code-intelligence';
import type { CheckQueueReason, Clock, Scheduler } from '@corral/contracts';
import { StructuralPair } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import type {
  BackgroundCheckEnd,
  BackgroundCheckEntry,
  BackgroundCheckPlan,
  WorkspaceService,
} from '../files/service.ts';
import { directRunTree, isBaseCheck, queueReason } from './queue-read.ts';
import type { ScanTarget } from './scan-trees.ts';

const SETTLE_MS = 3000;

const replaceBaseCheck = `ON CONFLICT(session_id,tree,command_id,config_revision) DO UPDATE SET
  id=excluded.id, run_id=excluded.run_id, state='waiting', attempts=0,
  reason=NULL, verification_id=NULL, fingerprint=NULL,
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

  start() {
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
    this.scan?.controller.abort();
    await Promise.allSettled([this.scan?.done, ...this.enqueuing.values()]);
  }

  private get stopped() {
    return this.held || this.closed;
  }

  private kick() {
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
    const required = new Set(
      this.db
        .prepare<[string], string>(
          `SELECT c.value FROM runs r, json_each(r.snapshot_json, '$.checks.checkIds') c
           WHERE r.id=? AND json_type(r.snapshot_json, '$.meetingHandoff')='object'`,
        )
        .pluck()
        .all(runId),
    );
    const now = this.clock.nowIso();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO background_checks
        (id, session_id, run_id, tree, command_id, config_revision, state, reason, enqueued_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        for (const commandId of checks.commandIds) {
          if (required.has(commandId)) continue;
          insert.run(
            this.newId(),
            checks.sessionId,
            runId,
            checks.tree ?? directRunTree(runId),
            commandId,
            checks.revision,
            checks.tree ? 'waiting' : 'skipped',
            checks.tree ? null : 'direct_mode',
            now,
            now,
          );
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
    }
  }

  private async pass() {
    this.beginScan();
    const waiting = this.db
      .prepare<[], QueueRow>(
        `SELECT q.*, h.verification_id base_for FROM background_checks q
          LEFT JOIN result_run_targets t ON t.run_id=q.run_id AND t.end_tree<>q.tree
          LEFT JOIN background_checks h ON h.run_id=t.run_id AND h.tree=t.end_tree
            AND h.command_id=q.command_id AND h.config_revision=q.config_revision
          WHERE q.state='waiting' ORDER BY base_for IS NOT NULL, q.enqueued_at, q.rowid`,
      )
      .all();
    for (const row of waiting) {
      if (this.stopped) return;
      const blocked = this.blocked();
      if (blocked) return this.wait(blocked);
      await this.begin(row);
    }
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

  private compareFailure(id: string) {
    const now = this.clock.nowIso();
    const queued = this.db
      .prepare(`
      INSERT OR IGNORE INTO background_checks
        (id, session_id, run_id, tree, command_id, config_revision, state, enqueued_at, updated_at)
      SELECT ?, q.session_id, q.run_id, w.base_tree, q.command_id, q.config_revision, 'waiting', ?, ?
      FROM background_checks q JOIN verifications v ON v.id=q.verification_id
      JOIN result_run_targets t ON t.run_id=q.run_id AND t.end_tree=q.tree
      JOIN session_worktrees w ON w.session_id=q.session_id AND w.removed_at IS NULL
        AND w.copy_generation=json_extract(t.target_json,'$.copyGeneration')
        AND w.binding_id=json_extract(t.target_json,'$.bindingId')
      WHERE q.id=? AND q.state='done' AND w.base_tree<>q.tree
        AND json_extract(v.report_json,'$.state')='completed' AND json_extract(v.report_json,'$.verdict')='fail'
      ${replaceBaseCheck} AND background_checks.state IN ('done','skipped')`)
      .run(this.newId(), now, now, id);
    if (queued.changes) this.again = true;
  }

  private requeue(verificationIds: string[]) {
    const back = this.db.prepare(
      "UPDATE background_checks SET state='waiting', reason=NULL, verification_id=NULL, attempts=attempts+1, updated_at=? WHERE state='running' AND verification_id=?",
    );
    const now = this.clock.nowIso();
    for (const id of verificationIds) back.run(now, id);
  }

  private async begin(row: QueueRow) {
    if (!row.run_id) return this.settle(row.id, 'skipped', { reason: 'start_failed' });
    const entry: BackgroundCheckEntry = {
      id: row.id,
      attempt: row.attempts,
      sessionId: row.session_id,
      runId: row.run_id,
      tree: row.tree,
      commandId: row.command_id,
      revision: row.config_revision,
      baseFor: row.base_for,
    };
    const plan = await this.files
      .planBackgroundCheck(entry)
      .catch((): BackgroundCheckPlan => ({ skip: 'start_failed' }));
    if (this.closed) return;
    if ('skip' in plan)
      return this.settle(row.id, 'skipped', {
        reason: plan.skip,
        missingCommand: plan.missingCommand,
      });
    if ('reuse' in plan) {
      this.settle(row.id, 'done', {
        verificationId: plan.reuse,
        fingerprint: plan.fingerprint,
      });
      return this.compareFailure(row.id);
    }
    if (this.stopped) return;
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
            end.skip ? null : verificationId,
            this.clock.nowIso(),
            rowId,
            verificationId,
          );
      if (end.report?.verdict === 'fail') this.compareFailure(rowId);
    });
    this.kick();
  }
}

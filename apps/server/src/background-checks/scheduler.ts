import { randomUUID } from 'node:crypto';
import type { CheckQueueReason, Clock, Scheduler } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import type {
  BackgroundCheckEnd,
  BackgroundCheckEntry,
  WorkspaceService,
} from '../files/service.ts';
import { directRunTree } from './queue-read.ts';

const SETTLE_MS = 3000;

interface QueueRow {
  id: string;
  session_id: string;
  run_id: string | null;
  tree: string;
  command_id: string;
  config_revision: number;
  attempts: number;
}

export interface BackgroundCheckOptions {
  db: Db;
  files: Pick<
    WorkspaceService,
    'automaticChecks' | 'planBackgroundCheck' | 'backgroundCheckSlots' | 'stopBackgroundChecks'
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

  /** A terminal result must distinguish no automatic checks from not enqueued yet. */
  waitForQueue(runId: string) {
    return this.enqueuing.get(runId);
  }

  preempt() {
    try {
      const stopped = this.files.stopBackgroundChecks().map((check) => check.id);
      if (stopped.length) setImmediate(() => this.guarded(() => this.requeue(stopped)));
    } catch {}
  }

  async pause() {
    this.held = true;
    const stopped = this.files.stopBackgroundChecks();
    this.guarded(() => this.requeue(stopped.map((check) => check.id)));
    if (!stopped.length) return;
    let cancel = () => {};
    await Promise.race([
      Promise.allSettled(stopped.map((check) => check.completion)),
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

  close() {
    this.closed = true;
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
    const now = this.clock.nowIso();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO background_checks
        (id, session_id, run_id, tree, command_id, config_revision, state, reason, enqueued_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db
      .transaction(() => {
        for (const commandId of checks.commandIds)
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
    const waiting = this.db
      .prepare<[], QueueRow>(
        "SELECT id, session_id, run_id, tree, command_id, config_revision, attempts FROM background_checks WHERE state='waiting' ORDER BY enqueued_at, rowid",
      )
      .all();
    for (const row of waiting) {
      if (this.stopped) return;
      const blocked = this.blocked();
      if (blocked) return this.wait(blocked);
      await this.begin(row);
    }
  }

  private blocked(): CheckQueueReason | null {
    if (this.liveRuns()) return 'run_live';
    return this.files.backgroundCheckSlots() > 0 ? null : 'slots_held';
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
    more: { reason?: CheckQueueReason; verificationId?: string; fingerprint?: string },
  ) {
    this.db
      .prepare(
        `UPDATE background_checks SET state=?, reason=?, verification_id=?,
          fingerprint=coalesce(?, fingerprint), updated_at=? WHERE id=? AND state='waiting'`,
      )
      .run(
        state,
        more.reason ?? null,
        more.verificationId ?? null,
        more.fingerprint ?? null,
        this.clock.nowIso(),
        id,
      );
  }

  private requeue(verificationIds: string[]) {
    const back = this.db.prepare(
      "UPDATE background_checks SET state='waiting', reason='run_live', verification_id=NULL, attempts=attempts+1, updated_at=? WHERE state='running' AND verification_id=?",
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
    };
    const plan = await this.files
      .planBackgroundCheck(entry)
      .catch(() => ({ skip: 'start_failed' as const }));
    if (this.closed) return;
    if ('skip' in plan) return this.settle(row.id, 'skipped', { reason: plan.skip });
    if ('reuse' in plan)
      return this.settle(row.id, 'done', {
        verificationId: plan.reuse,
        fingerprint: plan.fingerprint,
      });
    if (this.stopped || this.blocked()) return;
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
            end.skip,
            end.skip ? null : verificationId,
            this.clock.nowIso(),
            rowId,
            verificationId,
          );
    });
    this.kick();
  }
}

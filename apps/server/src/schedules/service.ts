import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  ErrorCode,
  ResolvedPermissionMode,
  Schedule,
  ScheduleDraft,
  ScheduledOccurrence,
  ScheduleReason,
  Scheduler,
  ScheduleTarget,
} from '@corral/contracts';
import { canonicalJson } from '@corral/contracts';
import type { ScheduleStore } from './store.ts';
import { missedWindow, nextScheduleTime } from './time.ts';

type BlockReason = Extract<
  ScheduleReason,
  | 'project_missing'
  | 'session_missing'
  | 'session_unavailable'
  | 'folder_unavailable'
  | 'condition_unreadable'
  | 'content_review_required'
  | 'setup_failed'
  | 'model_unavailable'
  | 'admission_refused'
>;
export type StartOutcome = {
  runId: string;
  sessionId: string;
  permission: ResolvedPermissionMode;
  target?: ScheduleTarget;
};
export type ScheduleInspection = {
  permission: ResolvedPermissionMode | null;
  target: ScheduleTarget | null;
  problem: BlockReason | null;
  errorCode?: ErrorCode;
};
export interface ScheduleDependencies {
  now(): string;
  id(): string;
  timers: Scheduler;
  validate(draft: ScheduleDraft): void;
  inspect(schedule: Schedule): ScheduleInspection;
  busy(sessionId: string): boolean;
  active(runId: string): boolean;
  succeeded(runId: string): boolean;
  observe(schedule: Schedule): Promise<string | null>;
  previous(commandId: string): StartOutcome | null;
  start(
    schedule: Schedule,
    occurrence: ScheduledOccurrence,
    signal: AbortSignal,
    admit: () => void,
  ): Promise<StartOutcome>;
  record(schedule: Schedule, occurrence: ScheduledOccurrence): void;
  cleanup(occurrence: ScheduledOccurrence): Promise<void>;
}
export class ScheduleError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
export class ScheduleRefusal extends Error {
  readonly reason: ScheduleReason;
  readonly outcome: 'blocked' | 'skipped' | 'failed_to_start';
  readonly code: ErrorCode | null;
  constructor(
    reason: ScheduleReason,
    outcome: ScheduleRefusal['outcome'],
    code: ErrorCode | null = null,
  ) {
    super(reason);
    this.reason = reason;
    this.outcome = outcome;
    this.code = code;
  }
}

const sameWork = (a: Schedule, b: Schedule) =>
  isDeepStrictEqual(
    [a.projectId, a.condition, a.destination, a.request],
    [b.projectId, b.condition, b.destination, b.request],
  );
const runsInFolder = (s: Schedule) =>
  s.destination.kind === 'existing' || s.destination.target === 'direct';

export class ScheduleService {
  private readonly running = new Map<
    string,
    { scheduleId: string; controller: AbortController; work: Promise<ScheduledOccurrence> }
  >();
  private cancelTimer?: () => void;
  private armed = false;
  private readonly settling = new Set<Promise<void>>();

  private readonly store: ScheduleStore;
  private readonly deps: ScheduleDependencies;
  constructor(store: ScheduleStore, deps: ScheduleDependencies) {
    this.store = store;
    this.deps = deps;
  }

  list() {
    return this.store.list();
  }

  history(id: string, limit = 100, before?: string) {
    if (!this.store.get(id) || (before && this.store.getOccurrence(before)?.scheduleId !== id))
      throw new ScheduleError('TARGET_NOT_FOUND', 'Schedule or occurrence not found.');
    return this.store.page(id, limit, before);
  }

  private require(id: string, revision: number) {
    const s = this.store.get(id);
    if (!s || s.deletedAt) throw new ScheduleError('TARGET_NOT_FOUND', 'Schedule not found.');
    if (s.revision !== revision) throw new ScheduleError('REVISION_CONFLICT', 'Schedule changed.');
    return s;
  }

  create(draft: ScheduleDraft, commandId?: string) {
    const schedule = this.store.atomic(() => {
      if (!commandId) return this.insert(draft);
      const hash = createHash('sha256').update(canonicalJson(draft)).digest('hex');
      const prior = this.store.creation(commandId);
      if (prior) {
        if (prior.hash !== hash)
          throw new ScheduleError(
            'IDEMPOTENCY_CONFLICT',
            'The create command has different inputs.',
          );
        const saved = this.store.get(prior.scheduleId);
        if (!saved) throw new ScheduleError('TARGET_NOT_FOUND', 'Schedule not found.');
        return saved;
      }
      const created = this.insert(draft);
      this.store.recordCreation(commandId, hash, created.id);
      return created;
    });
    this.arm();
    return schedule;
  }

  private insert(draft: ScheduleDraft) {
    this.deps.validate(draft);
    const now = this.deps.now();
    const nextAt = nextScheduleTime(draft.rule, draft.timezone, now);
    if (!nextAt) throw new ScheduleError('SCHEMA_INVALID', 'Choose a future occurrence.');
    const s: Schedule = {
      ...draft,
      id: this.deps.id(),
      revision: 1,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      nextAt,
      deletedAt: null,
    };
    this.store.insert(s);
    return s;
  }

  private change(s: Schedule, updates: Partial<Schedule>) {
    const next = { ...s, ...updates, updatedAt: this.deps.now(), revision: s.revision + 1 };
    if (!this.store.replace(next, s.revision))
      throw new ScheduleError('REVISION_CONFLICT', 'Schedule changed.');
    for (const pending of this.running.values())
      if (pending.scheduleId === s.id) pending.controller.abort();
    this.arm();
    return next;
  }

  update(id: string, draft: ScheduleDraft, revision: number) {
    const s = this.require(id, revision);
    this.deps.validate(draft);
    const nextAt = s.enabled ? nextScheduleTime(draft.rule, draft.timezone, this.deps.now()) : null;
    if (s.enabled && !nextAt)
      throw new ScheduleError('SCHEMA_INVALID', 'Choose a future occurrence.');
    return this.change(s, { ...draft, nextAt });
  }

  enable(id: string, revision: number, enabled: boolean) {
    const s = this.require(id, revision);
    if (s.enabled === enabled) return s;
    const nextAt = enabled ? nextScheduleTime(s.rule, s.timezone, this.deps.now()) : null;
    if (enabled && !nextAt)
      throw new ScheduleError('SCHEMA_INVALID', 'Choose a future occurrence.');
    return this.change(s, { enabled, nextAt });
  }

  remove(id: string, revision: number) {
    this.change(this.require(id, revision), {
      deletedAt: this.deps.now(),
      enabled: false,
      nextAt: null,
    });
  }

  async runNow(id: string, revision: number, commandId: string): Promise<ScheduledOccurrence> {
    const prior = this.store.manual(commandId);
    if (prior) {
      if (prior.scheduleId !== id || prior.revision !== revision)
        throw new ScheduleError(
          'IDEMPOTENCY_CONFLICT',
          'The command already belongs to a different request.',
        );
      const pending = this.running.get(prior.id);
      if (pending) return pending.work;
      if (!prior.outcome) this.reconcileStarted(prior);
      return this.store.getOccurrence(prior.id)!;
    }
    const s = this.require(id, revision),
      now = this.deps.now();
    const o = this.store.claim(s, now, now, { manualId: commandId });
    if (o) return this.dispatch(s, o);
    if (this.store.manual(commandId)) return this.runNow(id, revision, commandId);
    throw new ScheduleError('REVISION_CONFLICT', 'Schedule changed.');
  }

  private current(s: Schedule, o: ScheduledOccurrence) {
    const current = this.store.get(s.id);
    if (!current || current.deletedAt) throw new ScheduleRefusal('schedule_deleted', 'skipped');
    if (!current.enabled && (!o.manual || (s.enabled && current.revision !== o.revision)))
      throw new ScheduleRefusal('schedule_paused', 'skipped');
    if (current.revision !== o.revision) throw new ScheduleRefusal('schedule_edited', 'skipped');
    if (this.store.getOccurrence(o.id)?.outcome !== null)
      throw new ScheduleRefusal('host_interrupted', 'failed_to_start');
  }

  private reconcileStarted(o: ScheduledOccurrence) {
    const run = this.deps.previous(o.commandId);
    if (!run) return false;
    const s = this.store.snapshot(o.id);
    this.finishStarted(s, o, run, run.target ?? this.deps.inspect(s).target);
    return true;
  }

  private seen(s: Schedule) {
    const last = this.store.lastStarted(s.id);
    if (!last?.basis || !last.runId || !this.deps.succeeded(last.runId)) return null;
    return sameWork(this.store.snapshot(last.id), s) ? last.basis : null;
  }

  private observe(s: Schedule) {
    return this.deps.observe(s).catch(() => null);
  }

  workEnded(startedBy: (runId: string) => boolean) {
    for (const s of this.list()) {
      if (s.condition !== 'files_changed' || !runsInFolder(s)) continue;
      const last = this.store.lastStarted(s.id);
      if (!last?.runId || !startedBy(last.runId)) continue;
      const settled = this.observe(this.store.snapshot(last.id))
        .then((basis) => {
          if (basis) this.store.setBasis(last.id, basis);
        })
        .catch(() => {})
        .finally(() => this.settling.delete(settled));
      this.settling.add(settled);
    }
  }

  private finishStarted(
    s: Schedule,
    o: ScheduledOccurrence,
    run: StartOutcome,
    target: ScheduleTarget | null,
    basis: string | null = null,
  ) {
    if (!target) throw new Error('Missing admitted schedule target');
    const result: ScheduledOccurrence = {
      ...o,
      outcome: 'started',
      reason: null,
      errorCode: null,
      runId: run.runId,
      sessionId: run.sessionId,
      permissionMode: run.permission.mode,
      permissionModeSource: run.permission.source,
      target,
      basis,
    };
    this.store.atomic(() => {
      if (this.store.finish(result)) this.deps.record(s, result);
    });
  }

  private dispatch(s: Schedule, o: ScheduledOccurrence) {
    const controller = new AbortController();
    const work = this.fire(s, o, controller.signal).finally(() => this.running.delete(o.id));
    this.running.set(o.id, { scheduleId: s.id, controller, work });
    return work;
  }

  private async fire(s: Schedule, o: ScheduledOccurrence, signal: AbortSignal) {
    let inspection: ScheduleInspection = { target: null, permission: null, problem: null };
    let basis: string | null = null;
    const admit = () => {
      this.current(s, o);
      if (signal.aborted) throw new ScheduleRefusal('host_interrupted', 'failed_to_start');
      inspection = this.deps.inspect(s);
      if (inspection.problem)
        throw new ScheduleRefusal(inspection.problem, 'blocked', inspection.errorCode);
      const sessionId = s.destination.kind === 'existing' ? s.destination.sessionId : null;
      const other = this.store.pendingConflict(o, sessionId);
      const previous = this.store.lastStarted(s.id)?.runId;
      if (other?.scheduleId === s.id || (previous && this.deps.active(previous)))
        throw new ScheduleRefusal('previous_running', 'skipped');
      if (other || (sessionId && this.deps.busy(sessionId)))
        throw new ScheduleRefusal('conversation_busy', 'skipped');
    };
    const record = (run: StartOutcome) =>
      this.finishStarted(s, o, run, run.target ?? inspection.target, basis);
    try {
      admit();
      if (s.condition !== 'always') {
        basis = await this.observe(s);
        if (!o.manual && !basis) throw new ScheduleRefusal('condition_unreadable', 'blocked');
        if (!o.manual && basis === this.seen(s)) throw new ScheduleRefusal('unchanged', 'skipped');
      }
      const run = await this.deps.start(s, o, signal, admit);
      record(run);
    } catch (error) {
      const previous = this.deps.previous(o.commandId);
      if (previous) record(previous);
      else {
        let refusal =
          error instanceof ScheduleRefusal
            ? error
            : new ScheduleRefusal('start_failed', 'failed_to_start');
        try {
          this.current(s, o);
        } catch (changed) {
          if (changed instanceof ScheduleRefusal) refusal = changed;
        }
        this.store.finish({
          ...o,
          outcome: refusal.outcome,
          reason: refusal.reason,
          errorCode: refusal.code,
          permissionMode: inspection.permission?.mode ?? null,
          permissionModeSource: inspection.permission?.source ?? null,
        });
        await this.deps.cleanup(o);
      }
    }
    return this.store.getOccurrence(o.id)!;
  }

  tick() {
    const fired = this.poll();
    this.arm();
    return fired;
  }

  private async poll() {
    for (const pending of this.store.pending()) {
      if (!this.running.has(pending.id)) this.reconcileStarted(pending);
    }
    const now = this.deps.now(),
      work: Promise<ScheduledOccurrence>[] = [];
    for (const s of this.list()) {
      if (!s.enabled || !s.nextAt || s.nextAt > now) continue;
      let due = s.nextAt;
      const missed = missedWindow(s.rule, s.timezone, due, now);
      if (missed) {
        if (
          !this.store.claim(s, due, now, {
            nextAt: missed.nextAt,
            missedThrough: missed.through,
          }) ||
          !missed.nextAt ||
          missed.nextAt > now
        )
          continue;
        due = missed.nextAt;
      }
      const o = this.store.claim(s, due, now, {
        nextAt: nextScheduleTime(s.rule, s.timezone, now),
      });
      if (o) work.push(this.dispatch(s, o));
    }
    await Promise.all(work);
  }

  async recover() {
    for (const o of this.store.pending()) {
      if (!this.reconcileStarted(o)) {
        this.store.finish({ ...o, outcome: 'failed_to_start', reason: 'host_interrupted' });
        await this.deps.cleanup(o);
      }
    }
    for (const o of this.store.unpublishedCopies()) await this.deps.cleanup(o);
  }

  private arm() {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    if (!this.armed) return;
    const next = this.list()
      .flatMap((s) => (s.enabled && s.nextAt ? [s.nextAt] : []))
      .sort()[0];
    if (next)
      this.cancelTimer = this.deps.timers.after(
        Math.min(2_147_483_647, Math.max(0, Date.parse(next) - Date.parse(this.deps.now()))),
        () => {
          this.fireTimer();
        },
      );
  }
  private fireTimer() {
    void Promise.resolve()
      .then(() => this.tick())
      .catch(() => {
        if (!this.armed) return;
        this.cancelTimer?.();
        this.cancelTimer = this.deps.timers.after(60_000, () => this.fireTimer());
      });
  }

  start() {
    this.armed = true;
    this.arm();
  }
  pauseIfIdle() {
    if (this.running.size) return false;
    this.armed = false;
    this.arm();
    return true;
  }
  async close() {
    this.armed = false;
    this.arm();
    for (const p of this.running.values()) p.controller.abort();
    await Promise.allSettled([...[...this.running.values()].map((p) => p.work), ...this.settling]);
  }
}

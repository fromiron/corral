import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import type {
  CommandError,
  CreateRunRequest,
  ErrorCode,
  PermissionMode,
  ResolvedPermissionMode,
  Schedule,
  ScheduleDraft,
  ScheduledOccurrence,
  ScheduledRunOrigin,
  Scheduler,
  ScheduleTarget,
  StartRunRequest,
  WorkOptions,
} from '@corral/contracts';
import { SCHEMA_VERSION } from '@corral/contracts';
import {
  type Coordinator,
  type NewSessionEntry,
  planSessionCreate,
  planSessionEntry,
  resolvePermissionMode,
  type SessionFiles,
  type StartRunResult,
  ToolRefusal,
  type WorkStartContext,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import { WorkspaceError, type WorkspaceService } from '../files/service.ts';
import { ContentReviewRequired } from '../repo-config/decisions.ts';
import { conversationRun } from '../session-queue.ts';
import {
  ScheduleError,
  type ScheduleInspection,
  ScheduleRefusal,
  ScheduleService,
  type StartOutcome,
} from './service.ts';
import { ScheduleStore } from './store.ts';

type Admission = {
  origin: ScheduledRunOrigin;
  workspace: SessionFiles;
  startTree: string | null;
  start: (launch: () => StartRunResult) => StartRunResult;
};
type RuntimeOptions = {
  db: Db;
  corrals: SqliteCorralRepository;
  files: WorkspaceService;
  coordinator: Coordinator;
  now: () => string;
  id: () => string;
  timers: Scheduler;
  busy(sessionId: string): boolean;
  active(runId: string): boolean;
  succeeded(runId: string): boolean;
  openPullRequests(projectId: string): Promise<unknown[] | null>;
  preflight(
    request: CreateRunRequest,
    context: WorkStartContext<AbortSignal>,
  ): { ok: true; body: StartRunRequest } | { ok: false; field: string; error: CommandError };
  startWork(
    request: CreateRunRequest,
    context: WorkStartContext<AbortSignal>,
  ): Promise<StartRunResult>;
};
type Binding = { id: string; root_path: string; is_git: number };
const sessionFor = (s: Schedule, o: ScheduledOccurrence) =>
  s.destination.kind === 'existing' ? s.destination.sessionId : 'session_' + o.id;

function refusal(code: ErrorCode) {
  if (code === 'REPOSITORY_TRUST_REQUIRED')
    return new ScheduleRefusal('content_review_required', 'blocked', code);
  return new ScheduleRefusal('admission_refused', 'blocked', code);
}

function sessionEntry(
  s: Schedule,
  o: ScheduledOccurrence,
  runId: string,
  start: WorkOptions,
): NewSessionEntry {
  const references = s.request.references ?? [];
  return {
    intent: 'next',
    state: 'started',
    text: s.request.brief,
    runId,
    commandId: o.commandId,
    taskScope: s.request.taskScope,
    verificationScope: s.request.verificationScope,
    references: references.filter(
      (r) => r.kind !== 'text_attachment' && r.kind !== 'image_attachment',
    ),
    images: references.filter((r) => r.kind === 'image_attachment'),
    attachments: references.filter((r) => r.kind === 'text_attachment'),
    start,
  };
}

export class ScheduleRuntime {
  readonly service: ScheduleService;
  private readonly admissions = new WeakMap<AbortSignal, Admission>();
  admission(signal?: AbortSignal) {
    return signal ? this.admissions.get(signal) : undefined;
  }
  private readonly store: ScheduleStore;

  private readonly options: RuntimeOptions;
  constructor(options: RuntimeOptions) {
    this.options = options;
    this.store = new ScheduleStore(options.db);
    this.service = new ScheduleService(this.store, {
      ...options,
      validate: (d) => this.validate(d),
      inspect: (s) => this.inspect(s),
      observe: (s) => this.observe(s),
      start: (s, o, signal, admit) => this.start(s, o, signal, admit),
      previous: (id) => this.previous(id),
      record: (s, o) => {
        if (!o.sessionId || !o.runId) throw new Error('Missing scheduled Run');
        const session = options.corrals.session(o.sessionId);
        if (session?.entries.some((e) => e.commandId === o.commandId && e.runId === o.runId))
          return;
        const snapshot = options.coordinator.getRunSnapshot(o.runId);
        const work = snapshot && options.coordinator.getWorkRequest(snapshot.requestId);
        if (!work) throw new Error('Missing scheduled request');
        const saved = options.corrals.saveSession(
          planSessionEntry(session, o.sessionId, sessionEntry(s, o, o.runId, work.options), {
            now: o.firedAt,
            entryId: 'entry_' + o.id,
          }),
        );
        if (!saved.ok) throw new Error('Scheduled request could not be recorded');
        this.store.clearCopy(o.id);
      },
      cleanup: async (o) => {
        const copy = this.store.preparedCopy(o.id);
        if (copy && (await options.files.discardScheduledCopy(copy)) !== false)
          this.store.clearCopy(o.id);
      },
    });
  }

  private project(projectId: string) {
    return this.options.db
      .prepare<[string], { mode: PermissionMode | null }>(
        'SELECT permission_mode AS mode FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL',
      )
      .get(projectId);
  }
  private binding(projectId: string) {
    return this.options.db
      .prepare<[string], Binding>(
        'SELECT id,root_path,is_git FROM workspace_bindings WHERE project_id=?',
      )
      .get(projectId);
  }
  private validate(d: ScheduleDraft) {
    if (!this.project(d.projectId))
      throw new ScheduleError('TARGET_NOT_FOUND', 'Project not found.');
    if (d.destination.kind !== 'existing') return;
    const session = this.options.corrals.session(d.destination.sessionId);
    if (!session || session.projectId !== d.projectId)
      throw new ScheduleError('TARGET_NOT_FOUND', 'Conversation not found.');
    if (session.archivedAt || session.meeting)
      throw new ScheduleError('SCHEMA_INVALID', 'Choose an available work conversation.');
  }

  private inspect(s: Schedule): ScheduleInspection & { identity?: string } {
    const { coordinator, corrals, db, files } = this.options;
    const project = this.project(s.projectId);
    const problem = (
      reason: NonNullable<ScheduleInspection['problem']>,
      errorCode: ErrorCode,
      permission: ResolvedPermissionMode | null = null,
    ): ScheduleInspection => ({ target: null, permission, problem: reason, errorCode });
    if (!project) return problem('project_missing', 'TARGET_NOT_FOUND');
    const fixed = s.destination.kind === 'existing' ? s.destination.sessionId : null;
    const session = fixed ? corrals.session(fixed) : null;
    if (fixed && (!session || session.projectId !== s.projectId))
      return problem('session_missing', 'TARGET_NOT_FOUND');
    if (session?.archivedAt || session?.meeting)
      return problem('session_unavailable', 'CAPABILITY_DENIED');
    const binding = this.binding(s.projectId);
    const personal = db
      .prepare<[], { mode: PermissionMode | null }>(
        'SELECT permission_mode AS mode FROM personal_permission_setting WHERE id=1',
      )
      .get()?.mode;
    let target: ScheduleTarget = s.destination.kind === 'new' ? s.destination.target : 'direct';
    const inherited = fixed
      ? coordinator.resolvePermissionMode(fixed)
      : resolvePermissionMode({ project: project.mode, personal });
    if (!binding) return problem('folder_unavailable', 'TARGET_NOT_FOUND', inherited);
    let identity: string;
    try {
      const stat = lstatSync(binding.root_path, { bigint: true });
      if (!stat.isDirectory()) return problem('folder_unavailable', 'TARGET_NOT_FOUND', inherited);
      identity = JSON.stringify([binding.id, String(stat.dev), String(stat.ino)]);
    } catch {
      return problem('folder_unavailable', 'TARGET_NOT_FOUND', inherited);
    }
    if (fixed) {
      const area = files.sessionFiles(fixed);
      const token = files.grantTargetIdentity(fixed);
      if (area.mode === 'none' || !token)
        return problem('folder_unavailable', 'TARGET_NOT_FOUND', inherited);
      target = area.mode === 'copy' ? 'worktree' : 'direct';
      identity = token;
    }
    if (target === 'worktree' && !binding.is_git)
      return problem('folder_unavailable', 'CAPABILITY_DENIED', inherited);
    return { problem: null, target, permission: inherited, identity };
  }

  private async observe(s: Schedule) {
    const seen =
      s.condition === 'pull_requests_changed'
        ? await this.options.openPullRequests(s.projectId)
        : await this.options.files.scheduleContent(s.projectId, s.destination);
    return seen && createHash('sha256').update(JSON.stringify(seen)).digest('hex');
  }

  workEnded(requestId: string) {
    this.service.workEnded(
      (runId) => this.options.coordinator.getRunSnapshot(runId)?.requestId === requestId,
    );
  }

  private started(runId: string): StartOutcome {
    const snapshot = this.options.coordinator.getRunSnapshot(runId);
    const sessionId = this.options.files.sessionOfRun(runId);
    if (!snapshot || !sessionId) throw new Error('Scheduled Run is missing its conversation');
    return {
      runId,
      sessionId,
      permission: { mode: snapshot.permissionMode, source: snapshot.permissionModeSource },
    };
  }

  private previous(commandId: string): StartOutcome | null {
    const admission = this.store.admission(commandId);
    if (!admission) return null;
    const runId = this.options.coordinator.startResult(commandId)?.runId;
    if (!runId || this.options.files.sessionOfRun(runId) !== admission.sessionId) return null;
    return { ...this.started(runId), target: admission.target };
  }

  private async start(s: Schedule, o: ScheduledOccurrence, signal: AbortSignal, admit: () => void) {
    const { coordinator, files, corrals, db, startWork } = this.options;
    const initial = this.inspect(s);
    if (initial.problem || !initial.target) throw refusal(initial.errorCode ?? 'CAPABILITY_DENIED');
    const target = initial.target,
      sessionId = sessionFor(s, o);
    const fresh = s.destination.kind === 'new';
    const existing = fresh ? null : corrals.session(sessionId);
    const { brief, references, ...startOptions } = s.request;
    const choice = existing?.choice ?? startOptions.choice;
    const workOptions = { ...startOptions, choice };
    const throughRunId = existing
      ? conversationRun(coordinator.listRuns({ sessionId }), sessionId)
      : null;
    const request: CreateRunRequest = {
      schemaVersion: SCHEMA_VERSION,
      ...workOptions,
      brief,
      ...(references ? { references } : {}),
      commandId: o.commandId,
      sessionId,
      ...(throughRunId ? { conversation: { throughRunId } } : {}),
    };
    const workspace: SessionFiles = { mode: target === 'worktree' ? 'copy' : 'direct' };
    const context: WorkStartContext<AbortSignal> = {
      signal,
      ...(fresh ? { newSession: { projectId: s.projectId, mode: workspace.mode } } : {}),
      sessionCriteria: existing?.criteria,
      sessionAdvisor: existing?.advisor,
    };
    const ready = this.options.preflight(request, context);
    if (!ready.ok) {
      const { code } = ready.error;
      if (
        ['model', 'reviewer', 'advisor'].includes(ready.field) &&
        !['RUN_ALREADY_ACTIVE', 'RESOURCE_CAPACITY', 'STORAGE_UNAVAILABLE'].includes(code)
      )
        throw new ScheduleRefusal('model_unavailable', 'blocked', code);
      throw refusal(code);
    }
    const prepared =
      fresh && target === 'worktree'
        ? await files
            .prepareScheduledCopy(
              sessionId,
              s.projectId,
              s.title,
              signal,
              (copy) => this.store.rememberCopy(o.id, copy),
              ready.body.options.checkIds,
            )
            .catch((error: unknown) => {
              if (signal.aborted) throw error;
              const current = this.inspect(s);
              if (current.problem)
                throw new ScheduleRefusal(current.problem, 'blocked', current.errorCode);
              if (error instanceof ContentReviewRequired) throw refusal(error.code);
              if (error instanceof WorkspaceError)
                throw new ScheduleRefusal('folder_unavailable', 'blocked', error.code);
              throw new ScheduleRefusal(
                'setup_failed',
                'blocked',
                error instanceof ToolRefusal ? error.code : 'CAPABILITY_DENIED',
              );
            })
        : null;
    admit();
    const start = (launch: () => StartRunResult) =>
      db
        .transaction(() => {
          admit();
          const current = this.inspect(s);
          if (current.identity !== initial.identity || current.target !== target)
            throw new ScheduleRefusal('folder_unavailable', 'blocked', 'REVISION_CONFLICT');
          if (fresh) {
            const created = planSessionCreate(
              { projectId: s.projectId, title: s.title },
              { now: o.firedAt, sessionId },
            );
            if (!created.ok)
              throw new ScheduleRefusal('session_unavailable', 'blocked', 'SCHEMA_INVALID');
            corrals.saveSession({ ok: true, session: { ...created.session, choice } });
            if (prepared) files.publishScheduledCopy(prepared.copy);
          }
          const entry = planSessionEntry(
            corrals.session(sessionId),
            sessionId,
            sessionEntry(s, o, 'pending', workOptions),
            { now: o.firedAt, entryId: 'entry_' + o.id },
          );
          if (!entry.ok)
            throw new ScheduleRefusal('admission_refused', 'blocked', 'SCHEMA_INVALID');
          this.store.admit(o.id, target);
          const result = launch();
          if (!result.runId) throw refusal(result.receipt.error?.code ?? 'CAPABILITY_DENIED');
          return result;
        })
        .immediate();
    this.admissions.set(signal, {
      origin: { occurrenceId: o.id, scheduleId: o.scheduleId, dueAt: o.dueAt },
      workspace,
      startTree: prepared?.startTree ?? null,
      start,
    });
    try {
      const result = await startWork(request, context);
      if (!result.runId) throw refusal(result.receipt.error?.code ?? 'CAPABILITY_DENIED');
      const admitted = this.previous(o.commandId);
      if (!admitted) throw refusal('IDEMPOTENCY_CONFLICT');
      return admitted;
    } finally {
      this.admissions.delete(signal);
    }
  }
}

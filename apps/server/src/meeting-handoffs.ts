import { createHash } from 'node:crypto';
import {
  type Clock,
  type CriteriaMatrixBlock,
  canonicalJson,
  type MeetingCriteriaSource,
  type MeetingHandoffOrigin,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  MeetingHandoffStartRequest,
  MeetingRediscussRequest,
  type MeetingRoundRequest,
  type MeetingWorkResult,
  type Receipt,
  TERMINAL_WORK_PHASES,
  type WorkRequest,
} from '@corral/contracts';
import {
  activeMeetingDecision,
  automaticCheckSelection,
  type Coordinator,
  decisionBrief,
  handoffSpeakers,
  type MeetingResult,
  meetingDecisionCriteria,
  meetingPlanCriteria,
  planSessionCreate,
  planSessionEntry,
  type SessionResult,
  selectMeetingCriteria,
  type WorkSession,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { queuedCheckNames, skippedRunChecks } from './background-checks/queue-read.ts';
import type { PreparedScheduleCopy, WorkspaceService } from './files/service.ts';
import type { HarnessService } from './harness/service.ts';

export interface MeetingHandoffStart {
  meetingHandoff: MeetingHandoffOrigin;
  commandId: string;
  sessionId: string;
  brief: string;
  criteria: string[];
  mode: 'mock' | 'live';
  permissionMode?: MeetingHandoffRequest['permissionMode'];
  execution: MeetingHandoffRequest['execution'];
}
type StartResult = { runId: string | null; receipt: Receipt; requestId?: string };
type ResultConditions = Pick<
  WorkRequest,
  'reason' | 'checks' | 'judgements' | 'reviews' | 'approval' | 'options'
>;
function resultConditions(
  db: Db,
  runId: string,
  work: ResultConditions,
  repairCount: number,
): Pick<
  MeetingWorkResult,
  'round' | 'checks' | 'additionalChecks' | 'review' | 'goal' | 'adoption' | 'reason'
> {
  const checks =
    work.checks?.filter(
      (check) =>
        check.runId === runId ||
        (check.verdict === 'unverified' &&
          check.advisory === 'unavailable' &&
          !check.verificationId),
    ) ?? [];
  const queued = checks.some((check) => check.advisory === 'unavailable' && !check.name)
    ? queuedCheckNames(db, runId)
    : undefined;
  const names = new Set([
    ...(work.options.checkIds ?? []),
    ...checks.map((check) => check.commandId),
  ]);
  const additionalChecks = skippedRunChecks(db, runId).flatMap(
    ({ commandId, name, reason, missingCommand }) =>
      names.has(commandId) ? [] : [{ name, reason, ...(missingCommand ? { missingCommand } : {}) }],
  );
  const review = work.reviews?.findLast((item) => item.target.runId === runId);
  const goal = work.judgements?.findLast((item) => item.runId === runId);
  return {
    round: repairCount + 1,
    ...(additionalChecks.length ? { additionalChecks } : {}),
    checks: [...names].map((id) => {
      const check = checks.findLast((c) => c.commandId === id);
      const name =
        check?.name ?? (check?.advisory === 'unavailable' ? (queued?.get(id) ?? id) : undefined);
      return {
        ...(name ? { name } : {}),
        verdict: check?.verdict ?? 'not run',
        ...(check?.reason || check?.advisory ? { reason: check.reason ?? check.advisory } : {}),
      };
    }),
    ...(review || work.options.reviewer
      ? { review: review?.submission?.verdict ?? review?.reason ?? review?.status ?? 'not run' }
      : {}),
    ...(goal ? { goal: goal.verdict } : {}),
    ...(work.approval || work.options.userApproval
      ? { adoption: work.approval?.decision ?? 'not decided' }
      : {}),
    ...(work.reason ? { reason: work.reason } : {}),
  };
}
interface HandoffWorkspace {
  files: Pick<
    WorkspaceService,
    | 'view'
    | 'worktreeView'
    | 'createWorktree'
    | 'discardUnregisteredCopy'
    | 'setupNewCopy'
    | 'requireSetup'
    | 'stopSetup'
    | 'setupDetail'
    | 'startSetup'
    | 'sessionFiles'
    | 'commandMissing'
  >;
  harnesses: Pick<
    HarnessService,
    'checkConfig' | 'projectChecks' | 'previewSessionDefault' | 'preview'
  >;
  coordinator: Pick<Coordinator, 'goals' | 'resolvePermissionMode'>;
}

async function allowedChecks(
  { files, harnesses, coordinator }: HandoffWorkspace,
  projectId: string,
  start: MeetingHandoffStart,
) {
  const { sessionId, execution } = start;
  const mode = coordinator.resolvePermissionMode(sessionId, start.permissionMode).mode;
  const config = harnesses.checkConfig(projectId, sessionId);
  if (!config?.checks.length) return [];
  const harness =
    execution.harness ??
    (start.mode === 'live' && !execution.choice.externalAgent
      ? harnesses.previewSessionDefault()
      : null);
  const snapshot =
    harness &&
    harnesses.preview(
      {
        purpose: 'main',
        harness,
        ...(!execution.harness ? { target: { kind: 'conversation_lead' as const } } : {}),
      },
      projectId,
      undefined,
      sessionId,
    ).snapshot;
  if (harness && !snapshot) return [];
  const selection = automaticCheckSelection(
    config.checks.map(({ id }) => id),
    snapshot,
    mode,
    (id) => harnesses.projectChecks(sessionId, [id]),
  );
  const allowed = config.checks.filter(({ id }) => selection?.checkIds.includes(id));
  const missing = await Promise.all(
    allowed.map(({ argv }) => files.commandMissing(sessionId, argv[0]!)),
  );
  return allowed.flatMap(({ id }, index) => (missing[index] ? [] : [id]));
}

async function handoffExecution(
  workspace: HandoffWorkspace | undefined,
  projectId: string,
  start: MeetingHandoffStart,
) {
  const { sessionId, execution } = start;
  if (!workspace || workspace.files.sessionFiles(sessionId).mode !== 'copy') return execution;
  try {
    const checkIds = execution.checkIds ?? (await allowedChecks(workspace, projectId, start));
    if (!checkIds.length) return execution;
    const goal = workspace.coordinator.goals?.view(sessionId).goal;
    return {
      ...execution,
      checkIds,
      maxContinuations:
        execution.maxContinuations ??
        (goal && goal.phase !== 'stopped' ? goal.maxContinuations : 1),
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'SqliteError') throw error;
    return execution;
  }
}

export interface MeetingHandoffDeps {
  workspace?: HandoffWorkspace;
  registeredScenarioIds?(projectId: string): string[];
  clock: Clock;
  start(input: MeetingHandoffStart): Promise<StartResult>;
  previous(commandId: string): StartResult | null;
  activeRun(sessionId: string): boolean;
  cancelStart(commandId: string, sessionId: string): Promise<void>;
  runResult(runId: string):
    | (NonNullable<MeetingHandoffReceipt['result']> & {
        text: string | null;
        conditions: ResultConditions;
      })
    | null;
  discuss(
    sessionId: string,
    request: MeetingRoundRequest,
    workResult: MeetingWorkResult,
  ): Promise<MeetingResult>;
}
type Stored = {
  receipt: MeetingHandoffReceipt;
  start: MeetingHandoffStart;
  hash: string;
  newTarget?: boolean;
  creating?: PreparedScheduleCopy;
  setupId?: string;
  launch?: MeetingHandoffStartRequest;
  cancelRequested?: boolean;
};

function readHandoff(json: string): Stored {
  return JSON.parse(json);
}

export function meetingCriteriaSource(
  db: Db,
  origin: MeetingHandoffOrigin | undefined,
  rows: CriteriaMatrixBlock['rows'],
): MeetingCriteriaSource | undefined {
  if (!origin || !rows.some((row) => row.meetingItemId)) return;
  const target = origin.targetSessionId;
  const stored = db
    .prepare<[string, string, string], { payload: string; title: string | null }>(`
     SELECT h.payload_json AS payload,s.title FROM meeting_handoffs h
       LEFT JOIN work_sessions s ON s.id=h.source_session_id
       WHERE h.source_session_id=? AND h.command_id=? AND h.target_session_id=?`)
    .get(origin.sourceSessionId, origin.commandId, target);
  if (!stored) return;
  const { receipt, start } = readHandoff(stored.payload);
  if (
    receipt.decisionVersionId !== origin.decisionVersionId ||
    receipt.sourceSessionId !== origin.sourceSessionId ||
    receipt.commandId !== origin.commandId ||
    receipt.targetSessionId !== target
  )
    return;
  const items = rows.flatMap(({ meetingItemId, text }) => {
    if (!meetingItemId) return [];
    const position = receipt.criteriaItemMap?.find(
      (item) => item.itemId === meetingItemId,
    )?.position;
    const original = position ? start.criteria[position - 1] : undefined;
    if (original === undefined) return [];
    return [{ itemId: meetingItemId, ...(original !== text ? { original } : {}) }];
  });
  if (!items.length) return;
  return {
    sessionId: origin.sourceSessionId,
    title: (receipt.sourceTitle ?? stored.title ?? '').slice(0, 200),
    deleted: receipt.sourceDeleted === true || stored.title === null,
    items,
  };
}

const HELD = {
  draft_open: 'The target has an unsent draft.',
  active_run: 'The target has an active run.',
  pending_requests: 'The target has pending requests.',
};

function explain(
  { receipt }: Stored,
  detail: string | null,
  reason?: MeetingHandoffReceipt['reason'],
) {
  receipt.detail = detail;
  if (reason) receipt.reason = reason;
  else delete receipt.reason;
}

export class MeetingHandoffError extends Error {
  readonly status: number;
  readonly conflict?: Extract<ReturnType<typeof selectMeetingCriteria>, { ok: false }>;
  constructor(
    message: string,
    status = 400,
    conflict?: Extract<ReturnType<typeof selectMeetingCriteria>, { ok: false }>,
  ) {
    super(message);
    this.conflict = conflict;
    this.status = status;
  }
}

function sessionOrThrow(result: SessionResult) {
  if (!result.ok)
    throw new MeetingHandoffError(result.message, result.error === 'not_found' ? 404 : 409);
  return result.session;
}

export class MeetingHandoffService {
  private readonly preparing = new Map<string, AbortController>();
  private readonly pending = new Map<
    string,
    { work: Promise<MeetingHandoffReceipt>; background: boolean }
  >();
  private closed = false;
  private readonly db: Db;
  private readonly repository: SqliteCorralRepository;
  private readonly deps: MeetingHandoffDeps;
  constructor(db: Db, repository: SqliteCorralRepository, deps: MeetingHandoffDeps) {
    this.db = db;
    this.repository = repository;
    this.deps = deps;
  }

  async resume() {
    const rows = this.db
      .prepare<[], string>(
        `SELECT payload_json FROM meeting_handoffs
         WHERE json_extract(payload_json,'$.receipt.state')='starting'
           OR (json_extract(payload_json,'$.receipt.state')='uncertain'
               AND json_extract(payload_json,'$.receipt.reason')='unconfirmed')
           OR (json_extract(payload_json,'$.cancelRequested')=1
               AND json_extract(payload_json,'$.receipt.state')<>'cancelled')`,
      )
      .pluck()
      .all();
    for (const row of rows) {
      const stored = this.reconcile(readHandoff(row));
      if (this.pending.has(stored.start.commandId)) continue;
      const { state, sourceSessionId, commandId } = stored.receipt;
      if (stored.cancelRequested) {
        if (state !== 'cancelled')
          await this.cancel(sourceSessionId, commandId).catch((error) => {
            if (!(error instanceof MeetingHandoffError)) throw error;
          });
      } else if (state === 'starting' || state === 'uncertain') this.begin(stored, true);
    }
  }

  async close() {
    this.closed = true;
    for (const controller of this.preparing.values()) controller.abort();
    await Promise.allSettled([...this.pending.values()].map(({ work }) => work));
  }

  async send(
    sourceSessionId: string,
    input: MeetingHandoffRequest,
  ): Promise<MeetingHandoffReceipt> {
    const parsed = MeetingHandoffRequest.safeParse(input);
    if (!parsed.success) throw new MeetingHandoffError('Invalid handoff fields.');
    const request = parsed.data;
    const hash = createHash('sha256')
      .update(canonicalJson({ sourceSessionId, request }))
      .digest('hex');
    let stored = this.stored(sourceSessionId, request.commandId);
    if (stored && hash !== stored.hash)
      throw new MeetingHandoffError('This handoff command already has different content.', 409);
    if (!stored) stored = this.prepare(sourceSessionId, request, hash);
    stored = this.reconcile(stored);
    const pending = this.pending.get(stored.start.commandId);
    if (pending) return pending.background ? this.view(stored) : pending.work;
    if (stored.cancelRequested && stored.receipt.state !== 'cancelled')
      return this.cancel(sourceSessionId, request.commandId);
    if (
      !stored.launch &&
      stored.receipt.reason === 'worktree_failed' &&
      request.action === 'start'
    ) {
      stored.receipt.state = 'starting';
      explain(stored, null);
      this.save(stored);
      this.updateEntry(stored);
    }
    if (stored.receipt.reason === 'unconfirmed') this.requireCurrentDecision(stored);
    else if (stored.receipt.state !== 'starting') return this.view(stored);
    return this.begin(stored);
  }

  async startDraft(
    sourceSessionId: string,
    commandId: string,
    input: MeetingHandoffStartRequest,
  ): Promise<MeetingHandoffReceipt> {
    const parsed = MeetingHandoffStartRequest.safeParse(input);
    if (!parsed.success) throw new MeetingHandoffError('Invalid draft start request.');
    let stored = this.stored(sourceSessionId, commandId);
    if (!stored) throw new MeetingHandoffError('The handoff does not exist.', 404);
    stored = this.reconcile(stored);
    if (stored.cancelRequested && stored.receipt.state !== 'cancelled')
      return this.cancel(sourceSessionId, commandId);
    if (stored.launch?.commandId === parsed.data.commandId) {
      if (stored.launch.targetHasDraft !== parsed.data.targetHasDraft)
        throw new MeetingHandoffError('This draft start command has different content.', 409);
      if (stored.receipt.reason === 'setup_failed') return this.view(stored);
    }
    const pending = this.pending.get(stored.start.commandId);
    if (pending) return pending.background ? this.view(stored) : pending.work;
    if (parsed.data.targetHasDraft) {
      if (stored.receipt.state === 'drafted' && stored.receipt.reason !== 'draft_open') {
        explain(stored, HELD.draft_open, 'draft_open');
        this.save(stored);
        this.updateEntry(stored);
      }
      return this.view(stored);
    }
    if (stored.receipt.state === 'starting' || stored.receipt.reason === 'unconfirmed') {
      this.requireCurrentDecision(stored);
      return this.begin(stored);
    }
    if (stored.receipt.state !== 'drafted') return this.view(stored);
    this.requireCurrentDecision(stored);
    stored.launch = parsed.data;
    stored.receipt.state = 'starting';
    explain(stored, null);
    this.save(stored);
    this.updateEntry(stored);
    return this.begin(stored);
  }

  private otherWork(target: WorkSession, ownEntryId?: string) {
    return target.entries.some((entry) => {
      if (entry.entryId === ownEntryId) return false;
      if (entry.state !== 'undelivered') return entry.state === 'queued';
      const origin = entry.meetingHandoff;
      if (!origin || origin.targetSessionId !== target.sessionId) return true;
      const sibling = this.stored(origin.sourceSessionId, origin.commandId);
      return (
        !sibling ||
        sibling.receipt.state !== 'drafted' ||
        sibling.receipt.targetSessionId !== target.sessionId ||
        sibling.receipt.entryId !== entry.entryId ||
        sibling.receipt.startCommandId !== entry.commandId ||
        sibling.receipt.decisionVersionId !== origin.decisionVersionId
      );
    });
  }

  private availableTarget(stored: Stored) {
    const target = this.repository.session(stored.receipt.targetSessionId);
    if (
      !target ||
      target.archivedAt ||
      target.meeting ||
      target.reviewPrOrigin ||
      !this.db
        .prepare('SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL')
        .get(target.projectId) ||
      this.deps.activeRun(target.sessionId)
    )
      return null;
    return this.otherWork(target, stored.receipt.entryId) ? null : target;
  }

  private needsCopy(target: WorkSession) {
    const files = this.deps.workspace?.files;
    if (!files) return false;
    const binding = this.db
      .prepare<[string, string], { hasSetup: number }>(
        `SELECT setup_command IS NOT NULL AS hasSetup FROM workspace_bindings
         WHERE project_id=? AND EXISTS (
           SELECT 1 FROM meeting_handoffs
           WHERE target_session_id=? AND json_extract(payload_json,'$.newTarget')=1
         )`,
      )
      .get(target.projectId, target.sessionId);
    if (!binding) return false;
    const copy = files.worktreeView(target.sessionId);
    return !copy || copy.missing || (!!binding.hasSetup && copy.setup?.state !== 'succeeded');
  }

  private begin(stored: Stored, resume = false) {
    if (stored.receipt.state === 'uncertain') {
      stored.receipt.state = 'starting';
      explain(stored, null);
      this.save(stored);
    }
    const key = stored.start.commandId;
    const target = this.availableTarget(stored);
    const prepare = !!target && this.needsCopy(target);
    const background = resume || prepare;
    const work = this.dispatch(stored, target, prepare);
    this.pending.set(key, { work, background });
    const clear = () => this.pending.delete(key);
    void work.then(clear, (error: unknown) => {
      clear();
      if (!background || this.closed) return;
      const { sourceSessionId, commandId } = stored.receipt;
      const latest = this.stored(sourceSessionId, commandId);
      if (!latest || latest.receipt.state !== 'starting') return;
      if (error instanceof MeetingHandoffError) {
        latest.receipt.state = 'drafted';
        explain(latest, error.message);
        this.save(latest);
        this.updateEntry(latest);
      } else this.unconfirmed(latest);
    });
    return background ? this.view(stored) : work;
  }

  private unconfirmed(stored: Stored) {
    stored.receipt.state = 'uncertain';
    explain(
      stored,
      'The start response is unknown. Check this receipt before retrying the same command.',
      'unconfirmed',
    );
    this.save(stored);
  }

  private requireCurrentDecision(stored: Stored) {
    const source = this.repository.session(stored.receipt.sourceSessionId);
    if (
      !source?.meeting ||
      !activeMeetingDecision(source.meeting, stored.receipt.decisionVersionId)
    )
      throw new MeetingHandoffError('Only a current, adopted decision version can be started.');
  }

  private async dispatch(
    stored: Stored,
    target = this.availableTarget(stored),
    prepare = false,
  ): Promise<MeetingHandoffReceipt> {
    const { sourceSessionId, commandId } = stored.receipt;
    this.requireCurrentDecision(stored);
    if (!target) {
      stored.receipt.state = 'drafted';
      explain(
        stored,
        'The target is unavailable or has other pending work; saved as a draft.',
        'target_busy',
      );
      this.save(stored);
      return this.view(stored);
    }
    const workspace = this.deps.workspace;
    if (workspace && prepare) {
      const controller = new AbortController();
      this.preparing.set(stored.start.commandId, controller);
      let failed: 'worktree_failed' | 'setup_failed' | null = null;
      try {
        await this.prepareCopy(workspace.files, target.projectId, stored, controller.signal);
      } catch {
        failed = workspace.files.worktreeView(target.sessionId)
          ? 'setup_failed'
          : 'worktree_failed';
        if (failed === 'worktree_failed' && stored.creating) {
          const removed = await workspace.files
            .discardUnregisteredCopy(stored.creating)
            .catch(() => false);
          if (removed !== false) delete stored.creating;
        }
      } finally {
        this.preparing.delete(stored.start.commandId);
      }
      const latest = this.stored(sourceSessionId, commandId);
      if (!latest) throw new MeetingHandoffError('The handoff does not exist.', 404);
      if (latest.cancelRequested) return this.cancel(sourceSessionId, commandId);
      if (this.closed) return this.view(latest);
      if (failed !== 'worktree_failed' || !stored.creating) delete latest.creating;
      delete latest.setupId;
      if (failed) {
        latest.receipt.state = 'drafted';
        explain(
          latest,
          failed === 'worktree_failed'
            ? 'Could not create the working copy.'
            : 'Working copy setup did not finish.',
          failed,
        );
        this.save(latest);
        this.updateEntry(latest);
        return this.view(latest);
      }
      this.save(latest);
      return this.dispatch(latest);
    }
    const execution = await handoffExecution(workspace, target.projectId, stored.start);
    const current = this.stored(sourceSessionId, commandId);
    if (!current) throw new MeetingHandoffError('The handoff does not exist.', 404);
    if (current.cancelRequested) return this.cancel(sourceSessionId, commandId);
    if (current.receipt.state === 'cancelled') return this.view(current);
    // Another request can arrive while the server looks up the allowed checks.
    if (!this.availableTarget(current)) return this.dispatch(current, null);
    stored = current;
    stored.receipt.execution = execution;
    if (!stored.start.execution.checkIds && execution.checkIds?.length) {
      stored.start.meetingHandoff.automaticChecks = true;
      stored.receipt.automaticChecks = true;
    } else {
      delete stored.start.meetingHandoff.automaticChecks;
      delete stored.receipt.automaticChecks;
    }
    this.save(stored);
    let result: StartResult | null;
    try {
      result =
        this.deps.previous(stored.start.commandId) ??
        (await this.deps.start({ ...stored.start, execution }));
    } catch {
      result = this.deps.previous(stored.start.commandId);
    }
    stored = this.stored(sourceSessionId, commandId) ?? stored;
    if (result) this.settle(stored, result);
    else if (!stored.cancelRequested) this.unconfirmed(stored);
    if (stored.cancelRequested) {
      try {
        return await this.cancel(sourceSessionId, commandId);
      } catch {
        return this.view(this.stored(sourceSessionId, commandId) ?? stored);
      }
    }
    return this.view(stored);
  }

  private async prepareCopy(
    files: HandoffWorkspace['files'],
    projectId: string,
    stored: Stored,
    signal: AbortSignal,
  ) {
    const { sessionId } = stored.start;
    let copy = files.worktreeView(sessionId);
    if (!copy) {
      if (stored.creating && (await files.discardUnregisteredCopy(stored.creating)) === false)
        throw new Error('The unfinished working copy changed.');
      const binding = await files.view(projectId);
      signal.throwIfAborted();
      if (!binding?.isGit || binding.missing || !binding.status?.head) return;
      try {
        copy = await files.createWorktree(sessionId, projectId, undefined, {
          beforeAdd: (pending) => {
            signal.throwIfAborted();
            stored.creating = pending;
            this.save(stored);
          },
        });
      } catch (error) {
        copy = files.worktreeView(sessionId);
        if (!copy) throw error;
      }
    }
    signal.throwIfAborted();
    if (copy.removedAt || copy.missing) throw new Error('Working copy unavailable.');
    let setup: typeof copy.setup = null;
    if (!copy.setup) setup = await files.setupNewCopy(sessionId);
    else if (
      copy.setup.reason === 'interrupted' ||
      (copy.setup.state === 'cancelled' && stored.setupId === copy.setup.operationId) ||
      ((stored.launch || !stored.newTarget) && ['failed', 'cancelled'].includes(copy.setup.state))
    ) {
      const { target } = files.setupDetail(sessionId, copy.setup.operationId);
      setup = await files.startSetup(sessionId, {
        operationId:
          'setup_' +
          createHash('sha256')
            .update(
              canonicalJson([
                sessionId,
                stored.launch?.commandId ?? stored.start.commandId,
                copy.setup.operationId,
              ]),
            )
            .digest('hex')
            .slice(0, 40),
        target,
      });
    }
    if (setup?.state === 'running') {
      const latest = this.stored(stored.receipt.sourceSessionId, stored.receipt.commandId);
      if (latest) {
        latest.setupId = setup.operationId;
        this.save(latest);
      }
    }
    signal.throwIfAborted();
    await files.requireSetup(sessionId, signal);
  }

  private prepare(sourceSessionId: string, request: MeetingHandoffRequest, hash: string): Stored {
    return this.db
      .transaction(() => {
        const existing = this.stored(sourceSessionId, request.commandId);
        if (existing) {
          if (hash !== existing.hash)
            throw new MeetingHandoffError(
              'This handoff command already has different content.',
              409,
            );
          return existing;
        }
        const source = this.repository.session(sourceSessionId);
        const decision =
          source?.meeting && activeMeetingDecision(source.meeting, request.decisionVersionId);
        if (!source?.meeting)
          throw new MeetingHandoffError('The source meeting does not exist.', 404);
        if (!decision)
          throw new MeetingHandoffError(
            'Only a current, adopted decision version can be handed off.',
          );
        if (
          !this.db
            .prepare(
              'SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL',
            )
            .get(source.projectId)
        )
          throw new MeetingHandoffError('The project is archived.', 409);
        const options = request.planOptions;
        const now = this.deps.clock.nowIso();
        const key = createHash('sha256')
          .update(`${sourceSessionId}:${request.commandId}`)
          .digest('hex')
          .slice(0, 32);
        const target =
          request.target.kind === 'existing'
            ? this.repository.session(request.target.sessionId)
            : sessionOrThrow(
                planSessionCreate(
                  { projectId: source.projectId, title: request.target.title },
                  { now, sessionId: `session_handoff_${key}` },
                ),
              );
        if (
          !target ||
          target.meeting ||
          target.reviewPrOrigin ||
          target.archivedAt ||
          target.projectId !== source.projectId
        )
          throw new MeetingHandoffError(
            'The target must be an unarchived work session in this project.',
          );
        const sourceCriteria = meetingDecisionCriteria(decision);
        const selection =
          options &&
          selectMeetingCriteria({
            options,
            criteria: sourceCriteria,
            registeredScenarioIds: this.deps.registeredScenarioIds?.(source.projectId) ?? [],
          });
        if (selection && !selection.ok)
          throw new MeetingHandoffError(selection.code, 400, selection);
        const selected = selection?.selectedCriteria ?? sourceCriteria;
        const { criteria, leftOutCriteria } = meetingPlanCriteria(selected);
        const brief = decisionBrief({
          ...decision.content,
          acceptanceCriteria: selected.map((c) => c.text),
        });
        const board = source.meeting.board;
        const criteriaItemMap = selected.slice(0, criteria.length).flatMap(({ itemId }, index) => {
          const meta = decision.itemMetadata?.find((m) => m.itemId === itemId);
          if (!meta && !selection) return [];
          const cardId = meta?.boardCardId;
          const alternatives = cardId
            ? board?.alternativeGroups
                .filter((g) => g.cardIds.includes(cardId))
                .flatMap((g) => g.cardIds)
            : [];
          const dissentCardIds = board?.cards
            .filter(
              (c) =>
                c.kind === 'dissent' && (c.cardId === cardId || alternatives?.includes(c.cardId)),
            )
            .map((c) => c.cardId);
          return [
            {
              position: index + 1,
              itemId,
              ...(cardId ? { cardId } : {}),
              ...(meta?.sourceRefs ? { sourceRefs: meta.sourceRefs } : {}),
              ...(dissentCardIds?.length ? { dissentCardIds } : {}),
            },
          ];
        });
        const lineage = {
          ...(criteriaItemMap.length ? { criteriaItemMap } : {}),
          ...(selection || leftOutCriteria.length
            ? { leftOutCriteria: [...(selection?.leftOutCriteria ?? []), ...leftOutCriteria] }
            : {}),
        };
        const meetingHandoff = {
          sourceSessionId,
          targetSessionId: target.sessionId,
          commandId: request.commandId,
          decisionVersionId: request.decisionVersionId,
          ...lineage,
        };
        const active = this.deps.activeRun(target.sessionId);
        const pending = this.otherWork(target);
        const held = request.targetHasDraft
          ? 'draft_open'
          : active
            ? 'active_run'
            : pending
              ? 'pending_requests'
              : null;
        const draft = request.action === 'draft' || held;
        const startCommandId = `meeting_start_${key}`;
        const entryId = `entry_handoff_${key}`;
        const permissions = request.permissionMode
          ? { permissionMode: request.permissionMode }
          : {};
        const { advisor: _advisor, ...execution } = request.execution;
        const saved = planSessionEntry(
          target,
          target.sessionId,
          {
            ...permissions,
            intent: 'next',
            text: brief,
            state: 'undelivered',
            start: { mode: request.mode, ...execution, ...permissions },
            commandId: startCommandId,
            meetingHandoff,
          },
          { now, entryId },
        );
        sessionOrThrow(this.repository.saveSession(saved));
        const receipt: MeetingHandoffReceipt = {
          ...lineage,
          ...(options ? { planOptions: options } : {}),
          commandId: request.commandId,
          ...permissions,
          startCommandId,
          sourceSessionId,
          decisionVersionId: request.decisionVersionId,
          targetSessionId: target.sessionId,
          entryId,
          action: request.action,
          execution: request.execution,
          mode: request.mode,
          brief,
          state: draft ? 'drafted' : 'starting',
          runId: null,
          createdAt: now,
          result: null,
          detail: held ? HELD[held] : null,
          ...(held ? { reason: held } : {}),
        };
        const stored: Stored = {
          ...(request.target.kind === 'new' ? { newTarget: true } : {}),
          receipt,
          hash,
          start: {
            ...permissions,
            commandId: startCommandId,
            sessionId: target.sessionId,
            brief,
            criteria,
            meetingHandoff,
            mode: request.mode,
            execution: request.execution,
          },
        };
        this.db
          .prepare('INSERT INTO meeting_handoffs VALUES (?,?,?,?,?)')
          .run(
            sourceSessionId,
            request.commandId,
            target.sessionId,
            stored.hash,
            JSON.stringify(stored),
          );
        return stored;
      })
      .immediate();
  }

  receipt(sourceSessionId: string, commandId: string): MeetingHandoffReceipt | null {
    const stored = this.stored(sourceSessionId, commandId);
    return stored ? this.view(this.reconcile(stored)) : null;
  }

  list(sessionId: string): MeetingHandoffReceipt[] {
    const rows = this.db
      .prepare(
        'SELECT payload_json FROM meeting_handoffs WHERE source_session_id=? OR target_session_id=? ORDER BY rowid DESC',
      )
      .all(sessionId, sessionId) as { payload_json: string }[];
    return rows.map((row) => this.view(this.reconcile(readHandoff(row.payload_json))));
  }

  async cancel(sourceSessionId: string, commandId: string) {
    let stored = this.stored(sourceSessionId, commandId);
    if (!stored) throw new MeetingHandoffError('The handoff does not exist.', 404);
    stored = this.reconcile(stored);
    const state = stored.receipt.state;
    const current = stored.receipt.runId && this.deps.runResult(stored.receipt.runId);
    if (
      state === 'refused' ||
      (current && TERMINAL_WORK_PHASES.has(current.phase)) ||
      (!stored.cancelRequested && state === 'cancelled')
    )
      return this.view(stored);
    stored.cancelRequested = true;
    stored.receipt.state = 'uncertain';
    explain(
      stored,
      'Cancellation was requested; the runtime has not confirmed it yet.',
      'cancelling',
    );
    this.save(stored);
    const preparing = this.preparing.get(stored.start.commandId);
    if (preparing) {
      preparing.abort();
      return this.view(stored);
    }
    try {
      const files = this.deps.workspace?.files;
      if (files && (stored.creating || stored.setupId) && state !== 'drafted') {
        const id = stored.start.sessionId;
        if (stored.creating && !files.worktreeView(id))
          await files.discardUnregisteredCopy(stored.creating);
        const setup = files.worktreeView(id)?.setup;
        if (
          setup &&
          (stored.setupId === setup.operationId || (!stored.setupId && stored.creating)) &&
          ['running', 'uncertain'].includes(setup.state)
        ) {
          const stopped = await files.stopSetup(
            id,
            setup.operationId,
            files.setupDetail(id, setup.operationId).target,
          );
          if (['running', 'uncertain'].includes(stopped.state)) return this.view(stored);
        }
      }
      if (state !== 'drafted')
        await this.deps.cancelStart(stored.start.commandId, stored.start.sessionId);
    } catch {
      throw new MeetingHandoffError(
        'Cancellation could not be confirmed. Retry cancellation using this handoff receipt.',
        503,
      );
    }
    stored = this.stored(sourceSessionId, commandId) ?? stored;
    const known = this.deps.previous(stored.start.commandId);
    if (known && known.runId !== stored.receipt.runId) this.settle(stored, known);
    this.confirmCancellation(stored);
    return this.view(stored);
  }

  private confirmCancellation(stored: Stored) {
    const { runId } = stored.receipt;
    const result = runId ? this.deps.runResult(runId) : null;
    if (runId && (!result || !TERMINAL_WORK_PHASES.has(result.phase))) return;
    const cancelled = !runId || result?.phase === 'cancelled';
    if (runId) delete stored.cancelRequested;
    stored.receipt.state = cancelled ? 'cancelled' : 'started';
    if (cancelled) explain(stored, 'The person cancelled this handoff.', 'cancelled');
    else explain(stored, null);
    this.db
      .transaction(() => {
        this.save(stored);
        this.updateEntry(stored);
      })
      .immediate();
  }

  async rediscuss(
    sourceSessionId: string,
    commandId: string,
    { ask, question, ...request }: MeetingRediscussRequest,
  ): Promise<MeetingResult> {
    const receipt = this.receipt(sourceSessionId, commandId);
    const result = receipt?.runId ? this.deps.runResult(receipt.runId) : null;
    if (!receipt?.runId || !result || !TERMINAL_WORK_PHASES.has(result.phase))
      throw new MeetingHandoffError('Wait for a terminal work result before discussing it.', 409);
    const meeting = ask && this.repository.session(sourceSessionId)?.meeting;
    const speaker =
      meeting &&
      handoffSpeakers(receipt, meeting).find((item) => item.participantId === ask.participantId);
    if (ask && !speaker)
      throw new MeetingHandoffError('This participant raised nothing this handoff rests on.');
    const shortened = (result.text?.length ?? 0) > 16_000;
    const workResult: MeetingWorkResult = {
      diagnostics: {
        decisionVersionId: receipt.decisionVersionId,
        targetSessionId: receipt.targetSessionId,
        runId: result.runId,
        artifactVersionId: result.artifactVersionId,
      },
      status: result.status,
      phase: result.phase,
      points: speaker ? [...new Set([...speaker.raised, ...speaker.objected])] : [],
      ...resultConditions(this.db, result.runId, result.conditions, result.repairCount),
      shortened,
      text:
        shortened && result.text
          ? result.text.slice(0, 7998).replace(/[\uD800-\uDBFF]$/, '') +
            '\n…\n' +
            result.text.slice(-7998).replace(/^[\uDC00-\uDFFF]/, '')
          : result.text,
    };
    return this.deps.discuss(
      sourceSessionId,
      {
        kind: 'message',
        ...request,
        text: ask?.question ?? question ?? 'Does this result meet what we agreed on?',
        ...(ask ? { mentions: [ask.participantId] } : {}),
      },
      workResult,
    );
  }

  private stored(sourceSessionId: string, commandId: string): Stored | null {
    const row = this.db
      .prepare(
        'SELECT payload_json FROM meeting_handoffs WHERE source_session_id=? AND command_id=?',
      )
      .get(sourceSessionId, commandId) as { payload_json: string } | undefined;
    return row ? readHandoff(row.payload_json) : null;
  }

  private save(stored: Stored) {
    this.db
      .prepare(
        'UPDATE meeting_handoffs SET payload_json=? WHERE source_session_id=? AND command_id=?',
      )
      .run(JSON.stringify(stored), stored.receipt.sourceSessionId, stored.receipt.commandId);
  }

  private reconcile(stored: Stored): Stored {
    if (['starting', 'uncertain', 'cancelled'].includes(stored.receipt.state)) {
      const known = this.deps.previous(stored.start.commandId);
      if (known && (!stored.cancelRequested || known.runId !== stored.receipt.runId))
        this.settle(stored, known);
    }
    if (stored.cancelRequested && stored.receipt.runId) this.confirmCancellation(stored);
    return stored;
  }

  private settle(stored: Stored, result: StartResult) {
    this.db
      .transaction(() => {
        stored.receipt.runId = result.runId;
        if (result.requestId) stored.receipt.requestId = result.requestId;
        if (!stored.cancelRequested && stored.receipt.state !== 'cancelled') {
          stored.receipt.state =
            result.receipt.status === 'cancelled'
              ? 'cancelled'
              : result.runId
                ? 'started'
                : result.receipt.error?.code === 'RUN_ALREADY_ACTIVE'
                  ? 'drafted'
                  : 'refused';
          const refused = result.receipt.error;
          explain(stored, refused?.message ?? null, refused?.code);
        }
        if (stored.cancelRequested && result.runId) stored.receipt.state = 'uncertain';
        this.save(stored);
        if (!stored.cancelRequested) this.updateEntry(stored);
      })
      .immediate();
  }

  private updateEntry(stored: Stored) {
    const receipt = stored.receipt;
    const result = this.repository.updateSessionEntryNow(receipt.targetSessionId, receipt.entryId, {
      state:
        receipt.state === 'cancelled'
          ? 'dismissed'
          : receipt.state === 'started'
            ? 'started'
            : receipt.state === 'refused'
              ? 'refused'
              : 'undelivered',
      runId: receipt.runId,
      detail: receipt.detail,
    });
    if (
      !result.ok &&
      result.error === 'not_found' &&
      !this.repository.session(receipt.targetSessionId)
    )
      return;
    sessionOrThrow(result);
  }

  private view(stored: Stored): MeetingHandoffReceipt {
    const result = stored.receipt.runId ? this.deps.runResult(stored.receipt.runId) : null;
    const titleOf = (kept: string | undefined, sessionId: string) =>
      (kept ?? this.repository.session(sessionId)?.title)?.slice(0, 200) || undefined;
    const sourceTitle = titleOf(stored.receipt.sourceTitle, stored.receipt.sourceSessionId);
    const targetTitle = titleOf(stored.receipt.targetTitle, stored.receipt.targetSessionId);
    return {
      ...stored.receipt,
      ...(stored.receipt.automaticChecks && result
        ? {
            execution: {
              ...stored.receipt.execution,
              checkIds: result.conditions.options.checkIds,
            },
          }
        : {}),
      ...(stored.receipt.state === 'starting' && this.preparing.has(stored.start.commandId)
        ? { preparingCopy: true }
        : {}),
      ...(sourceTitle ? { sourceTitle } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      criteria: stored.start.criteria,
      result: result
        ? {
            runId: result.runId,
            phase: result.phase,
            repairCount: result.repairCount,
            status: result.status,
            artifactVersionId: result.artifactVersionId,
          }
        : null,
    };
  }
}

export function registerMeetingHandoffRoutes(app: FastifyInstance, service: MeetingHandoffService) {
  app.addHook('onReady', async () => service.resume());
  app.addHook('preClose', () => service.close());
  const fail = (error: unknown, reply: FastifyReply) => {
    if (error instanceof MeetingHandoffError)
      return reply
        .code(error.status)
        .send({ error: { message: error.message, ...error.conflict } });
    throw error;
  };
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs',
    async (request, reply) => {
      try {
        return {
          handoff: await service.send(
            request.params.sessionId,
            request.body as MeetingHandoffRequest,
          ),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.get<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/meeting-handoffs',
    async (request) => ({ handoffs: service.list(request.params.sessionId) }),
  );
  app.get<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId',
    async (request, reply) => {
      const handoff = service.receipt(request.params.sessionId, request.params.commandId);
      return handoff
        ? { handoff }
        : reply.code(404).send({ error: { message: 'The handoff does not exist.' } });
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/cancel',
    async (request, reply) => {
      try {
        return {
          handoff: await service.cancel(request.params.sessionId, request.params.commandId),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/start',
    async (request, reply) => {
      try {
        return {
          handoff: await service.startDraft(
            request.params.sessionId,
            request.params.commandId,
            request.body as MeetingHandoffStartRequest,
          ),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/rediscuss',
    async (request, reply) => {
      const body = MeetingRediscussRequest.safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: { message: 'Invalid discussion request.' } });
      try {
        return await service.rediscuss(
          request.params.sessionId,
          request.params.commandId,
          body.data,
        );
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
}

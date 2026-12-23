import { ApiError, parseGoalCommand } from '@corral/client';
import type {
  CommandError,
  ConversationGoalInput,
  CreateRunRequest,
  ImageAttachment,
  ModelChoice,
  PermissionMode,
  RunReadiness,
  RunReference,
  SkillRef,
  TextAttachment,
} from '@corral/contracts';
import {
  type CancelStartRequest,
  type CancelStartResult,
  queueSubmissionRevision,
  type RunSummary,
  type SessionEntryStart,
  type SessionIntent,
  type StartRunResult,
  type WorkSession,
} from '@corral/core';
import type { createPendingSessionCommands } from '../../../pendingCommands.ts';
import type { StudioServices } from '../../../services.tsx';
import { conversationRequest } from '../../../sessionActions.ts';
import type { Delivery } from '../../composerIntent.ts';
import { requestCommandSeed } from '../../modelChoice.ts';

// The composer's send paths as plain functions: a new request, a queued one, an instruction to
// a running execution (a join or an interrupt). The component owns the state; these get it, and the services, as arguments.

export const newCommandId = () => `cmd_${globalThis.crypto.randomUUID()}`;

export type PendingSessionCommands = ReturnType<typeof createPendingSessionCommands<ComposerSend>>;
export type PendingCommand = NonNullable<ReturnType<PendingSessionCommands['get']>>;

export type Ref<T> = { current: T };

/** A session's one uncertain command: a retry after a lost answer reuses its ID. */
export interface CommandSlot {
  sessionId: string;
  pending: Ref<PendingCommand | null>;
  store: Pick<PendingSessionCommands, 'get' | 'set' | 'delete'>;
  newId: () => string;
  remember?: (command: PendingCommand, withdrawal?: CancelStartRequest) => void;
  /** A send is in flight: pressing it again sends nothing more. */
  sending: Ref<boolean>;
}

// One command ID per request: a retry after a lost answer reuses it, so the runtime returns
// the first receipt instead of starting a second run.
export function commandFor(slot: CommandSlot, key: string, commandId?: string): string {
  if (slot.pending.current?.key !== key) {
    slot.pending.current = { key, commandId: commandId ?? slot.newId() };
    slot.store.set(slot.sessionId, slot.pending.current);
  }
  return slot.pending.current.commandId;
}

export function clearPending(slot: CommandSlot) {
  if (slot.store.get(slot.sessionId) === slot.pending.current) slot.store.delete(slot.sessionId);
  slot.pending.current = null;
}

export interface PendingStart {
  controller: AbortController;
  commandId: string;
  started: boolean;
  cancellation?: Promise<CancelStartResult>;
  queueEntry?: SessionEntryInput;
  rememberWithdrawal?: (command: CancelStartRequest) => void;
  withdrawal?: { command: CancelStartRequest; result: Promise<WithdrawalResult> };
}

type WithdrawalResult = CancelStartResult | 'rejected' | null;

async function withdrawQueueEntry(
  services: Pick<StudioServices, 'transport'>,
  command: CancelStartRequest,
): Promise<WithdrawalResult> {
  try {
    return await services.transport.cancelStart(command);
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) return 'rejected';
    return null;
  }
}

export function cancelPendingStart(
  services: Pick<StudioServices, 'transport'>,
  sessionId: string,
  request: PendingStart | null,
  newId: () => string,
) {
  if (!request || request.controller.signal.aborted) return;
  if (request.queueEntry) {
    const command = {
      commandId: request.commandId,
      sessionId,
      cancelCommandId: newId(),
      queueRevision: queueSubmissionRevision(sessionId, request.queueEntry),
    };
    request.rememberWithdrawal?.(command);
    request.withdrawal = {
      command,
      result: withdrawQueueEntry(services, command),
    };
  } else if (request.started) {
    request.cancellation = services.transport.cancelStart({
      commandId: request.commandId,
      sessionId,
      cancelCommandId: newId(),
    });
  }
  request.controller.abort();
}

export interface StartDeps {
  checkOnly?: () => boolean;
  invokedSkill?: SkillRef;
  services: Pick<StudioServices, 'mode' | 'live' | 'transport'>;
  session: WorkSession;
  choice: ModelChoice;
  tools?: import('../../sessionDraft.ts').ToolSettings | undefined;
  /** A follow-up carries the session's turns through the newest ended run. */
  throughRunId: string | null;
  compact?: boolean;
  commands: CommandSlot;
  pendingStart: Ref<PendingStart | null>;
  onStarting: (choosing: boolean) => void;
}

export interface StartOutcome {
  runId: string | null;
  detail: string | null;
  code?: string | undefined;
  error?: CommandError | undefined;
  cancelled?: boolean;
  cancelError?: string;
  /** The start body that was sent; a new request records its snapshot from it. */
  request?: CreateRunRequest;
}

/**
 * What a session entry keeps of a start body for the server to start it with: the body without
 * the command, request text, session, conversation and references (features/composer-flow.md).
 */
export function entryStart(request: CreateRunRequest): SessionEntryStart {
  const {
    schemaVersion: _version,
    commandId: _commandId,
    brief: _brief,
    sessionId: _sessionId,
    conversation: _conversation,
    references: _references,
    goal: _goal,
    ...start
  } = request;
  return start;
}

/** The start a next request is saved with: the server starts it with this once the run ends. */
export function queuedStart(
  deps: Pick<StartDeps, 'services' | 'session' | 'choice' | 'tools'>,
  brief: string,
  permissionMode?: PermissionMode,
): SessionEntryStart {
  return entryStart(
    conversationRequest(deps.services, deps.session, {
      ...(permissionMode ? { permissionMode } : {}),
      commandId: '',
      brief,
      choice: deps.choice,
      ...deps.tools,
    }),
  );
}

export class PreparationError extends Error {
  readonly problem: RunReadiness['problems'][number];
  constructor(problem: RunReadiness['problems'][number]) {
    super(problem.message);
    this.problem = problem;
  }
}

async function prepare(
  deps: StartDeps,
  pending: PendingStart,
  proposed: CreateRunRequest,
): Promise<CreateRunRequest> {
  const { commands, services, session } = deps;
  const command = commands.pending.current;
  if (command?.commandId === proposed.commandId && command.request) return command.request;
  const signal = pending.controller.signal;
  const readiness = await services.transport.prepareRun(proposed, signal);
  signal.throwIfAborted();
  if (!readiness.ready) {
    if (readiness.problems[0]) throw new PreparationError(readiness.problems[0]);
    throw new Error('Preparation failed');
  }
  if (command?.commandId === proposed.commandId) {
    command.request = structuredClone(proposed);
    commands.store.set(session.sessionId, command);
    commands.remember?.(command);
    return command.request;
  }
  return proposed;
}

export class StartCancelled extends Error {}

async function withStart<T>(
  deps: StartDeps,
  proposed: CreateRunRequest,
  send: (request: PendingStart, body: CreateRunRequest) => Promise<T>,
) {
  const request: PendingStart = {
    controller: new AbortController(),
    commandId: proposed.commandId,
    started: false,
  };
  deps.pendingStart.current = request;
  deps.onStarting(true);
  try {
    const body = await prepare(deps, request, proposed);
    request.controller.signal.throwIfAborted();
    if (deps.checkOnly?.()) throw new StartCancelled();
    return await send(request, body);
  } catch (failure) {
    if (
      request.controller.signal.aborted &&
      failure instanceof DOMException &&
      failure.name === 'AbortError'
    )
      throw new StartCancelled();
    throw failure;
  } finally {
    if (deps.pendingStart.current === request) {
      deps.pendingStart.current = null;
      deps.onStarting(false);
    }
  }
}

export async function startNext(
  deps: StartDeps,
  brief: string,
  commandId: string = deps.commands.newId(),
  refs: RunReference[] = [],
  requestPermissionMode?: PermissionMode,
  /** A saved request's own start snapshot, so a person's start equals the server's. */
  start?: SessionEntryStart,
  goal?: ConversationGoalInput,
): Promise<StartOutcome> {
  const { services, session } = deps;
  // The server starts a saved request with this body (apps/server/src/session-queue.ts).
  const proposed: CreateRunRequest = start
    ? {
        ...start,
        schemaVersion: '0.1',
        commandId,
        sessionId: session.sessionId,
        brief,
        ...(deps.throughRunId ? { conversation: { throughRunId: deps.throughRunId } } : {}),
        ...(refs.length ? { references: refs } : {}),
      }
    : conversationRequest(services, session, {
        ...(requestPermissionMode ? { permissionMode: requestPermissionMode } : {}),
        commandId,
        brief,
        choice: deps.choice,
        ...deps.tools,
        ...(deps.throughRunId
          ? { throughRunId: deps.throughRunId, ...(deps.compact ? { compact: true } : {}) }
          : {}),
        ...(refs.length ? { references: refs } : {}),
      });
  if (goal) proposed.goal = goal;
  if (!start && deps.invokedSkill) proposed.invokedSkill = deps.invokedSkill;
  const previous = deps.commands.pending.current?.request;
  const prior =
    previous?.commandId === commandId
      ? await services.transport.getStartReceipt?.(commandId)
      : null;
  if (prior?.sessionId && prior.sessionId !== session.sessionId)
    throw new Error('Start receipt belongs to another session.');
  const { body, result, cancellation } =
    prior && previous
      ? { body: previous, result: prior, cancellation: null }
      : await withStart(deps, proposed, async (request, body) => {
          request.started = true;
          let result: StartRunResult;
          try {
            result = await services.transport.startRun(body, request.controller.signal);
          } catch (failure) {
            if (!request.cancellation) throw failure;
            const cancelled = await request.cancellation;
            if (!cancelled.start) throw new DOMException('Cancelled', 'AbortError');
            result = cancelled.start;
          }
          const cancellation = request.cancellation ? await request.cancellation : null;
          return { body, result: cancellation?.start ?? result, cancellation };
        });
  if (!result.runId && result.receipt.status === 'cancelled') throw new StartCancelled();
  return {
    request: body,
    runId: result.runId,
    detail: result.receipt.error?.message ?? null,
    code: result.receipt.error?.code,
    error: result.receipt.error ?? undefined,
    cancelled: cancellation !== null,
    ...(cancellation?.cancellation?.error
      ? { cancelError: cancellation.cancellation.error.message }
      : {}),
  };
}

export type SessionEntryInput = Parameters<StudioServices['repository']['addSessionEntry']>[1];

export interface RecordDeps {
  services: Pick<StudioServices, 'repository'>;
  session: WorkSession;
  messages: { failed: (message: string) => string };
  /** The first request names the session; project lists reload. */
  onTitleChange: () => void;
}

export async function recordEntry(
  deps: RecordDeps,
  entry: SessionEntryInput,
  signal?: AbortSignal,
) {
  const saved = signal
    ? await deps.services.repository.addSessionEntry(deps.session.sessionId, entry, signal)
    : await deps.services.repository.addSessionEntry(deps.session.sessionId, entry);
  if (!saved.ok)
    throw new Error(
      saved.error === 'storage_unavailable' ? saved.message : deps.messages.failed(saved.message),
    );
  if (saved.session.title !== deps.session.title) deps.onTitleChange();
}

/** Why the last request did not start; the text stays in the box to send again. */
export interface Refusal {
  message: string;
  reason?: CommandError['reason'];
  code?: string | undefined;
  owner?: CommandError['owner'];
  network?: boolean;
  volatile?: boolean;
  withdrawal?: boolean;
  field?: string;
  /**
   * The refused request is in the conversation with its reason: its message's meta line says
   * why, so the composer does not say it again (features/composer-flow.md).
   */
  recorded?: boolean;
}

export interface SendDeps extends StartDeps, RecordDeps {
  services: Pick<StudioServices, 'mode' | 'live' | 'transport' | 'controlGoal' | 'repository'>;
  messages: {
    failed: (message: string) => string;
    refreshFailed: string;
  };
  ownActive: Pick<RunSummary, 'runId'> | null;
  runMode: 'mock' | 'live';
  onStarted?: (runId: string | null) => void;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null) => void;
  setRefusal: (refusal: Refusal | null) => void;
  invalidate: () => Promise<void>;
  onChange: () => void;
  /** Clears the sent draft; an intent that did not carry an item keeps it in the box. */
  clearDraft: (revision: number, preserveAttachments: boolean, preserveImages: boolean) => void;
}

export interface SendInput {
  answerLayout?: SessionEntryInput['answerLayout'];
  invokedSkill?: SkillRef;
  body: string;
  intent: SessionIntent;
  /** An instruction's delivery, a join or an interrupt; null for any other intent. */
  delivery: Delivery | null;
  steerTarget: string;
  references: RunReference[];
  attachments: TextAttachment[];
  images: ImageAttachment[];
  permissionMode: PermissionMode | undefined;
  /** A separate note can retry its queue entry after losing its receipt. */
  queueCommandId?: string;
  /** The draft revision captured when this send began. */
  revision: number;
}

export interface ComposerSend {
  input: SendInput;
  settings: Pick<SendDeps, 'choice' | 'tools' | 'throughRunId' | 'compact' | 'ownActive'>;
  withdrawal?: CancelStartRequest;
  stamp?: string | null;
}

export function submissionKey({ input, settings }: ComposerSend) {
  const { body, intent, delivery, steerTarget, attachments, images, permissionMode, invokedSkill } =
    input;
  if (intent === 'steer')
    return [
      'steer',
      settings.ownActive?.runId,
      steerTarget,
      delivery,
      body,
      attachments.map((item) => item.sha256).join(','),
    ].join('\u0000');
  const refs = [...input.references, ...attachments, ...images];
  const seed =
    requestCommandSeed(body, refs, settings.choice, settings.tools) +
    (permissionMode ? `\u0000permission:${permissionMode}` : '') +
    (settings.compact ? '\u0000compact' : '') +
    (invokedSkill ? `\u0000skill:${invokedSkill.resourceHash}:${invokedSkill.entry}` : '');
  return intent === 'queue' ? `queue\u0000${seed}` : seed;
}

/** Whether a send went through, and whether the runtime lowered its interrupt to a join. */
export interface SendOutcome {
  sent: boolean;
  lowered: boolean;
  startedRunId: string | null;
  goalLookup?: 'present' | 'absent';
  queueCancellation?: 'started' | 'withdrawn' | 'rejected';
  unconfirmedWithdrawal?: CancelStartRequest;
}

async function refresh(deps: SendDeps, startedRunId?: string | null) {
  try {
    await deps.invalidate();
  } catch {
    if (startedRunId) deps.onStarted?.(null);
    deps.setError(deps.messages.refreshFailed);
  }
  deps.onChange();
}

/** A refused request keeps its text, intent and references so it can be fixed and resent. */
async function refused(
  deps: SendDeps,
  { message, code, owner, reason }: Refusal,
  recorded = false,
) {
  // A refusal is final for that command; the next attempt is a new command.
  clearPending(deps.commands);
  deps.setRefusal({ message, code, reason, owner, ...(recorded ? { recorded } : {}) });
  await refresh(deps);
}

/** Sends the composer's text as its intent says. */
export const waitsForSetup = (failure: unknown) =>
  failure instanceof ApiError &&
  failure.code === 'RUN_ALREADY_ACTIVE' &&
  failure.owner?.kind === 'operation' &&
  failure.owner.operationKind === 'setup' &&
  failure.owner.state === 'active';

export async function sendRequest(deps: SendDeps, input: SendInput): Promise<SendOutcome> {
  const { services, ownActive } = deps;
  const { body, intent, delivery, steerTarget, attachments, images, permissionMode } = input;
  const outcome: SendOutcome = { sent: false, lowered: false, startedRunId: null };
  // Pressing the same send again while it is in flight sends nothing more.
  if (deps.commands.sending.current) return outcome;
  deps.commands.sending.current = true;
  deps.setBusy(true);
  deps.setError(null);
  deps.setRefusal(null);
  const waiting = (
    commandId: string,
    afterSetup: boolean,
  ): SessionEntryInput & { start: SessionEntryStart } => ({
    intent: 'queue',
    text: body,
    ...(input.answerLayout ? { answerLayout: input.answerLayout } : {}),
    state: 'queued',
    commandId,
    ...(afterSetup ? { afterSetup: true as const } : {}),
    // Started later, it carries what a new request sent now would (session-queue.ts).
    ...(input.references.length ? { references: input.references } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(images.length ? { images } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    start: {
      ...queuedStart(deps, body, permissionMode),
      ...(input.invokedSkill ? { invokedSkill: input.invokedSkill } : {}),
    },
  });
  const refs: RunReference[] = [...input.references, ...attachments, ...images];
  const key = submissionKey({ input, settings: deps });
  const again = deps.commands.pending.current?.key === key;
  const keepDraft = () => {
    clearPending(deps.commands);
    return outcome;
  };
  const sent = async () => {
    clearPending(deps.commands);
    // Text attachments ride every send; images a new or a next request (features/composer-flow.md).
    deps.clearDraft(
      input.revision,
      false,
      (intent !== 'next' && intent !== 'queue') || goal?.kind === 'show' || goal?.kind === 'clear',
    );
    await refresh(deps, outcome.startedRunId);
    outcome.sent = true;
    return outcome;
  };
  const goal =
    !input.answerLayout && intent === 'next' && services.mode === 'server'
      ? parseGoalCommand(body, refs)
      : null;
  const recoverEntry = async (commandId: string) => {
    const session = await services.repository.getSession(deps.session.sessionId);
    if (session?.sessionId !== deps.session.sessionId) throw new Error('Session unavailable.');
    const entry = session.entries.find((item) => item.commandId === commandId);
    if (!entry) return null;
    if (entry.state === 'refused') {
      await refused(deps, entry.refusal ?? { message: entry.detail ?? '' }, true);
      return outcome;
    }
    if (entry.state === 'started') outcome.startedRunId = entry.runId;
    return sent();
  };
  const finishWithdrawal = async (command: CancelStartRequest, result: WithdrawalResult) => {
    if (result === 'rejected') {
      outcome.queueCancellation = 'rejected';
      clearPending(deps.commands);
      await refresh(deps);
      return outcome;
    }
    if (result?.queue === 'started' && result.start?.runId) {
      outcome.queueCancellation = 'started';
      outcome.startedRunId = result.start.runId;
      return sent();
    }
    if (result?.queue === 'withdrawn') {
      outcome.queueCancellation = 'withdrawn';
      clearPending(deps.commands);
    } else {
      outcome.unconfirmedWithdrawal = command;
    }
    await refresh(deps);
    return outcome;
  };
  let started: string | null = null;
  try {
    if (goal?.kind === 'show' || goal?.kind === 'clear') {
      if (deps.checkOnly?.()) return keepDraft();
      let control = again ? deps.commands.pending.current?.goalControl : undefined;
      if (!control) {
        const session = await services.repository.getSession(deps.session.sessionId);
        if (deps.checkOnly?.()) return keepDraft();
        if (goal.kind === 'show') outcome.goalLookup = session?.goal ? 'present' : 'absent';
        if (goal.kind === 'clear' && session?.goal) {
          control = {
            type: 'clear_goal',
            commandId: commandFor(deps.commands, key),
            goalId: session.goal.goalId,
            expectedGoalRevision: session.goalRevision ?? 0,
          };
          const pending = deps.commands.pending.current!;
          pending.goalControl = control;
          deps.commands.store.set(session.sessionId, pending);
          deps.commands.remember?.(pending);
        }
      }
      if (control && services.controlGoal)
        await services.controlGoal(deps.session.sessionId, control);
      return await sent();
    }
    if (intent === 'next') {
      const commandId = commandFor(deps.commands, key);
      started = commandId;
      const recovered = again ? await recoverEntry(commandId) : null;
      if (recovered) return recovered;
      if (deps.checkOnly?.() && !deps.commands.pending.current?.request) return keepDraft();
      const {
        runId,
        detail,
        code,
        error: commandError,
        cancelled,
        cancelError,
        request,
      } = await startNext(
        input.invokedSkill ? { ...deps, invokedSkill: input.invokedSkill } : deps,
        goal?.kind === 'set' ? goal.criteria.join('\n') : body,
        commandId,
        refs,
        permissionMode,
        undefined,
        goal?.kind === 'set'
          ? { criteria: goal.criteria, expectedGoalRevision: deps.session.goalRevision ?? 0 }
          : undefined,
      );
      await recordEntry(deps, {
        ...(permissionMode ? { permissionMode } : {}),
        intent,
        text: body,
        ...(input.answerLayout ? { answerLayout: input.answerLayout } : {}),
        state: runId ? 'started' : 'refused',
        runId,
        detail,
        refusal: commandError ?? null,
        commandId,
        ...(input.references.length ? { references: input.references } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(images.length ? { images } : {}),
        ...(request ? { start: entryStart(request) } : {}),
      });
      if (cancelled) {
        clearPending(deps.commands);
        if (cancelError) deps.setError(cancelError);
        await refresh(deps);
        return outcome;
      }
      if (!runId) {
        await refused(
          deps,
          commandError ?? { message: detail ?? deps.messages.failed(''), code },
          Boolean(detail),
        );
        return outcome;
      }
      outcome.startedRunId = runId;
      deps.onStarted?.(runId);
    } else if (intent === 'queue') {
      const commandId = input.queueCommandId ?? commandFor(deps.commands, key);
      const withdrawal = deps.commands.pending.current?.retry?.withdrawal;
      if (withdrawal && withdrawal.commandId === commandId)
        return await finishWithdrawal(withdrawal, await withdrawQueueEntry(services, withdrawal));
      const recovered = again ? await recoverEntry(commandId) : null;
      if (recovered) return recovered;
      if (deps.checkOnly?.()) return keepDraft();
      const entry = waiting(commandId, false);
      const cancelled = await withStart(
        deps,
        {
          ...entry.start,
          schemaVersion: '0.1',
          commandId,
          brief: body,
          sessionId: deps.session.sessionId,
          ...(refs.length ? { references: refs } : {}),
        },
        async (request, prepared) => {
          const submission = { ...entry, start: entryStart(prepared) };
          if (services.mode === 'server') {
            request.queueEntry = submission;
            const command = deps.commands.pending.current;
            if (command?.commandId === commandId)
              request.rememberWithdrawal = (withdrawal) =>
                deps.commands.remember?.(command, withdrawal);
          }
          try {
            await recordEntry(deps, submission, request.controller.signal);
          } catch (error) {
            if (!request.withdrawal) throw error;
          }
          if (request.withdrawal)
            return finishWithdrawal(request.withdrawal.command, await request.withdrawal.result);
          return null;
        },
      );
      if (cancelled) return cancelled;
    } else if (intent === 'steer' && delivery && ownActive && steerTarget) {
      const commandId = commandFor(deps.commands, key);
      const recovered = again ? await recoverEntry(commandId) : null;
      if (recovered) return recovered;
      const prior = again ? await services.transport.getReceipt(ownActive.runId, commandId) : null;
      if (prior && (prior.runId !== ownActive.runId || prior.commandId !== commandId))
        throw new Error('Message receipt identity mismatch.');
      if (prior || deps.checkOnly?.()) {
        services.transport.commandRecovery?.confirmed(ownActive.runId, commandId);
        if (!prior) return keepDraft();
      }
      const command = deps.commands.pending.current;
      if (!again && command) deps.commands.remember?.(command);
      const receipt =
        prior ??
        (await services.transport.sendCommand({
          schemaVersion: '0.1',
          commandId,
          runId: ownActive.runId,
          type: 'steer',
          payload: {
            targetExecutionId: steerTarget,
            text: body,
            delivery,
            ...(attachments.length ? { attachments } : {}),
          },
        }));
      // The instruction's own record (the run's directive) keeps its attachments.
      await recordEntry(deps, {
        intent,
        text: body,
        state: receipt.error ? 'refused' : 'sent',
        runId: ownActive.runId,
        executionId: steerTarget,
        detail: receipt.error?.message ?? null,
        refusal: receipt.error ?? null,
        commandId,
      });
      if (receipt.error) {
        await refused(deps, receipt.error, Boolean(receipt.error.message));
        return outcome;
      }
      // An interrupt the target cannot take is lowered to the next request by the runtime
      // (features/steering.md "전달 방식"); the receipt's boundary says so.
      outcome.lowered = delivery === 'interrupt' && receipt.requestedBoundary === 'next_request';
    } else {
      return outcome;
    }
    return await sent();
  } catch (failure) {
    if (failure instanceof StartCancelled) {
      clearPending(deps.commands);
      return outcome;
    }
    if (failure instanceof PreparationError) {
      clearPending(deps.commands);
      deps.setRefusal(failure.problem);
      return outcome;
    }
    if (intent === 'next' && !goal && started && waitsForSetup(failure)) {
      try {
        await recordEntry(deps, waiting(started, true));
      } catch (lost) {
        deps.setRefusal({
          message: lost instanceof Error ? lost.message : String(lost),
          network: true,
        });
        return outcome;
      }
      return await sent();
    }
    if (goal && failure instanceof ApiError && failure.status >= 400 && failure.status < 500) {
      await refused(deps, failure);
      return outcome;
    }
    if (
      failure instanceof ApiError &&
      failure.owner &&
      ['RUN_ALREADY_ACTIVE', 'RESOURCE_CAPACITY'].includes(failure.code)
    ) {
      await refused(deps, failure);
      return outcome;
    }
    if (goal?.kind === 'show' || goal?.kind === 'clear') commandFor(deps.commands, key);
    // The answer was lost: the request may or may not have arrived. The text stays, and a
    // retry reuses the same command ID, so the runtime returns the first receipt.
    deps.setRefusal({
      message: failure instanceof Error ? failure.message : String(failure),
      network: true,
    });
    return outcome;
  } finally {
    deps.commands.sending.current = false;
    deps.setBusy(false);
  }
}

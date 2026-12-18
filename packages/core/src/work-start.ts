import {
  type AgentConfig,
  type CommandError,
  type CreateRunRequest,
  canonicalJson,
  type HarnessBindingRef,
  type ModelProfileSnapshot,
  type PlaybookSelection,
  type PlaybookSnapshot,
  type RunReadiness,
  type SkillRef,
  type StartRunRequest,
} from '@corral/contracts';
import type { GoalWork } from './conversation-goal.ts';
import type { StartRunResult } from './coordinator.ts';
import { sha256Hex } from './definition-hash.ts';
import { buildRunRequest, type SessionFiles } from './execution.ts';
import { resolveBuiltinPlaybook } from './playbooks.ts';

type StartSignal = { readonly aborted: boolean };
type Models = Record<string, ModelProfileSnapshot>;
type Problem = RunReadiness['problems'][number];
type Preparation =
  | { ok: false; field: Problem['field']; error: CommandError }
  | { ok: true; body: StartRunRequest; models?: Models; sessionHarness?: HarnessBindingRef };

type NewSession = { projectId: string; mode: SessionFiles['mode'] };
export interface WorkStartContext<S extends StartSignal = StartSignal> {
  signal?: S;
  newSession?: NewSession;
  goalWork?: GoalWork;
  preparedModels?: Models;
  sessionCriteria?: readonly string[];
  sessionAdvisor?: { modelProfile: string } | null;
}

export interface WorkStarterDeps<S extends StartSignal = StartSignal> {
  webSearch?: boolean;
  prepareModels?(
    profiles: string[],
    mode: CreateRunRequest['mode'],
  ): { ok: true; models: Models } | { ok: false; error: CommandError };
  startRun(
    request: StartRunRequest,
    signal?: S,
    models?: Models,
    options?: { goalWork?: GoalWork; invokedSkill?: SkillRef; sessionHarness?: HarnessBindingRef },
  ): StartRunResult | Promise<StartRunResult>;
  previousStart?(commandId: string, requestHash: string, sessionId?: string): StartRunResult | null;
  fileTools?(request: CreateRunRequest, signal?: S): SessionFiles;
  projectLead?(
    sessionId: string,
    agent: AgentConfig,
  ): Pick<AgentConfig, 'harness' | 'mcpTools'> | null;
  sessionHarness?(
    request: CreateRunRequest,
    signal?: S,
    preview?: boolean,
  ): HarnessBindingRef | null | undefined;
  preview?(request: StartRunRequest, newSession?: NewSession): Problem | null;
  resolvePlaybook?(
    selection: PlaybookSelection,
    request: CreateRunRequest,
    newSession?: NewSession,
  ): PlaybookSnapshot | { error: CommandError } | null;
  precheck?(
    request: CreateRunRequest,
    playbook?: PlaybookSnapshot,
    newSession?: NewSession,
  ): { field: Problem['field']; error: CommandError } | null;
}

export function refuseWorkStart(commandId: string, error: CommandError): StartRunResult {
  return {
    runId: null,
    receipt: {
      commandId,
      runId: 'none',
      status: 'rejected',
      acceptedSeq: null,
      target: 'run:none',
      requestedBoundary: 'immediate',
      relatedEventIds: [],
      error,
    },
  };
}

export function createWorkStarter<S extends StartSignal = StartSignal>(deps: WorkStarterDeps<S>) {
  const pending = new Map<string, { hash: string; work: Promise<StartRunResult> }>();
  function resolve(
    request: CreateRunRequest,
    context: WorkStartContext<S>,
    hash: string,
    preview = false,
  ): Preparation {
    const { choice, mode, sessionId, playbook: selection } = request;
    const playbook = selection
      ? ((deps.resolvePlaybook ?? resolveBuiltinPlaybook)(selection, request, context.newSession) ??
        undefined)
      : undefined;
    if (playbook && 'error' in playbook)
      return { ok: false, field: 'playbook', error: playbook.error };
    if (selection && !playbook)
      return {
        ok: false,
        field: 'playbook',
        error: {
          code: 'REVISION_CONFLICT',
          message: 'The selected playbook version is unavailable. Review the current version.',
        },
      };
    if (
      request.mcpTools?.length &&
      (!choice.externalAgent || !sessionId || request.taskScope === 'review_only')
    )
      return {
        ok: false,
        field: 'mcpTools',
        error: {
          code: 'CAPABILITY_DENIED',
          message: 'Select MCP tools only for an external agent in a project conversation.',
        },
      };
    if (
      (choice.externalAgent || request.taskScope === 'review_only') &&
      (request.editingMode || request.imageProfile)
    )
      return {
        ok: false,
        field: request.imageProfile ? 'imageProfile' : 'editingMode',
        error: {
          code: 'CAPABILITY_DENIED',
          message: 'This request cannot use local editing or image generation tools.',
        },
      };
    if (choice.externalAgent) {
      const field =
        playbook?.content.skills.length || request.invokedSkill
          ? 'skills'
          : request.harness
            ? 'harness'
            : playbook?.content.parallelInvestigation
              ? 'parallelInvestigation'
              : null;
      if (field)
        return {
          ok: false,
          field,
          error: {
            code: 'CAPABILITY_DENIED',
            message: 'The selected external agent cannot use this option.',
          },
        };
    }
    const problem = deps.precheck?.(request, playbook, context.newSession);
    if (problem) return { ok: false, ...problem };
    const advisor = context.sessionAdvisor;
    const profiles = new Set<string>();
    if (!choice.externalAgent) profiles.add(choice.modelProfile);
    if (advisor) profiles.add(advisor.modelProfile);
    if (playbook?.content.independentReview) {
      const reviewer = request.reviewer ?? choice;
      if (reviewer.externalAgent)
        return {
          ok: false,
          field: 'reviewer',
          error: {
            code: 'CAPABILITY_DENIED',
            message: 'Independent review needs a managed read-only model.',
          },
        };
      profiles.add(reviewer.modelProfile);
    }
    const prepared =
      context.preparedModels && [...profiles].every((id) => context.preparedModels?.[id])
        ? { ok: true as const, models: context.preparedModels }
        : profiles.size
          ? deps.prepareModels?.([...profiles], mode)
          : undefined;
    if (prepared && !prepared.ok) {
      const unavailable = [...profiles].find((id) => prepared.error.message.startsWith(`${id}: `));
      const field =
        !unavailable || (!choice.externalAgent && unavailable === choice.modelProfile)
          ? 'model'
          : advisor?.modelProfile === unavailable
            ? 'advisor'
            : 'reviewer';
      return {
        ok: false,
        field,
        error:
          field === 'advisor' ? { ...prepared.error, reason: 'advisor_model' } : prepared.error,
      };
    }
    const models = prepared?.models;
    const planned = context.newSession?.mode;
    const workspace: SessionFiles | undefined =
      preview && planned
        ? planned === 'none'
          ? { mode: planned, reason: 'unlinked' }
          : { mode: planned }
        : deps.fileTools?.(request, context.signal);
    const sessionHarness =
      mode === 'live' &&
      !request.harness &&
      (choice.externalAgent ||
        (request.taskScope !== 'review_only' && workspace && workspace.mode !== 'none'))
        ? (deps.sessionHarness?.(request, context.signal, preview) ?? undefined)
        : undefined;
    const harness = choice.externalAgent ? undefined : (request.harness ?? sessionHarness);
    const body = buildRunRequest(request, {
      workspace,
      commandTools: !!harness || !!choice.externalAgent,
      criteria: context.sessionCriteria?.length ? [...context.sessionCriteria] : undefined,
      advisor,
      playbook,
      requestHash: hash,
      webSearch: deps.webSearch,
      harness,
    });
    if (
      body.main.harness &&
      mode === 'live' &&
      sessionId &&
      !request.harness &&
      !context.newSession &&
      request.taskScope !== 'review_only' &&
      !models?.[body.main.modelProfile]?.workerIsolation
    ) {
      const selected = deps.projectLead?.(sessionId, body.main);
      if (selected) Object.assign(body.main, selected);
    }
    return {
      ok: true,
      body,
      models,
      sessionHarness: choice.externalAgent ? sessionHarness : undefined,
    };
  }
  const identity = (request: CreateRunRequest) => sha256Hex(canonicalJson(request));
  function preflight(request: CreateRunRequest, context: WorkStartContext<S> = {}): Preparation {
    const result = resolve(request, context, identity(request), true);
    if (!result.ok) return result;
    const problem = deps.preview?.(result.body, context.newSession);
    if (!problem) return result;
    const { field, ...error } = problem;
    return { ok: false, field, error };
  }
  return {
    preflight,
    async prepare(
      request: CreateRunRequest,
      context: WorkStartContext<S> = {},
    ): Promise<RunReadiness> {
      const result = preflight(request, context);
      if (result.ok) return { ready: true, problems: [] };
      return {
        ready: false,
        problems: [
          {
            field: result.field,
            code: result.error.code,
            message: result.error.message,
            ...(result.error.reason ? { reason: result.error.reason } : {}),
          },
        ],
      };
    },
    async start(
      request: CreateRunRequest,
      context: WorkStartContext<S> = {},
    ): Promise<StartRunResult> {
      const hash = identity(request);
      const { commandId } = request;
      const previous = deps.previousStart?.(commandId, hash, request.sessionId);
      if (previous) return previous;
      const active = pending.get(commandId);
      if (active)
        return active.hash === hash
          ? active.work
          : refuseWorkStart(commandId, {
              code: 'IDEMPOTENCY_CONFLICT',
              message: 'The command was already used with a different request.',
            });
      const { signal } = context;
      if (signal?.aborted) throw new Error('The request was cancelled before it started.');
      const prepared = resolve(request, context, hash);
      if (!prepared.ok) return refuseWorkStart(commandId, prepared.error);
      const work = Promise.resolve(
        deps.startRun(prepared.body, signal, prepared.models, {
          goalWork: context.goalWork,
          sessionHarness: prepared.sessionHarness,
          invokedSkill: request.invokedSkill,
        }),
      );
      pending.set(commandId, { hash, work });
      try {
        return await work;
      } finally {
        pending.delete(commandId);
      }
    },
  };
}

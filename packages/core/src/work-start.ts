import {
  type AgentConfig,
  type CommandError,
  type CreateRunRequest,
  canonicalJson,
  type HarnessBindingRef,
  type ModelProfileSnapshot,
  type RunReadiness,
  type SkillRef,
  type StartRunRequest,
  type ToolEvalGroup,
} from '@corral/contracts';
import { type AssistantVoice, assistantRefusal } from './assistant.ts';
import type { GoalWork } from './conversation-goal.ts';
import type { StartRunResult } from './coordinator.ts';
import { sha256Hex } from './definition-hash.ts';
import { buildRunRequest, type SessionAdvisorChoice, type SessionFiles } from './execution.ts';
import { reasoningError } from './reasoning.ts';

type StartSignal = { readonly aborted: boolean };
type Models = Record<string, ModelProfileSnapshot>;
type Problem = RunReadiness['problems'][number];
type Preparation =
  | { ok: false; field: Problem['field']; error: CommandError }
  | { ok: true; body: StartRunRequest; models?: Models; sessionHarness?: HarnessBindingRef };

type NewSession = { projectId: string; mode: SessionFiles['mode'] };
export interface WorkStartContext<S extends StartSignal = StartSignal> {
  signal?: S;
  evaluation?: { toolGroup?: ToolEvalGroup };
  newSession?: NewSession;
  goalWork?: GoalWork;
  preparedModels?: Models;
  sessionCriteria?: readonly string[];
  sessionAdvisor?: SessionAdvisorChoice | null;
}

export interface WorkStarterDeps<S extends StartSignal = StartSignal> {
  assistant?(request: CreateRunRequest, newSession?: NewSession): AssistantVoice | null;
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
  ciLogs?(sessionId: string): boolean;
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
  precheck?(
    request: CreateRunRequest,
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
    const { choice, mode, sessionId } = request;
    const assistant = deps.assistant?.(request, context.newSession) ?? null;
    const refused = assistant && assistantRefusal(request);
    if (refused)
      return {
        ok: false,
        field: refused,
        error: {
          code: 'CAPABILITY_DENIED',
          message: 'The assistant answers with its own model and reads the state of work only.',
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
      const field = request.invokedSkill ? 'skills' : request.harness ? 'harness' : null;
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
    const problem = deps.precheck?.(request, context.newSession);
    if (problem) return { ok: false, ...problem };
    const advisor = assistant ? null : context.sessionAdvisor;
    const profiles = new Set<string>();
    if (!choice.externalAgent) profiles.add(choice.modelProfile);
    if (advisor) profiles.add(advisor.modelProfile);
    if (request.reviewer) {
      const reviewer = request.reviewer;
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
    const advisorModel = advisor && models?.[advisor.modelProfile];
    if (advisor && advisorModel) {
      const message = reasoningError(advisor.reasoning, advisorModel);
      if (message)
        return {
          ok: false,
          field: 'advisor',
          error: { code: 'CAPABILITY_DENIED', reason: 'advisor_model', message },
        };
    }
    const planned = context.newSession?.mode;
    const workspace: SessionFiles | undefined = assistant
      ? { mode: 'none', reason: 'unlinked' }
      : preview && planned
        ? planned === 'none'
          ? { mode: planned, reason: 'unlinked' }
          : { mode: planned }
        : deps.fileTools?.(request, context.signal);
    const sessionHarness =
      mode === 'live' &&
      !assistant &&
      !request.harness &&
      (choice.externalAgent ||
        (request.taskScope !== 'review_only' && workspace && workspace.mode !== 'none'))
        ? (deps.sessionHarness?.(request, context.signal, preview) ?? undefined)
        : undefined;
    const harness = choice.externalAgent ? undefined : (request.harness ?? sessionHarness);
    const body = buildRunRequest(request, {
      assistant,
      workspace,
      ...(context.evaluation ? { evaluation: true, toolGroup: context.evaluation.toolGroup } : {}),
      commandTools: !!harness || !!choice.externalAgent,
      criteria: context.sessionCriteria?.length ? [...context.sessionCriteria] : undefined,
      advisor,
      requestHash: hash,
      webSearch: deps.webSearch,
      ciLogs:
        mode === 'live' &&
        !choice.externalAgent &&
        workspace?.mode === 'copy' &&
        Boolean(sessionId && deps.ciLogs?.(sessionId)),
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
  const identity = (request: CreateRunRequest, { evaluation }: WorkStartContext<S>) =>
    sha256Hex(canonicalJson(evaluation ? { request, evaluation } : request));
  function preflight(request: CreateRunRequest, context: WorkStartContext<S> = {}): Preparation {
    const result = resolve(request, context, identity(request, context), true);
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
      const hash = identity(request, context);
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

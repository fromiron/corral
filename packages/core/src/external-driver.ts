import {
  type AgentHost,
  type CommandError,
  canonicalJson,
  type DecisionCancellation,
  type EffectiveHarnessSnapshot,
  type EventPayload,
  EXTERNAL_AGENT_LIMIT,
  EXTERNAL_DETAIL_PREFIX,
  EXTERNAL_TEXT_LIMIT,
  ExternalAgentDetail,
  type ExternalPermissionAnswer,
  type ExternalPermissionBasis,
  type ExternalPermissionOption,
  type ExternalPermissionOutcome,
  type ExternalPermissionRequest,
  type ExternalPlan,
  type ExternalQuestionAnswer,
  type ExternalTerminalHandle,
  ExternalTerminalRequest,
  type ExternalToolKind,
  type ExternalToolUpdate,
  type PermissionMode,
  type RunEventType,
  type ToolBlockedReason,
  type ToolDescriptor,
  type ToolProposal,
  type UserInputRequest,
} from '@corral/contracts';
import { redactPortableText } from './redact.ts';
import { type ToolApprovalGrant, toolDescriptorHash, toolPermission } from './tool-policy.ts';

export interface ExternalRules {
  policies: NonNullable<EffectiveHarnessSnapshot['permissionPolicies']>;
  tools: ToolDescriptor[];
}

export function externalRulesOf(resolve: () => EffectiveHarnessSnapshot | null): ExternalRules {
  try {
    const snapshot = resolve();
    return { policies: snapshot?.permissionPolicies ?? [], tools: snapshot?.tools ?? [] };
  } catch {
    return { policies: [], tools: [] };
  }
}

export const externalPolicyMode = (mode: PermissionMode): PermissionMode =>
  mode === 'accept_checks' ? 'accept_edits' : mode === 'legacy' ? 'auto' : mode;

const EDITS: ReadonlySet<ExternalToolKind> = new Set(['edit', 'delete', 'move']);

const terminalDisplay = ({ command, args }: ExternalTerminalRequest) =>
  [command, ...args]
    .map((argument) => (/^[\w./@%+:-]+$/.test(argument) ? argument : JSON.stringify(argument)))
    .join(' ');

type ExternalRuleRequest = Pick<
  ExternalPermissionRequest,
  'kind' | 'command' | 'paths' | 'terminal'
>;

export function externalRuleProposals(request: ExternalRuleRequest): ToolProposal[] {
  const terminal = request.kind === 'execute' ? request.terminal : undefined;
  const commands = new Set(terminal ? [terminal.command, terminalDisplay(terminal)] : []);
  if (typeof request.command === 'string') commands.add(request.command);
  return [
    ...Array.from(commands, (command) => ({
      name: 'run_command',
      args: { command, ...(terminal ? { cwd: terminal.cwd } : {}) },
    })),
    ...(EDITS.has(request.kind)
      ? request.paths.map((path) => ({ name: 'write_file', args: { path } }))
      : []),
  ];
}

export function externalRuleDecision(
  rules: ExternalRules | undefined,
  request: ExternalRuleRequest,
): 'deny' | 'ask' | null {
  if (!rules?.policies.length) return null;
  const named = rules.policies.map((policy) => ({ ...policy, default: 'ask' as const }));
  let ask = false;
  for (const proposal of externalRuleProposals(request)) {
    const descriptor = rules.tools.find(
      (tool) => tool.name === proposal.name && tool.source === 'corral',
    );
    const decision = toolPermission(
      named,
      proposal,
      descriptor ? toolDescriptorHash(descriptor) : undefined,
      'auto',
      descriptor,
    );
    if (decision.action === 'deny') return 'deny';
    if (decision.namedAsk) ask = true;
  }
  return ask ? 'ask' : null;
}

export function externalApprovalSubject(request: ExternalPermissionRequest): {
  name: string;
  sideEffect: ToolDescriptor['sideEffect'];
  args: Record<string, unknown>;
} {
  if (request.kind === 'execute' && request.terminal)
    return {
      name: 'run_command',
      sideEffect: 'external',
      args: {
        command: terminalDisplay(request.terminal),
        cwd: request.terminal.cwd,
        envNames: Object.keys(request.terminal.env).sort(),
      },
    };
  if (typeof request.command === 'string')
    return { name: 'run_command', sideEffect: 'external', args: { command: request.command } };
  if (EDITS.has(request.kind))
    return {
      name: 'write_file',
      sideEffect: 'workspace',
      args: { kind: request.kind, paths: request.paths },
    };
  return {
    name: externalToolName(request.kind),
    sideEffect: request.kind === 'fetch' ? 'external' : 'workspace',
    args: { kind: request.kind, ...(request.paths.length ? { paths: request.paths } : {}) },
  };
}

export const externalToolName = (kind: ExternalToolKind) => `external_${kind}`;

function externalToolEvidence(kind: ExternalToolKind, input: unknown): unknown {
  if (kind !== 'execute' || !input || typeof input !== 'object' || Array.isArray(input))
    return input;
  const { env: _environment, ...details } = input as Record<string, unknown>;
  return details;
}

export function externalApprovalRefusal(
  approval:
    | {
        status: string;
        resolvedBy?: 'person' | 'runtime';
        reason?: EventPayload<'approval.resolved'>['reason'];
      }
    | undefined,
): ToolBlockedReason {
  if (approval?.status === 'rejected' && approval.resolvedBy === 'person')
    return 'approval_declined';
  if (approval?.reason === 'timeout') return 'tool_timeout';
  if (approval?.reason === 'cancelled') return 'tool_cancelled';
  if (approval?.reason === 'execution_ended') return 'tool_target_changed';
  return 'tool_refused';
}

type Actor = { kind: 'user' | 'runtime' | 'agent'; id: string };
type Draft<T extends RunEventType, P = EventPayload<T>> = {
  type: T;
  executionId: string;
  actor?: Actor;
  payload: P;
};
export type ExternalDraft =
  | Draft<'external.collaboration_reported'>
  | Draft<'tool.requested'>
  | Draft<'effect.admitted'>
  | Draft<'tool.started'>
  | Draft<
      'tool.finished',
      EventPayload<'tool.finished'> &
        ({ error: 'tool_failed'; errorCode?: never } | { error: null; errorCode?: never })
    >
  | Draft<
      'tool.blocked',
      EventPayload<'tool.blocked'> & { reason: ToolBlockedReason; errorCode: CommandError['code'] }
    >
  | Draft<'effect.settled'>
  | Draft<'external.permission_answered'>;

export const externalDetailRef = (executionId: string, agent: number, modelCallId: string) =>
  `${EXTERNAL_DETAIL_PREFIX}${encodeURIComponent(executionId)}:${agent}:${encodeURIComponent(modelCallId)}`;

function safeReportText(value: ExternalAgentDetail['task']) {
  if (!value) return null;
  const text = redactPortableText(
    value.text
      .replace(/\bAuthorization:\s*Basic\s+\S+/gi, 'Authorization: Basic [redacted]')
      .replace(/\b(?:xox[a-z]-|gh[pousr]_|github_pat_|sk-)[\w.-]+/gi, '[redacted]')
      .replace(/\b[a-z]:\/[^\s<>"']+/gi, '[path]'),
  );
  return {
    text: text.slice(0, EXTERNAL_TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/, ''),
    truncated: value.truncated || text.length > EXTERNAL_TEXT_LIMIT,
  };
}

export interface ExternalHostPort {
  executionId: string;
  attemptNo: number;
  agent: Actor;
  mode: PermissionMode;
  rules: ExternalRules | undefined;
  activePrompt(): string | undefined;
  reportPlan(items: ExternalPlan): void;
  saveDetail(agent: number, ref: string, detail: ExternalAgentDetail): void;
  nextId(kind: 'tool_call' | 'effect'): string;
  owned(): boolean;
  commit(drafts: ExternalDraft[]): void;
  toolArgs(toolCallId: string, args: unknown): void;
  approve(
    toolCallId: string,
    subject: ReturnType<typeof externalApprovalSubject>,
    allowScopes: NonNullable<
      NonNullable<EventPayload<'approval.requested'>['tool']>['allowScopes']
    >,
    cancellation?: DecisionCancellation,
  ): Promise<
    { scope: 'once' | 'conversation'; grant: ToolApprovalGrant } | { unanswered: ToolBlockedReason }
  >;
  ask(
    request: UserInputRequest,
    cancellation?: DecisionCancellation,
  ): Promise<ExternalQuestionAnswer>;
  capture(first: boolean): Promise<unknown> | undefined;
  startTerminal?(
    request: ExternalTerminalRequest,
    cancellation: DecisionCancellation,
    authorize: () => ToolApprovalGrant | null,
  ): Promise<ExternalTerminalHandle>;
}

interface ExternalCall {
  toolCallId: string;
  effectId?: string;
  phase: 'requested' | 'started' | 'closed';
}

type TerminalDecision =
  { kind: 'pending' | 'denied' | 'spent' } | { kind: 'approved'; grant: ToolApprovalGrant };

type ExternalHost = Pick<AgentHost, 'startExternalTerminal'> &
  Required<
    Pick<
      AgentHost,
      | 'answerExternalPermission'
      | 'askExternalQuestion'
      | 'reportExternalPlan'
      | 'reportExternalAgentDetail'
      | 'reportExternalCollaboration'
      | 'reportExternalTool'
      | 'beforeExternalPrompt'
    >
  >;

export function externalHost(port: ExternalHostPort): ExternalHost {
  const { executionId } = port;
  const calls = new Map<string, ExternalCall>();
  const terminalDecisions = new WeakMap<DecisionCancellation, Map<string, TerminalDecision>>();
  const terminalKey = (prompt: string, request: ExternalTerminalRequest) =>
    canonicalJson([prompt, request]);
  const terminalError = (code: string) =>
    Object.assign(new Error('ACP terminal refused'), { code });
  const row = (externalId: string, kind: ExternalToolKind, drafts: ExternalDraft[]) => {
    const known = calls.get(externalId);
    if (known) return known;
    const call: ExternalCall = { toolCallId: port.nextId('tool_call'), phase: 'requested' };
    calls.set(externalId, call);
    drafts.push({
      type: 'tool.requested',
      actor: port.agent,
      executionId,
      payload: {
        executionId,
        toolCallId: call.toolCallId,
        name: externalToolName(kind),
        validatedArgs: { kind },
      },
    });
    return call;
  };
  const report = (update: ExternalToolUpdate) => {
    if (!port.owned()) return;
    const drafts: ExternalDraft[] = [];
    const call = row(update.toolCallId, update.kind, drafts);
    const { toolCallId } = call;
    if (update.phase !== 'requested' && call.phase === 'requested') {
      const effectId = port.nextId('effect');
      call.effectId = effectId;
      call.phase = 'started';
      drafts.push(
        {
          type: 'effect.admitted',
          executionId,
          payload: {
            effectId,
            kind: 'tool',
            scope: executionId,
            epoch: port.attemptNo,
            modelCallId: null,
          },
        },
        {
          type: 'tool.started',
          executionId,
          payload: { executionId, toolCallId, effectId, management: 'driver_reported' },
        },
      );
    }
    if (update.phase === 'finished' && call.phase === 'started' && call.effectId) {
      const failed = update.outcome === 'failed';
      call.phase = 'closed';
      drafts.push(
        {
          type: 'tool.finished',
          executionId,
          payload: {
            executionId,
            toolCallId,
            resultRef: null,
            ...(failed ? { error: 'tool_failed' as const } : { error: null }),
          },
        },
        {
          type: 'effect.settled',
          executionId,
          payload: { effectId: call.effectId, outcome: failed ? 'failed' : 'succeeded' },
        },
      );
    }
    if (drafts.length) port.commit(drafts);
    if (update.rawInput !== undefined)
      port.toolArgs(toolCallId, externalToolEvidence(update.kind, update.rawInput));
  };

  return {
    ...(port.startTerminal
      ? {
          startExternalTerminal: async (input, cancellation) => {
            const prompt = port.activePrompt();
            if (!prompt || !port.owned() || !cancellation || cancellation.aborted)
              throw terminalError('TARGET_TERMINAL');
            const request = ExternalTerminalRequest.parse(input);
            const key = terminalKey(prompt, request);
            const authorize = (consume: boolean) => {
              if (cancellation.aborted || !port.owned() || port.activePrompt() !== prompt)
                throw terminalError('TARGET_TERMINAL');
              const rule = externalRuleDecision(port.rules, {
                kind: 'execute',
                paths: [],
                terminal: request,
              });
              if (rule === 'deny') throw terminalError('CAPABILITY_DENIED');
              const decisions = terminalDecisions.get(cancellation);
              const decision = decisions?.get(key);
              if (decision?.kind === 'denied') throw terminalError('CAPABILITY_DENIED');
              if (decision?.kind === 'approved') {
                if (consume) decisions?.set(key, { kind: 'spent' });
                return decision.grant;
              }
              if (decision || rule === 'ask' || externalPolicyMode(port.mode) !== 'auto')
                throw terminalError('ACP_TERMINAL_PERMISSION_REQUIRED');
              return null;
            };
            authorize(false);
            return port.startTerminal!(request, cancellation, () => authorize(true));
          },
        }
      : {}),
    reportExternalTool: async (update) => report(update),
    reportExternalAgentDetail: async (id, agent, input) => {
      if (
        !port.owned() ||
        port.activePrompt() !== id ||
        !Number.isSafeInteger(agent) ||
        agent < 1 ||
        agent > EXTERNAL_AGENT_LIMIT
      )
        return;
      const result = ExternalAgentDetail.safeParse(input);
      if (!result.success) return;
      const detail = result.data;
      port.saveDetail(agent, externalDetailRef(executionId, agent, id), {
        ...detail,
        task: safeReportText(detail.task),
        reply: safeReportText(detail.reply),
      });
    },
    reportExternalCollaboration: async (report) => {
      if (!port.owned() || !port.activePrompt()) return;
      port.commit([
        {
          type: 'external.collaboration_reported',
          actor: port.agent,
          executionId,
          payload: { executionId, report },
        },
      ]);
    },
    reportExternalPlan: async (id, items) => {
      if (port.owned() && port.activePrompt() === id) port.reportPlan(items);
    },

    beforeExternalPrompt: async (first) => {
      try {
        await port.capture(first);
      } catch {
        return;
      }
    },

    askExternalQuestion: async (request, cancellation) =>
      port.owned() && !cancellation?.aborted
        ? port.ask(request, cancellation)
        : { outcome: 'cancelled' },

    answerExternalPermission: async (request, policy, cancellation) => {
      if (!port.owned() || cancellation?.aborted) return { outcome: 'cancelled' };
      const { mode } = port;
      const prompt = port.activePrompt();
      const opening: ExternalDraft[] = [];
      const call = row(request.toolCallId, request.kind, opening);
      if (opening.length) port.commit(opening);
      if (request.rawInput !== undefined)
        port.toolArgs(call.toolCallId, externalToolEvidence(request.kind, request.rawInput));
      const settle = (
        basis: ExternalPermissionBasis,
        outcome: ExternalPermissionOutcome,
        option?: ExternalPermissionOption,
      ): ExternalPermissionAnswer => {
        const blocked = (!option || outcome === 'rejected') && call.phase === 'requested';
        if (blocked) call.phase = 'closed';
        if (port.owned())
          port.commit([
            {
              type: 'external.permission_answered',
              executionId,
              payload: {
                executionId,
                toolCallId: call.toolCallId,
                kind: request.kind,
                basis,
                outcome: option ? outcome : 'cancelled',
                mode,
              },
            },
            ...(blocked
              ? [
                  {
                    type: 'tool.blocked' as const,
                    executionId,
                    payload: {
                      executionId,
                      toolCallId: call.toolCallId,
                      reason:
                        outcome !== 'rejected'
                          ? ('tool_refused' as const)
                          : basis === 'rule'
                            ? ('policy_denied' as const)
                            : ('approval_declined' as const),
                      errorCode: 'CAPABILITY_DENIED' as const,
                    },
                  },
                ]
              : []),
          ]);
        return option && outcome !== 'cancelled'
          ? { outcome, optionId: option.optionId, basis, mode }
          : { outcome: 'cancelled' };
      };
      const option = (kind: ExternalPermissionOption['kind']) =>
        request.options.find((choice) => choice.kind === kind);
      const reject = (basis: ExternalPermissionBasis) =>
        settle(basis, 'rejected', option('reject_once'));
      const rule = externalRuleDecision(port.rules, request);
      if (rule === 'deny') return reject('rule');
      const once = option('allow_once');
      const always = option('allow_always');
      if (once && rule !== 'ask' && policy(externalPolicyMode(mode)) === 'allow')
        return settle('mode', 'allowed', once);
      const key =
        request.kind === 'execute' && request.terminal && prompt && cancellation
          ? terminalKey(prompt, request.terminal)
          : undefined;
      const pending: TerminalDecision = { kind: 'pending' };
      const decisions =
        cancellation && key
          ? (terminalDecisions.get(cancellation) ?? new Map<string, TerminalDecision>())
          : undefined;
      if (cancellation && key && decisions) {
        decisions.set(key, pending);
        terminalDecisions.set(cancellation, decisions);
      }
      const recordTerminalDecision = (decision: TerminalDecision) => {
        if (
          key &&
          decisions?.get(key) === pending &&
          !cancellation?.aborted &&
          port.owned() &&
          port.activePrompt() === prompt
        ) {
          decisions.set(key, decision);
        }
      };
      if (!once && !always) {
        recordTerminalDecision({ kind: 'denied' });
        return settle(rule === 'ask' ? 'rule' : 'mode', 'cancelled');
      }
      const decision = await port
        .approve(
          call.toolCallId,
          externalApprovalSubject(request),
          once ? (always ? ['once', 'conversation'] : ['once']) : ['conversation'],
          cancellation,
        )
        .catch((error: unknown) => {
          recordTerminalDecision({ kind: 'denied' });
          throw error;
        });
      if ('unanswered' in decision) {
        recordTerminalDecision({ kind: 'denied' });
        if (decision.unanswered === 'approval_declined') return reject('person');
        if (cancellation?.aborted || !port.owned()) return { outcome: 'cancelled' };
        const open = call.phase === 'requested';
        if (open) call.phase = 'closed';
        port.commit([
          {
            type: 'external.permission_answered',
            executionId,
            payload: {
              executionId,
              toolCallId: call.toolCallId,
              kind: request.kind,
              basis: rule === 'ask' ? 'rule' : 'mode',
              outcome: 'cancelled',
              mode,
            },
          },
          ...(open
            ? [
                {
                  type: 'tool.blocked' as const,
                  executionId,
                  payload: {
                    executionId,
                    toolCallId: call.toolCallId,
                    reason: decision.unanswered,
                    errorCode: 'TARGET_TERMINAL' as const,
                  },
                },
              ]
            : []),
        ]);
        return { outcome: 'cancelled' };
      }
      const answer =
        decision.scope === 'conversation'
          ? settle('person', 'allowed_always', always)
          : settle('person', 'allowed', once);
      recordTerminalDecision(
        answer.outcome === 'cancelled'
          ? { kind: 'denied' }
          : { kind: 'approved', grant: decision.grant },
      );
      return answer;
    },
  };
}

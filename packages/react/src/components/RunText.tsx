import { type ExecutionStatus, type RunEvent, TransientInterruption } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { defaultPathSentence, isDefaultPathReason } from '../run/default-path.ts';
import type { RunFlowLoop } from '../run/flow.ts';
import { executionWatching } from '../run/presence.ts';

// Words for run facts (roadmap UX-A4). Event types and reason codes stay visible where they are
// precise (Timeline detail, filters); everywhere a person reads, they read a sentence.

type Values = Record<string, string | number>;
type Described = { key: string; values: Values } | null;

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const num = (value: unknown) => (typeof value === 'number' ? value : 0);

const AUTHORIZED = {
  approval: 'toolAllowed',
  run_grant: 'toolAuthorized',
  conversation_grant: 'toolAllowedConversation',
  rule: 'toolAllowedRule',
  trust: 'toolAllowedTrust',
  mode: 'allowedByMode',
} as const;

/** What the record knows beyond the event: who made a directive, which executions advise. */
export interface EventContext {
  /** The person or an advisor's advice. */
  directiveOrigin?: (directiveId: string) => 'user' | 'advice' | 'corral' | undefined;
  /** Whether an execution is an advisor's. */
  advisor?: (executionId: string) => boolean;
}

/** Message key and values for an event, or null when there is no sentence for it. */
export function describeEvent(
  event: RunEvent,
  labelOf: (executionId: string | undefined) => string,
  nodeLabel: (nodeId: string) => string,
  { directiveOrigin = () => undefined, advisor = () => false }: EventContext = {},
): Described {
  const p = event.payload as Record<string, unknown>;
  const actor = labelOf(str(p.executionId) || event.executionId);
  const of = (key: string, values: Values = {}): Described => ({ key, values });
  // An advice's directive is not the person's instruction (features/advisor.md).
  const origin = directiveOrigin(str(p.directiveId));
  const directive = (key: string, values: Values = {}) =>
    of(
      origin === 'advice' || origin === 'corral'
        ? `${origin}${key[0]?.toUpperCase()}${key.slice(1)}`
        : key,
      values,
    );
  switch (event.type) {
    case 'run.started':
      return of(p.mode === 'live' ? 'runStartedLive' : 'runStartedMock');
    case 'run.state_changed':
      return of('runState', { to: str(p.to) });
    case 'run.interrupted':
      return of('runInterrupted');
    case 'execution.created':
      return of('executionCreated', { node: nodeLabel(str(p.nodeId)) });
    case 'execution.state_changed': {
      // An advisor resting between reviews watches (presence), not waits for an answer.
      const executionId = str(p.executionId) || (event.executionId ?? '');
      const watching = executionWatching({
        status: p.to as ExecutionStatus,
        advisor: advisor(executionId),
      });
      return of('executionState', { node: actor, to: watching ? 'watching' : str(p.to) });
    }
    case 'execution.settled':
      return of('executionSettled', { node: actor, outcome: str(p.outcome) });
    case 'task.created':
      return of('taskCreated', { node: nodeLabel(str(p.nodeId)) });
    case 'task.attempt_assigned':
      return of('taskAssigned', { node: actor });
    case 'task.submitted':
      return of('taskSubmitted', { node: actor });
    case 'task.completed':
      return of('taskCompleted');
    case 'message.question_created':
      return of('questionCreated', {
        node: labelOf(str(p.senderExecutionId)),
        target: nodeLabel(str(p.targetNodeId)),
      });
    case 'message.answer_committed':
      return of('answerCommitted', { node: labelOf(str(p.responderExecutionId)) });
    case 'message.closed':
      return of('questionClosed', { outcome: str(p.outcome) });
    case 'artifact.version_created':
      return of('versionCreated', {
        node: labelOf(str(p.authorExecutionId)),
        name: str(p.name),
        version: num(p.version),
      });
    case 'artifact.read':
      return of('versionRead', { node: actor });
    case 'review.recorded':
      return of('reviewRecorded', { verdict: str(p.verdict) });
    case 'review.stale':
      return of('reviewStale');
    case 'workflow.default_selected':
      return of(`defaultPath.${defaultPathSentence(str(p.reasonCode))}`);
    case 'loop.iteration_started':
      return of('roundStarted', { no: num(p.no), loop: nodeLabel(str(p.loopNodeId)) });
    case 'loop.iteration_finished':
      return of('roundFinished', { outcome: str(p.outcome), loop: nodeLabel(str(p.loopNodeId)) });
    case 'loop.escalated':
      return of('loopEscalated', {
        loop: nodeLabel(str(p.loopNodeId)),
        policy: str(p.policy),
        model: str(p.modelProfile),
      });
    case 'approval.requested':
      return of('approvalRequested', { kind: str(p.kind) });
    case 'approval.resolved':
      // One the runtime closed (its run or step ended, its time ran out) is no one's rejection.
      return event.actor?.kind !== 'user' && p.decision === 'reject'
        ? of('approvalClosed')
        : of('approvalResolved', { decision: str(p.decision) });
    case 'directive.accepted':
      return of(
        p.origin === 'corral'
          ? 'corralDirectiveAccepted'
          : p.origin === 'advice'
            ? 'adviceDirectiveAccepted'
            : 'directiveAccepted',
        {
          node: labelOf(str(p.targetExecutionId)),
        },
      );
    case 'directive.attached':
      return directive('directiveAttached');
    case 'directive.dispatched':
      return directive('directiveDispatched');
    case 'directive.undelivered':
      return directive('directiveUndelivered', { status: str(p.status) });
    case 'patch.committed':
      return of('patchCommitted', { kind: str(p.kind) });
    case 'patch.activated':
      return of('patchActivated');
    case 'effect.admitted':
      return of('effectAdmitted', { kind: str(p.kind) });
    case 'effect.dispatch_observed':
      return of('effectDispatched');
    case 'effect.settled':
      return of('effectSettled', { outcome: str(p.outcome) });
    case 'tool.requested':
      return of('toolRequested', { node: actor, name: str(p.name) });
    case 'tool.allowed':
      return of('toolAllowed');
    case 'tool.authorized':
      return of(AUTHORIZED[event.payload.basis.kind]);
    case 'tool.blocked':
      return of('toolBlocked', { reason: str(p.reason) });
    case 'tool.started':
      return of('toolStarted');
    case 'tool.finished':
      return of(p.error ? 'toolFailed' : 'toolFinished');
    case 'model.request_prepared':
      return of('modelRequest', { node: actor });
    case 'model.finished':
      return of('modelFinished', { node: actor });
    case 'model.usage_reconciled':
      return of('usageReconciled');
    case 'usage.recorded':
      return of('usageRecorded');
    case 'limit.reached':
      return of('limitReached', { kind: str(p.limitKind), used: num(p.used), max: num(p.max) });
    case 'cancel.requested':
      return of('cancelRequested');
    case 'cancel.confirmed':
      return of('cancelConfirmed');
    case 'observation.late':
      return of('observationLate', { what: str(p.originalEventType) });
    case 'preview.control_taken':
      return of('previewControlTaken');
    case 'preview.control_released':
      return of(p.reason === 'revoked' ? 'previewControlEnded' : 'previewControlReturned');
    case 'output.finalized':
      return of('outputFinalized');
    // A relation from the advisor to its target; delivery says how it goes, not that it was
    // followed. A dropped advice names its gatekeeper reason and no relation.
    case 'advice.admitted':
      return of('adviceAdmitted', {
        advisor: labelOf(str(p.observerExecutionId)),
        node: labelOf(str(p.targetExecutionId)),
        severity: str(p.severity),
        delivery: str(p.delivery),
      });
    case 'advice.suppressed':
      return of('adviceSuppressed', {
        advisor: labelOf(str(p.observerExecutionId)),
        severity: str(p.severity),
        reason: str(p.reason),
      });
    default:
      return null;
  }
}

export function EventText({
  event,
  labelOf,
  nodeLabel,
  context,
}: {
  event: RunEvent;
  labelOf: (executionId: string | undefined) => string;
  nodeLabel: (nodeId: string) => string;
  context?: EventContext;
}) {
  const t = useTranslations('Events');
  const why = useTranslations('Permission.reason');
  const described = describeEvent(event, labelOf, nodeLabel, context);
  const reason = described?.key === 'toolBlocked' ? String(described.values.reason) : '';
  // Names a model or a person wrote are isolated, so their direction stays inside them.
  return (
    <>
      {described
        ? t.rich(described.key, {
            ...described.values,
            ...(reason && why.has(reason) ? { reason: why(reason) } : {}),
            isolate: (chunks) => <bdi>{chunks}</bdi>,
          })
        : event.type}
    </>
  );
}

const REASONS = new Set([
  'user_input_requested',
  'run_requested',
  'validation_passed',
  'output_finalized',
  'approval_requested',
  'pause_requested',
  'safe_boundary_reached',
  'resumed',
  'cancel_requested',
  'cancel_confirmed',
  'meeting_call_limit',
  'backend_restarted',
  'cancellation_cleanup_failed',
  'termination_unconfirmed',
  'execution_failed',
  'internal_error',
  'needs_user',
  'runner_finished_without_output',
  'loop_exhausted',
  'rejected',
  'final_output_rejected',
]);

/** A run status reason code as a sentence; an unknown code is shown as it is. */
export function RunReason({
  code,
  nodeLabel,
}: {
  code: string;
  nodeLabel: (id: string) => string;
}) {
  const t = useTranslations('RunReasons');
  const interruption = useTranslations('InterruptedWork.triggers');
  const recipe = useTranslations('Recipe');
  const events = useTranslations('Events');
  if (isDefaultPathReason(code)) return <>{events(`defaultPath.${defaultPathSentence(code)}`)}</>;
  // A run its review recipe stopped records `review_recipe:{reason}`; the recipe names it.
  const stop = /^review_recipe:([a-z_]+)$/.exec(code)?.[1];
  if (stop && recipe.has(`reasons.${stop}`)) return <>{recipe(`reasons.${stop}`)}</>;
  const at = code.indexOf(': ');
  const head = at < 0 ? code : code.slice(0, at);
  const rest = at < 0 ? '' : code.slice(at + 2);
  const cut = TransientInterruption.safeParse(head);
  if (cut.success) return <>{interruption(cut.data)}</>;
  if (!REASONS.has(head)) return <>{code}</>;
  // `{node} {why}`: an exhausted Loop also names why it ran out (`cap_reached`, `stalled`).
  const [first = '', second = ''] = rest.split(' ');
  return <>{t(head, { detail: rest, node: nodeLabel(first), reason: second })}</>;
}

/** What a Loop's limit policy changed in its current entry, as one line of its group. */
export function LoopEscalationText({
  escalation,
  modelName,
}: {
  escalation: RunFlowLoop['escalation'];
  modelName: (profile: string) => string;
}) {
  const t = useTranslations('RunLoop');
  const level = useTranslations('Reasoning.level');
  if (!escalation) return null;
  return (
    <>
      {escalation.policy === 'raise_reasoning'
        ? t('raised', { level: level(escalation.level) })
        : t('switched', { model: modelName(escalation.modelProfile) })}
    </>
  );
}

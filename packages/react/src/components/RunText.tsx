import { type RunEvent, TransientInterruption } from '@corral/contracts';
import { useTranslations } from 'use-intl';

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

export interface EventContext {
  directiveOrigin?: (directiveId: string) => 'user' | 'corral' | undefined;
}

/** Message key and values for an event, or null when there is no sentence for it. */
export function describeEvent(
  event: RunEvent,
  labelOf: (executionId: string | undefined) => string,
  nodeLabel: (purpose: string, recorded?: string) => string,
  { directiveOrigin = () => undefined }: EventContext = {},
): Described {
  const p = event.payload as Record<string, unknown>;
  const actor = labelOf(str(p.executionId) || event.executionId);
  const of = (key: string, values: Values = {}): Described => ({ key, values });
  const origin = directiveOrigin(str(p.directiveId));
  const directive = (key: string, values: Values = {}) =>
    of(origin === 'corral' ? `${origin}${key[0]?.toUpperCase()}${key.slice(1)}` : key, values);
  switch (event.type) {
    case 'run.started':
      return of(p.mode === 'live' ? 'runStartedLive' : 'runStartedMock');
    case 'run.state_changed':
      return of('runState', { to: str(p.to) });
    case 'run.interrupted':
      return of('runInterrupted');
    case 'execution.created':
      return of('executionCreated', { node: actor || nodeLabel(str(p.purpose), str(p.name)) });
    case 'execution.state_changed': {
      return of('executionState', { node: actor, to: str(p.to) });
    }
    case 'execution.settled':
      return of('executionSettled', { node: actor, outcome: str(p.outcome) });
    case 'task.created':
      return of('taskCreated', { node: nodeLabel(str(p.purpose), str(p.name)) });
    case 'task.attempt_assigned':
      return of('taskAssigned', { node: actor });
    case 'task.submitted':
      return of('taskSubmitted', { node: actor });
    case 'task.completed':
      return of('taskCompleted');
    case 'message.question_created':
      return of('questionCreated', {
        node: labelOf(str(p.senderExecutionId)),
        target: labelOf(str(p.targetExecutionId)),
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
    case 'approval.requested':
      return of('approvalRequested', { kind: str(p.kind) });
    case 'approval.resolved':
      // One the runtime closed (its run or step ended, its time ran out) is no one's rejection.
      return event.actor?.kind !== 'user' && p.decision === 'reject'
        ? of('approvalClosed')
        : of('approvalResolved', { decision: str(p.decision) });
    case 'directive.accepted':
      return of(p.origin === 'corral' ? 'corralDirectiveAccepted' : 'directiveAccepted', {
        node: labelOf(str(p.targetExecutionId)),
      });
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
  nodeLabel: (purpose: string, recorded?: string) => string;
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
  const at = code.indexOf(': ');
  const head = at < 0 ? code : code.slice(0, at);
  const rest = at < 0 ? '' : code.slice(at + 2);
  const cut = TransientInterruption.safeParse(head);
  if (cut.success) return <>{interruption(cut.data)}</>;
  if (!REASONS.has(head)) return <>{code}</>;
  return <>{t(head, { detail: rest, node: nodeLabel(rest) })}</>;
}

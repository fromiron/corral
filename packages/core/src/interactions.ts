import {
  type EventOf,
  type NeedsYouWait,
  type RunEvent,
  TERMINAL_RUN_STATUSES,
  type UserAnswers,
  type UserInputRequest,
} from '@corral/contracts';
import { z } from 'zod';
import type { RunProjection } from './projection.ts';

export type InteractionView =
  | { kind: 'approval'; approval: RunProjection['approvals'][string] }
  | { kind: 'extension'; event: EventOf<'extension.ui_requested'> }
  | { kind: 'question'; event: EventOf<'user_input.requested'> };

/** A read model over existing facts. Each domain retains its own response command. */
export function pendingInteractions(
  events: readonly RunEvent[] | (() => readonly RunEvent[]),
  projection: RunProjection | null,
): InteractionView[] {
  if (
    !projection ||
    TERMINAL_RUN_STATUSES.has(projection.status) ||
    projection.status === 'cancelling'
  )
    return [];
  const approvals = Object.values(projection.approvals)
    .filter((a) => a.status === 'pending')
    .map((approval) => ({ kind: 'approval' as const, approval }));
  if (
    (typeof events !== 'function' && !events.length) ||
    !Object.values(projection.executions).some(
      (execution) => execution.status === 'waiting_approval',
    )
  )
    return approvals;
  const pending = new Map<string, InteractionView>();
  for (const event of typeof events === 'function' ? events() : events) {
    if (event.type === 'extension.ui_requested' || event.type === 'user_input.requested') {
      const execution = projection.executions[event.payload.executionId];
      if (
        execution?.status !== 'waiting_approval' ||
        execution.attemptNo !== event.payload.attemptNo
      )
        continue;
      pending.set(
        event.payload.requestId,
        event.type === 'extension.ui_requested'
          ? { kind: 'extension', event }
          : { kind: 'question', event },
      );
    }
    if (
      event.type === 'extension.ui_answered' ||
      event.type === 'extension.ui_expired' ||
      event.type === 'user_input.answered' ||
      event.type === 'user_input.closed'
    )
      pending.delete(event.payload.requestId);
  }
  return [...approvals, ...pending.values()];
}

const waitOf = (view: InteractionView): NeedsYouWait => {
  if (view.kind !== 'approval') return 'question';
  if (view.approval.tool?.purpose === 'secret') return 'secret';
  return !view.approval.tool && view.approval.limit ? 'continue' : 'approval';
};

export const REQUEST_EVENT_TYPES = [
  'approval.requested',
  'user_input.requested',
  'user_input.answered',
  'user_input.closed',
  'extension.ui_requested',
  'extension.ui_answered',
  'extension.ui_expired',
] as const satisfies readonly RunEvent['type'][];

export function requestWaits(events: readonly RunEvent[], projection: RunProjection | null) {
  const askedAt = new Map(
    events.flatMap((event) =>
      event.type === 'approval.requested'
        ? [[event.payload.approvalId, event.recordedAt] as const]
        : [],
    ),
  );
  const open = pendingInteractions(events, projection)
    .map((view) => ({
      wait: waitOf(view),
      tool: view.kind === 'approval' ? view.approval.tool : undefined,
      at:
        view.kind === 'approval'
          ? (askedAt.get(view.approval.approvalId) ?? '')
          : view.event.recordedAt,
    }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  if (!open.length) return null;
  const since = open.find(({ at }) => at)?.at;
  const call = open.find(({ tool }) => tool?.purpose === 'tool')?.tool;
  return {
    waits: [...new Set(open.map(({ wait }) => wait))],
    ...(since ? { since } : {}),
    ...(call ? { call: { bodyRef: call.bodyRef, fingerprint: call.fingerprint } } : {}),
  };
}

export function questionsLeftOpen(
  events: readonly RunEvent[],
  projection: RunProjection | null,
): EventOf<'user_input.requested'>[] {
  if (projection?.status !== 'interrupted') return [];
  const open = new Map<string, EventOf<'user_input.requested'>>();
  for (const event of events) {
    if (event.type === 'user_input.requested') open.set(event.payload.requestId, event);
    if (event.type === 'user_input.answered' || event.type === 'user_input.closed')
      open.delete(event.payload.requestId);
  }
  return [...open.values()];
}

export const AnswerLayout = z
  .array(z.tuple([z.int().min(1).max(2000), z.int().min(1).max(20000)]))
  .min(1)
  .max(4);
export type AnswerLayout = z.infer<typeof AnswerLayout>;

export function answerRequest(request: UserInputRequest, answers: UserAnswers) {
  const answerLayout: AnswerLayout = [];
  const text = request.questions
    .map((question) => {
      const answer = answers.find((item) => item.questionId === question.id);
      const picked = (answer?.optionIds ?? []).map(
        (id) => question.options?.find((option) => option.id === id)?.label,
      );
      const reply = [...picked, answer?.text?.trim()].filter(Boolean).join(', ');
      answerLayout.push([question.prompt.length, reply.length]);
      return question.prompt + '\n' + reply;
    })
    .join('\n\n');
  return { text, answerLayout };
}

export function answerRequestText(request: UserInputRequest, answers: UserAnswers): string {
  return answerRequest(request, answers).text;
}

export function readAnswerRequest(text: string, layout?: AnswerLayout) {
  if (!layout) return null;
  const parsed = AnswerLayout.safeParse(layout);
  if (!parsed.success) return null;
  const parts: { question: string; answer: string; end: number }[] = [];
  let offset = 0;
  for (const [questionLength, answerLength] of parsed.data) {
    if (offset > 0) {
      if (!text.startsWith('\n\n', offset)) return null;
      offset += 2;
    }
    const question = text.slice(offset, offset + questionLength);
    offset += questionLength;
    if (text[offset] !== '\n') return null;
    offset++;
    const answer = text.slice(offset, offset + answerLength);
    offset += answerLength;
    if (!question.trim() || !answer.trim()) return null;
    parts.push({ question, answer, end: offset });
  }
  return offset === text.length ? parts : null;
}

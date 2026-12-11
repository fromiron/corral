import type { ConversationSummary, SessionConversation } from '@corral/contracts';
import { allocateContextWindow } from '@corral/pi-runtime-port/budget';
import type { AssistantMessage, Context, Message } from '@earendil-works/pi-ai';
import {
  measureContext,
  messageTokens,
  summarizeRegion,
  summaryRequest,
} from './ported/dsh/context.ts';
import {
  conversationMessages,
  windowLedgerMessage,
  windowSummaryMessage,
} from './request-record.ts';

export class SessionHistory {
  failure?: true | 'input_limit';
  summaryOutputLimit?: number;
  private readonly turns: SessionConversation['turns'];
  private readonly history: Message[];
  private readonly original: Message[];
  private readonly source?: SessionConversation;
  private applied?: { covered: number; summary: ConversationSummary };

  constructor(source?: SessionConversation) {
    this.source = source;
    this.turns = source?.turns ?? [];
    this.history = conversationMessages({ turns: this.turns, omittedTurns: 0 });
    this.original = conversationMessages(source);
  }

  refuse(reason: true | 'input_limit' = true) {
    this.failure ??= reason;
    return new Error(
      this.failure === 'input_limit'
        ? 'Required input exceeds the model input limit.'
        : 'Conversation history could not be condensed within the model input limit.',
    );
  }

  assertFits(context: Context, summarizing = false) {
    const window = this.source?.window;
    if (window?.historyUnavailable) throw this.refuse();
    if (window?.requiredTooLarge) throw this.refuse('input_limit');
    if (window && measureContext(context) > window.hardLimit)
      throw this.refuse(summarizing ? true : 'input_limit');
  }

  private bounds(context: Context) {
    const start = context.messages.findIndex((m) => m.role !== 'system');
    if (start < 0 || !this.original.length) return null;
    for (let i = 0; i < this.original.length; i++) {
      const actual = context.messages[start + i],
        expected = this.original[i]!;
      if (
        actual?.role !== expected.role ||
        JSON.stringify(actual.content) !== JSON.stringify(expected.content)
      )
        return null;
    }
    return { start, end: start + this.original.length };
  }

  private replacement(covered: number, text: string) {
    return [
      windowSummaryMessage(text),
      ...this.history.slice(covered * 2),
      windowLedgerMessage(this.source!.window!.ledger),
    ];
  }

  restore(context: Context): Context {
    if (!this.applied) return context;
    const bounds = this.bounds(context);
    return bounds
      ? {
          ...context,
          messages: [
            ...context.messages.slice(0, bounds.start),
            ...this.replacement(this.applied.covered, this.applied.summary.text),
            ...context.messages.slice(bounds.end),
          ],
        }
      : context;
  }

  plan(context: Context, hardLimit: number) {
    const window = this.source?.window;
    if (!window) return null;
    if (window.historyUnavailable) throw this.refuse();
    if (window.requiredTooLarge) throw this.refuse('input_limit');
    if (!this.turns.length) {
      if (
        !context.messages.some((message) => message.role === 'toolResult') &&
        measureContext(context) > Math.min(hardLimit, window.hardLimit)
      )
        throw this.refuse('input_limit');
      return null;
    }
    if (this.applied) return null;
    const bounds = this.bounds(context);
    if (!bounds) return null;
    const limit = Math.min(hardLimit, window.hardLimit);
    const fixed = measureContext({
      ...context,
      messages: [...context.messages.slice(0, bounds.start), ...context.messages.slice(bounds.end)],
    });
    const budget = allocateContextWindow(limit, window.requestHeadroom, {
      fixed: Math.max(0, fixed - window.repositoryTokens),
      repository: window.repositoryTokens,
      ledger: messageTokens(windowLedgerMessage(window.ledger)),
    });
    if (!budget.fits) throw this.refuse('input_limit');
    const historyTokens =
      this.history.reduce((sum, msg) => sum + messageTokens(msg), 0) +
      (window.summary ? messageTokens(windowSummaryMessage(window.summary.text)) : 0);
    if (historyTokens <= budget.historyHigh) return null;
    const summaryRoom = Math.max(1, Math.floor(limit * 0.04));
    const retained = Math.max(0, budget.historyLow - summaryRoom);
    let recent = 0;
    let covered = this.turns.length;
    while (covered > 1) {
      const next =
        messageTokens(this.history[covered * 2 - 2]!) +
        messageTokens(this.history[covered * 2 - 1]!);
      if (recent + next > retained) break;
      recent += next;
      covered--;
    }
    const low = Math.min(
      limit,
      budget.fixed + budget.ledger + budget.repository + Math.max(budget.historyLow, summaryRoom),
    );
    const outputLimit = Math.max(
      1,
      low -
        budget.fixed -
        budget.ledger -
        budget.repository -
        recent -
        messageTokens(windowSummaryMessage('')),
    );
    return { bounds, covered, limit, low, outputLimit };
  }

  async compact(
    context: Context,
    plan: NonNullable<ReturnType<SessionHistory['plan']>>,
    complete: (request: Context) => Promise<AssistantMessage>,
    now: () => number,
  ) {
    const first = context.messages.find((m) => m.role === 'system');
    const system: Message[] = first ? [{ ...first, toolsAdded: [], toolsRemoved: [] }] : [];
    const state = context.messages.filter(
      (m) =>
        m.role === 'user' &&
        typeof m.content === 'string' &&
        m.content.startsWith('[Corral current state]\n'),
    );
    let summary = this.source?.window?.summary?.text ?? '';
    let begin = 0;
    while (begin < plan.covered) {
      const previous = summary ? [windowSummaryMessage(summary)] : [];
      const messages = [...system, ...previous];
      const range = { start: system.length, end: messages.length - 1 };
      let size = measureContext(summaryRequest({ messages: [...messages, ...state] }, range, now));
      let end = begin;
      while (end < plan.covered) {
        const request = this.history[2 * end]!,
          answer = this.history[2 * end + 1]!;
        size += messageTokens(request) + messageTokens(answer);
        if (size > plan.limit) break;
        messages.push(request, answer);
        range.end = messages.length - 1;
        end++;
      }
      if (end === begin) throw this.refuse();
      this.summaryOutputLimit = plan.outputLimit;
      try {
        const result = await summarizeRegion(
          { messages: [...messages, ...state] },
          range,
          complete,
          now,
        );
        summary = result.summary;
      } finally {
        this.summaryOutputLimit = undefined;
      }
      begin = end;
    }
    const next = { throughRunId: this.turns[plan.covered - 1]!.runId, text: summary };
    const projected = {
      ...context,
      messages: [
        ...context.messages.slice(0, plan.bounds.start),
        ...this.replacement(plan.covered, summary),
        ...context.messages.slice(plan.bounds.end),
      ],
    };
    if (measureContext(projected) > plan.low) throw this.refuse();
    return { context: projected, summary: next };
  }

  accept(summary: ConversationSummary) {
    this.applied = {
      covered: this.turns.findIndex((turn) => turn.runId === summary.throughRunId) + 1,
      summary,
    };
  }
}

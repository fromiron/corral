import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Model,
} from '@earendil-works/pi-ai';
import { cancellableDelay, providerFailure, retryDelay } from './ported/dsh/retry.ts';
import { loopGuardLevel, ThinkingLoopDetector } from './ported/thinking-loop.ts';

/**
 * A cut response can be asked for again only while it has shown the consumer nothing that
 * a repeat would duplicate: reasoning and whitespace-only text have not answered yet, while
 * body text, a tool call (even just begun) or an image would be repeated or re-executed.
 */
export function isReplaySafe(partial: Pick<AssistantMessage, 'content'>): boolean {
  return partial.content.every(
    (block) => block.type === 'thinking' || (block.type === 'text' && block.text.trim() === ''),
  );
}

/**
 * The text fragments one call streams to the host, shared by both workers. Whitespace before
 * the response's first letter waits and goes out, fragment by fragment, just before that
 * letter; a tool call does not send it. A response that ends whole sends what still waits; one
 * that ends unfinished before its first letter sends nothing. Empty fragments are never sent.
 */
export function streamedText(send: (text: string) => void) {
  let waiting: string[] | null = [];
  const release = () => {
    const pending = waiting ?? [];
    waiting = null;
    for (const text of pending) send(text);
  };
  return {
    event(event: AssistantMessageEvent) {
      if (event.type !== 'text_delta' || !event.delta) return;
      if (waiting && event.delta.trim() !== '') release();
      if (waiting) waiting.push(event.delta);
      else send(event.delta);
    },
    /** The call ended; `whole` when its response is a confirmed one. */
    end(whole: boolean) {
      if (whole) release();
      waiting = null;
    },
  };
}

/**
 * The wait before a failed attempt is asked for again, or null when it is not (context-overflow
 * recovery aside). `responseStarted` says whether the attempt sent any event before it ended.
 */
export function retryDelayAfter(
  message: AssistantMessage,
  attempt: number,
  responseStarted: boolean,
  random: () => number = Math.random,
): number | null {
  if (message.stopReason !== 'error' || !isReplaySafe(message)) return null;
  return retryDelay(
    providerFailure(message.errorMessage ?? '', undefined, { responseStarted }),
    attempt,
    random,
  );
}

export const NO_RESPONSE_TIMEOUT_MS = 5 * 60_000;

export interface RequestTimers {
  after(ms: number, fn: () => void): () => void;
}

const realTimers: RequestTimers = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

function noResponse(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    stopReason: 'error',
    errorMessage: JSON.stringify({
      code: 'UNKNOWN',
      status: null,
      retryAfterMs: null,
      requestId: null,
      cause: 'no_response',
    }),
  };
}

/** Each open obtains a new host permit; only the final attempt reaches the agent loop. */
export function managedRetryStream(options: {
  model: Pick<Model<string>, 'id' | 'provider' | 'api'>;
  /** `signal` ends this attempt alone: the run's signal, or the cut of a reasoning loop. */
  open(
    attempt: number,
    signal: AbortSignal,
  ): Promise<AssistantMessageEventStream> | AssistantMessageEventStream;
  signal: AbortSignal;
  beforeRetry?(message: AssistantMessage): void | Promise<void>;
  onContextOverflow?(): Promise<boolean> | boolean;
  watchLoops?: boolean;
  random?: () => number;
  delay?: (ms: number, signal: AbortSignal) => Promise<boolean>;
  timers?: RequestTimers;
}) {
  const out = createAssistantMessageEventStream();
  void (async () => {
    let contextRecovered = false;
    const level = options.watchLoops === false ? 'off' : loopGuardLevel(options.model);
    for (let attempt = 0; ; attempt++) {
      const cut = new AbortController();
      const stream = await options.open(attempt, AbortSignal.any([options.signal, cut.signal]));
      // The last allowed attempt is not watched, so the watch never fails a reply.
      const watch =
        level !== 'off' && attempt < 2 ? new ThinkingLoopDetector(level === 'semantic') : null;
      let looped = false;
      // Events stay held while the attempt is replay-safe, so a retry leaves no trace in the consumer.
      let held: AssistantMessageEvent[] | null = [];
      let terminal: Extract<AssistantMessageEvent, { type: 'done' | 'error' }> | undefined;
      let responseStarted = false;
      let timedOut = false;
      const stopWaiting = (options.timers ?? realTimers).after(NO_RESPONSE_TIMEOUT_MS, () => {
        timedOut = true;
        cut.abort();
      });
      try {
        for await (const event of stream) {
          stopWaiting();
          if (looped) continue;
          if (event.type === 'done' || event.type === 'error') {
            terminal = event;
            continue;
          }
          responseStarted = true;
          if (watch && held && (event.type === 'thinking_delta' || event.type === 'thinking_end')) {
            const loop = event.type === 'thinking_delta' ? watch.push(event.delta) : watch.flush();
            if (loop && !options.signal.aborted) {
              looped = true;
              cut.abort();
              continue;
            }
          }
          if (held) {
            held.push(event);
            if (!isReplaySafe(event.partial)) {
              for (const heldEvent of held) out.push(heldEvent);
              held = null;
            }
          } else out.push(event);
        }
      } finally {
        stopWaiting();
      }
      const message = await stream.result();
      if (timedOut && !options.signal.aborted) {
        const failed = noResponse(message);
        out.push({ type: 'error', reason: 'error', error: failed });
        out.end(failed);
        return;
      }
      if (looped && !options.signal.aborted) {
        await options.beforeRetry?.(message);
        continue;
      }
      const failure = () =>
        providerFailure(message.errorMessage ?? '', undefined, { responseStarted });
      const replaySafe = held !== null && isReplaySafe(message);
      if (
        message.stopReason === 'error' &&
        replaySafe &&
        !options.signal.aborted &&
        !contextRecovered &&
        attempt < 2 &&
        options.onContextOverflow &&
        failure().code === 'CONTEXT_OVERFLOW'
      ) {
        await options.beforeRetry?.(message);
        contextRecovered = true;
        if (await options.onContextOverflow()) continue;
      }
      const delay =
        held !== null && !options.signal.aborted
          ? retryDelayAfter(message, attempt, responseStarted, options.random)
          : null;
      if (delay === null) {
        for (const heldEvent of held ?? []) out.push(heldEvent);
        out.push(
          terminal ??
            (message.stopReason === 'error' || message.stopReason === 'aborted'
              ? { type: 'error', reason: message.stopReason, error: message }
              : {
                  type: 'done',
                  reason: message.stopReason === 'pending' ? 'deferred' : message.stopReason,
                  message,
                }),
        );
        out.end(message);
        return;
      }
      await options.beforeRetry?.(message);
      if (!(await (options.delay ?? cancellableDelay)(delay, options.signal))) {
        const aborted = { ...message, stopReason: 'aborted' as const, errorMessage: 'CANCELLED' };
        out.push({ type: 'error', reason: 'aborted', error: aborted });
        out.end(aborted);
        return;
      }
    }
  })().catch(() => {
    const message: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: options.model.api,
      provider: options.model.provider,
      model: options.model.id,
      timestamp: Date.now(),
      stopReason: options.signal.aborted ? 'aborted' : 'error',
      errorMessage: 'managed request failed',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    out.push({
      type: 'error',
      reason: options.signal.aborted ? 'aborted' : 'error',
      error: message,
    });
    out.end(message);
  });
  return out;
}

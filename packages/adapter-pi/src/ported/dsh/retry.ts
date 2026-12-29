// Adapted from deepseek-harness 22ddee3, llm/retry-policy.ts and llm-retry/src/index.ts (MIT).

import { retryClass } from '@corral/contracts';
import { type AssistantMessage, isContextOverflow } from '@earendil-works/pi-ai';
export interface ProviderFailure {
  code:
    | 'AUTH'
    | 'QUOTA'
    | 'RATE_LIMIT'
    | 'CONTEXT_OVERFLOW'
    | 'SERVER'
    | 'TRANSPORT'
    | 'CANCELLED'
    | 'UNKNOWN';
  status: number | null;
  retryAfterMs: number | null;
  requestId: string | null;
  /** When a usage limit resets, if the provider said so (features/usage-limit-resend.md). */
  resetAt?: string;
  /** What an outcome of unknown code is known to be, so a person can be told (llm-runtime.md). */
  cause?: FailureCause;
}
export type FailureCause = 'connection_lost' | 'no_answer' | 'no_response';
const CAUSES: readonly string[] = ['connection_lost', 'no_answer', 'no_response'];
function knownPreconnect(error: unknown): boolean {
  if (!(error instanceof TypeError) || error.message !== 'fetch failed') return false;
  const cause = error.cause;
  return (
    cause instanceof Error &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause.code)
  );
}
function causeOf(text: string): FailureCause | null {
  if (/^(?:Connection error\.|fetch failed|(?:\w*Error: )?terminated)(?::|$)/i.test(text))
    return 'connection_lost';
  if (/^Stream ended without finish_reason$/i.test(text)) return 'no_answer';
  if (/^Request timed out\./i.test(text)) return 'no_response';
  return null;
}
// Pi turns a ChatGPT usage limit's `resets_at` into these words (openai-codex-responses.js).
const CHATGPT_RESET = /Try again in ~(\d{1,6}) min\b/;
/**
 * `responseStarted` says a response event arrived before the failure. Only then does a lost
 * connection or an overload notice count as transient; before it, delivery is unknown.
 */
export function providerFailure(
  error: unknown,
  response?: { status: number; headers: Headers },
  { now = Date.now(), responseStarted = false }: { now?: number; responseStarted?: boolean } = {},
): ProviderFailure {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  try {
    const value = (
      typeof error === 'object' && !(error instanceof Error) ? error : JSON.parse(text)
    ) as ProviderFailure;
    if (
      value &&
      (!response || response.status < 400 || response.status === value.status) &&
      [
        'AUTH',
        'QUOTA',
        'RATE_LIMIT',
        'CONTEXT_OVERFLOW',
        'SERVER',
        'TRANSPORT',
        'CANCELLED',
        'UNKNOWN',
      ].includes(value.code) &&
      (value.status === null ||
        (Number.isInteger(value.status) && value.status >= 100 && value.status <= 599)) &&
      (value.retryAfterMs === null ||
        (Number.isSafeInteger(value.retryAfterMs) && value.retryAfterMs >= 0)) &&
      (value.requestId === null ||
        (typeof value.requestId === 'string' && /^[\w:.-]{1,200}$/.test(value.requestId))) &&
      (value.resetAt === undefined ||
        (typeof value.resetAt === 'string' &&
          new Date(Date.parse(value.resetAt)).toISOString() === value.resetAt)) &&
      (value.cause === undefined || (value.code === 'UNKNOWN' && CAUSES.includes(value.cause)))
    )
      return {
        code: value.code,
        status: value.status,
        retryAfterMs: value.retryAfterMs,
        requestId: value.requestId,
        ...(value.resetAt ? { resetAt: value.resetAt } : {}),
        ...(value.cause ? { cause: value.cause } : {}),
      };
  } catch {
    /* Raw provider errors are classified without retaining their text. */
  }
  const rejection = /^HTTP(?:\/\d+(?:\.\d+)?)?\s+(4\d\d)\b/i.exec(text)?.[1];
  const status =
    rejection && (!response || response.status < 400)
      ? Number(rejection)
      : (response?.status ??
        (Number(
          text.match(/^\s*(?:HTTP\s+)?(4\d\d|5\d\d)\b/i)?.[1] ??
            text.match(/\b(401|403|408|429|500|502|503|504)\b/)?.[1],
        ) ||
          null));
  const after = response?.headers.get('retry-after');
  const afterMs = Number(response?.headers.get('retry-after-ms') ?? Number.NaN);
  const retryAfterMs =
    after == null
      ? null
      : Number.isFinite(Number(after))
        ? Math.max(0, Number(after) * 1000)
        : Math.max(0, Date.parse(after) - now);
  const overflow =
    status === 413 ||
    ((status === null ||
      status < 400 ||
      (status === 400 &&
        /context|prompt|token|input length|request_too_large|decoded body|length of the messages/i.test(
          text,
        ))) &&
      isContextOverflow({ stopReason: 'error', errorMessage: text } as AssistantMessage));
  const code = /insufficient_quota|quota.exceed|usage.limit|credit|billing|account.balance/i.test(
    text,
  )
    ? 'QUOTA'
    : status === 401 || status === 403
      ? 'AUTH'
      : status === 429
        ? 'RATE_LIMIT'
        : overflow
          ? 'CONTEXT_OVERFLOW'
          : status !== null && status >= 400 && status < 500
            ? 'UNKNOWN'
            : status !== null && status >= 500
              ? 'SERVER'
              : /abort|cancel/i.test(text)
                ? 'CANCELLED'
                : responseStarted && /overloaded|\b(?:status|http|code)[ :=]*529\b/i.test(text)
                  ? 'SERVER'
                  : (responseStarted &&
                        (/^(?:\w*Error: )?terminated$/i.test(text) ||
                          /premature close|ECONNRESET|socket hang up|other side closed/i.test(
                            text,
                          ))) ||
                      knownPreconnect(error) ||
                      /ECONNREFUSED|ENOTFOUND|connect timeout/i.test(text) ||
                      (responseStarted && /^(?:Connection error\.|fetch failed)$/i.test(text))
                    ? 'TRANSPORT'
                    : 'UNKNOWN';
  const requestId = response?.headers.get('x-request-id') ?? response?.headers.get('request-id');
  const minutes = CHATGPT_RESET.exec(text)?.[1];
  const stated = [
    Number.isFinite(afterMs) && afterMs >= 0 ? afterMs : null,
    retryAfterMs !== null && Number.isFinite(retryAfterMs) ? retryAfterMs : null,
    minutes !== undefined ? Number(minutes) * 60_000 : null,
  ].filter(
    (value): value is number => value !== null && Number.isFinite(new Date(now + value).getTime()),
  );
  const resetMs = code === 'QUOTA' && stated.length ? Math.max(...stated) : null;
  const cause = code === 'UNKNOWN' && (status === null || status < 400) ? causeOf(text) : null;
  return {
    code,
    status,
    retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : null,
    requestId: requestId && /^[\w:.-]{1,200}$/.test(requestId) ? requestId : null,
    ...(resetMs !== null ? { resetAt: new Date(now + resetMs).toISOString() } : {}),
    ...(cause ? { cause } : {}),
  };
}
export function retryDelay(
  failure: ProviderFailure,
  retry: number,
  random: () => number,
): number | null {
  if (
    retry >= 2 ||
    retryClass({
      status: failure.status,
      failure: failure.code,
      connectionKnown: failure.code === 'TRANSPORT' || failure.code === 'SERVER',
    }) !== 'transient_retryable'
  )
    return null;
  return (
    failure.retryAfterMs ??
    Math.round(Math.min(10_000, 500 * 2 ** retry) * (1 + (random() * 2 - 1) * 0.1))
  );
}
export function cancellableDelay(delay: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (completed: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve(completed);
    };
    const abort = () => finish(false);
    const timer = setTimeout(() => finish(true), Math.min(delay, 2_147_483_647));
    signal.addEventListener('abort', abort, { once: true });
  });
}

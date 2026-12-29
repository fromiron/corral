import { createHash, randomUUID } from 'node:crypto';
import { ContextMeter, requestOutputCap } from '@corral/adapter-pi';
import { cancellableDelay, providerFailure } from '@corral/adapter-pi/request-policy';
import type {
  DecisionCancellation,
  ModelAttempt,
  ModelAttemptStore,
  ModelRequestIntent,
  PreparedInput,
} from '@corral/contracts';
import { accountModelStream } from '@corral/pi-runtime-port';
import {
  type AssistantMessage,
  type ClassifierOptions,
  createAssistantMessageEventStream,
  type Model,
  type Models,
  normalizeContext,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';

import type { DecisionResult, JudgeRequest } from './meeting-judge.ts';

export function cancellationFromSignal(signal: AbortSignal): DecisionCancellation {
  return {
    get aborted() {
      return signal.aborted;
    },
    onCancel(fn) {
      signal.addEventListener('abort', fn, { once: true });
      if (signal.aborted) fn();
      return () => signal.removeEventListener('abort', fn);
    },
  };
}
export interface RequestRuntimeOptions {
  store: ModelAttemptStore;
  quotaRevision?(providerId: string): string | undefined;
  onResponseHeaders?(
    providerId: string,
    headers: Headers,
    observedAt: string,
    revision?: string,
  ): void;
  acquire(signal: DecisionCancellation): Promise<() => void>;
  adopt?(intent: ModelRequestIntent): {
    release(): void;
    queueWaitMs?: number;
    prepared?(estimate: PreparedInput): void;
    lateUsage(
      usage: import('@corral/contracts').ModelUsage,
      rawUsage: Record<string, unknown>,
    ): Promise<void>;
  };
  now?: () => Date;
  newId?: () => string;
}
/** Owns physical provider observations; domain completion remains with Coordinator. */
export class ModelRequestRuntime {
  private readonly options: RequestRuntimeOptions;
  private readonly cooldowns = new Map<string, number>();
  constructor(options: RequestRuntimeOptions) {
    this.options = options;
  }
  retryAfterMs(provider: string) {
    const remaining =
      (this.cooldowns.get(provider) ?? 0) - (this.options.now?.() ?? new Date()).getTime();
    if (remaining <= 0) this.cooldowns.delete(provider);
    return Math.max(0, remaining);
  }
  private attempt(
    model: Pick<ModelAttempt, 'provider' | 'modelId'>,
    intent: ModelRequestIntent,
    subscription = false,
  ): ModelAttempt {
    return {
      version: 2,
      attemptId: this.options.newId?.() ?? randomUUID(),
      intent,
      provider: model.provider,
      modelId: model.modelId,
      startedAt: (this.options.now?.() ?? new Date()).toISOString(),
      endedAt: null,
      status: 'started',
      payloadHash: null,
      payloadBytes: null,
      firstEventAt: null,
      failure: null,
      usage: {
        version: 2,
        inputTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        source: 'unknown',
        costStatus: subscription ? 'subscription' : 'unknown',
        costUsd: null,
      },
    };
  }

  async classify(
    request: JudgeRequest,
    signal: AbortSignal,
    { subscription, connection }: { subscription: boolean; connection: string },
    send: typeof fetch,
    dispatch: (options: ClassifierOptions) => Promise<DecisionResult>,
  ): Promise<DecisionResult | null> {
    const { judge, sessionId, roundId } = request;
    const id = `${request.purpose}_${roundId}`;
    const now = () => (this.options.now?.() ?? new Date()).toISOString();
    const attempt = this.attempt(
      judge,
      {
        requestId: id,
        owner: { kind: 'draft', id, sessionId },
        purpose: request.purpose,
        revision: 0,
      },
      subscription,
    );
    if (this.retryAfterMs(connection)) return null;
    const release = await this.options.acquire(cancellationFromSignal(signal));
    let finish: (() => void) | null | undefined;
    let response: { status: number; headers: Headers } | undefined;
    try {
      signal.throwIfAborted();
      if (this.retryAfterMs(connection)) return null;
      const revision = this.options.quotaRevision?.(connection);
      finish = request.reserve?.();
      if (finish === null) return null;
      this.options.store.put(attempt);
      try {
        const decision = await dispatch({
          signal,
          maxRetries: 0,
          fetch: async (input, init) => {
            signal.throwIfAborted();
            const received = await send(input, init);
            response = { status: received.status, headers: received.headers };
            if (connection === judge.provider)
              this.options.onResponseHeaders?.(connection, received.headers, now(), revision);
            return received;
          },
        });
        const usage = decision.usage;
        if (usage) {
          attempt.usage = {
            ...attempt.usage,
            source: 'reported',
            inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
            outputTokens: usage.output,
            cacheReadTokens: usage.cacheRead,
            cacheWriteTokens: usage.cacheWrite,
            ...(!subscription && usage.cost
              ? {
                  costUsd: usage.cost.total,
                  costStatus: usage.cost.totalFromProvider ? 'reported' : 'estimated',
                }
              : {}),
          };
        }
        if (signal.aborted || decision.stopReason === 'aborted') attempt.status = 'cancelled';
        else if (decision.stopReason === 'stop') attempt.status = 'completed';
        else {
          attempt.status = 'failed';
          attempt.failure = providerFailure(decision.errorMessage ?? '', response, {
            responseStarted: false,
          });
          if (attempt.failure.code === 'RATE_LIMIT' && attempt.failure.retryAfterMs)
            this.cooldowns.set(
              connection,
              Date.parse(now()) +
                Math.max(this.retryAfterMs(connection), attempt.failure.retryAfterMs),
            );
        }
        return attempt.status === 'completed' ? decision : null;
      } catch {
        attempt.status = signal.aborted ? 'cancelled' : 'failed';
        return null;
      } finally {
        attempt.endedAt = now();
        this.options.store.put(attempt);
      }
    } finally {
      finish?.();
      release();
    }
  }

  stream(
    models: Pick<Models, 'streamSimple'>,
    model: Model<string>,
    context: Parameters<Models['streamSimple']>[1],
    intent: ModelRequestIntent,
    options: SimpleStreamOptions = {},
    admitted = false,
    billing?: { subscription: boolean; rates?: Model<string>['cost'] },
    snapshot?: import('@corral/contracts').ModelProfileSnapshot,
    meter = new ContextMeter(),
    onDispatch?: () => (() => void) | null,
  ) {
    const out = createAssistantMessageEventStream();
    const completesWork =
      intent.purpose === 'independent_review' || intent.purpose === 'goal_judgement';
    const now = () => (this.options.now?.() ?? new Date()).toISOString();
    const quotaRevision = this.options.quotaRevision?.(model.provider);
    const signal = options.signal ?? new AbortController().signal;
    const normalizedContext = normalizeContext(context);
    const attempt = this.attempt(
      { provider: model.provider, modelId: model.id },
      intent,
      billing?.subscription,
    );
    const save = () => this.options.store.put(attempt);
    let lease: ReturnType<NonNullable<RequestRuntimeOptions['adopt']>> | undefined;
    let providerReportedUsage = false;
    const observe = async (message: AssistantMessage) => {
      const u = message.usage;
      if (providerReportedUsage) Object.assign(u, { corralReported: true });
      const reported =
        providerReportedUsage ||
        u.input + u.output + u.cacheRead + u.cacheWrite > 0 ||
        u.totalTokens > 0;
      if (reported)
        attempt.usage = {
          ...attempt.usage,
          source: 'reported',
          inputTokens: u.input + u.cacheRead + u.cacheWrite,
          outputTokens: u.output,
          reasoningTokens: u.reasoning ?? null,
          cacheReadTokens: u.cacheRead,
          cacheWriteTokens: u.cacheWrite,
        };
      if (reported && billing?.rates) {
        const rates = billing.rates;
        const prices = [rates.input, rates.output, rates.cacheRead, rates.cacheWrite];
        if (
          prices.every((rate) => Number.isFinite(rate) && rate >= 0) &&
          (!billing.subscription || prices.some((rate) => rate > 0))
        ) {
          attempt.usage.pricing = {
            source: 'pi-ai-1.3.0-catalog',
            usdPerMillion: {
              input: rates.input,
              output: rates.output,
              cacheRead: rates.cacheRead,
              cacheWrite: rates.cacheWrite,
            },
          };
          if (!billing.subscription) {
            attempt.usage.costStatus = 'estimated';
            attempt.usage.costUsd =
              (u.input * rates.input +
                u.output * rates.output +
                u.cacheRead * rates.cacheRead +
                u.cacheWrite * rates.cacheWrite) /
              1_000_000;
          }
        }
      }
      attempt.endedAt = now();
      attempt.status = signal.aborted
        ? 'cancelled'
        : message.stopReason === 'error'
          ? 'failed'
          : message.stopReason === 'aborted'
            ? 'cancelled'
            : ['pending', 'deferred'].includes(message.stopReason)
              ? 'unknown'
              : 'completed';
      if (message.content.length) attempt.firstEventAt ??= now();
      if (message.stopReason === 'error')
        attempt.failure = providerFailure(message.errorMessage ?? '', response, {
          responseStarted,
        });
      if (attempt.failure?.code === 'RATE_LIMIT' && attempt.failure.retryAfterMs)
        this.cooldowns.set(
          model.provider,
          (this.options.now?.() ?? new Date()).getTime() +
            Math.max(this.retryAfterMs(model.provider), attempt.failure.retryAfterMs),
        );
      save();
      meter.observe(normalizedContext, model, message);
      if (signal.aborted && reported)
        await lease?.lateUsage(
          {
            inputTokens: attempt.usage.inputTokens,
            outputTokens: attempt.usage.outputTokens,
            cachedInputTokens: attempt.usage.cacheReadTokens,
            reasoningTokens: attempt.usage.reasoningTokens,
          },
          { ...u },
        );
    };
    let response: { status: number; headers: Headers } | undefined;
    // A response event before the failure separates a cut response from an unknown delivery.
    let responseStarted = false;
    void (async () => {
      let release: (() => void) | undefined;
      let finishRequest: (() => void) | undefined;
      let ended = false;
      const releaseOnce = () => {
        const held = release;
        release = undefined;
        held?.();
      };
      const terminate = (code: string) => {
        if (ended) return;
        ended = true;
        const message: AssistantMessage = {
          role: 'assistant',
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [],
          timestamp: Date.now(),
          stopReason: signal.aborted ? 'aborted' : 'error',
          errorMessage: code,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        out.push({ type: 'error', reason: signal.aborted ? 'aborted' : 'error', error: message });
        out.end(message);
      };
      const aborted = () => {
        attempt.status = 'cancelled';
        attempt.endedAt = now();
        try {
          save();
        } catch {
          terminate('STORAGE_ERROR');
        } finally {
          if (!completesWork) terminate('CANCELLED');
        }
      };
      try {
        const queuedAt = (this.options.now?.() ?? new Date()).getTime();
        if (admitted) {
          lease = this.options.adopt?.(intent);
          release = lease?.release;
        } else {
          for (;;) {
            const wait = this.retryAfterMs(model.provider);
            if (wait && !(await cancellableDelay(wait, signal))) signal.throwIfAborted();
            release = await this.options.acquire(cancellationFromSignal(signal));
            if (!this.retryAfterMs(model.provider)) break;
            releaseOnce();
          }
        }
        signal.throwIfAborted();
        attempt.queueWaitMs =
          lease?.queueWaitMs ??
          Math.max(0, (this.options.now?.() ?? new Date()).getTime() - queuedAt);
        const measured = meter.measure(normalizedContext, model);
        const estimatedInputTokens = measured.tokens;
        const outputAllowance = requestOutputCap(
          model,
          options.maxTokens ?? model.maxTokens,
          estimatedInputTokens,
        );
        attempt.policy = {
          version: 2,
          provider: model.provider,
          modelId: model.id,
          api: model.api,
          contextWindow: model.contextWindow,
          maxOutputTokens: model.maxTokens,
          cacheRetention: options.cacheRetention ?? 'short',
          maxRetries:
            (!admitted && options.maxRetries === 0) ||
            intent.purpose === 'meeting_judge' ||
            intent.purpose === 'meeting_notes_judge'
              ? 0
              : 2,
          providerRetries: 0,
          ...(snapshot
            ? {
                profileId: snapshot.profile,
                auth: snapshot.auth,
                ...(snapshot.endpointHash ? { endpointHash: snapshot.endpointHash } : {}),
                ...(snapshot.contextPolicy
                  ? { configRevision: snapshot.contextPolicy.configRevision }
                  : {}),
                ...(snapshot.cachePolicy ? { cacheSource: snapshot.cachePolicy.source } : {}),
              }
            : {}),
        };
        const finish = onDispatch?.();
        if (finish === null) return terminate('MODEL_CALL_LIMIT');
        finishRequest = finish;
        save();
        signal.addEventListener('abort', aborted, { once: true });
        const stream = accountModelStream(
          models.streamSimple(model, normalizedContext, {
            ...options,
            toolChoice: intent.purpose === 'compaction' ? 'none' : options.toolChoice,
            maxRetries: 0,
            maxTokens: outputAllowance,
            fetch: async (input, init) => {
              const received = await (options.fetch ?? globalThis.fetch)(input, init);
              response = { status: received.status, headers: new Headers(received.headers) };
              this.options.onResponseHeaders?.(
                model.provider,
                response.headers,
                now(),
                quotaRevision,
              );
              return received;
            },
            onProviderStreamEvent: async (data, selected) => {
              if (data && typeof data === 'object') {
                const event = data as {
                  usage?: Record<string, unknown>;
                  response?: { usage?: Record<string, unknown> };
                  message?: { usage?: Record<string, unknown> };
                  usageMetadata?: Record<string, unknown>;
                  metadata?: { usage?: Record<string, unknown> };
                };
                const usage =
                  event.usage ??
                  event.response?.usage ??
                  event.message?.usage ??
                  event.usageMetadata ??
                  event.metadata?.usage;
                if (usage && typeof usage === 'object') {
                  const input =
                    usage.prompt_tokens ??
                    usage.input_tokens ??
                    usage.promptTokenCount ??
                    usage.inputTokens;
                  const output =
                    usage.completion_tokens ??
                    usage.output_tokens ??
                    usage.candidatesTokenCount ??
                    usage.outputTokens;
                  if (
                    Number.isSafeInteger(input) &&
                    Number(input) >= 0 &&
                    Number.isSafeInteger(output) &&
                    Number(output) >= 0
                  )
                    providerReportedUsage = true;
                }
              }
              await options.onProviderStreamEvent?.(data, selected);
            },
            onPayload: async (payload, selected) => {
              const prepared = (await options.onPayload?.(payload, selected)) ?? payload;
              const serialized = JSON.stringify(prepared);
              attempt.payloadHash = createHash('sha256').update(serialized).digest('hex');
              attempt.payloadBytes = Buffer.byteLength(serialized);
              attempt.prepared = {
                inputRevision: intent.revision,
                inputHash: attempt.payloadHash,
                estimatedInputTokens,
                measurement:
                  measured.source === 'usage_anchor' ? 'usage-anchor-v2' : 'dsh-density-v2',
                outputAllowance,
                cacheNamespace: options.sessionId ?? null,
              };
              save();
              lease?.prepared?.({
                estimatedInputTokens,
                measurement: attempt.prepared.measurement,
              });
              return prepared;
            },
            onResponse: async (received, selected) => {
              response = { status: received.status, headers: new Headers(received.headers) };
              await options.onResponse?.(received, selected);
            },
          }),
          observe,
        );
        for await (const event of stream) {
          if ('delta' in event || event.type === 'done') attempt.firstEventAt ??= now();
          if (event.type !== 'done' && event.type !== 'error') responseStarted = true;
          if (!ended && !completesWork)
            out.push(
              event.type === 'error'
                ? {
                    ...event,
                    error: {
                      ...event.error,
                      errorMessage: JSON.stringify(
                        providerFailure(event.error.errorMessage ?? '', response, {
                          responseStarted,
                        }),
                      ),
                    },
                  }
                : event,
            );
        }
        const result = await stream.result();
        if (!ended) {
          ended = true;
          out.end(result);
        }
      } catch (error) {
        attempt.status = signal.aborted ? 'cancelled' : attempt.payloadHash ? 'unknown' : 'failed';
        attempt.endedAt = now();
        attempt.failure = providerFailure(error, response);
        try {
          save();
        } catch {
          terminate('STORAGE_ERROR');
        }
        terminate(JSON.stringify(attempt.failure));
      } finally {
        signal.removeEventListener('abort', aborted);
        finishRequest?.();
        releaseOnce();
      }
    })();
    return out;
  }
}

import { once } from 'node:events';
import { ModelAttempt } from '@corral/contracts';
import {
  buildRunRequest,
  Coordinator,
  InProcessTransport,
  SPEC_HARD_CAPS,
  usageTotals,
  waitForProjection,
} from '@corral/core';
import { FakeClock, SequentialIdFactory } from '@corral/testkit';
import {
  createAssistantMessageEventStream,
  createFauxCore,
  fauxAssistantMessage,
} from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { ProviderQuota } from '../src/models/provider-quota.ts';
import { cancellationFromSignal, ModelRequestRuntime } from '../src/models/request-runtime.ts';

it('scopes quota observations to the current connection and ignores old responses', async () => {
  const time = '2026-12-07T00:00:00.000Z';
  let revision = 'previous connection';
  const quota = new ProviderQuota(
    () => time,
    {},
    () => revision,
  );
  const headers = new Headers({ 'x-ratelimit-remaining-requests': '3' });
  quota.observe('fixture', headers, time, revision);
  expect(await quota.read('fixture')).toMatchObject({ status: 'reported' });
  revision = 'new connection';
  expect(await quota.read('fixture')).toMatchObject({ status: 'unsupported', windows: [] });
  quota.observe('fixture', new Headers({ 'x-ratelimit-remaining-requests': '8' }), time, revision);
  quota.observe('fixture', headers, time, 'previous connection');
  expect(await quota.read('fixture')).toMatchObject({
    status: 'reported',
    windows: [{ remaining: 8 }],
  });
});

it('uses the last physical response time when quota headers are absent', async () => {
  const time = '2026-12-07T00:00:00.000Z';
  const quota = new ProviderQuota(() => time);
  quota.observe('fixture', new Headers({ 'x-ratelimit-remaining-requests': '3' }), time);
  const responseAt = '2026-12-07T00:01:00.000Z';
  quota.observe('fixture', new Headers(), responseAt);
  expect(await quota.read('fixture')).toMatchObject({
    status: 'not_reported',
    observedAt: responseAt,
    windows: [],
  });
});

it('observes quota from the physical provider response without converting reset durations or inferring limits', async () => {
  const time = '2026-12-07T00:00:00.000Z';
  const quota = new ProviderQuota(() => time);
  const records = new Map<string, ModelAttempt>();
  const runtime = new ModelRequestRuntime({
    store: {
      put: (attempt) => records.set(attempt.attemptId, structuredClone(attempt)),
      get: (id) => records.get(id) ?? null,
      list: () => [...records.values()],
    },
    acquire: async () => () => {},
    now: () => new Date(time),
    onResponseHeaders: (id, headers, observedAt) => quota.observe(id, headers, observedAt),
  });
  const model = createFauxCore({ provider: 'anthropic', models: [{ id: 'test', name: 'Test' }] })
    .models[0]!;
  const send = vi.fn(
    async () =>
      new Response('', {
        headers: {
          'x-ratelimit-remaining-requests': '17',
          'x-ratelimit-reset-requests': '1m17s',
          'anthropic-ratelimit-input-tokens-limit': '100',
          'anthropic-ratelimit-input-tokens-remaining': '0',
          'anthropic-ratelimit-input-tokens-reset': '2026-12-07T00:01:00Z',
          'x-api-key': 'regression-secret',
        },
      }),
  );
  expect(await quota.read('anthropic')).toMatchObject({ status: 'unsupported' });
  expect(send).not.toHaveBeenCalled();
  await runtime
    .stream(
      {
        streamSimple: (_model, _context, options) => {
          const out = createAssistantMessageEventStream();
          void (async () => {
            await options?.fetch?.('https://test.invalid');
            const message = fauxAssistantMessage('Done.');
            out.push({ type: 'done', reason: 'stop', message });
            out.end(message);
          })();
          return out;
        },
      },
      model,
      { messages: [] },
      {
        requestId: 'quota-fixture',
        owner: { kind: 'draft', id: 'quota-fixture' },
        purpose: 'draft',
        revision: 0,
      },
      { fetch: send },
    )
    .result();
  expect(send).toHaveBeenCalledTimes(1);
  expect(await quota.read('anthropic')).toEqual({
    providerId: 'anthropic',
    source: 'response_headers',
    observedAt: time,
    status: 'reported',
    windows: [
      {
        label: 'Input tokens',
        remaining: 0,
        limit: 100,
        unit: 'tokens',
        resetAt: '2026-12-07T00:01:00.000Z',
      },
      { label: 'Requests', remaining: 17, limit: null, unit: 'requests', resetAt: null },
    ],
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it('shows separate reported subscription windows, preserving missing reset times and actual zero', async () => {
  const time = '2026-12-07T00:00:00.000Z';
  const quota = new ProviderQuota(() => time);
  const resetAt = '2026-12-07T00:05:00.000Z';
  quota.observe(
    'openai',
    new Headers({
      'x-codex-primary-used-percent': '1.5',
      'x-codex-primary-window-minutes': '300',
      'x-codex-primary-reset-at': String(Date.parse(resetAt) / 1000),
      'x-codex-secondary-used-percent': '100',
      'x-codex-secondary-window-minutes': '10080',
    }),
    time,
  );
  expect((await quota.read('openai')).windows).toEqual([
    { label: '5h', remaining: 98.5, limit: 100, unit: '%', resetAt },
    { label: '7d', remaining: 0, limit: 100, unit: '%', resetAt: null },
  ]);
  quota.observe(
    'anthropic',
    new Headers({
      'anthropic-ratelimit-unified-5h-utilization': '0.25',
      'anthropic-ratelimit-unified-7d-utilization': 'invalid',
    }),
    time,
  );
  expect((await quota.read('anthropic')).windows).toEqual([
    { label: '5h', remaining: 75, limit: 100, unit: '%', resetAt: null },
  ]);
});

it.each([false, true])(
  'zero usage is reported only when present in the provider frame (%s)',
  async (reported) => {
    const records = new Map<string, ModelAttempt>();
    let time = 0;
    const rates = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 };
    const runtime = new ModelRequestRuntime({
      store: {
        put: (r) => records.set(r.attemptId, structuredClone(r)),
        get: (id) => records.get(id) ?? null,
        list: () => [...records.values()],
      },
      acquire: async () => {
        time += 25;
        return () => {};
      },
      now: () => new Date(time),
    });
    const model = createFauxCore({ provider: 'faux', models: [{ id: 'fixture', name: 'Fixture' }] })
      .models[0]!;
    const stream = runtime.stream(
      {
        streamSimple: (_m, _c, options) => {
          expect(options?.toolChoice).toBe(reported ? 'none' : undefined);
          const out = createAssistantMessageEventStream();
          void (async () => {
            if (reported)
              await options?.onProviderStreamEvent?.(
                { response: { usage: { input_tokens: 0, output_tokens: 0 } } },
                model,
              );
            const message = fauxAssistantMessage('');
            out.push({ type: 'done', reason: 'stop', message });
            out.end(message);
          })();
          return out;
        },
      },
      model,
      { messages: [] },
      {
        requestId: 'zero',
        owner: { kind: 'draft', id: 'zero' },
        purpose: reported ? 'compaction' : 'draft',
        revision: 0,
      },
      {},
      false,
      { subscription: false, rates },
    );
    await stream.result();
    expect([...records.values()][0]?.usage).toMatchObject({
      source: reported ? 'reported' : 'unknown',
      inputTokens: reported ? 0 : null,
      outputTokens: reported ? 0 : null,
      costStatus: reported ? 'estimated' : 'unknown',
      costUsd: reported ? 0 : null,
    });
    expect([...records.values()][0]?.queueWaitMs).toBe(25);
    expect([...records.values()][0]?.usage.pricing).toEqual(
      reported ? { source: 'pi-ai-1.3.0-catalog', usdPerMillion: rates } : undefined,
    );
  },
);

it('keeps a subscription rate snapshot for comparison without giving the attempt a bill', async () => {
  const attempts = new Map<string, ModelAttempt>();
  const runtime = new ModelRequestRuntime({
    store: {
      put: (r) => attempts.set(r.attemptId, structuredClone(r)),
      get: (id) => attempts.get(id) ?? null,
      list: () => [...attempts.values()],
    },
    acquire: async () => () => {},
  });
  const faux = createFauxCore({ provider: 'faux', models: [{ id: 'fixture' }] });
  faux.setResponses([fauxAssistantMessage('ok')]);
  const rates = { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 1.25 };
  const stream = runtime.stream(
    { streamSimple: faux.streamSimple },
    faux.models[0]!,
    { messages: [{ role: 'user', content: 'Test', timestamp: 0 }] },
    {
      requestId: 'comparison',
      owner: { kind: 'draft', id: 'subscription' },
      purpose: 'draft',
      revision: 0,
    },
    {},
    false,
    { subscription: true, rates },
  );
  await stream.result();
  expect([...attempts.values()][0]?.usage).toMatchObject({
    source: 'reported',
    costStatus: 'subscription',
    costUsd: null,
    pricing: { usdPerMillion: rates },
  });
});

it('Retry-After waits before admission and leaves other provider accounts runnable', async () => {
  vi.useFakeTimers();
  try {
    let slots = 0,
      calls = 0;
    const records = new Map<string, ModelAttempt>();
    const runtime = new ModelRequestRuntime({
      store: {
        put: (r) => records.set(r.attemptId, structuredClone(r)),
        get: (id) => records.get(id) ?? null,
        list: () => [...records.values()],
      },
      acquire: async () => {
        slots++;
        return () => {
          slots--;
        };
      },
    });
    const model = createFauxCore({
      provider: 'limited',
      models: [{ id: 'fixture', name: 'Fixture' }],
    }).models[0]!;
    const models = {
      streamSimple: () => {
        calls++;
        const stream = createAssistantMessageEventStream();
        const message = {
          ...fauxAssistantMessage(''),
          ...(calls === 1
            ? {
                stopReason: 'error' as const,
                errorMessage: JSON.stringify({
                  code: 'RATE_LIMIT',
                  status: 429,
                  retryAfterMs: 1000,
                  requestId: null,
                }),
              }
            : {}),
        };
        stream.push(
          message.stopReason === 'error'
            ? { type: 'error', reason: 'error', error: message }
            : { type: 'done', reason: 'stop', message },
        );
        stream.end(message);
        return stream;
      },
    };
    const intent = {
      requestId: 'cooldown',
      owner: { kind: 'draft' as const, id: 'cooldown' },
      purpose: 'draft' as const,
      revision: 0,
    };
    await runtime.stream(models, model, { messages: [] }, intent).result();
    const waiting = runtime.stream(models, model, { messages: [] }, intent).result();
    await runtime
      .stream(
        models,
        { ...model, provider: 'other' },
        { messages: [] },
        { ...intent, requestId: 'other' },
      )
      .result();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    expect(slots).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    await waiting;
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(3);
    expect(slots).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('cancellation returns promptly, retains transport admission until termination, and reconciles late usage', async () => {
  const records = new Map<string, ModelAttempt>();
  let released = 0;
  const runtime = new ModelRequestRuntime({
    store: {
      put: (value) => records.set(value.attemptId, structuredClone(value)),
      get: (id) => records.get(id) ?? null,
      list: () => [...records.values()],
    },
    acquire: async () => () => {
      released++;
    },
    newId: () => 'physical_1',
  });
  const source = createAssistantMessageEventStream();
  const model = createFauxCore({ provider: 'faux', models: [{ id: 'fixture', name: 'Fixture' }] })
    .models[0]!;
  const abort = new AbortController();
  const result = runtime.stream(
    { streamSimple: () => source },
    model,
    { messages: [] },
    {
      requestId: 'logical_1',
      owner: { kind: 'draft', id: 'draft_1' },
      purpose: 'draft',
      revision: 0,
    },
    { signal: abort.signal },
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  abort.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(released).toBe(0);
  expect(records.get('physical_1')?.status).toBe('cancelled');
  const message = fauxAssistantMessage('late');
  message.usage = { ...message.usage, input: 7, output: 3, cacheRead: 2, totalTokens: 12 };
  source.push({ type: 'done', reason: 'stop', message });
  source.end(message);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(records.get('physical_1')).toMatchObject({
    status: 'cancelled',
    usage: { source: 'reported', inputTokens: 9, outputTokens: 3 },
  });
  expect((await result.result()).stopReason).toBe('aborted');
  expect(released).toBe(1);
});

it('a cancelled execution retains its physical slot and late usage reconciles the terminal Run once', async () => {
  const records = new Map<string, ModelAttempt>();
  const source = createAssistantMessageEventStream();
  const model = createFauxCore({ provider: 'faux', models: [{ id: 'fixture', name: 'Fixture' }] })
    .models[0]!;
  let runtime!: ModelRequestRuntime;
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    policy: { ...SPEC_HARD_CAPS, maxModelConcurrency: 1 },
    agents: {
      async start(input, host) {
        const abort = new AbortController();
        const settled = (async () => {
          const permit = await host.prepareModelRequest();
          const stream = runtime.stream(
            { streamSimple: () => source },
            model,
            { messages: [] },
            {
              requestId: permit.modelCallId,
              purpose: 'turn',
              revision: input.attemptNo,
              owner: {
                kind: 'execution',
                id: input.executionId,
                runId: input.runId,
                executionId: input.executionId,
                modelCallId: permit.modelCallId,
              },
            },
            { signal: abort.signal },
            true,
          );
          await stream.result();
          await host.observe({
            kind: 'model_completed',
            modelCallId: permit.modelCallId,
            text: '',
            usage: { inputTokens: null, outputTokens: null },
          });
          return { outcome: 'cancelled' as const };
        })();
        return { cancel: async () => abort.abort(), waitForSettlement: () => settled };
      },
    },
  });
  runtime = new ModelRequestRuntime({
    store: {
      put: (value) => records.set(value.attemptId, structuredClone(value)),
      get: (id) => records.get(id) ?? null,
      list: () => [...records.values()],
    },
    acquire: (signal) => coordinator.acquireAuxiliaryModelSlot(signal),
    adopt: (intent) => coordinator.adoptModelSlot(intent),
  });
  const request = buildRunRequest({
    schemaVersion: '0.1',
    commandId: 'start_late_usage',
    mode: 'mock',
    brief: 'Report usage.',
    choice: { modelProfile: 'model-a' },
  });
  request.limits.maxModelConcurrency = 1;
  const started = coordinator.startRun(request);
  expect(started.runId, JSON.stringify(started.receipt)).not.toBeNull();
  const transport = new InProcessTransport(coordinator);
  await expect
    .poll(() => Object.keys(coordinator.getSnapshot(started.runId!).projection.modelCalls).length)
    .toBe(1);
  const running = coordinator.getSnapshot(started.runId!).projection;
  await new Promise<void>((resolve) => setImmediate(resolve));
  await coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'cancel_late_usage',
    runId: started.runId!,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'test' },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await expect
    .poll(() => coordinator.getSnapshot(started.runId!).projection.status)
    .toBe('cancelled');
  let nextAdmitted = false;
  const next = coordinator
    .acquireAuxiliaryModelSlot(cancellationFromSignal(new AbortController().signal))
    .then((release) => {
      nextAdmitted = true;
      return release;
    });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(nextAdmitted).toBe(false);
  const message = fauxAssistantMessage('discarded');
  message.usage = { ...message.usage, input: 7, output: 3, totalTokens: 10 };
  source.push({ type: 'done', reason: 'stop', message });
  source.end(message);
  await expect
    .poll(() => nextAdmitted, { message: JSON.stringify([...records.values()]) })
    .toBe(true);
  (await next)();
  const after = coordinator.getSnapshot(started.runId!).projection;
  expect(after.status).toBe('cancelled');
  expect(usageTotals(after)).toMatchObject({ outputTokens: 3, unknown: 0 });
  expect(after.executionOrder).toEqual(running.executionOrder);
  expect([...records.values()][0]).toMatchObject({
    status: 'cancelled',
    usage: { inputTokens: 7, outputTokens: 3 },
  });
  expect(Object.values(after.modelCalls)[0]?.responseRef).toBeNull();
});

it('actual Pi HTTP failures retain Retry-After and request ID before SDK rejection', async () => {
  const { createServer } = await import('node:http');
  const { createModels } = await import('@earendil-works/pi-ai');
  const { endpointProvider } = await import('@corral/adapter-pi');
  const server = createServer((_request, response) => {
    response.writeHead(429, {
      'content-type': 'application/json',
      'retry-after': '30',
      'x-request-id': 'loopback-429',
    });
    response.end(
      JSON.stringify({ error: { message: 'rate limit exceeded', type: 'rate_limit_error' } }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const models = createModels();
  models.setProvider(
    endpointProvider('limited', {
      name: 'Loopback',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      keyless: true,
      models: [{ id: 'fixture', contextWindow: 32000, maxOutput: 512, reasoning: false }],
    }),
  );
  const records = new Map<string, ModelAttempt>();
  const runtime = new ModelRequestRuntime({
    store: {
      put: (a) => records.set(a.attemptId, structuredClone(a)),
      get: (id) => records.get(id) ?? null,
      list: () => [...records.values()],
    },
    acquire: async () => () => {},
    now: () => new Date('2026-10-24T00:00:00Z'),
  });
  try {
    const result = await runtime
      .stream(
        models,
        models.getModel('limited', 'fixture')!,
        { messages: [{ role: 'user', content: 'synthetic', timestamp: 0 }] },
        { requestId: 'http', purpose: 'draft', owner: { kind: 'draft', id: 'http' }, revision: 0 },
      )
      .result();
    expect(JSON.parse(result.errorMessage!)).toMatchObject({
      code: 'RATE_LIMIT',
      status: 429,
      retryAfterMs: 30000,
      requestId: 'loopback-429',
    });
    expect(runtime.retryAfterMs('limited')).toBe(30000);
    expect(runtime.retryAfterMs('other')).toBe(0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.each([
  ['a 200 HTML page', 'no_answer'],
  ['a 200 stream with empty choices', 'no_answer'],
  ['a connection closed before any response', 'connection_lost'],
] as const)('names %s, sent over real HTTP, by its cause', async (kind, cause) => {
  const { createServer } = await import('node:http');
  const { createModels } = await import('@earendil-works/pi-ai');
  const { endpointProvider } = await import('@corral/adapter-pi');
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (kind === 'a connection closed before any response') return request.socket.destroy();
      if (kind === 'a 200 HTML page') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end('<html><body>Fixture</body></html>');
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify({ choices: [] })}\n\ndata: [DONE]\n\n`);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  const models = createModels();
  models.setProvider(
    endpointProvider('fixture', {
      name: 'Loopback',
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      keyless: true,
      models: [{ id: 'fixture', contextWindow: 32000, maxOutput: 512, reasoning: false }],
    }),
  );
  const records = new Map<string, ModelAttempt>();
  const runtime = new ModelRequestRuntime({
    store: {
      // Checked as the SQLite store checks it: a record it refuses must not lose the cause.
      put: (a) => records.set(a.attemptId, ModelAttempt.parse(structuredClone(a))),
      get: (id) => records.get(id) ?? null,
      list: () => [...records.values()],
    },
    acquire: async () => () => {},
    now: () => new Date('2026-10-24T00:00:00Z'),
  });
  try {
    const result = await runtime
      .stream(
        models,
        models.getModel('fixture', 'fixture')!,
        { messages: [{ role: 'user', content: 'synthetic', timestamp: 0 }] },
        { requestId: 'http', purpose: 'draft', owner: { kind: 'draft', id: 'http' }, revision: 0 },
      )
      .result();
    expect(JSON.parse(result.errorMessage!)).toMatchObject({ code: 'UNKNOWN', cause });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

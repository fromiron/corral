import { Gate } from '@corral/testkit';
import {
  createAssistantMessageEventStream,
  createFauxCore,
  fauxAssistantMessage,
  normalizeContext,
} from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { memoryChannelPair } from '../src/channel.ts';
import { modelBridgeChannel, workerModelBridge } from '../src/model-bridge.ts';
import { LEGACY_PROTOCOL_VERSION } from '../src/protocol.ts';

it('the host keeps credentials and permit limits, refuses changed payloads and replayed calls', async () => {
  const { host, worker } = memoryChannelPair();
  const faux = createFauxCore({ provider: 'faux', models: [{ id: 'fixture', name: 'Fixture' }] });
  const model = faux.models[0];
  const calls: unknown[] = [],
    received: unknown[] = [];
  let aborted = false;
  const channel = modelBridgeChannel(host, {
    model,
    streamFn: (_model, _context, options) => {
      calls.push({ key: options?.apiKey, max: options?.maxTokens });
      options?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      const result = createAssistantMessageEventStream();
      void (async () => {
        try {
          await options?.onPayload?.({ model: model.id }, model);
          const message = fauxAssistantMessage('ok');
          result.push({ type: 'done', reason: 'stop', message });
          result.end(message);
        } catch {
          const error = { ...fauxAssistantMessage(''), stopReason: 'error' as const };
          result.push({ type: 'error', reason: 'error', error });
          result.end(error);
        }
      })();
      return result;
    },
  });
  const bridge = workerModelBridge(worker);
  bridge.port.onFrame((frame) => received.push(frame));
  const permit = {
    type: 'permit',
    protocolVersion: LEGACY_PROTOCOL_VERSION,
    executionId: 'exec_1',
    requestId: 'req_1',
    modelCallId: 'mc_1',
    apiKey: 'private-key',
    maxOutputTokens: 17,
    directives: [],
  };
  channel.send(permit);
  await Promise.resolve();
  const first = bridge.streamFn(model, normalizeContext({ messages: [] }), {
    maxTokens: 9999,
    apiKey: 'worker-key',
    onPayload: () => ({ model: 'changed' }),
  });
  expect((await first.result()).stopReason).toBe('error');
  expect(calls).toEqual([{ key: 'private-key', max: 17 }]);
  expect(JSON.stringify(received)).not.toContain('private-key');
  expect(received).toContainEqual(expect.objectContaining({ apiKey: null }));
  await Promise.resolve();
  channel.send({ ...permit, modelCallId: 'mc_2' });
  await Promise.resolve();
  const controller = new AbortController();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const second = bridge.streamFn(model, normalizeContext({ messages: [] }), {
    signal: controller.signal,
    onPayload: async () => {
      controller.abort();
      await held;
    },
  });
  expect((await second.result()).stopReason).toBe('aborted');
  await expect.poll(() => aborted).toBe(true);
  release();
  await Promise.resolve();
  await Promise.resolve();
  const exited = new Promise<void>((resolve) => channel.onExit(() => resolve()));
  worker.send({ bridge: 'model', type: 'request', id: 'stream_3', context: { messages: [] } });
  await exited;
  expect(calls).toHaveLength(2);
});

it('the host records the validated HTTP handoff before a response or worker acknowledgment', async () => {
  const pair = memoryChannelPair();
  const model = {
    ...createFauxCore({}).getModel(),
    api: 'openai-completions',
    baseUrl: 'https://fixture.invalid',
  };
  const order: string[] = [];
  const response = new Gate();
  const fakeFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    order.push('fetch');
    await response.wait();
    return new Response('{}');
  });
  try {
    const channel = modelBridgeChannel(pair.host, {
      model,
      streamFn: async (_model, _context, options) => {
        const payload = { model: model.id };
        await options?.onPayload?.(payload, model);
        await options?.fetch?.(`${model.baseUrl}/chat/completions`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const stream = createAssistantMessageEventStream();
        const message = fauxAssistantMessage('answer');
        stream.push({ type: 'done', reason: 'stop', message });
        return stream;
      },
    });
    channel.onModelTransport?.(async (id, status) => {
      order.push(`${id}/${status}`);
    });
    const bridge = workerModelBridge(pair.worker);
    channel.send({ type: 'permit', modelCallId: 'call_1', apiKey: null, maxOutputTokens: 16 });
    await Promise.resolve();
    const stream = bridge.streamFn(model, normalizeContext({ messages: [] }), {});
    await vi.waitFor(() => expect(fakeFetch).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(order).toEqual(['fetch', 'call_1/started']));
    response.open();
    expect((await stream.result()).stopReason).toBe('stop');
    expect(order).toEqual(['fetch', 'call_1/started']);
  } finally {
    response.open();
    fakeFetch.mockRestore();
  }
});

it('confirms an unused permit was not delivered when its worker cancels before opening transport', async () => {
  const pair = memoryChannelPair();
  const faux = createFauxCore({});
  const source = vi.fn(faux.streamSimple);
  const channel = modelBridgeChannel(pair.host, { model: faux.getModel(), streamFn: source });
  const outcomes: string[] = [];
  channel.onModelTransport?.(async (id, status) => {
    outcomes.push(`${id}/${status}`);
  });
  channel.send({ type: 'permit', modelCallId: 'unused', apiKey: null, maxOutputTokens: 32 });
  channel.send({ type: 'cancel', reason: 'stopped' });
  pair.worker.kill();
  await Promise.resolve();
  expect(source).not.toHaveBeenCalled();
  expect(outcomes).toEqual(['unused/target_cancelled']);
});

it('ignores a late onResponse after per-stream cancel so the next permit still runs', async () => {
  const { host, worker } = memoryChannelPair();
  const faux = createFauxCore({ provider: 'faux', models: [{ id: 'fixture', name: 'Fixture' }] });
  const model = faux.models[0];
  let call = 0;
  let lateResponse!: () => Promise<void>;
  let releaseFirst!: () => void;
  const firstWait = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let sawCancel!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    sawCancel = resolve;
  });
  const channel = modelBridgeChannel(host, {
    model,
    streamFn: (_model, _context, options) => {
      call += 1;
      const current = call;
      const result = createAssistantMessageEventStream();
      void (async () => {
        try {
          await options?.onPayload?.({ model: model.id }, model);
          if (current === 1) {
            options?.signal?.addEventListener('abort', () => sawCancel(), { once: true });
            lateResponse = async () => {
              await options?.onResponse?.({ status: 200, headers: {} }, model);
            };
            await firstWait;
            const error = { ...fauxAssistantMessage(''), stopReason: 'aborted' as const };
            result.push({ type: 'error', reason: 'aborted', error });
            result.end(error);
            return;
          }
          const message = fauxAssistantMessage('second ok');
          result.push({ type: 'done', reason: 'stop', message });
          result.end(message);
        } catch {
          const error = { ...fauxAssistantMessage(''), stopReason: 'error' as const };
          result.push({ type: 'error', reason: 'error', error });
          result.end(error);
        }
      })();
      return result;
    },
  });
  const bridge = workerModelBridge(worker);
  const permit = {
    type: 'permit',
    protocolVersion: LEGACY_PROTOCOL_VERSION,
    executionId: 'exec_1',
    requestId: 'req_1',
    modelCallId: 'mc_1',
    apiKey: 'private-key',
    maxOutputTokens: 17,
    directives: [],
  };
  channel.send(permit);
  await Promise.resolve();
  const controller = new AbortController();
  const first = bridge.streamFn(model, normalizeContext({ messages: [] }), {
    signal: controller.signal,
    onPayload: (payload) => payload,
  });
  await expect.poll(() => typeof lateResponse === 'function').toBe(true);
  controller.abort();
  await cancelled;
  await lateResponse();
  releaseFirst();
  expect((await first.result()).stopReason).toBe('aborted');
  await new Promise((resolve) => setTimeout(resolve, 20));
  channel.send({ ...permit, modelCallId: 'mc_2' });
  await Promise.resolve();
  const second = bridge.streamFn(model, normalizeContext({ messages: [] }), {
    onPayload: (payload) => payload,
  });
  expect((await second.result()).stopReason).toBe('stop');
  expect(call).toBe(2);
});

it('forwards the real HTTP status from a fenced fetch response to the worker once', async () => {
  const { host, worker } = memoryChannelPair();
  const model = {
    id: 'gpt-4o',
    name: 'GPT-4o',
    api: 'openai-responses' as const,
    provider: 'openai' as const,
    baseUrl: 'https://api.openai.com/v1',
    reasoning: false,
    input: ['text'] as ('text' | 'image')[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('rate limited', { status: 429 })) as typeof fetch;
  try {
    const channel = modelBridgeChannel(host, {
      model,
      streamFn: (_model, _context, options) => {
        const result = createAssistantMessageEventStream();
        void (async () => {
          const payload = { model: model.id };
          await options?.onPayload?.(payload, model);
          const response = await options?.fetch?.('https://api.openai.com/v1/responses', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          await options?.onResponse?.({ status: response?.status ?? 500, headers: {} }, model);
          const error = { ...fauxAssistantMessage(''), stopReason: 'error' as const };
          result.push({ type: 'error', reason: 'error', error });
          result.end(error);
        })();
        return result;
      },
    });
    const bridge = workerModelBridge(worker);
    const statuses: number[] = [];
    channel.send({
      type: 'permit',
      protocolVersion: LEGACY_PROTOCOL_VERSION,
      executionId: 'exec_1',
      requestId: 'req_1',
      modelCallId: 'mc_1',
      apiKey: 'private-key',
      maxOutputTokens: 17,
      directives: [],
    });
    await Promise.resolve();
    const stream = bridge.streamFn(model, normalizeContext({ messages: [] }), {
      onPayload: (payload) => payload,
      onResponse: (received) => {
        statuses.push(received.status);
      },
    });
    await stream.result();
    expect(statuses).toEqual([429]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ModelAttempt } from '@corral/contracts';
import {
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  createModels,
  fauxAssistantMessage,
} from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { endpointProvider } from '../src/endpoint.ts';
import { providerFailure, retryDelay } from '../src/ported/dsh/retry.ts';
import {
  CORE_PROTOCOL_VERSION,
  SDK_PROTOCOL_VERSION,
  SdkWorkerFrame,
  WorkerFrame,
} from '../src/protocol.ts';
import { managedRetryStream, NO_RESPONSE_TIMEOUT_MS } from '../src/request-retry.ts';
import { settledFailure } from '../src/worker-tools.ts';

// llm-runtime.md "Request ownership and transport": a failure is told by its class, and a request
// with no response event in 5 minutes fails as having no response, without a repeat.

it.each([
  ['Connection error.: other side closed (UND_ERR_SOCKET)', false, 'connection_lost'],
  ['terminated: other side closed (UND_ERR_SOCKET)', false, 'connection_lost'],
  ['Stream ended without finish_reason', false, 'no_answer'],
  ['Stream ended without finish_reason', true, 'no_answer'],
  ['Request timed out.', false, 'no_response'],
] as const)(
  'names "%s" (response started: %s) %s, an outcome still unknown',
  (text, responseStarted, cause) => {
    const failure = providerFailure(text, undefined, { responseStarted });
    expect(failure).toMatchObject({ code: 'UNKNOWN', cause });
    // An unknown outcome is never repeated, whatever it is known to be.
    expect(retryDelay(failure, 0, () => 0.5)).toBeNull();
  },
);

it('names a 200 reply that carried no model answer, as the host sees it with its status', () => {
  const ok = { status: 200, headers: new Headers() };
  for (const responseStarted of [false, true])
    expect(
      providerFailure('Stream ended without finish_reason', ok, { responseStarted }),
    ).toMatchObject({ code: 'UNKNOWN', status: 200, cause: 'no_answer' });
});

it('keeps a connection lost after the response started a transport error', () => {
  const failure = providerFailure('terminated: other side closed (UND_ERR_SOCKET)', undefined, {
    responseStarted: true,
  });
  expect(failure.code).toBe('TRANSPORT');
  expect(failure).not.toHaveProperty('cause');
});

it('keeps the cause across the worker boundary and into the settled frame', () => {
  const lost = providerFailure('Connection error.: other side closed (UND_ERR_SOCKET)');
  expect(providerFailure(JSON.stringify(lost))).toEqual(lost);
  expect(settledFailure(JSON.stringify(lost)).failure).toMatchObject({
    code: 'UNKNOWN',
    cause: 'connection_lost',
  });
  // A cause is only ever beside an unknown code.
  expect(providerFailure(JSON.stringify({ ...lost, code: 'SERVER' })).code).toBe('UNKNOWN');
  expect(providerFailure(JSON.stringify({ ...lost, cause: 'other' }))).not.toHaveProperty('cause');
  const frame = {
    type: 'settled',
    executionId: 'exec_1',
    outcome: 'failed',
    ...settledFailure(JSON.stringify(lost)),
  };
  expect(WorkerFrame.parse({ ...frame, protocolVersion: CORE_PROTOCOL_VERSION })).toMatchObject({
    failure: { cause: 'connection_lost' },
  });
  expect(SdkWorkerFrame.parse({ ...frame, protocolVersion: SDK_PROTOCOL_VERSION })).toMatchObject({
    failure: { cause: 'connection_lost' },
  });
});

it('does not take provider text that merely mentions a lost connection as one', () => {
  expect(providerFailure('Response: Connection error. credential=private-key')).not.toHaveProperty(
    'cause',
  );
  expect(providerFailure('the stream was terminated by policy')).not.toHaveProperty('cause');
});

/** A manual clock: `fire` runs every timer that is still set. */
function manualTimers() {
  const pending = new Map<number, { ms: number; fn: () => void }>();
  let next = 0;
  return {
    after(ms: number, fn: () => void) {
      const id = next++;
      pending.set(id, { ms, fn });
      return () => pending.delete(id);
    },
    set: () => [...pending.values()].map((timer) => timer.ms),
    fire() {
      const due = [...pending.values()];
      pending.clear();
      for (const timer of due) timer.fn();
    },
  };
}

/** A server that took the request and never answers: it ends only when its signal aborts. */
function silent(signal: AbortSignal, started = false): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const base = fauxAssistantMessage('');
  if (started) stream.push({ type: 'start', partial: { ...base, content: [] } });
  signal.addEventListener('abort', () => {
    const aborted = { ...base, stopReason: 'aborted' as const, errorMessage: 'Request aborted' };
    stream.push({ type: 'error', reason: 'aborted', error: aborted });
    stream.end(aborted);
  });
  return stream;
}

it('fails a request that sends nothing within the limit as no response, and does not repeat it', async () => {
  const timers = manualTimers();
  let opened = 0;
  const result = managedRetryStream({
    model: { id: 'fixture', provider: 'faux', api: 'faux' },
    signal: new AbortController().signal,
    timers,
    open: (_attempt, signal) => {
      opened++;
      return silent(signal);
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(timers.set()).toEqual([NO_RESPONSE_TIMEOUT_MS]);
  expect(NO_RESPONSE_TIMEOUT_MS).toBe(5 * 60_000);
  timers.fire();
  const message = await result.result();
  expect(message.stopReason).toBe('error');
  expect(providerFailure(message.errorMessage ?? '')).toMatchObject({
    code: 'UNKNOWN',
    cause: 'no_response',
  });
  expect(opened).toBe(1);
});

it('ends as cancelled when the run is cancelled while it waits for a response', async () => {
  const timers = manualTimers();
  const run = new AbortController();
  const result = managedRetryStream({
    model: { id: 'fixture', provider: 'faux', api: 'faux' },
    signal: run.signal,
    timers,
    open: (_attempt, signal) => silent(signal),
  });
  await Promise.resolve();
  await Promise.resolve();
  run.abort();
  expect((await result.result()).stopReason).toBe('aborted');
  expect(timers.set()).toEqual([]);
});

it('does not time a request once a response event has arrived', async () => {
  const timers = manualTimers();
  const run = new AbortController();
  const result = managedRetryStream({
    model: { id: 'fixture', provider: 'faux', api: 'faux' },
    signal: run.signal,
    timers,
    open: (_attempt, signal) => silent(signal, true),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(timers.set()).toEqual([]);
  run.abort();
  expect((await result.result()).stopReason).toBe('aborted');
});

it('does not count the wait before the request is sent', async () => {
  const timers = manualTimers();
  let ready: () => void = () => {};
  const permit = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const result = managedRetryStream({
    model: { id: 'fixture', provider: 'faux', api: 'faux' },
    signal: new AbortController().signal,
    timers,
    open: async () => {
      await permit;
      const stream = createAssistantMessageEventStream();
      const message = fauxAssistantMessage('ok');
      stream.push({ type: 'done', reason: 'stop', message });
      stream.end(message);
      return stream;
    },
  });
  await Promise.resolve();
  expect(timers.set()).toEqual([]);
  ready();
  expect((await result.result()).stopReason).toBe('stop');
  expect(timers.set()).toEqual([]);
});

it('cuts a real request whose server never sends headers, once, as no response', async () => {
  let received = 0;
  let expire: (() => void) | undefined;
  const server = createServer(() => {
    received++;
    expire?.();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const models = createModels();
    models.setProvider(
      endpointProvider('silent', {
        name: 'Silent',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        keyless: true,
        models: [{ id: 'fixture', contextWindow: 8000, maxOutput: 64, reasoning: false }],
      }),
    );
    const model = models.getModel('silent', 'fixture');
    if (!model) throw new Error('no model');
    let opened = 0;
    const result = managedRetryStream({
      model,
      signal: new AbortController().signal,
      timers: {
        after(_ms, fn) {
          expire = fn;
          if (received > 0) fn();
          return () => {
            expire = undefined;
          };
        },
      },
      open: (_attempt, signal) => {
        opened++;
        return models.streamSimple(
          model,
          { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] },
          { signal, maxRetries: 0 },
        );
      },
    });
    const message = await result.result();
    expect(message.stopReason).toBe('error');
    expect(providerFailure(message.errorMessage ?? '')).toMatchObject({
      code: 'UNKNOWN',
      cause: 'no_response',
    });
    expect(opened).toBe(1);
    expect(received).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

it('records every named cause in the host attempt ledger, so the class survives the store', () => {
  // The host saves each attempt's failure before passing the event on; a rejected save once
  // replaced the class with an unknown one before it reached the worker (#310).
  const ok = { status: 200, headers: new Headers() };
  for (const [text, response] of [
    ['Connection error.: other side closed (UND_ERR_SOCKET)', undefined],
    ['Stream ended without finish_reason', ok],
    ['Request timed out.', undefined],
  ] as const) {
    const failure = providerFailure(text, response);
    expect(failure).toHaveProperty('cause');
    expect(ModelAttempt.shape.failure.parse(failure)).toEqual(failure);
  }
});

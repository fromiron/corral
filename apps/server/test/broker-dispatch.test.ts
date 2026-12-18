import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentHost, ImageGenerationProfile } from '@corral/contracts';
import { buildRunRequest } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate } from '@corral/testkit';
import { PNG } from 'pngjs';
import { afterEach, expect, it, vi } from 'vitest';
import { ImageProfileStore } from '../src/images-generation/profiles.ts';
import { startCorralServer } from '../src/index.ts';
import { type InputOptions, InputRegistry } from '../src/inputs.ts';
import type { Network } from '../src/safe-http.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  try {
    for (const close of cleanups.splice(0).reverse()) await close();
  } finally {
    vi.restoreAllMocks();
  }
});

const profile: ImageGenerationProfile = {
  profileId: 'illustration',
  modelProfileId: 'model-a',
  modelId: 'image-fixture',
  api: 'openai-images',
  timeoutMs: 10000,
};

async function start(mode: 'mock' | 'live', options?: InputOptions, webOnly = false) {
  const root = mkdtempSync(join(tmpdir(), 'corral-broker-dispatch-'));
  const ready = new Gate(),
    done = new Gate(),
    clock = new FakeClock();
  cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
  let host!: AgentHost;
  const agents: AgentAdapter = {
    start: async (_input, h) => {
      host = h;
      ready.open();
      return {
        cancel: async () => done.open(),
        waitForSettlement: async () => {
          await done.wait();
          return { outcome: 'cancelled' };
        },
      };
    },
  };
  const fake = fakeOpenAI({ configDir: join(root, 'config'), env: { OPENAI_API_KEY: 'fixture' } });
  fake.live.agents = () => agents;
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    port: 0,
    bootstrapToken: 'local-broker-dispatch-0123456789abcdef',
    agents,
    clock,
    timers: clock,
    live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES },
    inputs: options,
  });
  const db = openDatabase(join(root, 'workspace', '.corral-state', 'corral.db'));
  cleanups.push(async () => {
    done.open();
    await server.close();
    db.close();
  });
  const store = new SqliteRunStore(db);
  const request = buildRunRequest({
    schemaVersion: '0.1',
    commandId: 'broker_request',
    brief: 'Test the broker.',
    choice: { modelProfile: 'model-a' },
    mode,
    permissionMode: 'auto',
  });
  const role = request.main;
  if (mode === 'mock') {
    role.imageProfile = profile.profileId;
    role.allowedWorkTools.push('generate_image');
  } else {
    role.allowedWorkTools.push('read_document', 'search');
    if (webOnly) {
      role.webSourcesOnly = true;
    }
  }
  const { runId, receipt } = server.coordinator.startRun(request);
  if (!runId) throw new Error(receipt.error?.message);
  await ready.wait();
  const events = () => store.readEvents(runId, 0);
  const grants = () => events().filter((e) => e.type === 'tool.authorized');
  return {
    db,
    host,
    events,
    grants,
    clock,
    cancel: () =>
      server.coordinator.submit({
        schemaVersion: '0.1',
        runId,
        commandId: 'cancel_broker',
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'cancel tool' },
      }),
    failGrant: () =>
      db.exec(
        `CREATE TRIGGER reject_dispatch_grant BEFORE INSERT ON run_events WHEN NEW.type='tool.authorized' BEGIN SELECT RAISE(ABORT,'grant commit failed'); END`,
      ),
  };
}

async function providerUrl(
  response: () => { status: number; body: string } | Promise<{ status: number; body: string }>,
) {
  const http = createServer(async (_req, res) => {
    const result = await response();
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(result.body);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const addr = http.address();
  if (!addr || typeof addr === 'string') throw new Error('missing provider address');
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${addr.port}/v1`;
}

it('records image permission after validating the pinned profile and before the provider receives the request', async () => {
  const atProvider: number[] = [];
  let status = 200;
  const baseUrl = await providerUrl(() => {
    atProvider.push(s.grants().length);
    return {
      status,
      body: JSON.stringify({
        data: [{ b64_json: PNG.sync.write(new PNG({ width: 1, height: 1 })).toString('base64') }],
      }),
    };
  });
  let binding = { profile, baseUrl, apiKey: async (): Promise<string | undefined> => 'fixture' };
  vi.spyOn(ImageProfileStore.prototype, 'resolve').mockImplementation(() => binding);
  const s = await start('mock');
  const image = (prompt: string) =>
    s.host.invokeTool({ name: 'generate_image', args: { profileId: profile.profileId, prompt } });
  const outside = await s.host.invokeTool({
    name: 'generate_image',
    args: {
      profileId: profile.profileId,
      prompt: 'private fixture',
      references: ['artifact_private_ref'],
    },
  });
  expect(outside).toMatchObject({
    ok: false,
    error: { message: 'image reference is outside this execution' },
  });
  expect(
    s
      .events()
      .filter((e) => e.type === 'tool.blocked' && e.payload.toolCallId === outside.toolCallId),
  ).toMatchObject([{ payload: { reason: 'tool_refused', errorCode: 'CAPABILITY_DENIED' } }]);
  const original = binding;
  for (const changed of [
    { ...original, profile: { ...profile, modelId: 'different' } },
    { ...original, baseUrl: 'file:///unsupported' },
    { ...original, apiKey: async () => undefined },
  ]) {
    binding = changed;
    const result = await image('Check ' + binding.profile.modelId + binding.baseUrl);
    expect(result.ok).toBe(false);
    expect(s.grants()).toHaveLength(0);
    expect(atProvider).toEqual([]);
  }
  binding = original;
  expect((await image('Return a pixel')).ok).toBe(true);
  status = 503;
  const failed = await image('Provider unavailable');
  expect(failed).toMatchObject({
    ok: false,
    error: {
      code: 'CAPABILITY_DENIED',
      message: 'image generation outcome unknown; no automatic retry',
    },
  });
  expect(
    s.events().find((e) => e.type === 'tool.finished' && e.payload.toolCallId === failed.toolCallId)
      ?.payload,
  ).toMatchObject({ error: 'tool_failed', errorCode: 'CAPABILITY_DENIED' });
  expect(atProvider).toEqual([1, 2]);
  expect(s.grants().map((e) => e.payload.target.tool)).toEqual([
    'generate_image',
    'generate_image',
  ]);
  s.failGrant();
  expect((await image('Cannot commit').catch(() => null))?.ok).not.toBe(true);
  expect(
    s.db
      .prepare("SELECT count(*) FROM image_generation_operations WHERE state='running'")
      .pluck()
      .get(),
  ).toBe(0);
  expect(atProvider).toEqual([1, 2]);
  expect(s.grants()).toHaveLength(2);
});

function expectInputFailure(
  events: ReturnType<SqliteRunStore['readEvents']>,
  outcome: { ok: boolean; toolCallId: string },
  reason: 'input_refused' | 'input_response_failed' | 'input_cancelled' | 'input_timeout',
  privateValues: string[],
) {
  expect(outcome.ok).toBe(false);
  const errors = events.flatMap((event) =>
    event.type === 'tool.finished' && event.payload.toolCallId === outcome.toolCallId
      ? [event.payload.error]
      : [],
  );
  expect(errors).toEqual([reason]);
  for (const value of privateValues) expect(errors[0]).not.toContain(value);
}

it('web-only roles cannot search stored documents, read an unrelated source or bypass selection', async () => {
  const search = vi.fn(async ({ dispatch }: { dispatch: () => void }) => {
    dispatch();
    return [{ title: 'News', url: 'https://example.org/release' }];
  });
  const network: Network = {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    request: vi.fn(async () => {
      throw Error('unexpected network request');
    }),
  };
  const s = await start(
    'live',
    { network, liveSearch: { enabled: true, search, maxRequests: 5 } },
    true,
  );
  const registry = new InputRegistry(s.db, { network });
  const { sourceId } = await registry.importSource({ url: 'https://unrelated.example/doc' });
  const { documentId } = registry.importDocument({
    title: 'Other',
    text: 'private',
    mimeType: 'text/plain',
  });
  const call = (name: string, args: Record<string, unknown>) => s.host.invokeTool({ name, args });
  expect((await call('search', { query: 'news' })).ok).toBe(false);
  expect((await call('load_tools', { names: ['search', 'read_document'] })).ok).toBe(true);
  expect((await call('search', { query: 'news', provider: 'corpus' })).ok).toBe(false);
  expect(search).not.toHaveBeenCalled();
  expect(await call('search', { query: 'news' })).toMatchObject({
    ok: true,
    result: { provider: 'web' },
  });
  expect((await call('read_document', { documentId })).ok).toBe(false);
  expect((await call('read_document', { sourceId })).ok).toBe(false);
  expect((await call('read_document', { sourceId, offset: 8192 })).ok).toBe(false);
  expect(network.request).not.toHaveBeenCalled();
  expect(search).toHaveBeenCalledOnce();
});

it('keeps the conversation active when a selected web search times out', async () => {
  const started = new Gate();
  const s = await start(
    'live',
    {
      liveSearch: {
        enabled: true,
        async search({ signal, dispatch }) {
          dispatch();
          started.open();
          await new Promise<void>((done) =>
            signal.addEventListener('abort', () => done(), { once: true }),
          );
          signal.throwIfAborted();
        },
      },
    },
    true,
  );
  expect((await s.host.invokeTool({ name: 'load_tools', args: { names: ['search'] } })).ok).toBe(
    true,
  );
  const pending = s.host.invokeTool({ name: 'search', args: { query: 'public release' } });
  await started.wait();
  s.clock.advance(30000);
  const outcome = await pending;
  expectInputFailure(s.events(), outcome, 'input_timeout', ['public release']);
  expect(
    await s.host.invokeTool({ name: 'load_tools', args: { names: ['read_document'] } }),
  ).toMatchObject({ ok: true });
});

it('delivers registered contents and dispatches validated requests only with one durable grant per call', async () => {
  const atHttp: number[] = [];
  let address = '8.8.8.8',
    liveKey: string | undefined,
    status = 200;
  const secretDetail = 'credential reader failed at /fixture/private-key';
  let credentialFailure = false;
  const network: Network = {
    resolve: async () => (address ? [{ address, family: 4 }] : []),
    request: async (url) => {
      atHttp.push(s.grants().length);
      const redirect = url.pathname === '/start';
      return {
        status: redirect ? 302 : status,
        headers: redirect ? { location: '/doc' } : { 'content-type': 'text/plain' },
        body: (async function* () {
          yield Buffer.from('remote text');
        })(),
        close() {},
      };
    },
  };
  const s = await start('live', {
    network,
    liveSearch: {
      enabled: true,
      async search({ dispatch }) {
        if (credentialFailure) throw new Error(secretDetail);
        if (!liveKey) throw new Error('search unavailable');
        dispatch();
        atHttp.push(s.grants().length);
        if (status !== 200) throw new Error('upstream failure');
        return [];
      },
      maxRequests: 2,
    },
  });
  const registry = new InputRegistry(s.db, { network });
  const { documentId } = registry.importDocument({
    title: 'Evidence',
    mimeType: 'text/plain',
    text: 'local text',
  });
  const { sourceId } = await registry.importSource({ url: 'https://docs.example/start' });
  const read = (args: Record<string, unknown>) =>
    s.host.invokeTool({ name: 'read_document', args });
  const search = (query: string, provider: 'corpus' | 'web') =>
    s.host.invokeTool({ name: 'search', args: { provider, query } });
  const missing = 'doc_' + '0'.repeat(64);
  const missingResult = await read({ documentId: missing });
  expectInputFailure(s.events(), missingResult, 'input_refused', [
    missing,
    'input is not registered',
  ]);
  const noCredentials = await search('no credentials', 'web');
  expectInputFailure(s.events(), noCredentials, 'input_refused', [
    'no credentials',
    'search unavailable',
  ]);
  credentialFailure = true;
  const unavailable = await search('private catalog search', 'web');
  expectInputFailure(s.events(), unavailable, 'input_refused', [
    'private catalog search',
    secretDetail,
  ]);
  credentialFailure = false;
  address = '';
  const unresolved = await read({ sourceId });
  expectInputFailure(s.events(), unresolved, 'input_refused', [
    sourceId,
    'https://docs.example/start',
  ]);
  expect(s.grants()).toHaveLength(0);
  expect(atHttp).toEqual([]);
  expect(await read({ documentId })).toMatchObject({ ok: true, result: { text: 'local text' } });
  expect(await search('local', 'corpus')).toMatchObject({
    ok: true,
    result: { results: [{ documentId }] },
  });
  expect(s.grants().map((e) => e.payload.target.tool)).toEqual(['read_document', 'search']);
  address = '8.8.8.8';
  expect(await read({ sourceId })).toMatchObject({ ok: true, result: { text: 'remote text' } });
  liveKey = 'fixture';
  expect((await search('available', 'web')).ok).toBe(true);
  status = 503;
  const failed = await search('service failure', 'web');
  expectInputFailure(s.events(), failed, 'input_response_failed', [
    'service failure',
    'source returned an unsuccessful status',
  ]);
  const exhausted = await search('exhausted', 'web');
  expect(exhausted).toMatchObject({
    ok: false,
    error: {
      code: 'RESOURCE_CAPACITY',
      message: expect.stringMatching(/search limit.*existing sources/i),
    },
  });
  expectInputFailure(s.events(), exhausted, 'input_refused', [
    'exhausted',
    'live search request limit reached',
  ]);
  expect(atHttp).toEqual([3, 3, 4, 5]);
  expect(s.grants()).toHaveLength(5);
  s.failGrant();
  expect((await read({ sourceId }).catch(() => null))?.ok).not.toBe(true);
  expect(atHttp).toEqual([3, 3, 4, 5]);
  expect(s.grants()).toHaveLength(5);
});

it.each([
  ['generate_image', 'cancellation'],
  ['search', 'cancellation'],
  ['generate_image', 'timeout'],
  ['search', 'timeout'],
] as const)('settles %s %s after dispatch and retains its single grant', async (tool, stop) => {
  const started = new Gate(),
    finish = new Gate();
  const atEffect: number[] = [];
  const url = await providerUrl(async () => {
    atEffect.push(s.grants().length);
    started.open();
    await finish.wait();
    return { status: 503, body: '{}' };
  });
  vi.spyOn(ImageProfileStore.prototype, 'resolve').mockImplementation(() => ({
    profile,
    baseUrl: url,
    apiKey: async () => 'fixture',
  }));
  const s = await start(tool === 'generate_image' ? 'mock' : 'live', {
    liveSearch: {
      enabled: true,
      maxRequests: 1,
      async search({ signal, dispatch }) {
        dispatch();
        atEffect.push(s.grants().length);
        started.open();
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new Error('network request aborted');
      },
    },
  });
  try {
    const call = s.host.invokeTool(
      tool === 'generate_image'
        ? { name: tool, args: { profileId: profile.profileId, prompt: 'Pending image' } }
        : { name: tool, args: { query: 'pending search', provider: 'web' } },
    );
    await started.wait();
    if (stop === 'cancellation') expect(s.cancel().status).toBe('accepted');
    else s.clock.advance(tool === 'generate_image' ? profile.timeoutMs : 30000);
    finish.open();
    const outcome = await call;
    if (tool === 'generate_image')
      expect(outcome).toMatchObject({
        ok: false,
        error: {
          code: 'CAPABILITY_DENIED',
          message: expect.stringContaining(stop === 'cancellation' ? 'cancelled' : 'timed out'),
        },
      });
    expect(outcome.ok).toBe(false);
    expect(atEffect).toEqual([1]);
    expect(s.grants()).toHaveLength(1);
    if (tool === 'search') {
      expectInputFailure(
        s.events(),
        outcome,
        stop === 'cancellation' ? 'input_cancelled' : 'input_timeout',
        ['pending search', 'network request aborted'],
      );
    } else {
      const terminal = s
        .events()
        .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === outcome.toolCallId);
      expect(terminal.map((e) => e.payload)).toMatchObject([
        {
          error: stop === 'cancellation' ? 'tool_cancelled' : 'tool_timeout',
          errorCode: 'CAPABILITY_DENIED',
        },
      ]);
    }
  } finally {
    finish.open();
  }
});

it.each(['cancellation', 'timeout'] as const)(
  'records the exact input reason when %s precedes delivery of a completed local search',
  async (stop) => {
    const completed = new Gate(),
      release = new Gate();
    const s = await start('live');
    const execute = InputRegistry.prototype.execute;
    vi.spyOn(InputRegistry.prototype, 'execute').mockImplementation(async function (
      this: InputRegistry,
      ...args
    ) {
      const result = await execute.apply(this, args);
      completed.open();
      await release.wait();
      return result;
    });
    const query = 'private late corpus request';
    try {
      const pending = s.host.invokeTool({ name: 'search', args: { query, provider: 'corpus' } });
      await completed.wait();
      expect(s.grants()).toHaveLength(1);
      if (stop === 'timeout') s.clock.advance(30000);
      else expect(s.cancel().status).toBe('accepted');
      release.open();
      const outcome = await pending;
      expectInputFailure(
        s.events(),
        outcome,
        stop === 'timeout' ? 'input_timeout' : 'input_cancelled',
        [query, 'scope cancelled', 'tool timed out'],
      );
    } finally {
      release.open();
    }
  },
);

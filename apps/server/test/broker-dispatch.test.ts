import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentHost, ImageGenerationProfile } from '@corral/contracts';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate, linearCorral } from '@corral/testkit';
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

async function start(mode: 'mock' | 'live', options?: InputOptions) {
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
  const db = openDatabase(join(root, 'workspace', '.corral', 'corral.db'));
  cleanups.push(async () => {
    done.open();
    await server.close();
    db.close();
  });
  const store = new SqliteRunStore(db);
  const definition = linearCorral(['writer']);
  const role = definition.roles[0]!;
  if (mode === 'mock') {
    role.imageProfile = profile.profileId;
    role.allowedWorkTools.push('generate_image');
  } else {
    role.allowedWorkTools.push('read_document', 'search');
  }
  const { runId, receipt } = server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'broker_request',
    mode,
    definition,
    permissionMode: 'auto',
  });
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
  expect(failed.ok).toBe(false);
  expect(
    s.events().find((e) => e.type === 'tool.finished' && e.payload.toolCallId === failed.toolCallId)
      ?.payload,
  ).toMatchObject({ error: 'image generation outcome unknown' });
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

it('delivers registered contents and dispatches validated HTTPS requests only with one durable grant per call', async () => {
  const atHttp: number[] = [];
  let address = '8.8.8.8',
    liveKey: string | undefined,
    status = 200;
  const network: Network = {
    resolve: async () => (address ? [{ address, family: 4 }] : []),
    request: async (url) => {
      atHttp.push(s.grants().length);
      const search = url.hostname === 'api.search.brave.com';
      const redirect = url.pathname === '/start';
      return {
        status: redirect ? 302 : status,
        headers: redirect
          ? { location: '/doc' }
          : { 'content-type': search ? 'application/json' : 'text/plain' },
        body: (async function* () {
          yield Buffer.from(search ? '{"web":{"results":[]}}' : 'remote text');
        })(),
        close() {},
      };
    },
  };
  const s = await start('live', {
    network,
    liveSearch: { enabled: true, apiKey: () => liveKey, maxRequests: 2 },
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
  const search = (query: string, provider: 'corpus' | 'brave') =>
    s.host.invokeTool({ name: 'search', args: { provider, query } });
  expect((await read({ documentId: 'doc_' + '0'.repeat(64) })).ok).toBe(false);
  expect((await search('no credentials', 'brave')).ok).toBe(false);
  address = '';
  expect((await read({ sourceId })).ok).toBe(false);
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
  expect((await search('available', 'brave')).ok).toBe(true);
  status = 503;
  const failed = await search('service failure', 'brave');
  expect(failed.ok).toBe(false);
  expect(
    s.events().find((e) => e.type === 'tool.finished' && e.payload.toolCallId === failed.toolCallId)
      ?.payload,
  ).toMatchObject({ error: 'input_response_failed' });
  expect((await search('exhausted', 'brave')).ok).toBe(false);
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
    liveSearch: { enabled: true, apiKey: () => 'fixture', maxRequests: 1 },
    network: {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      request: async (_url, _addr, signal) => {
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
        : { name: tool, args: { query: 'pending search', provider: 'brave' } },
    );
    await started.wait();
    if (stop === 'cancellation') expect(s.cancel().status).toBe('accepted');
    else s.clock.advance(tool === 'generate_image' ? profile.timeoutMs : 30000);
    finish.open();
    const outcome = await call;
    expect(outcome.ok).toBe(false);
    expect(atEffect).toEqual([1]);
    expect(s.grants()).toHaveLength(1);
    const terminal = s
      .events()
      .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === outcome.toolCallId);
    expect(terminal.map((e) => e.payload)).toMatchObject([
      {
        error: expect.stringMatching(
          stop === 'cancellation' ? /cancelled/ : /timed out|input_timeout/,
        ),
      },
    ]);
  } finally {
    finish.open();
  }
});

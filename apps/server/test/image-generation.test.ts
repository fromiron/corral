import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type {
  AgentHost,
  AgentStartInput,
  ImageGenerationOwner,
  ImageGenerationProfile,
} from '@corral/contracts';
import {
  Coordinator,
  emptyProjection,
  exportRunArchive,
  openRunArchive,
  usageTotals,
} from '@corral/core';
import {
  openDatabase,
  SqliteCorralRepository,
  SqliteModelAttemptStore,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import {
  agentConfig,
  FakeClock,
  Gate,
  runRequest,
  runSnapshot,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';
import { GeneratedMediaStore } from '../src/images-generation/artifact-store.ts';
import { ImageGenerationService } from '../src/images-generation/service.ts';

const profile: ImageGenerationProfile = {
  profileId: 'images',
  modelProfileId: 'image_credentials',
  modelId: 'configured-image-model',
  api: 'openai-images',
  timeoutMs: 1000,
};
const owner: ImageGenerationOwner = {
  runId: 'run_one',
  executionId: 'exec_one',
  attemptNo: 1,
  effectId: 'effect_one',
  artifactVersionId: 'artifact_one',
};
const args = { profileId: 'images', prompt: 'A small red square', size: '1024x1024' as const };
const now = () => '2026-10-20T10:00:00.000Z';
const idle = { aborted: false, onCancel: () => () => {} };
const png = () => PNG.sync.write(new PNG({ width: 3, height: 2 }));
function database() {
  const db = openDatabase(':memory:');
  new SqliteRunStore(db).insertRun({
    runId: 'run_one',
    projection: emptyProjection('run_one'),
    snapshot: runSnapshot({
      requestId: 'request_fixture',
      criteriaVersionId: 'criteria_one',
      startedAt: now(),
    }),
  });
  return db;
}
async function endpoint(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
) {
  const server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing HTTP address');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe('configured image generation and immutable bytes', () => {
  it.each(['started', 'completed'] as const)(
    'a ledger failure at %s cannot leave a confirmed generation or leak cleanup',
    async (stage) => {
      const db = database(),
        attempts = new SqliteModelAttemptStore(db);
      let active = 0;
      const original = attempts.put.bind(attempts);
      vi.spyOn(attempts, 'put').mockImplementation((value) => {
        if (value.status === stage) throw new Error('storage unavailable');
        original(value);
      });
      const fetcher = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [{ b64_json: png().toString('base64') }],
              usage: { input_tokens: 1, output_tokens: 2 },
            }),
          ),
      );
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: 'http://127.0.0.1/v1', apiKey: async () => 'fixture' }),
        now,
        fetcher,
        attempts,
      );
      try {
        await expect(
          service.generate(owner, args, {
            aborted: false,
            onCancel: () => {
              active++;
              return () => {
                active--;
              };
            },
          }),
        ).rejects.toMatchObject({ outcome: stage === 'started' ? 'not_started' : 'unknown' });
        expect(active).toBe(0);
        expect(fetcher).toHaveBeenCalledTimes(stage === 'started' ? 0 : 1);
        const operation = db
          .prepare('SELECT state FROM image_generation_operations WHERE run_id=? AND effect_id=?')
          .get(owner.runId, owner.effectId);
        expect(operation).toEqual(stage === 'started' ? undefined : { state: 'unknown' });
      } finally {
        db.close();
      }
    },
  );
  it('draws a picture outside a run, stores nothing but the usage record, and keeps a failure as unknown', async () => {
    const db = database(),
      attempts = new SqliteModelAttemptStore(db);
    let status = 200;
    const received: string[] = [];
    const http = await endpoint(async (request, response) => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      received.push(`${request.url} ${Buffer.concat(parts).toString('latin1')}`);
      response.statusCode = status;
      response.end(JSON.stringify({ data: [{ b64_json: png().toString('base64') }] }));
    });
    try {
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: http.baseUrl, apiKey: async () => 'fixture' }),
        now,
        fetch,
        attempts,
      );
      const reference = { name: 'reference-1.png', mime: 'image/png', bytes: Buffer.from('canon') };
      const { signal } = new AbortController();
      expect(await service.draw('pet_one', args, [reference], signal)).toEqual(png());
      expect(received[0]).toMatch(/^\/v1\/images\/edits/);
      expect(received[0]).toContain('canon');
      status = 500;
      await expect(service.draw('pet_two', args, [], signal)).rejects.toMatchObject({
        outcome: 'unknown',
      });
      expect(received).toHaveLength(2);
      expect(
        attempts
          .list()
          .map(({ status: state }) => state)
          .sort(),
      ).toEqual(['completed', 'unknown']);
      expect(db.prepare('SELECT count(*) AS n FROM generated_media').get()).toEqual({ n: 0 });
    } finally {
      await http.close();
      db.close();
    }
  });
  it('cancels a drawing waiting for credentials without recording a provider attempt', async () => {
    const db = database(),
      attempts = new SqliteModelAttemptStore(db);
    const entered = new Gate();
    const ready = new Gate();
    const left = new AbortController();
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
    const service = new ImageGenerationService(
      db,
      async () => ({
        profile,
        baseUrl: 'http://127.0.0.1/v1',
        apiKey: async () => {
          entered.open();
          await ready.wait();
          return 'fixture';
        },
      }),
      now,
      fetcher,
      attempts,
    );
    try {
      const drawing = service.draw('pet_cancel', args, [], left.signal);
      await entered.wait();
      left.abort();
      ready.open();
      await expect(drawing).rejects.toMatchObject({ outcome: 'not_started' });
      expect(attempts.list()).toEqual([]);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('received image usage survives cancellation before artifact adoption', async () => {
    const db = database(),
      attempts = new SqliteModelAttemptStore(db);
    let received = false;
    try {
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: 'http://127.0.0.1/v1', apiKey: async () => 'fixture' }),
        now,
        async () => {
          received = true;
          return new Response(
            JSON.stringify({
              data: [{ b64_json: png().toString('base64') }],
              usage: { input_tokens: 12, output_tokens: 34 },
            }),
          );
        },
        attempts,
      );
      await expect(
        service.generate(owner, args, {
          get aborted() {
            return received;
          },
          onCancel: () => () => {},
        }),
      ).rejects.toMatchObject({ outcome: 'unknown' });
      expect(service.read(owner.runId, owner.artifactVersionId)).toBeNull();
      expect(attempts.list()[0]).toMatchObject({
        status: 'unknown',
        usage: { source: 'reported', inputTokens: 12, outputTokens: 34 },
      });
    } finally {
      db.close();
    }
  });
  it.each(['request', 'builtin'] as const)('audits %s image grants', async (source) => {
    const db = database(),
      bytes = png(),
      started = new Gate(),
      done = new Gate();
    let host!: AgentHost;
    let discarded: string | undefined;
    const inputs: AgentStartInput[] = [];
    const http = await endpoint((_request, response) => {
      response.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }));
    });
    try {
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: http.baseUrl, apiKey: async () => 'fixture' }),
        now,
      );
      const store = new SqliteRunStore(db),
        clock = new FakeClock();
      const created = await new SqliteCorralRepository(db, { clock }).createSession({
        projectId: 'default',
        title: 'Images',
      });
      if (!created.ok) throw new Error(created.message);
      const coordinator = new Coordinator({
        permissionDefaults: () => ({}),
        clock,
        timers: clock,
        store,
        ids: new SequentialIdFactory(),
        models: {
          resolve: (profile) => ({
            ok: true,
            snapshot: {
              profile,
              provider: null,
              modelId: null,
              auth: 'mock',
              imageInput: true,
            },
          }),
        },
        imageGeneration: {
          read: (runId, versionId) => {
            const stored = service.read(runId, versionId);
            return stored
              ? {
                  kind: 'image_attachment',
                  imageId: versionId,
                  name: 'generated.png',
                  mime: 'image/png',
                  bytes: stored.media.bytes,
                  width: stored.media.width,
                  height: stored.media.height,
                  sha256: stored.media.sha256,
                  data: stored.bytes.toString('base64'),
                }
              : null;
          },
          resolve: () => profile,
          generate: (owner, args, pinned, cancellation, references, authorize) =>
            service.generate(owner, args, cancellation, pinned, references, authorize),
        },
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async (input, agentHost) => {
            inputs.push(input);
            if (inputs.length > 1) {
              const intermediate = await agentHost.invokeTool({ name: 'generate_image', args });
              if (intermediate.ok) discarded = String(intermediate.result.artifactVersionId);
              return {
                outcome: 'failed',
                automaticRetry: false,
                error: 'Interrupted before final reply',
              };
            }
            host = agentHost;
            started.open();
            await done.wait();
            return null;
          },
        }),
      });
      const main = agentConfig({
        allowedWorkTools: ['generate_image'],
        imageProfile: profile.profileId,
      });
      const startedRun = coordinator.startRun(
        runRequest({
          main,
          commandId: 'start_image',
          sessionId: created.session.sessionId,
          ...(source === 'request' ? { permissionMode: 'auto' as const } : {}),
        }),
      );
      if (!startedRun.runId) throw new Error(startedRun.receipt.error?.message);
      await started.wait();
      const result = await host.invokeTool({ name: 'generate_image', args });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      expect(
        store
          .readEvents(startedRun.runId, 0)
          .filter((e) => e.type === 'tool.authorized' && e.payload.toolCallId === result.toolCallId)
          .map((e) => e.payload),
      ).toMatchObject([
        {
          attemptNo: 1,
          basis: { kind: 'mode', mode: 'auto', source },
          target: { kind: 'image_profile', id: profile.profileId },
        },
      ]);
      const versionId = String(result.result.artifactVersionId);
      expect(
        coordinator.getSnapshot(startedRun.runId).projection.artifacts[versionId]?.media,
      ).toMatchObject({ width: 3, height: 2 });
      expect(service.read(startedRun.runId, versionId)?.bytes).toEqual(bytes);
      const read = await host.invokeTool({
        name: 'read_artifact',
        args: { artifactVersionId: versionId },
      });
      expect(read.ok).toBe(true);
      if (read.ok)
        expect(read.result.images).toMatchObject([
          { data: bytes.toString('base64'), imageId: versionId },
        ]);
      // The fixture reports no price: the call is recorded with an unknown cost, never zero.
      expect(usageTotals(coordinator.getSnapshot(startedRun.runId).projection)).toMatchObject({
        imageCalls: 1,
        imageCostMicros: 0,
        imageCostUnknown: 1,
      });
      const record = store
        .readEvents(startedRun.runId, 0)
        .find((event) => event.type === 'usage.recorded' && event.payload.kind === 'image');
      expect(record?.type === 'usage.recorded' && record.payload.costMicros).toBeNull();
      const activeArchive = exportRunArchive(store, startedRun.runId, {
        privateTranscript: true,
      });
      if (activeArchive.visibility !== 'private') throw new Error('private archive missing');
      expect(activeArchive.media?.[versionId]).toBeUndefined();
      expect(activeArchive.unavailableBodyRefs).toContain(versionId);
      // No call or price cap: a third image in the same run is generated too.
      const images = [versionId];
      for (let i = 0; i < 2; i++) {
        const generated = await host.invokeTool({ name: 'generate_image', args });
        if (!generated.ok) throw new Error(generated.error.message);
        images.push(String(generated.result.artifactVersionId));
      }
      expect(usageTotals(coordinator.getSnapshot(startedRun.runId).projection).imageCalls).toBe(3);
      done.open();
      const sourceRunId = startedRun.runId;
      await vi.waitFor(() =>
        expect(coordinator.getSnapshot(sourceRunId).projection.status).toBe('succeeded'),
      );
      const submitted = coordinator.getSnapshot(sourceRunId).projection.output?.artifactVersionIds;
      expect(submitted).toEqual([expect.any(String), ...images]);
      if (!submitted?.[0]) throw new Error('Missing primary text result');
      expect(store.getArtifactText(sourceRunId, submitted[0])).toBeTruthy();
      const archive = exportRunArchive(store, sourceRunId, { privateTranscript: true });
      const opened = openRunArchive(archive);
      if (opened.visibility !== 'private') throw new Error('private archive missing');
      expect(opened.media?.[versionId]?.dataHex).toBe(bytes.toString('hex'));
      const corrupt = structuredClone(archive);
      if (corrupt.visibility === 'private' && corrupt.media?.[versionId])
        corrupt.media[versionId].dataHex = '00';
      expect(() => openRunArchive(corrupt)).toThrow('generated image');
      for (const id of images) expect(service.read(sourceRunId, id)?.bytes).toEqual(bytes);
      const next = coordinator.startRun(
        runRequest({
          main,
          commandId: 'reuse_image',
          permissionMode: 'auto',
          startFrom: { runId: sourceRunId, artifactVersionId: versionId },
        }),
      );
      if (!next.runId) throw new Error(next.receipt.error?.message);
      const nextRunId = next.runId;
      await vi.waitFor(() =>
        expect(coordinator.getSnapshot(nextRunId).projection.status).toBe('failed'),
      );
      expect(inputs[1]?.images).toMatchObject([
        { imageId: versionId, data: bytes.toString('base64') },
      ]);
      if (!discarded) throw new Error('Missing generated intermediate');
      expect(service.read(nextRunId, discarded)).toBeNull();
      expect(
        coordinator.getSnapshot(nextRunId).projection.artifacts[discarded]?.bodyAvailable,
      ).toBe(false);
    } finally {
      await http.close();
      db.close();
    }
  });
  it('sends the configured public API operation and preserves original bytes across duplicate/readback', async () => {
    const db = database(),
      bytes = png();
    let calls = 0,
      received: unknown;
    const http = await endpoint(async (request, response) => {
      calls++;
      expect(request.url).toBe('/v1/images/generations');
      expect(request.headers.authorization).toBe('Bearer fixture-image-key');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      received = JSON.parse(Buffer.concat(chunks).toString());
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          data: [{ b64_json: bytes.toString('base64') }],
          usage: { input_tokens: 12, output_tokens: 34 },
        }),
      );
    });
    try {
      const attempts = new SqliteModelAttemptStore(db);
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: http.baseUrl, apiKey: async () => 'fixture-image-key' }),
        now,
        fetch,
        attempts,
      );
      const generated = await service.generate(owner, args, idle);
      expect(received).toEqual({
        model: profile.modelId,
        prompt: args.prompt,
        n: 1,
        output_format: 'png',
        size: '1024x1024',
      });
      expect(generated).toMatchObject({
        media: { bytes: bytes.length, width: 3, height: 2 },
        usage: { inputTokens: 12, outputTokens: 34 },
        costUsd: null,
      });
      expect(service.read(owner.runId, owner.artifactVersionId)?.bytes).toEqual(bytes);
      expect(await service.generate(owner, args, idle)).toEqual(generated);
      expect(calls).toBe(1);
      expect(attempts.list()).toHaveLength(1);
      expect(attempts.list()[0]).toMatchObject({
        status: 'completed',
        usage: { inputTokens: 12, outputTokens: 34, source: 'reported', costUsd: null },
      });
      await expect(service.generate(owner, { ...args, prompt: 'changed' }, idle)).rejects.toThrow(
        'identity changed',
      );
      expect(service.read('other_run', owner.artifactVersionId)).toBeNull();
    } finally {
      await http.close();
      db.close();
    }
  });
  it('edits send only Coordinator-provided original references to the supported multipart API', async () => {
    const db = database(),
      bytes = png();
    let submitted = '';
    const http = await endpoint(async (request, response) => {
      expect(request.url).toBe('/v1/images/edits');
      expect(request.headers['content-type']).toContain('multipart/form-data; boundary=');
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      submitted = body.toString('latin1');
      expect(body.includes(bytes)).toBe(true);
      response.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }));
    });
    try {
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: http.baseUrl, apiKey: async () => 'fixture' }),
        now,
      );
      const reference = {
        kind: 'image_attachment' as const,
        imageId: 'image_ref',
        name: 'reference.png',
        mime: 'image/png' as const,
        bytes: bytes.length,
        width: 3,
        height: 2,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        data: bytes.toString('base64'),
      };
      const authorize = vi.fn();
      const edit = { ...args, references: [reference.imageId] };
      await expect(
        service.generate(
          owner,
          edit,
          idle,
          profile,
          [{ ...reference, sha256: '0'.repeat(64) }],
          authorize,
        ),
      ).rejects.toMatchObject({ outcome: 'not_started' });
      expect(authorize).not.toHaveBeenCalled();
      await expect(
        service.generate(
          owner,
          { ...args, references: ['outside'] },
          idle,
          profile,
          [reference],
          authorize,
        ),
      ).rejects.toMatchObject({ outcome: 'not_started' });
      const result = await service.generate(
        owner,
        { ...args, references: [reference.imageId] },
        idle,
        profile,
        [reference],
        authorize,
      );
      expect(authorize).toHaveBeenCalledOnce();
      expect(await service.generate(owner, edit, idle, profile, [reference], authorize)).toEqual(
        result,
      );
      expect(authorize).toHaveBeenCalledOnce();
      expect(result.media.bytes).toBe(bytes.length);
      expect(submitted).toContain('name="image[]"');
      expect(submitted).toContain('filename="reference.png"');
    } finally {
      await http.close();
      db.close();
    }
  });
  it('a missing or changed profile never calls the provider', async () => {
    const db = database();
    try {
      const service = new ImageGenerationService(db, async () => null, now);
      await expect(service.generate(owner, args, idle)).rejects.toThrow('configure');
      const configured = new ImageGenerationService(
        db,
        async () => ({
          profile,
          baseUrl: 'https://example.invalid/v1',
          apiKey: async () => 'fixture',
        }),
        now,
      );
      await expect(
        configured.generate(owner, args, idle, { ...profile, timeoutMs: 2000 }),
      ).rejects.toThrow('profile changed after Run start');
      expect(db.prepare('SELECT count(*) AS count FROM image_generation_operations').get()).toEqual(
        { count: 0 },
      );
    } finally {
      db.close();
    }
  });
  it('unsupported output is not published and never silently retried after restart', async () => {
    const db = database();
    let calls = 0;
    const http = await endpoint((_request, response) => {
      calls++;
      response.end(JSON.stringify({ data: [{ url: 'https://example.invalid/picture.png' }] }));
    });
    try {
      const resolve = async () => ({
        profile,
        baseUrl: http.baseUrl,
        apiKey: async () => 'fixture',
      });
      const service = new ImageGenerationService(db, resolve, now);
      await expect(service.generate(owner, args, idle)).rejects.toMatchObject({
        outcome: 'unknown',
      });
      expect(service.read(owner.runId, owner.artifactVersionId)).toBeNull();
      const restarted = new ImageGenerationService(db, resolve, now);
      await expect(restarted.generate(owner, args, idle)).rejects.toThrow('reconciliation');
      expect(calls).toBe(1);
    } finally {
      await http.close();
      db.close();
    }
  });
  it('cancellation after dispatch keeps an unknown billed outcome without publishing or retrying', async () => {
    const db = database(),
      dispatched = new Gate();
    let calls = 0,
      aborted = false,
      cancel: (() => void) | undefined;
    const http = await endpoint(() => {
      calls++;
      dispatched.open();
    });
    try {
      const service = new ImageGenerationService(
        db,
        async () => ({ profile, baseUrl: http.baseUrl, apiKey: async () => 'fixture' }),
        now,
      );
      const pending = service.generate(owner, args, {
        get aborted() {
          return aborted;
        },
        onCancel(fn) {
          cancel = fn;
          return () => {
            cancel = undefined;
          };
        },
      });
      await dispatched.wait();
      aborted = true;
      cancel?.();
      await expect(pending).rejects.toMatchObject({ outcome: 'unknown' });
      expect(service.read(owner.runId, owner.artifactVersionId)).toBeNull();
      await expect(service.generate(owner, args, idle)).rejects.toMatchObject({
        outcome: 'unknown',
      });
      expect(calls).toBe(1);
    } finally {
      await http.close();
      db.close();
    }
  });
  it('only original valid immutable PNG bytes can be stored', () => {
    const db = database();
    try {
      const store = new GeneratedMediaStore(db, now),
        bytes = png();
      const metadata = store.put(owner, bytes);
      expect(store.put(owner, bytes)).toEqual(metadata);
      expect(() => store.put(owner, Buffer.from('not an image'))).toThrow();
      const changed = PNG.sync.write(new PNG({ width: 4, height: 2 }));
      expect(() => store.put(owner, changed)).toThrow('immutable');
      expect(store.discardUnpublished(owner.runId, new Set([owner.artifactVersionId]))).toBe(0);
      expect(store.discardUnpublished(owner.runId, new Set())).toBe(1);
    } finally {
      db.close();
    }
  });
});

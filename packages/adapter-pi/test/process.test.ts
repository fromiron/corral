import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, type RunEvent } from '@corral/contracts';
import {
  Coordinator,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import { agentConfig, FakeClock, runRequest, SequentialIdFactory } from '@corral/testkit';
import { startCompatibleEndpoint } from '@corral/testkit/endpoint';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { afterEach, describe, expect, it } from 'vitest';
import { PiAgentAdapter } from '../src/adapter.ts';
import { processChannel } from '../src/channel.ts';
import { endpointProvider } from '../src/endpoint.ts';
import { SDK_WORKER_ENTRY, sdkProcessChannel, WORKER_ENTRY } from '../src/index.ts';
import { modelBridgeChannel } from '../src/model-bridge.ts';
import { CORE_PROTOCOL_VERSION } from '../src/protocol.ts';
import { requestCredentials } from '../src/request-credentials.ts';
import { sandboxChannel } from '../src/sandbox-channel.ts';
import { liveModels } from './harness.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'faux-worker.ts');
const image = {
  kind: 'image_attachment' as const,
  imageId: 'image_pixel',
  name: 'pixel.png',
  mime: 'image/png' as const,
  bytes: 70,
  sha256: '7d91c846b70d9450a30d1ea73dc15d2e7888dfa3b2a84b297bb5272ae23daf39',
  width: 1,
  height: 1,
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
};
const settled = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

afterEach(() => {
  delete process.env.OPENAI_API_KEY;
});

function runtime(fixture: 'complete' | 'crash') {
  const adapter = new PiAgentAdapter({
    spawn: () => processChannel(FIXTURE, { env: { CORRAL_FIXTURE: fixture } }),
    credentials: async () => 'per-request-token',
  });
  return new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: adapter,
      models: liveModels,
    }),
  );
}

async function run(transport: InProcessTransport) {
  const { runId } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_process',
    choice: { modelProfile: 'model-a' },
    brief: 'Write a memo.',
    mode: 'live',
  });
  return { runId: runId ?? '', final: await waitForProjection(transport, runId ?? '', settled) };
}

describe('worker in a child process', () => {
  it.skipIf(process.platform === 'win32').each(['kill', 'exit'])(
    'worker %s also ends its ordinary child processes',
    async (mode) => {
      const channel = processChannel(join(import.meta.dirname, 'fixtures', 'process-group.ts'));
      const ready = new Promise<{ port: number; pid: number }>((resolve) =>
        channel.onFrame((frame) => resolve(frame as { port: number; pid: number })),
      );
      const exited = new Promise<void>((resolve) => channel.onExit(() => resolve()));
      const child = await ready;
      const listening = () =>
        new Promise<boolean>((resolve) => {
          const socket = createConnection({ host: '127.0.0.1', port: child.port });
          socket.once('connect', () => {
            socket.destroy();
            resolve(true);
          });
          socket.once('error', () => {
            socket.destroy();
            resolve(false);
          });
        });
      try {
        expect(await listening()).toBe(true);
        if (mode === 'kill') channel.kill();
        else channel.send({ type: 'exit' });
        await exited;
        await expect.poll(listening).toBe(false);
      } finally {
        channel.kill();
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch {
          /* Already stopped as expected. */
        }
      }
    },
  );
  it('exits when the owning coordinator process disconnects', async () => {
    const child = fork(join(import.meta.dirname, 'fixtures', 'orphan-worker.ts'), [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    try {
      await new Promise<void>((resolve) => child.once('message', () => resolve()));
      child.disconnect();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        exited,
        new Promise<string>((resolve) => {
          timeout = setTimeout(() => resolve('still alive'), 500);
        }),
      ]);
      clearTimeout(timeout);
      expect(result).toBe(1);
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
  });

  it('completes a live step over IPC, and the worker gets no secret from the environment', async () => {
    process.env.OPENAI_API_KEY = 'sk-must-not-reach-the-worker';
    const transport = runtime('complete');
    const { runId, final } = await run(transport);
    expect(final.status).toBe('succeeded');
    const output = final.output?.artifactVersionIds[0] ?? '';
    expect(await transport.getArtifactText(runId, output)).toBe('env-has-key=false');
  }, 30_000);

  it('a worker that dies mid-request fails its execution and is not retried', async () => {
    const { final } = await run(runtime('crash'));
    expect(final.status).toBe('failed');
    const execution = Object.values(final.executions)[0];
    expect(execution?.status).toBe('failed');
    expect(execution?.error).toBe('the model worker stopped unexpectedly (exit 3)');
    expect(Object.keys(final.executions)).toHaveLength(1);
    const request = Object.values(final.effects).find((e) => e.kind === 'model_request');
    expect(request?.outcome).toBe('unknown');
  }, 30_000);

  it.each([
    [500, 1],
    [503, 3],
  ])(
    'keeps HTTP %i private and limits a real worker to %i request(s)',
    async (status, attempts) => {
      let requests = 0;
      const endpoint = createServer((request, response) => {
        request.resume();
        request.on('end', () => {
          requests += 1;
          response.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
          response.end(
            JSON.stringify({
              error: {
                message:
                  'credential=opaque-provider-secret body=private-user-text /home/private/input.md',
              },
            }),
          );
        });
      });
      await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
      const address = endpoint.address();
      if (!address || typeof address === 'string') throw new Error('Missing local endpoint port');
      const spec = {
        name: 'Local failure',
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        keyless: true,
        models: [{ id: 'fixture', contextWindow: 8000, maxOutput: 512, reasoning: false }],
      };
      const models = builtinModels();
      models.setProvider(endpointProvider('local', spec));
      const model = models.getModel('local', 'fixture');
      if (!model) throw new Error('Missing fixture model');
      try {
        const transport = new InProcessTransport(
          new Coordinator({
            clock: new FakeClock(),
            ids: new SequentialIdFactory(),
            agents: new PiAgentAdapter({
              spawn: () =>
                modelBridgeChannel(
                  processChannel(WORKER_ENTRY, { env: { CORRAL_MODEL_BRIDGE: '1' } }),
                  { model, streamFn: (...args) => models.streamSimple(...args) },
                ),
              credentials: async () => null,
              endpoint: () => spec,
            }),
            models: {
              resolve: (profile) => ({
                ok: true,
                snapshot: { profile, provider: 'local', modelId: 'fixture', auth: 'api_key' },
              }),
            },
          }),
        );
        const { final } = await run(transport);
        expect(final.status).toBe('failed');
        expect(Object.values(final.executions)[0]?.error).toBe(
          `the model request failed: HTTP ${status} (SERVER)`,
        );
        expect(JSON.stringify(final)).not.toMatch(
          /opaque-provider-secret|private-user-text|\/home\//,
        );
        expect(requests).toBe(attempts);
      } finally {
        await new Promise<void>((resolve, reject) =>
          endpoint.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
    30_000,
  );

  it('the production worker entry loads pi-ai, says ready, and refuses an unknown model', async () => {
    const channel = processChannel(WORKER_ENTRY);
    const frames: { type: string; outcome?: string; error?: string }[] = [];
    const exited = new Promise<number | null>((resolve) => channel.onExit(resolve));
    channel.onFrame((frame) => {
      frames.push(frame as { type: string });
      if ((frame as { type: string }).type === 'ready') {
        channel.send({
          type: 'start',
          protocolVersion: CORE_PROTOCOL_VERSION,
          executionId: 'exec_1',
          model: { provider: 'openai', modelId: 'no-such-model' },
          agent: { name: 'Writer', prompt: 'Write.', outputContract: 'text' },
          purpose: 'main',
          inputs: [{ name: 'brief', artifactVersionId: null, text: 'Brief.' }],
          criteriaVersionId: 'crit_0001',
          round: 1,
          tools: ['report_claims'],
          assignment: { kind: 'main' },
        });
      }
    });
    expect(await exited).toBe(0);
    expect(frames.map((f) => f.type)).toEqual(['ready', 'settled']);
    expect(frames[1]).toMatchObject({
      outcome: 'failed',
      error: 'model openai/no-such-model is not available',
    });
  }, 30_000);

  it.each([
    ['keyless core', true, 'Bearer no-key', false, false] as const,
    ['keyed core', false, 'Bearer per-request-key', false, false] as const,
    ['keyless SDK', true, 'Bearer no-key', true, false] as const,
    ['keyed SDK', false, 'Bearer per-request-key', true, false] as const,
    ['text-only core', true, 'Bearer no-key', false, false, false] as const,
    ['text-only SDK', true, 'Bearer no-key', true, false, false] as const,
    ...(process.env.CORRAL_SANDBOX_PROBE === '1'
      ? [
          ['sandbox core', false, 'Bearer per-request-key', false, true] as const,
          ['sandbox SDK', false, 'Bearer per-request-key', true, true] as const,
        ]
      : []),
  ])(
    'runs a live step on a %s OpenAI-compatible endpoint, with only the right key',
    async (_name, keyless, authorization, sdk, sandbox, withImage: boolean = true) => {
      const endpoint = await startCompatibleEndpoint();
      const resourceRoot = mkdtempSync(join(tmpdir(), 'corral-skill-wire-'));
      const credentials = requestCredentials();
      const hostModels = builtinModels({ credentials: credentials.store });
      hostModels.setProvider(
        endpointProvider('local', {
          name: 'Local',
          baseUrl: endpoint.baseUrl,
          keyless,
          models: [
            {
              id: 'llama3.2',
              contextWindow: 8000,
              maxOutput: 512,
              reasoning: false,
              imageInput: true,
            },
          ],
        }),
      );
      const isolated = (entry: string) =>
        modelBridgeChannel(sandboxChannel(entry, { contentRoots: sdk ? [resourceRoot] : [] }), {
          model: hostModels.getModel('local', 'llama3.2')!,
          streamFn: (model, context, options) => {
            if (options?.apiKey) credentials.use(model.provider, options.apiKey);
            return hostModels.streamSimple(model, context, options);
          },
        });
      const skillText = 'Always cite sources.';
      writeFileSync(join(resourceRoot, 'SKILL.md'), skillText);
      const files = [
        {
          path: 'SKILL.md',
          hash: createHash('sha256').update(skillText).digest('hex'),
          bytes: Buffer.byteLength(skillText),
        },
      ];
      const resourceHash = createHash('sha256').update(canonicalJson(files)).digest('hex');
      try {
        const main = agentConfig({ allowedCollaborationTools: [] });
        const instructions =
          'Summarize only the sources selected for this request. Distinguish reported sales from forecasts and explain the limits of the evidence for each time period.';
        const deliveries: { agent: number; brief: number }[] = [];
        let calls = 0;
        const claimDeclarations: boolean[] = [];
        const payloadHashes: string[] = [];
        const replayBoundaries: {
          compaction: boolean;
          historicalResult: boolean;
          historicalOnly: boolean;
        }[] = [];
        endpoint.setReply((body) => {
          payloadHashes.push(createHash('sha256').update(canonicalJson(body)).digest('hex'));
          const payload = JSON.stringify(body);
          const boundary = {
            compaction: payload.includes('internal context-compaction, not an execution turn'),
            historicalResult: payload.includes('Historical result before interruption.'),
            historicalOnly: payload.includes('Earlier messages are historical context only'),
          };
          replayBoundaries.push(boundary);
          if (boundary.compaction) return 'Short checkpoint of historical material.';
          deliveries.push({
            agent: payload.split(main.prompt).length - 1,
            brief: payload.split(instructions).length - 1,
          });
          calls += 1;
          claimDeclarations.push(
            JSON.stringify((body as { tools?: unknown[] }).tools ?? []).includes(
              '"name":"report_claims"',
            ),
          );
          if (sdk) expect(payload).toContain(skillText);
          if (withImage) expect(payload).toContain(`data:image/png;base64,${image.data}`);
          if (calls === 1)
            return {
              toolCall: {
                name: 'report_claims',
                args: {
                  claims:
                    !sdk && withImage
                      ? Array.from({ length: 4 }, (_, index) => ({
                          kind: 'other',
                          text: `Section ${index + 1} of the selected source contains the figures for this period. Earlier periods require another source.`,
                          cites: [],
                        }))
                      : [],
                },
              },
            };
          return 'Hi from the endpoint';
        });
        const harness = {
          binding: { profileId: 'empty', revision: 1 },
          snapshotHash: 'a'.repeat(64),
          piVersion: '1.3.0' as const,
          policyRevision: 1,
          policy: 'strict' as const,
          resources: sdk
            ? [
                {
                  hash: resourceHash,
                  name: 'fixture',
                  version: '1',
                  kind: 'skill' as const,
                  entry: 'SKILL.md',
                  required: true,
                  skillName: 'writing',
                  skillMode: 'mandatory' as const,
                },
              ]
            : [],
          allowedTools: ['report_claims'],
          tools: [],
          diagnostics: [],
        };
        const transport = new InProcessTransport(
          new Coordinator({
            clock: new FakeClock(),
            ids: new SequentialIdFactory(),
            ...(sdk ? { harnesses: { resolve: () => harness } } : {}),
            images: { read: () => image },
            runtimeRecovery: { confirm: async () => {} },
            agents: {
              start: (input, host) =>
                new PiAgentAdapter({
                  spawn: () => (sandbox ? isolated(WORKER_ENTRY) : processChannel(WORKER_ENTRY)),
                  spawnSdk: () =>
                    sandbox ? isolated(SDK_WORKER_ENTRY) : sdkProcessChannel(SDK_WORKER_ENTRY),
                  harness: async () => ({
                    extensions: [],
                    skills: sdk
                      ? [
                          {
                            name: 'writing',
                            description: 'Fixture',
                            hash: resourceHash,
                            entry: 'SKILL.md',
                            mode: 'mandatory' as const,
                            content: skillText,
                          },
                        ]
                      : [],
                    startupCommands: [],
                    bundles: sdk ? [{ root: resourceRoot, hash: resourceHash, files }] : [],
                  }),
                  // The host never hands a key for a keyless endpoint; the worker drops one anyway.
                  credentials: async () => 'per-request-key',
                  endpoint: (model) =>
                    model.provider === 'local'
                      ? {
                          name: 'Local',
                          baseUrl: endpoint.baseUrl,
                          keyless,
                          models: [
                            {
                              id: 'llama3.2',
                              contextWindow: 8000,
                              maxOutput: 512,
                              reasoning: false,
                              imageInput: true,
                            },
                          ],
                        }
                      : null,
                }).start(
                  {
                    ...input,
                    resumeContext: {
                      version: 1,
                      agent: input.agent,
                      criteria: 'Cite sources.',
                      protectedContext: {
                        version: 1,
                        text: 'Historical criteria.',
                        hash: createHash('sha256')
                          .update(canonicalJson('Historical criteria.'))
                          .digest('hex'),
                      },
                      context: {
                        version: 1,
                        piVersion: '1.3.0',
                        runtime: sdk ? 'pi-sdk' : 'pi-core',
                        contextHash: 'a'.repeat(64),
                        context: {
                          messages: [
                            // Historical system sections are rebuilt, not replayed on top of the new ones.
                            {
                              role: 'system',
                              content: `${main.prompt}\n${instructions}`,
                              timestamp: 0,
                            },
                            { role: 'user', content: 'Historical request.', timestamp: 1 },
                            fauxAssistantMessage(
                              [
                                fauxToolCall(
                                  'report_claims',
                                  {
                                    claims: [
                                      {
                                        kind: 'other',
                                        text: 'Historical result before interruption.',
                                        cites: [],
                                      },
                                    ],
                                  },
                                  { id: 'old_claim' },
                                ),
                              ],
                              { stopReason: 'toolUse' },
                            ) as unknown as Record<string, unknown>,
                            {
                              role: 'toolResult',
                              toolCallId: 'old_claim',
                              toolName: 'report_claims',
                              content: [{ type: 'text', text: 'Recorded.' }],
                              isError: false,
                              timestamp: 2,
                            },
                          ],
                        },
                      },
                    },
                  },
                  host,
                ),
            },
            models: {
              resolve: (profile, mode) =>
                mode === 'live'
                  ? {
                      ok: true,
                      snapshot: {
                        profile,
                        provider: 'local',
                        modelId: 'llama3.2',
                        imageInput: true,
                        auth: 'api_key',
                      },
                    }
                  : {
                      ok: true,
                      snapshot: { profile, provider: null, modelId: null, auth: 'mock' },
                    },
            },
          }),
        );
        if (sdk) main.harness = harness.binding;
        const { data: _data, ...reference } = image;
        const request = runRequest({
          main,
          input: { brief: instructions, criteria: ['Cite sources.'] },
          commandId: 'cmd_process',
          sessionId: 'session_images',
          mode: 'live',
        });
        if (withImage) request.input.images = [reference];
        const result = await transport.startRun(request);
        if (!result.runId) throw new Error(JSON.stringify(result.receipt.error));
        const runId = result.runId;
        const final = await waitForProjection(transport, runId, settled);
        expect(replayBoundaries.length).toBeGreaterThan(0);
        for (const boundary of replayBoundaries)
          expect(boundary).toEqual({
            compaction: false,
            historicalResult: true,
            historicalOnly: true,
          });
        expect(final.status).toBe('succeeded');
        expect(
          Object.values(final.toolCalls).filter((tool) => tool.name === 'write_artifact'),
        ).toHaveLength(1);
        expect(Object.values(final.runtimeCheckpoints ?? {})).not.toHaveLength(0);
        const output = final.output?.artifactVersionIds[0] ?? '';
        expect(await transport.getArtifactText(runId, output)).toBe('Hi from the endpoint');
        expect(endpoint.models.every((m) => m === 'llama3.2')).toBe(true);
        expect(endpoint.authorizations.length).toBeGreaterThan(1);
        expect(deliveries).toEqual(payloadHashes.map(() => ({ agent: 1, brief: 1 })));
        expect(endpoint.authorizations.every((a) => a === authorization)).toBe(true);
        {
          const events: RunEvent[] = [];
          const stop = transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) });
          await Promise.resolve();
          stop();
          expect(JSON.stringify(events)).not.toContain(instructions);
          if (!sdk && withImage) {
            const declarationEvidence = events
              .filter((event) => event.type === 'model.request_prepared')
              .map((event) => event.payload.claimReportOffered ?? false);
            expect(claimDeclarations.slice(0, 2)).toEqual([true, false]);
            expect(declarationEvidence).toEqual(claimDeclarations);
            expect(events.some((event) => event.type === 'context.compaction_changed')).toBe(false);
          }
          const records = events.filter((event) => event.type === 'model.request_recorded');
          expect(records.length).toBeGreaterThan(0);
          expect(
            records.every((event) =>
              ['dsh-density-v2', 'usage-anchor-v2'].includes(
                event.payload.contextEstimate?.method ?? '',
              ),
            ),
          ).toBe(true);
          expect(
            events
              .filter((e) => e.type === 'model.payload_recorded')
              .map((e) => e.payload.payloadHash),
          ).toEqual(payloadHashes);
          for (const [index, event] of events
            .filter((event) => event.type === 'model.payload_recorded')
            .entries()) {
            const usage = event.payload.contextUsage;
            expect(usage).toMatchObject({
              coverage: 'request',
              completeness: withImage ? 'partial' : 'complete',
            });
            expect(usage?.usedTokens).toBe(
              usage?.parts.reduce((sum, part) => sum + part.tokens, 0),
            );
            const tools = usage?.parts.find((part) => part.category === 'system_tools');
            if (claimDeclarations[index]) expect(tools?.tokens).toBeGreaterThan(0);
            else expect(tools).toBeUndefined();
            expect(usage?.parts.find((part) => part.category === 'messages')?.omission).toBe(
              withImage ? 'unmeasured_image' : undefined,
            );
            if (sdk)
              expect(
                usage?.parts.find((part) => part.category === 'skills')?.tokens,
              ).toBeGreaterThan(0);
            expect(JSON.stringify(usage)).not.toContain(skillText);
            expect(JSON.stringify(usage)).not.toContain(resourceRoot);
          }
          expect(
            events
              .filter((event) => event.type === 'model.payload_recorded')
              .map((event) => event.payload.skills),
          ).toEqual(
            payloadHashes.map(() =>
              sdk ? [expect.objectContaining({ name: 'writing', resourceHash })] : [],
            ),
          );
        }
      } finally {
        await endpoint.close();
        rmSync(resourceRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

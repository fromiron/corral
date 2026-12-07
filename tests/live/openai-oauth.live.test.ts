import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiAgentAdapter, processChannel, WORKER_ENTRY } from '@corral/adapter-pi';
import { type AgentAdapter, type RunEvent, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { Coordinator, InProcessTransport, usageTotals, waitForProjection } from '@corral/core';
import {
  DEFAULT_PROFILES,
  FileCredentialStore,
  installationId,
  ModelRegistry,
  RandomIdFactory,
  systemClock,
  userConfigDir,
} from '@corral/server';
import { linearCorral } from '@corral/testkit';
import { builtinModels, getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { candidateHash } from '../../tools/release/candidate.ts';

// live smoke (manual opt-in, never in CI): real OpenAI requests with the sign-in stored
// by Studio (Settings → Models). Run with:
//   CORRAL_LIVE=1 pnpm test:live
// Each profile makes one short run (at most 3 requests, 256 output tokens each), plus one
// aborted request. Results are recorded by hand in the P3 evidence; no output is asserted for
// quality, only for runtime behaviour.

const enabled = process.env.CORRAL_LIVE === '1';
const profileRequestLimit = 3;
const outputTokenLimit = 256;
const callsCap = DEFAULT_PROFILES.length * profileRequestLimit + 1;
const candidate = enabled ? candidateHash() : '';
let passedProfiles = 0;
let passedAbort = false;
const configDir = userConfigDir();
const credentials = new FileCredentialStore(configDir);
const models = builtinModels({ credentials });
const registry = new ModelRegistry(models, DEFAULT_PROFILES, {
  credentials,
  getDeviceId: () => installationId(configDir),
  subscriptionModels: (providerId) =>
    providerId === 'openai' ? new Set(getBuiltinModels('openai-codex').map((m) => m.id)) : null,
});
const workspaceDirs: string[] = [];
afterAll(() => {
  for (const dir of workspaceDirs) rmSync(dir, { recursive: true, force: true });
  // Separate live proof for this exact source candidate; ignored by git.
  if (enabled) {
    writeFileSync(
      join(import.meta.dirname, '.last-run.json'),
      `${JSON.stringify({ ranAt: new Date().toISOString(), results, releaseProof: { candidate, passed: passedProfiles === DEFAULT_PROFILES.length && passedAbort && candidate === candidateHash(), completedAt: new Date().toISOString(), callsCap, outputTokensPerCall: outputTokenLimit } }, null, 2)}\n`,
    );
  }
});

const results: Record<string, unknown> = {};

function report(label: string, value: unknown) {
  // Counts and ids only: never request text, tokens or headers.
  results[label] = value;
  console.log(`[live] ${label}: ${JSON.stringify(value)}`);
}

function smokeAgent(requestLimit: number, onText?: (runId: string) => void) {
  const pi = new PiAgentAdapter({
    spawn: () => processChannel(WORKER_ENTRY),
    credentials: (model) => registry.credentials(model),
  });
  let requests = 0;
  const agents: AgentAdapter = {
    start: (input, host) =>
      pi.start(input, {
        ...host,
        async prepareModelRequest(...args) {
          if (++requests > requestLimit) throw new Error('OpenAI smoke request limit reached');
          const permit = await host.prepareModelRequest(...args);
          return { ...permit, maxOutputTokens: Math.min(permit.maxOutputTokens, outputTokenLimit) };
        },
        streamText(chunk) {
          host.streamText(chunk);
          onText?.(input.runId);
        },
      }),
  };
  return { agents, requestCount: () => requests };
}

describe.skipIf(!enabled)('OpenAI sign-in live smoke', () => {
  beforeAll(async () => {
    if (callsCap > 10) throw new Error('Live smoke exceeds its 10 model-call cap');
    await registry.refreshStatus();
    const [openai] = registry.authView();
    if (!openai?.signedIn) {
      throw new Error(
        [
          'No OpenAI sign-in is saved in the server credential store.',
          'Run `pnpm serve`, open the printed link, sign in under Models, stop the server,',
          'then run `CORRAL_LIVE=1 pnpm test:live` again.',
        ].join(' '),
      );
    }
    report('sign-in', { method: openai.method, expiresAt: openai.expiresAt });
  });

  it.each(DEFAULT_PROFILES.map((p) => p.id))(
    'profile %s: one short run with reported usage',
    async (profile) => {
      await registry.refreshStatus();
      const resolution = registry.resolve(profile, 'live');
      if (!resolution.ok) throw new Error(`${profile}: ${resolution.reason}`);
      workspaceDirs.push(mkdtempSync(join(tmpdir(), 'corral-live-')));
      const smoke = smokeAgent(profileRequestLimit);
      const transport = new InProcessTransport(
        new Coordinator({
          clock: systemClock,
          ids: new RandomIdFactory(),
          models: registry,
          agents: smoke.agents,
        }),
      );
      const definition = linearCorral(['writer'], 'live-smoke');
      definition.input.brief = 'Reply with one short sentence naming a primary colour.';
      const writer = definition.roles[0]!;
      writer.modelProfile = profile;
      writer.answer = 'final_reply';
      const { runId, receipt } = await transport.startRun({
        schemaVersion: '0.1',
        commandId: `cmd_live_${profile}`,
        definition,
        mode: 'live',
      });
      if (!runId) throw new Error(JSON.stringify(receipt.error));
      const events: RunEvent[] = [];
      transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
      const final = await waitForProjection(transport, runId, (p) => p.status !== 'running');
      const started = events.find((e) => e.type === 'run.started');
      const usage = events.flatMap((e) => (e.type === 'model.finished' ? [e.payload] : []));
      const payloads = events.filter((e) => e.type === 'model.payload_recorded');
      const versions = final.output?.artifactVersionIds ?? [];
      report(`${profile} status`, {
        status: final.status,
        reason: final.statusReason,
        failedExecutions: Object.values(final.executions).filter((e) => e.error !== null).length,
        modelRequests: smoke.requestCount(),
        submittedVersions: versions.length,
        reasoningWire: payloads.map((e) => e.payload.reasoning),
      });
      report(
        `${profile} model`,
        started?.type === 'run.started' ? started.payload.modelProfiles : null,
      );
      report(
        `${profile} usage`,
        usage.map((u) => ({ ...u.normalizedUsage, certainty: u.certainty })),
      );
      expect(final.status).toBe('succeeded');
      expect(versions).toHaveLength(1);
      expect((await transport.getArtifactText(runId, versions[0]!))?.trim()).toBeTruthy();
      expect(smoke.requestCount()).toBeLessThanOrEqual(profileRequestLimit);
      expect(usage.length).toBeGreaterThan(0);
      expect(usage.length).toBeLessThanOrEqual(profileRequestLimit);
      expect(usage.every((u) => u.certainty === 'reported')).toBe(true);
      for (const u of usage)
        expect(u.normalizedUsage.outputTokens).toBeLessThanOrEqual(outputTokenLimit);
      expect(payloads.length).toBeGreaterThan(0);
      for (const event of payloads) expect(event.payload.reasoning?.kind).toBe('omitted');
      expect(JSON.stringify(events)).not.toMatch(/eyJ|Bearer/);
      passedProfiles += 1;
    },
    120_000,
  );

  it('an aborted request settles as cancelled; its usage is recorded as the provider left it', async () => {
    await registry.refreshStatus();
    let streamed = 0;
    const events: RunEvent[] = [];
    const smoke = smokeAgent(1, (runId) => {
      if (++streamed === 3)
        coordinator.submit({
          schemaVersion: '0.1',
          commandId: 'live_abort_on_stream',
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'live stream cancellation fixture' },
        });
    });
    const coordinator = new Coordinator({
      clock: systemClock,
      ids: new RandomIdFactory(),
      models: registry,
      agents: smoke.agents,
    });
    const transport = new InProcessTransport(coordinator);
    const definition = linearCorral(['writer'], 'live-abort');
    definition.input.brief =
      'Count slowly from one to two hundred, one number per line. Respond as plain text.';
    definition.roles[0]!.modelProfile = 'model-a';
    definition.roles[0]!.answer = 'final_reply';
    definition.roles[0]!.allowedWorkTools = [];
    definition.roles[0]!.allowedCollaborationTools = [];
    const started = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'live_abort_start',
      definition,
      mode: 'live',
    });
    if (!started.runId) throw new Error('Abort fixture could not start');
    const runId = started.runId;
    const off = transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) });
    const deadline = setTimeout(
      () =>
        coordinator.submit({
          schemaVersion: '0.1',
          commandId: 'live_abort_deadline',
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'live abort fixture deadline' },
        }),
      65000,
    );
    try {
      const final = await waitForProjection(transport, runId, (projection) =>
        TERMINAL_RUN_STATUSES.has(projection.status),
      );
      report('abort', {
        status: final.status,
        modelRequests: smoke.requestCount(),
        textChunks: streamed,
        payloads: events.filter((event) => event.type === 'model.payload_recorded').length,
        unknown: usageTotals(final).unknown,
      });
      expect(smoke.requestCount()).toBe(1);
      for (const call of Object.values(final.modelCalls)) {
        if (call.usage?.outputTokens != null)
          expect(call.usage.outputTokens).toBeLessThanOrEqual(outputTokenLimit);
      }
      expect(streamed).toBeGreaterThanOrEqual(3);
      expect(events.some((event) => event.type === 'model.payload_recorded')).toBe(true);
      expect(final.status).toBe('cancelled');
      passedAbort = true;
    } finally {
      clearTimeout(deadline);
      off();
    }
  }, 90000);
});

describe.runIf(!enabled)('live smoke', () => {
  it('is skipped unless CORRAL_LIVE=1 (it calls OpenAI with your sign-in)', () => {
    expect(enabled).toBe(false);
  });
});

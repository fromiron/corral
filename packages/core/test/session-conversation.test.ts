import { type AgentStartInput, isWorkAgent, type ModelProfileSnapshot } from '@corral/contracts';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/canonical-json.ts';
import {
  asideDefinition,
  Coordinator,
  createTextAttachment,
  exportRunArchive,
  type FileTools,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';
import { buildProviderHandoff, continuationTarget } from '../src/provider-handoff.ts';
import { redactPortableText } from '../src/redact.ts';

// a session follow-up carries the session's earlier requests and answers as turns the
// Coordinator copies from its own records, instead of "Start from this earlier version".

const SESSION = 'session_chat';
const ended = (status: string) => ['succeeded', 'failed', 'cancelled'].includes(status);

function setup(
  options: {
    maxArtifactBytes?: number;
    gate?: Gate;
    files?: FileTools;
    namespace?: string;
    providers?: true;
    resolveModel?: (profile: string) => ModelProfileSnapshot;
    checkpoint?: boolean;
    answer?: string;
  } = {},
  store = new InMemoryRunStore(),
) {
  const starts: AgentStartInput[] = [];
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    // A second Coordinator on the same store needs its own IDs.
    ids: new SequentialIdFactory(options.namespace),
    ...(options.files ? { files: options.files } : {}),
    ...(options.checkpoint ? { runtimeRecovery: { confirm: async () => {} } } : {}),
    ...(options.providers || options.resolveModel
      ? {
          models: {
            resolve: (profile: string) => ({
              ok: true as const,
              snapshot: options.resolveModel?.(profile) ?? {
                profile,
                provider: profile,
                modelId: `${profile}-model`,
                auth: 'api_key' as const,
              },
            }),
          },
          admitExternalRoles: () => ({ writer: false }),
        }
      : {}),
    policy: {
      ...SPEC_HARD_CAPS,
      maxArtifactBytes: options.maxArtifactBytes ?? SPEC_HARD_CAPS.maxArtifactBytes,
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      reply: (_turn, input) =>
        options.answer ?? `Answer to: ${input.inputs.find((i) => i.name === 'brief')?.text}`,
      beforeReply: async (turn, input) => {
        if (turn === 1) starts.push(JSON.parse(JSON.stringify(input)) as AgentStartInput);
        if (input.inputs.some((i) => i.text === 'HOLD')) await options.gate?.wait();
      },
      script: async (input, host) => {
        if (options.checkpoint && host.checkpointContext) {
          const context = {
            messages: [{ role: 'user', content: input.runId, timestamp: 1 }],
          };
          await host.checkpointContext({
            version: 1,
            runtime: 'pi-core',
            piVersion: '1.3.0',
            context,
            contextHash: bytesToHex(sha256(utf8ToBytes(canonicalJson(context)))),
          });
        }
        return input.inputs.some((i) => i.text === 'FAIL')
          ? { outcome: 'failed', error: 'scripted' }
          : null;
      },
    }),
  });
  return { coordinator, transport: new InProcessTransport(coordinator), starts, store };
}

type Setup = ReturnType<typeof setup>;

function begin(
  s: Setup,
  commandId: string,
  brief: string,
  extra: Record<string, unknown> = {},
  agents = ['writer'],
) {
  const definition = linearCorral(agents);
  if (optionsForProviders(extra)) {
    const { profile, externalAgentId, ...rest } = extra;
    for (const role of definition.roles) {
      role.modelProfile = profile;
      if (typeof externalAgentId === 'string') role.externalAgentId = externalAgentId;
    }
    extra = rest;
  }
  definition.input = { ...definition.input, brief };
  return s.coordinator.startRun({
    schemaVersion: '0.1',
    commandId,
    definition,
    mode: 'mock',
    sessionId: SESSION,
    ...extra,
  } as Parameters<Coordinator['startRun']>[0]);
}

function optionsForProviders(
  extra: Record<string, unknown>,
): extra is { profile: string } & Record<string, unknown> {
  return typeof extra.profile === 'string';
}

async function turn(
  s: Setup,
  commandId: string,
  brief: string,
  extra: Record<string, unknown> = {},
  agents?: string[],
) {
  const result = begin(s, commandId, brief, extra, agents);
  if (!result.runId) return { result, projection: null, runId: '' };
  const projection = await waitForProjection(s.transport, result.runId, (p) => ended(p.status));
  return { result, projection, runId: result.runId };
}

const startOf = (s: Setup, runId: string) => s.starts.filter((input) => input.runId === runId);
const briefOf = (input: AgentStartInput | undefined) =>
  input?.inputs.find((i) => i.name === 'brief')?.text;
const handoffOf = (input: AgentStartInput | undefined) =>
  input?.inputs.find((i) => i.name === 'Provider handoff')?.text;
const started = (s: Setup, runId: string) =>
  s.store.readEvents(runId, 0)[0]?.payload as Record<string, unknown>;

describe('session conversation continuity', () => {
  it('hands off the authored request without a short attachment or referenced result body', async () => {
    const s = setup({ providers: true, answer: 'Recorded reply' });
    const old = await turn(s, 'reference_source', 'Produce a reference', { profile: 'first' });
    const artifactVersionId = old.projection?.output?.artifactVersionIds[0];
    if (!artifactVersionId) throw new Error('Reference result is missing');
    const first = await turn(s, 'attached', 'Authored question', {
      profile: 'first',
      references: [
        createTextAttachment('private.txt', 'text/plain', 'ATTACHMENT_ONLY'),
        { kind: 'result', runId: old.runId, artifactVersionId },
      ],
    });
    expect(briefOf(startOf(s, first.runId)[0])).toContain('ATTACHMENT_ONLY');
    const next = await turn(s, 'attached_switch', 'Continue', {
      profile: 'second',
      conversation: { throughRunId: first.runId },
    });
    const text = handoffOf(startOf(s, next.runId)[0]);
    expect(text).toContain('Authored question');
    expect(text).not.toMatch(/ATTACHMENT_ONLY|--- .* from run/);
  });

  it('keeps the handoff boundary in A → B → B and pins the same prefix for a rerun', async () => {
    const s = setup({ providers: true, answer: 'Observed reply' });
    const old = await turn(s, 'omitted_a', 'OMITTED_A'.repeat(1500), { profile: 'first' });
    const source = await turn(s, 'recent_a', 'Keep this. Use /home/private/account.', {
      profile: 'first',
      conversation: { throughRunId: old.runId },
    });
    const crossed = await turn(s, 'crossed_b', 'B first request', {
      profile: 'second',
      conversation: { throughRunId: source.runId },
    });
    const next = await turn(s, 'continued_b', 'B next request', {
      profile: 'second',
      conversation: { throughRunId: crossed.runId },
    });
    const [input] = startOf(s, next.runId);
    expect(input?.conversation?.turns.map(({ runId }) => runId)).toEqual([crossed.runId]);
    expect(handoffOf(input)).toBe(handoffOf(startOf(s, crossed.runId)[0]));
    expect(handoffOf(input)).toContain('Keep this. Use [path]');
    expect(JSON.stringify(input)).not.toMatch(/OMITTED_A|\/home\/private\/account/);
    expect(started(s, next.runId).providerHandoff).toBeUndefined();
    const point = { sourceRunId: next.runId, requestStart: true as const };
    const preview = s.coordinator.branchPreview(point);
    const rerun = await s.coordinator.branchRun(
      { ...point, commandId: 'rerun_b', expectedHash: preview.hash },
      async () => ({ sessionId: 'session_b_rerun' }),
    );
    if (!rerun.runId) throw new Error(rerun.receipt.error?.message ?? 'The replay failed');
    await waitForProjection(s.transport, rerun.runId, (p) => ended(p.status));
    expect(handoffOf(startOf(s, rerun.runId)[0])).toBe(handoffOf(input));
  });

  it('creates checkpoints on the second ordinary turn after a provider handoff across restart', async () => {
    const store = new InMemoryRunStore();
    const firstBoot = setup({ providers: true, checkpoint: true, answer: 'Observed reply' }, store);
    const a = await turn(firstBoot, 'cp_a', 'Start on A', { profile: 'first', mode: 'live' });
    const b1 = await turn(firstBoot, 'cp_b1', 'Switch to B', {
      profile: 'second',
      mode: 'live',
      conversation: { throughRunId: a.runId },
    });
    expect(b1.projection?.status).toBe('succeeded');
    expect(Object.keys(b1.projection?.runtimeCheckpoints ?? {}).length).toBeGreaterThan(0);
    const restarted = setup(
      { providers: true, checkpoint: true, namespace: 'reopened', answer: 'Observed reply' },
      store,
    );
    const b2 = await turn(restarted, 'cp_b2', 'Continue on B', {
      profile: 'second',
      mode: 'live',
      conversation: { throughRunId: b1.runId },
    });
    expect(b2.projection?.status).toBe('succeeded');
    expect(Object.keys(b2.projection?.runtimeCheckpoints ?? {}).length).toBeGreaterThan(0);
    expect(handoffOf(startOf(restarted, b2.runId)[0])).toBe(
      handoffOf(startOf(firstBoot, b1.runId)[0]),
    );
  });

  it('keeps the provider boundary across an intervening run without a brief binding', async () => {
    for (const interveningProfile of ['first', 'second'] as const) {
      const s = setup({
        providers: true,
        namespace: `criteria_${interveningProfile}`,
        answer: 'Observed /home/private/answer',
      });
      const first = await turn(s, 'brief_a', 'Authored on A', {
        profile: 'first',
        references: [createTextAttachment('secret.txt', 'text/plain', 'ATTACHMENT_SECRET')],
      });
      const criteriaOnly = linearCorral(['writer']);
      for (const role of criteriaOnly.roles) role.modelProfile = interveningProfile;
      for (const node of criteriaOnly.nodes)
        if (isWorkAgent(node)) node.inputBindings = [{ kind: 'run_input', name: 'criteria' }];
      criteriaOnly.input = { ...criteriaOnly.input, brief: 'Criteria only step' };
      const middle = s.coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'criteria_mid',
        definition: criteriaOnly,
        mode: 'mock',
        sessionId: SESSION,
        conversation: { throughRunId: first.runId },
      });
      if (!middle.runId) throw new Error(middle.receipt.error?.message ?? 'middle failed');
      await waitForProjection(s.transport, middle.runId, (p) => ended(p.status));
      const next = await turn(s, 'brief_b', 'Now on B', {
        profile: 'second',
        conversation: { throughRunId: middle.runId },
      });
      expect(started(s, next.runId).providerHandoff).toMatchObject({
        sourceProviderId: 'first',
        sourceRunId: interveningProfile === 'first' ? middle.runId : first.runId,
      });
      const [input] = startOf(s, next.runId);
      expect(input?.conversation).toBeUndefined();
      expect(handoffOf(input)).toContain('Authored on A');
      expect(JSON.stringify(input)).not.toMatch(/ATTACHMENT_SECRET|\/home\/private\/answer/);
    }
  });

  it('creates a handoff when legacy built-in history crosses transports across an intervening run', async () => {
    const v1Identity = '3'.repeat(64);
    let upgraded = false;
    const s = setup({
      namespace: 'legacy_openrouter_transport',
      answer: 'Recorded reply',
      resolveModel: (profile) =>
        profile === 'openrouter-api'
          ? {
              profile,
              provider: 'openrouter',
              modelId: '~anthropic/claude-fable-latest',
              auth: 'api_key',
            }
          : {
              profile,
              provider: 'openrouter',
              modelId: '~deepseek/deepseek-flash-latest',
              auth: 'api_key',
              ...(upgraded ? { endpointIdentity: v1Identity } : {}),
            },
    });
    const first = await turn(s, 'legacy_or_1', 'Question on anthropic route', {
      profile: 'openrouter-api',
      references: [createTextAttachment('note.txt', 'text/plain', 'ATTACHMENT_OPENROUTER_API')],
    });
    const criteriaOnly = linearCorral(['writer']);
    for (const role of criteriaOnly.roles) role.modelProfile = 'openrouter-v1';
    for (const node of criteriaOnly.nodes)
      if (isWorkAgent(node)) node.inputBindings = [{ kind: 'run_input', name: 'criteria' }];
    criteriaOnly.input = { ...criteriaOnly.input, brief: 'Criteria only on openai route' };
    const middle = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'legacy_or_2',
      definition: criteriaOnly,
      mode: 'mock',
      sessionId: SESSION,
      conversation: { throughRunId: first.runId },
    });
    if (!middle.runId) throw new Error(middle.receipt.error?.message ?? 'middle failed');
    await waitForProjection(s.transport, middle.runId, (p) => ended(p.status));
    upgraded = true;
    const next = await turn(s, 'legacy_or_3', 'Upgraded on openai route', {
      profile: 'openrouter-v1',
      conversation: { throughRunId: middle.runId },
    });
    expect(started(s, next.runId).providerHandoff).toMatchObject({
      sourceProviderId: 'openrouter',
      sourceRunId: first.runId,
    });
    const [input] = startOf(s, next.runId);
    expect(input?.conversation).toBeUndefined();
    expect(handoffOf(input)).toContain('Question on anthropic route');
    expect(JSON.stringify(input)).not.toContain('ATTACHMENT_OPENROUTER_API');
  });

  it('redacts quoted and unquoted UNC paths containing spaces without leaving trailing segments visible', async () => {
    const quotedDouble = String.raw`"\\fixture-host\share\Quarterly Reports\team plan.txt"`;
    const quotedSingle = String.raw`'\\fixture-host\share\Quarterly Reports\team plan.txt'`;
    const quotedTick = '`\\\\fixture-host\\share\\Quarterly Reports\\team plan.txt`';
    const unquoted = String.raw`See \\fixture-host\share\Quarterly Reports\team plan.txt please`;
    const versioned = String.raw`See \\fixture-host\share\dir\release 2.1 notes.txt, \\fixture-host\share\dir\release-2.1 notes.txt and \\fixture-host\share\dir\backup.20261207T103000Z notes.txt please`;
    const manySpaces = String.raw`See \\fixture-host\share\dir\quality plan for the next quarter.txt please`;
    const numericExt = String.raw`See \\fixture-host\share\dir\quarterly archive.7z and \\fixture-host\share\dir\disk image.001`;
    const sentenceEnd = String.raw`Compare \\host-a\share\one.txt. Then see index.ts`;
    const pair = String.raw`Compare \\host-a\share\one.txt and \\host-b\share\two.txt`;
    const prose = String.raw`Review \\fixture-host\share\notes today`;
    const proseFile = String.raw`Compare \\host-a\share\one.txt and see index.ts`;
    expect(redactPortableText(quotedDouble)).toBe('"[path]"');
    expect(redactPortableText(quotedSingle)).toBe("'[path]'");
    expect(redactPortableText(quotedTick)).toBe('`[path]`');
    expect(redactPortableText(unquoted)).toBe('See [path] please');
    expect(redactPortableText(versioned)).toBe('See [path], [path] and [path] please');
    expect(redactPortableText(manySpaces)).toBe('See [path] please');
    expect(redactPortableText(numericExt)).toBe('See [path] and [path]');
    expect(redactPortableText(sentenceEnd)).toBe('Compare [path]. Then see index.ts');
    expect(redactPortableText(pair)).toBe('Compare [path] and [path]');
    expect(redactPortableText(prose)).toBe('Review [path] today');
    expect(redactPortableText(proseFile)).toBe('Compare [path] and see index.ts');
    const s = setup({ providers: true, answer: 'Observed reply' });
    const first = await turn(s, 'unc_a', `Inspect ${quotedDouble}`, { profile: 'first' });
    const next = await turn(s, 'unc_b', 'Continue', {
      profile: 'second',
      conversation: { throughRunId: first.runId },
    });
    const text = handoffOf(startOf(s, next.runId)[0]);
    expect(text).toContain('Inspect "[path]"');
    expect(text).not.toMatch(/Quarterly|Reports|team plan|fixture-host/);
  });

  it('continues unchanged compatible endpoints and built-in models across upgrade without a spurious handoff', async () => {
    const legacyHash = 'a'.repeat(64);
    const changedHash = 'b'.repeat(64);
    const identityA = '1'.repeat(64);
    const identityB = '2'.repeat(64);
    let upgraded = false;
    let urlChanged = false;
    const store = new InMemoryRunStore();
    const s = setup(
      {
        resolveModel: (profile) =>
          profile === 'router-alpha'
            ? {
                profile,
                provider: 'router',
                modelId: 'alpha',
                auth: 'api_key',
                endpointHash: urlChanged ? changedHash : legacyHash,
                ...(upgraded ? { endpointIdentity: urlChanged ? identityB : identityA } : {}),
              }
            : {
                profile,
                provider: 'openai',
                modelId: 'gpt-4o',
                auth: 'api_key',
                ...(upgraded ? { endpointIdentity: identityA } : {}),
              },
      },
      store,
    );
    const firstEndpoint = await turn(s, 'upgrade_ep_1', 'Legacy endpoint turn', {
      profile: 'router-alpha',
    });
    expect(s.store.getRun(firstEndpoint.runId)?.snapshot.continuationTarget?.key).toBe(
      `router:${legacyHash}`,
    );
    upgraded = true;
    const secondEndpoint = await turn(s, 'upgrade_ep_2', 'Upgraded endpoint turn', {
      profile: 'router-alpha',
      conversation: { throughRunId: firstEndpoint.runId },
    });
    expect(started(s, secondEndpoint.runId).providerHandoff).toBeUndefined();
    expect(startOf(s, secondEndpoint.runId)[0]?.conversation?.turns.map((t) => t.runId)).toEqual([
      firstEndpoint.runId,
    ]);
    urlChanged = true;
    const thirdEndpoint = await turn(s, 'upgrade_ep_3', 'Reconfigured URL turn', {
      profile: 'router-alpha',
      conversation: { throughRunId: secondEndpoint.runId },
    });
    expect(started(s, thirdEndpoint.runId).providerHandoff).toBeDefined();

    upgraded = false;
    const builtinStore = new InMemoryRunStore();
    const b = setup(
      {
        namespace: 'builtin_upgrade',
        resolveModel: (profile) => ({
          profile,
          provider: 'openai',
          modelId: 'gpt-4o',
          auth: 'api_key',
          ...(upgraded ? { endpointIdentity: identityA } : {}),
        }),
      },
      builtinStore,
    );
    const firstBuiltin = await turn(b, 'upgrade_bi_1', 'Legacy builtin turn', {
      profile: 'openai-gpt',
    });
    upgraded = true;
    const secondBuiltin = await turn(b, 'upgrade_bi_2', 'Upgraded builtin turn', {
      profile: 'openai-gpt',
      conversation: { throughRunId: firstBuiltin.runId },
    });
    expect(started(b, secondBuiltin.runId).providerHandoff).toBeUndefined();
    expect(startOf(b, secondBuiltin.runId)[0]?.conversation?.turns.map((t) => t.runId)).toEqual([
      firstBuiltin.runId,
    ]);

    const urlOnlyIdentity = '9'.repeat(64);
    let urlIdentityPhase: 'url_only' | 'transport' = 'url_only';
    const u = setup({
      namespace: 'url_identity_upgrade',
      resolveModel: (profile) => ({
        profile,
        provider: 'router',
        modelId: 'alpha',
        auth: 'api_key',
        endpointHash: legacyHash,
        endpointIdentity: urlIdentityPhase === 'url_only' ? urlOnlyIdentity : identityA,
      }),
    });
    const firstUrlOnly = await turn(u, 'upgrade_url_1', 'URL-only identity turn', {
      profile: 'router-alpha',
    });
    urlIdentityPhase = 'transport';
    const secondUrlOnly = await turn(u, 'upgrade_url_2', 'Transport identity turn', {
      profile: 'router-alpha',
      conversation: { throughRunId: firstUrlOnly.runId },
    });
    expect(started(u, secondUrlOnly.runId).providerHandoff).toBeUndefined();
    expect(startOf(u, secondUrlOnly.runId)[0]?.conversation?.turns.map((t) => t.runId)).toEqual([
      firstUrlOnly.runId,
    ]);
  });

  it('redacts standalone PATs and UNC paths in a sent handoff', async () => {
    const s = setup({ providers: true, answer: 'Observed reply' });
    const fakePat = `ghp_${'w'.repeat(32)}`;
    const fineGrained = `github_pat_${'q'.repeat(32)}`;
    const unc = String.raw`\\fixture-host\private-share\notes`;
    const first = await turn(s, 'sensitive_a', `Review ${fakePat} ${fineGrained} ${unc}`, {
      profile: 'first',
    });
    const next = await turn(s, 'sensitive_b', 'Continue', {
      profile: 'second',
      conversation: { throughRunId: first.runId },
    });
    const text = handoffOf(startOf(s, next.runId)[0]);
    expect(text).toContain('Review');
    expect(text).not.toMatch(/ghp_|github_pat_|fixture-host|private-share/);
  });

  it('identifies a compatible endpoint independently of its selected model', () => {
    const definition = linearCorral(['writer']);
    const profile = definition.roles[0]?.modelProfile ?? 'model-a';
    const endpoint = (id: string, identity: string) =>
      continuationTarget(
        definition,
        {
          [profile]: {
            profile,
            provider: 'local',
            auth: 'api_key',
            modelId: id,
            endpointHash: (id === 'alpha' ? 'a' : 'b').repeat(64),
            endpointIdentity: identity,
          },
        },
        'live',
      );
    expect(endpoint('alpha', '1'.repeat(64))?.key).toBe(endpoint('beta', '1'.repeat(64))?.key);
    expect(endpoint('alpha', '1'.repeat(64))?.key).not.toBe(endpoint('alpha', '2'.repeat(64))?.key);
  });

  it('indexes handoff omissions over retained import messages', () => {
    const messages = [1, ...Array.from({ length: 199 }, (_, i) => i + 4)].map((index, ordinal) => ({
      index,
      role: 'user' as const,
      text: ordinal < 2 ? 'x'.repeat(12_000) : `message ${index}`,
      at: new Date(0).toISOString(),
    }));
    const { metadata } = buildProviderHandoff(
      {
        kind: 'imported',
        sessionId: SESSION,
        history: {
          origin: {
            source: 'codex',
            observedAt: new Date(0).toISOString(),
            importedAt: new Date(0).toISOString(),
            messageCount: 200,
            omittedMessageCount: 2,
          },
          messages,
        },
      },
      { kind: 'pi', key: 'test', label: 'Test', nodeId: 'writer' },
      new Date(0).toISOString(),
      16_384,
    );
    expect(metadata.includedCount).toBe(198);
    expect(metadata.omittedRange).toEqual({ omittedCount: 2, firstIndex: 1, lastIndex: 2 });
  });

  it('rejects conflicting handoff provenance in a private archive', async () => {
    const s = setup({ providers: true });
    const first = await turn(s, 'archive_a', 'First', { profile: 'first' });
    const next = await turn(s, 'archive_b', 'Next', {
      profile: 'second',
      conversation: { throughRunId: first.runId },
    });
    const archive = exportRunArchive(s.store, next.runId, { privateTranscript: true });
    if (archive.visibility !== 'private' || !archive.snapshot.providerHandoff)
      throw new Error('Missing handoff archive');
    expect(() => openRunArchive(archive)).not.toThrow();
    expect(() =>
      openRunArchive({
        ...archive,
        snapshot: {
          ...archive.snapshot,
          providerHandoff: { ...archive.snapshot.providerHandoff, sourceLabel: 'Wrong source' },
        },
      }),
    ).toThrow(/archive snapshot does not match its run start/);
  });

  it('pins an inspectable, bounded packet when a conversation changes provider', async () => {
    const s = setup({ providers: true });
    const first = await turn(s, 'old', '가'.repeat(4500), { profile: 'first-provider' });
    const second = await turn(
      s,
      'recent',
      'Use /home/person/private, file:///home/person/data and api_key=private-token',
      {
        profile: 'first-provider',
        conversation: { throughRunId: first.runId },
      },
    );
    expect(started(s, second.runId).providerHandoff).toBeUndefined();
    const original = s.store.getRun(second.runId);
    const next = {
      profile: 'second-provider',
      conversation: { throughRunId: second.runId },
    };
    const third = await turn(s, 'switch', 'Continue here', next);
    expect(started(s, third.runId).providerHandoff).toMatchObject({
      sourceRunId: second.runId,
      sourceKind: 'pi',
      sourceLabel: 'first-provider-model',
      targetKind: 'pi',
      targetLabel: 'second-provider-model',
      unobservedSource: false,
      includedCount: 1,
      omittedRange: { omittedCount: 1, firstIndex: 1, lastIndex: 1, firstRunId: first.runId },
    });
    const packet = s.coordinator.getProviderHandoff(third.runId);
    expect(packet?.text).toContain('Use [path]');
    expect(packet?.text).not.toMatch(/private-token|\/home\/person|가/);
    expect(packet?.metadata.byteCount).toBe(utf8ToBytes(packet?.text ?? '').length);
    expect(handoffOf(startOf(s, third.runId)[0])).toBe(packet?.text);
    expect(startOf(s, third.runId)[0]?.conversation).toBeUndefined();
    expect((await turn(s, 'switch', 'Continue here', next)).runId).toBe(third.runId);
    expect(s.store.getRun(second.runId)).toEqual(original);
    expect(JSON.stringify(exportRunArchive(s.store, third.runId))).not.toContain('Use [path]');
    const point = { sourceRunId: third.runId, requestStart: true as const };
    const preview = s.coordinator.branchPreview(point);
    const rerun = await s.coordinator.branchRun(
      { ...point, commandId: 'rerun_switch', expectedHash: preview.hash },
      async () => ({ sessionId: 'session_replay' }),
    );
    if (!rerun.runId) throw new Error(rerun.receipt.error?.message ?? 'the rerun did not start');
    await waitForProjection(s.transport, rerun.runId, (p) => ended(p.status));
    expect(handoffOf(startOf(s, rerun.runId)[0])).toBe(packet?.text);
    expect(s.coordinator.getProviderHandoff(rerun.runId)).toEqual(packet);
  });

  it('carries explicit text to and from a fresh external ACP execution', async () => {
    const s = setup({ providers: true });
    const first = await turn(s, 'pi_turn', 'Earlier question', { profile: 'model-a' });
    const external = await turn(s, 'external_turn', 'Review this', {
      profile: 'model-a',
      externalAgentId: 'local-reviewer',
      mode: 'live',
      conversation: { throughRunId: first.runId },
    });
    expect(started(s, external.runId).providerHandoff).toMatchObject({
      sourceKind: 'pi',
      targetKind: 'external_acp',
      targetLabel: 'local-reviewer',
    });
    expect(handoffOf(startOf(s, external.runId)[0])).toContain('Earlier question');
    const next = await turn(s, 'back_to_pi', 'Continue the review', {
      profile: 'model-a',
      conversation: { throughRunId: external.runId },
    });
    expect(started(s, next.runId).providerHandoff).toMatchObject({
      sourceKind: 'external_acp',
      unobservedSource: true,
      targetKind: 'pi',
    });
    expect(handoffOf(startOf(s, next.runId)[0])).toContain('Review this');
  });

  it('a follow-up carries earlier requests and answers as turns and keeps its brief as typed', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', '피보나치 수열 설명해봐');
    const firstAnswer = first.projection?.output?.artifactVersionIds[0] ?? '';
    const answerText = s.coordinator.getArtifactText(first.runId, firstAnswer);
    expect(answerText).toBe('Answer to: 피보나치 수열 설명해봐');

    const second = await turn(s, 'cmd_second', '하이', {
      conversation: { throughRunId: first.runId },
    });
    expect(second.projection?.status).toBe('succeeded');
    const [input] = startOf(s, second.runId);
    // The new request is exactly what the person typed: no copied start point.
    expect(briefOf(input)).toBe('하이');
    expect(JSON.stringify(input?.inputs)).not.toContain('Start from this earlier version');
    expect(input?.conversation).toEqual({
      turns: [
        {
          runId: first.runId,
          request: '피보나치 수열 설명해봐',
          answer: answerText,
          status: 'succeeded',
        },
      ],
      omittedTurns: 0,
    });
    expect(started(s, second.runId).conversation).toMatchObject({
      throughRunId: first.runId,
      turns: [{ runId: first.runId, artifactVersionId: firstAnswer }],
      omittedTurns: 0,
    });
    expect(second.projection?.startedFrom).toBeNull();

    // The next follow-up renders the same first turn again, then appends the second.
    const third = await turn(s, 'cmd_third', '고마워', {
      conversation: { throughRunId: second.runId },
    });
    const [later] = startOf(s, third.runId);
    expect(later?.conversation?.turns.map((t) => [t.request, t.answer])).toEqual([
      ['피보나치 수열 설명해봐', answerText],
      ['하이', 'Answer to: 하이'],
    ]);
    expect(later?.conversation?.turns[0]).toEqual(input?.conversation?.turns[0]);
  });

  it('reruns a finished request while a different working copy has an active run', async () => {
    const gate = new Gate();
    const s = setup({ gate, providers: true });
    const origin = await turn(s, 'original', 'Keep this request', {
      mode: 'live',
      profile: 'first',
    });
    const other = begin(s, 'unrelated', 'HOLD', { sessionId: 'session_other' });
    expect(other.receipt.status).toBe('applied');
    const point = { sourceRunId: origin.runId, requestStart: true as const, contextOnly: true };
    const request = {
      ...point,
      commandId: 'again',
      expectedHash: s.coordinator.branchPreview(point).hash,
    };
    const prepare = async () => ({ sessionId: 'session_branch' });
    try {
      const started = await s.coordinator.branchRun(request, prepare);
      expect(started.receipt.error).toBeUndefined();
      const done = await waitForProjection(s.transport, started.runId!, (p) => ended(p.status));
      expect(done.branchedFrom).toMatchObject({ runId: origin.runId, kind: 'context_only' });
      expect(done.status).toBe('succeeded');
      expect(s.store.getRun(other.runId!)?.projection.status).toBe('running');
      expect(await s.coordinator.branchRun(request, prepare)).toEqual(started);
    } finally {
      gate.open();
      await waitForProjection(s.transport, other.runId!, (p) => ended(p.status));
    }
  });

  it('holds a request rerun for a writer on the same copy and for an in-progress restore on the branch copy', async () => {
    const writer = new Gate();
    const s = setup({
      gate: writer,
      files: {
        available: () => false,
        execute: async () => ({}),
        worktreeScope: (id) => (id === 'session_alias' ? SESSION : id),
      },
    });
    const origin = await turn(s, 'original', 'Make a copy');
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const request = {
      ...point,
      commandId: 'again',
      expectedHash: s.coordinator.branchPreview(point).hash,
    };
    const prepare = async () => ({ sessionId: 'session_branch' });
    const held = begin(s, 'writer', 'HOLD', { sessionId: 'session_alias' });
    try {
      expect(await s.coordinator.branchRun(request, prepare)).toMatchObject({
        runId: null,
        receipt: {
          error: {
            code: 'RUN_ALREADY_ACTIVE',
            owner: { id: held.runId, sessionId: 'session_alias' },
          },
        },
      });
    } finally {
      writer.open();
      await waitForProjection(s.transport, held.runId!, (p) => ended(p.status));
    }
    const release = new Gate();
    const restoring = s.coordinator.withFileRestore(() => release.wait(), 'session_branch');
    try {
      expect(await s.coordinator.branchRun(request, prepare)).toMatchObject({
        runId: null,
        receipt: { error: { code: 'RUN_ALREADY_ACTIVE' } },
      });
    } finally {
      release.open();
      await restoring;
    }
    const started = await s.coordinator.branchRun(request, prepare);
    expect(started.receipt.error).toBeUndefined();
    expect(
      (await waitForProjection(s.transport, started.runId!, (p) => ended(p.status))).status,
    ).toBe('succeeded');
  });

  it('identifies an unfinished request even when shared development permits readers on that copy', async () => {
    const gate = new Gate();
    const s = setup({
      gate,
      files: { available: () => false, execute: async () => ({}), sharedDevelopment: true },
    });
    const held = begin(s, 'active', 'HOLD');
    const point = { sourceRunId: held.runId!, requestStart: true as const };
    const error = {
      code: 'RUN_ALREADY_ACTIVE',
      owner: { kind: 'run', id: held.runId, sessionId: SESSION, state: 'active' },
    };
    try {
      expect(() => s.coordinator.branchPreview(point)).toThrowError(expect.objectContaining(error));
      expect(
        await s.coordinator.branchRun(
          { ...point, commandId: 'again', expectedHash: '0'.repeat(64) },
          async () => ({ sessionId: 'session_branch' }),
        ),
      ).toMatchObject({ runId: null, receipt: { error } });
    } finally {
      gate.open();
      await waitForProjection(s.transport, held.runId!, (p) => ended(p.status));
    }
  });

  it('a request run again from its start carries the turns the original began with, and no later ones', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    await turn(s, 'cmd_three', 'Third question', { conversation: { throughRunId: second.runId } });
    const point = { sourceRunId: second.runId, requestStart: true as const };
    const preview = s.coordinator.branchPreview(point);
    const again = await s.coordinator.branchRun(
      { ...point, commandId: 'cmd_again', expectedHash: preview.hash },
      async () => ({ sessionId: 'session_again' }),
    );
    if (!again.runId) throw new Error(again.receipt.error?.message ?? 'the rerun did not start');
    const projection = await waitForProjection(s.transport, again.runId, (p) => ended(p.status));
    const [original] = startOf(s, second.runId);
    const [rerun] = startOf(s, again.runId);
    expect(briefOf(rerun)).toBe('Second question');
    expect(rerun?.conversation).toEqual(original?.conversation);
    expect(rerun?.conversation?.turns.map((t) => t.request)).toEqual(['First question']);
    expect(started(s, again.runId).conversation).toEqual(started(s, second.runId).conversation);
    expect(projection.branchedFrom).toMatchObject({
      runId: second.runId,
      artifactVersionId: null,
      kind: 'context_only',
    });

    const alone = s.coordinator.branchPreview({ sourceRunId: first.runId, requestStart: true });
    const firstAgain = await s.coordinator.branchRun(
      {
        sourceRunId: first.runId,
        requestStart: true,
        commandId: 'cmd_first_again',
        expectedHash: alone.hash,
      },
      async () => ({ sessionId: 'session_first_again' }),
    );
    if (!firstAgain.runId) throw new Error('the first request did not start again');
    await waitForProjection(s.transport, firstAgain.runId, (p) => ended(p.status));
    expect(startOf(s, firstAgain.runId)[0]?.conversation).toBeUndefined();

    const followUp = await turn(s, 'cmd_follow', 'And then?', {
      sessionId: 'session_again',
      conversation: { throughRunId: again.runId },
    });
    expect(startOf(s, followUp.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
      'Second question',
    ]);
  });

  it('a rerun of a rerun, and a fork of one, find the turns in the conversation they came from', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const again = async (sourceRunId: string, commandId: string, sessionId: string) => {
      const point = { sourceRunId, requestStart: true as const };
      const started = await s.coordinator.branchRun(
        { ...point, commandId, expectedHash: s.coordinator.branchPreview(point).hash },
        async () => ({ sessionId }),
      );
      if (!started.runId) throw new Error(started.receipt.error?.message ?? 'no rerun');
      await waitForProjection(s.transport, started.runId, (p) => ended(p.status));
      return started.runId;
    };
    const once = await again(second.runId, 'cmd_again', 'session_again');
    const twice = await again(once, 'cmd_again_again', 'session_again_again');
    expect(startOf(s, twice)[0]?.conversation).toEqual(startOf(s, second.runId)[0]?.conversation);
    const fork = await turn(s, 'cmd_fork_again', 'Second question', {
      sessionId: 'session_again',
      forkFrom: { runId: once, nodeId: 'writer' },
    });
    expect(fork.projection?.status).toBe('succeeded');
    expect(startOf(s, fork.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
    ]);
  });

  it('a rerun carries what its origin began with even when an earlier run ended only afterwards', async () => {
    const gate = new Gate();
    const s = setup({ gate });
    const held = begin(s, 'cmd_held', 'HOLD');
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    expect(startOf(s, second.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'First question',
    ]);
    gate.open();
    await waitForProjection(s.transport, held.runId ?? '', (p) => ended(p.status));
    const point = { sourceRunId: second.runId, requestStart: true as const };
    const rerun = await s.coordinator.branchRun(
      { ...point, commandId: 'cmd_again', expectedHash: s.coordinator.branchPreview(point).hash },
      async () => ({ sessionId: 'session_again' }),
    );
    await waitForProjection(s.transport, rerun.runId ?? '', (p) => ended(p.status));
    expect(startOf(s, rerun.runId ?? '')[0]?.conversation).toEqual(
      startOf(s, second.runId)[0]?.conversation,
    );
  });

  it('a fork does not take another conversation, and a run outside a conversation is not run again', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question');
    const forked = begin(s, 'cmd_fork', 'First question', {
      forkFrom: { runId: first.runId, nodeId: 'writer' },
      conversation: { throughRunId: second.runId },
    });
    expect(forked.receipt.error?.code).toBe('SCHEMA_INVALID');
    const definition = linearCorral(['writer']);
    const started = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_loose',
      definition,
      mode: 'mock',
    });
    const loose = { runId: started.runId ?? '' };
    await waitForProjection(s.transport, loose.runId, (p) => ended(p.status));
    expect(() =>
      s.coordinator.branchPreview({ sourceRunId: loose.runId, requestStart: true }),
    ).toThrow(/conversation/);
  });

  it('refuses to run a request again when a turn it began with is no longer on record', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const point = { sourceRunId: second.runId, requestStart: true as const };
    expect(s.coordinator.branchPreview(point).kind).toBe('context_only');
    const without = Object.assign(Object.create(s.store) as InMemoryRunStore, {
      getRun: (runId: string) => (runId === first.runId ? null : s.store.getRun(runId)),
    });
    const later = setup({ namespace: 'later' }, without);
    expect(() => later.coordinator.branchPreview(point)).toThrow(/began with/);
  });

  it('refuses to run a request again when the conversation it began with is larger than the cap now', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const tighter = setup({ maxArtifactBytes: 8, namespace: 'tight' }, s.store);
    expect(() =>
      tighter.coordinator.branchPreview({ sourceRunId: second.runId, requestStart: true }),
    ).toThrow(/larger than/);
    expect(
      s.coordinator.branchPreview({ sourceRunId: second.runId, requestStart: true }).kind,
    ).toBe('context_only');
  });

  it('a fork of the first step carries the turns its origin began with', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_one', 'First question');
    const second = await turn(s, 'cmd_two', 'Second question', {
      conversation: { throughRunId: first.runId },
    });
    const fork = await turn(s, 'cmd_fork', 'Second question', {
      forkFrom: { runId: second.runId, nodeId: 'writer' },
    });
    expect(fork.projection?.status).toBe('succeeded');
    expect(startOf(s, fork.runId)[0]?.conversation).toEqual(
      startOf(s, second.runId)[0]?.conversation,
    );
  });

  it('the recorded request of an earlier start-from run is sent without its copied start point', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_a', 'Write a haiku.');
    const legacy = await turn(s, 'cmd_legacy', 'Shorter, please.', {
      startFrom: {
        runId: first.runId,
        artifactVersionId: first.projection?.output?.artifactVersionIds[0] ?? '',
      },
    });
    expect(briefOf(startOf(s, legacy.runId)[0])).toContain('Start from this earlier version');
    const next = await turn(s, 'cmd_next', 'Thanks.', {
      conversation: { throughRunId: legacy.runId },
    });
    expect(startOf(s, next.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      'Write a haiku.',
      'Shorter, please.',
    ]);
  });

  it('a request without a result contributes its status, and later agents get no turns', async () => {
    const s = setup();
    const failed = await turn(s, 'cmd_fail', 'FAIL');
    expect(failed.projection?.status).toBe('failed');
    const next = await turn(
      s,
      'cmd_after',
      'Try again.',
      { conversation: { throughRunId: failed.runId } },
      ['writer', 'editor'],
    );
    const [writer, editor] = startOf(s, next.runId);
    expect(writer?.conversation?.turns).toEqual([
      { runId: failed.runId, request: 'FAIL', answer: null, status: 'failed' },
    ]);
    expect(started(s, next.runId).conversation).toMatchObject({
      turns: [{ runId: failed.runId, artifactVersionId: null }],
    });
    // The editor binds the writer's output, not the brief.
    expect(editor?.nodeId).toBe('editor');
    expect(editor?.conversation).toBeUndefined();
  });

  it('oversized history drops the oldest turns and then the newest answer', async () => {
    const s = setup({ maxArtifactBytes: 60 });
    const one = await turn(s, 'cmd_one', 'first question');
    const two = await turn(s, 'cmd_two', 'second question');
    const three = await turn(s, 'cmd_three', 'third', {
      conversation: { throughRunId: two.runId },
    });
    expect(startOf(s, three.runId)[0]?.conversation).toEqual({
      turns: [
        {
          runId: two.runId,
          request: 'second question',
          answer: 'Answer to: second question',
          status: 'succeeded',
        },
      ],
      omittedTurns: 1,
    });
    expect(one.runId).not.toBe('');

    const tight = setup({ maxArtifactBytes: 30, namespace: 'tight_' }, s.store);
    const four = await turn(tight, 'cmd_four', 'fourth', {
      conversation: { throughRunId: two.runId },
    });
    expect(startOf(tight, four.runId)[0]?.conversation).toEqual({
      turns: [
        {
          runId: two.runId,
          request: 'second question',
          answer: null,
          status: 'succeeded',
          answerOmitted: true,
        },
      ],
      omittedTurns: 1,
    });
  });

  it('refuses a conversation it cannot read from this session, and starts nothing', async () => {
    const gate = new Gate();
    const s = setup({ gate });
    const first = await turn(s, 'cmd_first', 'hello');
    const other = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_other_session',
      definition: linearCorral(['writer']),
      mode: 'mock',
      sessionId: 'session_other',
    });
    await waitForProjection(s.transport, other.runId!, (p) => ended(p.status));
    const active = begin(s, 'cmd_active', 'HOLD');
    expect(active.runId).not.toBeNull();
    const before = s.coordinator.listRuns().length;
    const refused = [
      begin(s, 'cmd_missing', 'x', { conversation: { throughRunId: 'run_missing' } }),
      begin(s, 'cmd_foreign', 'x', { conversation: { throughRunId: other.runId } }),
      begin(s, 'cmd_unended', 'x', { conversation: { throughRunId: active.runId } }),
      s.coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'cmd_no_session',
        definition: linearCorral(['writer']),
        mode: 'mock',
        conversation: { throughRunId: first.runId },
      } as Parameters<Coordinator['startRun']>[0]),
    ];
    for (const result of refused) {
      expect(result.runId).toBeNull();
      expect(result.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    }
    expect(s.coordinator.listRuns()).toHaveLength(before);
    gate.open();
    await waitForProjection(s.transport, active.runId!, (p) => ended(p.status));
  });

  it('a repeated start returns the same run, and a changed copy fails private export checks', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', 'hello');
    const request = { conversation: { throughRunId: first.runId } };
    const second = await turn(s, 'cmd_second', 'again', request);
    const repeat = begin(s, 'cmd_second', 'again', request);
    expect(repeat.runId).toBe(second.runId);
    expect(startOf(s, second.runId)).toHaveLength(1);

    const archive = exportRunArchive(s.store, second.runId, { privateTranscript: true });
    if (archive.visibility !== 'private') throw new Error('expected a private archive');
    expect(archive.artifacts.session_conversation).toBeUndefined();
    expect(archive.unavailableBodyRefs).toContain('session_conversation');
    expect(archive.conversationTurn?.request).toBe('again');
    expect(() => openRunArchive(archive)).not.toThrow();
    const tampered = JSON.parse(JSON.stringify(archive)) as typeof archive;
    tampered.conversationTurn!.request = 'changed';
    expect(() => openRunArchive(tampered)).toThrow(/conversation/);
  });
});

describe('side question (features/transparent-context.md 곁질문)', () => {
  const ask = (s: Setup, commandId: string, question: string, extra: Record<string, unknown>) =>
    s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId,
      definition: asideDefinition({ sessionId: SESSION, question, modelProfile: 'mock-default' }),
      mode: 'mock',
      sessionId: SESSION,
      ...extra,
    } as Parameters<Coordinator['startRun']>[0]);

  it('reads the ended turns, and stays out of run lists and the turns a follow-up carries', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_first', '첫 요청');
    const aside = ask(s, 'cmd_aside', '무슨 뜻인가요?', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    expect(aside.receipt.error).toBeUndefined();
    const asideRunId = aside.runId ?? '';
    const answered = await waitForProjection(s.transport, asideRunId, (p) => ended(p.status));
    expect(answered.status).toBe('succeeded');
    const [asked] = startOf(s, asideRunId);
    expect(briefOf(asked)).toBe('무슨 뜻인가요?');
    expect(asked?.conversation?.turns.map((t) => t.request)).toEqual(['첫 요청']);

    expect(s.coordinator.listRuns().map((run) => run.runId)).toEqual([first.runId]);
    const follow = await turn(s, 'cmd_follow', '다음', {
      conversation: { throughRunId: first.runId },
    });
    expect(startOf(s, follow.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      '첫 요청',
    ]);
    const throughAside = begin(s, 'cmd_through_aside', '곁질문까지', {
      conversation: { throughRunId: asideRunId },
    });
    expect(throughAside.receipt.error?.code).toBe('TARGET_NOT_FOUND');
  });

  it('leaves the results of the conversation it answers about readable', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_kept', '결과를 남겨요');
    const output = first.projection?.output?.artifactVersionIds[0] ?? '';
    expect(s.coordinator.getArtifactText(first.runId, output)).toBe('Answer to: 결과를 남겨요');
    const aside = ask(s, 'cmd_aside_kept', '요약해 주세요', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    await waitForProjection(s.transport, aside.runId ?? '', (p) => ended(p.status));
    expect(s.coordinator.getArtifactText(first.runId, output)).toBe('Answer to: 결과를 남겨요');
    expect(s.coordinator.getConversationTurn(aside.runId ?? '')?.answer).toBe(
      'Answer to: 요약해 주세요',
    );
  });

  it('settles only itself, never sweeping the ordinary runs beside it', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_swept_first', '첫 요청');
    const second = await turn(s, 'cmd_swept_second', '둘째 요청', {
      conversation: { throughRunId: first.runId },
    });
    const swept: string[] = [];
    const retain = s.store.retainArtifactBodies.bind(s.store);
    s.store.retainArtifactBodies = (runId, ids) => {
      swept.push(runId);
      retain(runId, ids);
    };
    const aside = ask(s, 'cmd_aside_swept', '곁질문', {
      aside: true,
      conversation: { throughRunId: second.runId },
    });
    await waitForProjection(s.transport, aside.runId ?? '', (p) => ended(p.status));
    expect(swept).not.toContain(first.runId);
    expect(swept).not.toContain(second.runId);
  });

  it('answers a refused aside resend with its first refusal after another turn ended', async () => {
    const s = setup();
    const question = '무엇을 바꿨나요?';
    const refused = ask(s, 'cmd_aside_refused', question, {
      aside: true,
      conversation: { throughRunId: 'run_missing' },
    });
    expect(refused.runId).toBeNull();
    const code = refused.receipt.error?.code;
    expect(code).toBeDefined();
    const ended = await turn(s, 'cmd_after_refusal', '다음 요청');
    const again = ask(s, 'cmd_aside_refused', question, {
      aside: true,
      conversation: { throughRunId: ended.runId },
    });
    expect(again).toMatchObject({ runId: null, receipt: { error: { code } } });
    expect(
      ask(s, 'cmd_aside_refused', '다른 질문', {
        aside: true,
        conversation: { throughRunId: ended.runId },
      }).receipt.error?.code,
    ).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('keeps an ordinary team named aside_planner visible and refuses ordinary definitions flagged as aside', async () => {
    const s = setup();
    const planner = linearCorral(['writer']);
    planner.id = 'aside_planner';
    planner.input = { ...planner.input, brief: '계획 세우기' };
    const started = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_aside_planner',
      definition: planner,
      mode: 'mock',
      sessionId: SESSION,
    });
    expect(started.receipt.error).toBeUndefined();
    const plannerRunId = started.runId ?? '';
    await waitForProjection(s.transport, plannerRunId, (p) => ended(p.status));
    expect(s.coordinator.listRuns().map((run) => run.runId)).toEqual([plannerRunId]);
    const follow = await turn(s, 'cmd_follow_planner', '다음 단계', {
      conversation: { throughRunId: plannerRunId },
    });
    expect(startOf(s, follow.runId)[0]?.conversation?.turns.map((t) => t.request)).toEqual([
      '계획 세우기',
    ]);
    expect(begin(s, 'cmd_flagged', '평범한 요청', { aside: true }).receipt.error?.code).toBe(
      'CAPABILITY_DENIED',
    );
  });

  it('preserves aside classification in private run archives and rejects tampering', async () => {
    const s = setup();
    const first = await turn(s, 'cmd_arch_first', '첫 요청');
    const aside = ask(s, 'cmd_arch_aside', '곁질문', {
      aside: true,
      conversation: { throughRunId: first.runId },
    });
    const runId = aside.runId ?? '';
    await waitForProjection(s.transport, runId, (p) => ended(p.status));
    const archive = exportRunArchive(s.store, runId, { privateTranscript: true });
    if (archive.visibility !== 'private') throw new Error('expected private archive');
    expect(archive.snapshot.aside).toBe(true);
    expect(() => openRunArchive(archive)).not.toThrow();
    const tampered = JSON.parse(JSON.stringify(archive)) as typeof archive;
    delete tampered.snapshot.aside;
    expect(() => openRunArchive(tampered)).toThrow();
  });
});

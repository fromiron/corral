import type {
  AgentAdapter,
  AgentHandle,
  AgentHost,
  AgentSettlement,
  AgentStartInput,
  CommandPlan,
  DecisionCancellation,
  EffectiveHarnessSnapshot,
  EvidenceRef,
  ExternalPermissionOption,
  ExternalPermissionRequest,
  ExternalTerminalRequest,
  PermissionMode,
  RunEvent,
  StreamFrame,
  ToolPermissionPolicy,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import { buildRunRequest } from '../src/execution.ts';
import {
  Coordinator,
  type CoordinatorDeps,
  exportRunArchive,
  type FileTools,
  InMemoryRunStore,
  InProcessTransport,
  type ModelResolver,
  openRunArchive,
  type RunProjection,
  sha256Hex,
  usageTotals,
  waitForProjection,
} from '../src/index.ts';
import { investigationRequest, request } from './request-fixtures.ts';

const settled = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

/** An agent driven step by step by the test through the host it was given. */
class ManualAgent implements AgentAdapter {
  host: AgentHost | null = null;
  input: AgentStartInput | null = null;
  private readonly done = new Gate();
  private outcome: 'succeeded' | 'failed' = 'succeeded';
  readonly started = new Gate();

  async start(input: AgentStartInput, host: AgentHost): Promise<AgentHandle> {
    this.input = input;
    this.host = host;
    this.started.open();
    return {
      cancel: async () => {},
      waitForSettlement: async () => {
        await this.done.wait();
        return { outcome: this.outcome };
      },
    };
  }

  finish(outcome: 'succeeded' | 'failed' = 'succeeded') {
    this.outcome = outcome;
    this.done.open();
  }
}

function setup(agents: AgentAdapter, extra: Partial<CoordinatorDeps> = {}) {
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents,
    ...extra,
  });
  return new InProcessTransport(coordinator);
}

async function runOnce(transport: InProcessTransport, mode: 'mock' | 'live' = 'mock') {
  return transport.startRun(runRequest({ mode }));
}

function collect(transport: InProcessTransport, runId: string) {
  const events: RunEvent[] = [];
  const frames: StreamFrame[] = [];
  transport.subscribe(runId, 0, {
    onEvent: (e) => events.push(e),
    onFrame: (f) => frames.push(f),
  });
  return { events, frames };
}

describe('tool authorization and execution', () => {
  it('sends screen observations only to the active caller and bounds warm captures across reports', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent, {
      screenProposals: true,
      observeScreens: async (_input, screens, budget) => {
        budget.remaining--;
        return {
          screens: screens.map(({ route }) => ({ route, state: 'observed' })),
          images: [{ data: 'private-image' }],
        };
      },
    });
    const { runId } = await runOnce(transport);
    if (!runId) throw new Error('Expected a run');
    const { events } = collect(transport, runId);
    await agent.started.wait();
    const screen = { route: '/test', files: [], focus: 'Heading', reason: 'New title' };
    for (const state of ['observed', 'observed', 'deferred']) {
      expect(
        await agent.host?.invokeTool({ name: 'show_screens', args: { screens: [screen] } }),
      ).toMatchObject({ ok: true, result: { screens: [{ state }] } });
    }
    expect(JSON.stringify(events)).not.toContain('private-image');
    agent.finish();
  });

  it('accepts only safe screen proposals on an enabled host and keeps their content private', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent, { screenProposals: true });
    const { runId } = await runOnce(transport);
    if (!runId) throw new Error('Expected a run');
    const { events } = collect(transport, runId);
    await agent.started.wait();
    const host = agent.host;
    if (!host) throw new Error('Expected an active agent');
    const submit = (screens: unknown[]) =>
      host.invokeTool({ name: 'show_screens', args: { screens } });
    const screen = {
      route: '/café%20bar',
      focus: 'New filters',
      reason: 'The filter panel now shows counts.',
      files: ['src/filters.tsx'],
    };
    const target = { role: 'button', name: 'Filters' };
    const click = { ...target, kind: 'click' };
    const launch = {
      command: 'python3 app.py',
      cwd: 'shop',
      installCommand: 'pip install -r requirements.txt',
      dependencyFiles: ['shop/requirements.txt'],
    };
    const suggest = (proposal: unknown) =>
      host.invokeTool({ name: 'show_screens', args: { screens: [screen], launch: proposal } });
    expect(await suggest(launch)).toMatchObject({ ok: true, result: { accepted: true } });
    expect(
      await suggest({
        command: 'python3 app.py',
        dependencyFiles: ['app.py', 'templates/orders.html'],
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'SCHEMA_INVALID',
        message: expect.stringMatching(/dependencyFiles.*installCommand.*screens\[\]\.files/),
      },
    });
    expect(await suggest({ command: 'python3 app.py' })).toMatchObject({
      ok: true,
      result: { accepted: true },
    });
    for (const bad of [
      { ...launch, cwd: '../outside' },
      { ...launch, command: 'python3 app.py\nother' },
      { ...launch, dependencyFiles: ['/etc/demo'] },
      { ...launch, command: 'python3 app.py --token=private' },
      { ...launch, approved: true },
      { ...launch, installMayRunCode: false },
    ])
      expect(await suggest(bad)).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(
      await submit([
        { ...screen, actions: [click], ready: { text: 'All filters' } },
        { ...screen, route: '/iframe.html?id=controls-filter--open&viewMode=story', ready: target },
      ]),
    ).toMatchObject({
      ok: true,
      result: { accepted: true },
    });
    for (const invalid of [
      { route: 'https://example.com/path' },
      { route: '//example.com/path' },
      { route: '/café bar' },
      { route: '/a?token=x' },
      { route: '/a#b' },
      { route: '/a%2Fb' },
      { route: '/a%5cb' },
      { route: '/%2e%2e/path' },
      { route: '/bad%zz' },
      { route: '/line%0Abreak' },
      { route: '/iframe.html?id=controls-filter--open&viewMode=story&args=x' },
      { route: '/%73k-abcdefghijk' },
      { reason: 'token=private' },
      { files: ['../private'] },
      { actions: [{ ...click, selector: '.filters' }] },
      { actions: [{ ...click, role: 'other' }] },
      { actions: [{ ...click, kind: 'press', key: 'Control+L' }] },
      { actions: [{ ...click, kind: 'fill', value: 'Bearer private' }] },
      { actions: [{ ...click, kind: 'fill', value: 'x'.repeat(81) }] },
      { actions: Array(6).fill(click) },
      { ready: { ...target, text: 'Both' } },
      { ready: { ...target, name: 'Bearer private' } },
      { focus: 'x'.repeat(121) },
      { reason: 'x'.repeat(161) },
      { command: 'start' },
      { port: 3000 },
      { tolerance: 2 },
      { image: 'capture' },
    ]) {
      expect(await submit([{ ...screen, ...invalid }]), JSON.stringify(invalid)).toMatchObject({
        ok: false,
        error: { code: 'SCHEMA_INVALID', message: expect.stringContaining('show_screens') },
      });
    }
    for (const screens of [[], Array(4).fill(screen)])
      expect(await submit(screens)).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    const noVisibleChange = 'Only the retry interval of the queue changed.';
    const decline = (args: Record<string, unknown>) =>
      host.invokeTool({ name: 'show_screens', args });
    expect(await decline({ noVisibleChange })).toMatchObject({
      ok: true,
      result: { accepted: true },
    });
    for (const invalid of [
      {},
      { noVisibleChange, screens: [screen] },
      { noVisibleChange: ' ' },
      { noVisibleChange: 'two\nlines' },
      { noVisibleChange: 'x'.repeat(161) },
      { noVisibleChange: 'token=private' },
      { noVisibleChange, files: ['src/filters.tsx'] },
    ])
      expect(await decline(invalid), JSON.stringify(invalid)).toMatchObject({
        ok: false,
        error: { code: 'SCHEMA_INVALID', message: expect.stringContaining('show_screens') },
      });
    const brief = {
      title: 'Filters show their counts',
      sections: [
        {
          grid: ['panel rule', 'panel .'],
          blocks: [
            { id: 'panel', kind: 'screen', screen: 1, fallback: 'words' },
            { id: 'rule', kind: 'values', rows: [{ label: 'Shown', before: '3', after: '7' }] },
            { id: 'words', kind: 'text', text: 'Each filter shows a count.' },
          ],
        },
      ],
    };
    const words = { ...brief, sections: [{ blocks: [{ id: 'a', kind: 'text', text: 'Why' }] }] };
    for (const args of [
      { screens: [screen], brief },
      { noVisibleChange, brief: words },
      { brief: words },
    ]) {
      const accepted = await decline(args);
      expect(accepted).toMatchObject({ ok: true, result: { accepted: true } });
      expect(accepted).not.toHaveProperty('result.briefNotUsed');
    }
    expect(await decline({ screens: [screen], brief: { title: '가'.repeat(5500) } })).toMatchObject(
      {
        ok: false,
        error: { code: 'SCHEMA_INVALID', message: expect.stringContaining('15000') },
      },
    );
    const [section] = brief.sections;
    for (const invalid of [
      { ...brief, sections: [{ ...section, grid: ['panel rule', 'rule panel'] }] },
      { ...brief, sections: [{ ...section, grid: ['panel missing'] }] },
      { ...brief, sections: [{ blocks: [{ id: 'panel', kind: 'screen', screen: 2 }] }] },
      { ...brief, html: '<b>Bold</b>' },
    ]) {
      expect(await decline({ screens: [screen], brief: invalid })).toMatchObject({
        ok: true,
        result: { accepted: true, briefNotUsed: expect.any(String) },
      });
      expect(await decline({ brief: invalid })).toMatchObject({
        ok: false,
        error: { code: 'SCHEMA_INVALID' },
      });
    }
    agent.finish('failed');
    await waitForProjection(transport, runId, settled);
    expect(JSON.stringify(events)).not.toContain(brief.title);
    expect(JSON.stringify(events)).not.toContain(screen.reason);
    expect(JSON.stringify(events)).not.toContain(noVisibleChange);
    expect(JSON.stringify(events)).not.toContain(launch.command);
    expect(JSON.stringify(events)).not.toContain('Bearer private');
  });

  it('a blocked tool never starts', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent);
    const { runId } = await runOnce(transport);
    const { events } = collect(transport, runId ?? '');
    await agent.started.wait();
    const host = agent.host as AgentHost;

    const blocked = await host.authorizeTool({ name: 'shell_exec', args: { command: 'rm -rf /' } });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    const forced = await host.executeTool(blocked.toolCallId);
    expect(forced.ok).toBe(false);
    agent.finish('failed');
    await waitForProjection(transport, runId ?? '', settled);
    await Promise.resolve();

    const forTool = events.filter(
      (e) =>
        e.type.startsWith('tool.') &&
        (e.payload as { toolCallId?: string }).toolCallId === blocked.toolCallId,
    );
    expect(forTool.map((e) => e.type)).toEqual(['tool.requested', 'tool.blocked']);
  });

  it('an allowed tool is requested, allowed, started and finished, once', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent);
    const { runId } = await runOnce(transport);
    const { events } = collect(transport, runId ?? '');
    await agent.started.wait();
    const host = agent.host as AgentHost;

    const artifactVersionId = agent.input!.inputs.find(
      (input) => input.name === 'brief',
    )!.sourceRef;
    const allowed = await host.authorizeTool({
      name: 'read_artifact',
      args: { artifactVersionId },
    });
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) return;
    // Authorized but not yet run: nothing has started.
    await Promise.resolve();
    expect(events.some((e) => e.type === 'tool.started')).toBe(false);

    const result = await host.executeTool(allowed.toolCallId);
    expect(result.ok).toBe(true);
    const again = await host.executeTool(allowed.toolCallId);
    expect(again.ok).toBe(false);
    agent.finish('failed');
    await waitForProjection(transport, runId ?? '', settled);
    await Promise.resolve();

    const lifecycle = events
      .filter((e) => (e.payload as { toolCallId?: string }).toolCallId === allowed.toolCallId)
      .map((e) => e.type);
    expect(lifecycle).toEqual([
      'tool.requested',
      'tool.allowed',
      'tool.authorized',
      'tool.started',
      'tool.finished',
    ]);
    expect(events.filter((e) => e.type === 'artifact.read')).toMatchObject([
      { payload: { resolvedVersionId: artifactVersionId } },
    ]);
  });
});

describe('text stream frames', () => {
  const timedModels: ModelResolver = {
    resolve: (profile, mode) => ({
      ok: true,
      snapshot:
        mode === 'live'
          ? { profile, provider: 'openai', modelId: 'gpt-test', auth: 'api_key' }
          : { profile, provider: null, modelId: null, auth: 'mock' },
    }),
  };

  it('reaches live subscribers but is never stored as an event', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent);
    const { runId } = await runOnce(transport);
    const live = collect(transport, runId ?? '');
    await agent.started.wait();
    const host = agent.host as AgentHost;
    const permit = await host.prepareModelRequest();
    host.streamText?.({ modelCallId: permit.modelCallId, chunkIndex: 0, text: 'Hel' });
    host.streamText?.({ modelCallId: permit.modelCallId, chunkIndex: 1, text: 'lo' });
    // A frame for a call this execution does not own is dropped.
    host.streamText?.({ modelCallId: 'call_foreign', chunkIndex: 0, text: 'x' });
    await Promise.resolve();
    expect(live.frames.map((f) => f.text)).toEqual(['Hel', 'lo']);
    expect(live.frames.every((f) => f.runId === runId)).toBe(true);

    const late = collect(transport, runId ?? '');
    agent.finish('failed');
    await waitForProjection(transport, runId ?? '', settled);
    await Promise.resolve();
    expect(late.frames).toEqual([]);
    expect(late.events.some((e) => JSON.stringify(e).includes('Hel'))).toBe(false);
  });

  it('commits the first and last live text arrival when the dispatched call finishes', async () => {
    const agent = new ManualAgent();
    const clock = new FakeClock();
    const transport = setup(agent, { clock, models: timedModels });
    const { runId } = await runOnce(transport, 'live');
    if (!runId) throw new Error('fixture run was refused');
    const { events } = collect(transport, runId);
    await agent.started.wait();
    if (!agent.host) throw new Error('fixture agent has no host');
    const host = agent.host;
    const { modelCallId } = await host.prepareModelRequest();
    await host.modelRequestDispatched?.(modelCallId);
    clock.advance(10);
    host.streamText({ modelCallId, chunkIndex: 0, text: ' ' });
    clock.advance(10);
    const firstTextAt = clock.nowIso();
    host.streamText({ modelCallId, chunkIndex: 1, text: 'First' });
    clock.advance(50);
    const lastTextAt = clock.nowIso();
    host.streamText({ modelCallId, chunkIndex: 2, text: ' last' });
    clock.advance(50);
    host.streamText({ modelCallId, chunkIndex: 2, text: ' duplicate' });
    host.streamText({ modelCallId: 'other_call', chunkIndex: 0, text: 'foreign' });
    expect(events.some(({ type }) => type === 'model.finished')).toBe(false);
    await host.observe({
      kind: 'model_completed',
      modelCallId,
      text: 'First last',
      usage: { inputTokens: 2, outputTokens: 2 },
    });
    agent.finish('failed');
    const projection = await waitForProjection(transport, runId, settled);
    const outputTiming = { firstTextAt, lastTextAt };
    await vi.waitFor(() =>
      expect(events.find(({ type }) => type === 'model.finished')).toMatchObject({
        payload: { outputTiming },
      }),
    );
    expect(projection.modelCalls[modelCallId]).toMatchObject({ outputTiming });
  });

  it.each(['mock', 'unsent', 'gap', 'interrupted', 'failure'] as const)(
    'keeps %s observations out of committed output timing',
    async (reason) => {
      const agent = new ManualAgent();
      const clock = new FakeClock();
      const transport = setup(agent, { clock, models: timedModels });
      const { runId } = await runOnce(transport, reason === 'mock' ? 'mock' : 'live');
      if (!runId) throw new Error('fixture run was refused');
      const { events } = collect(transport, runId);
      await agent.started.wait();
      if (!agent.host) throw new Error('fixture agent has no host');
      const host = agent.host;
      const { modelCallId } = await host.prepareModelRequest();
      if (reason !== 'unsent') await host.modelRequestDispatched?.(modelCallId);
      clock.advance(20);
      host.streamText({ modelCallId, chunkIndex: 0, text: 'First' });
      clock.advance(50);
      host.streamText({ modelCallId, chunkIndex: reason === 'gap' ? 2 : 1, text: ' last' });
      await host.observe({
        kind: 'model_completed',
        modelCallId,
        text: 'First last',
        usage: { inputTokens: 2, outputTokens: 2 },
        ...(reason === 'interrupted' ? { interrupted: true } : {}),
        ...(reason === 'failure' ? { failed: true } : {}),
      });
      agent.finish('failed');
      const projection = await waitForProjection(transport, runId, settled);
      await vi.waitFor(() =>
        expect(events.find(({ type }) => type === 'model.finished')).toHaveProperty('type'),
      );
      expect(events.find(({ type }) => type === 'model.finished')?.payload).not.toHaveProperty(
        'outputTiming',
      );
      expect(projection.modelCalls[modelCallId]).not.toHaveProperty('outputTiming');
    },
  );
});

describe('model profiles per run mode', () => {
  it('refuses a project instruction claim from an isolated worker', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent, {
      models: {
        resolve: (profile) => ({
          ok: true,
          snapshot: {
            profile,
            provider: 'openai',
            modelId: 'fixture',
            auth: 'api_key',
            workerIsolation: 'linux-bwrap',
          },
        }),
      },
    });
    const { runId } = await runOnce(transport, 'live');
    if (!runId) throw new Error('fixture run was refused');
    await agent.started.wait();
    const hash = 'a'.repeat(64);
    if (!agent.host) throw new Error('fixture agent has no host');
    const claimed = agent.host.prepareModelRequest({
      runtime: 'pi-core',
      purpose: 'turn',
      directiveIds: [],
      contextHash: hash,
      contextBytes: 128,
      sections: [
        {
          name: 'corral_project_instructions',
          source: 'corral',
          hash,
          bytes: 64,
          projectInstructions: { source: 'AGENTS.md', hash, bytes: 16 },
        },
      ],
    });
    try {
      await expect(claimed).rejects.toThrow(/project instructions/i);
    } finally {
      agent.finish('failed');
      await waitForProjection(transport, runId, settled);
    }
  });

  it.each(['host', 'isolated', 'isolated inspection'] as const)(
    'only exposes project instructions to eligible workers (%s)',
    async (mode) => {
      const entered = new Gate();
      const release = new Gate();
      const instructions = {
        text: 'Project guidance',
        ref: { source: 'AGENTS.md' as const, hash: sha256Hex('Project guidance'), bytes: 16 },
      };
      const revision = 'b'.repeat(64);
      const projectInstructions = vi.fn(() => ({ revision, instructions }));
      const received = new Map<string, string | undefined>();
      const store = new InMemoryRunStore();
      const coordinator = new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        harnesses: { resolve: () => null, projectInstructions },
        models: {
          resolve: (profile) => ({
            ok: true,
            snapshot: {
              profile,
              provider: 'openai',
              modelId: 'fixture',
              auth: 'api_key',
              ...(mode === 'isolated' || profile === 'isolated'
                ? { workerIsolation: 'linux-bwrap' as const }
                : {}),
            },
          }),
        },
        agents: new ScriptedAgentAdapter({
          collaborate: true,
          turns: 1,
          script: async (input, host) => {
            received.set(input.purpose, host.projectInstructions?.()?.text);
            if (input.purpose === 'main') {
              entered.open();
              await release.wait();
            }
            return null;
          },
        }),
      });
      const { runId, receipt } = coordinator.startRun(
        investigationRequest({ mode: 'live', sessionId: 'session_instructions' }),
      );
      if (!runId) throw new Error(receipt.error?.message);
      await entered.wait();
      if (mode === 'isolated inspection')
        expect(
          coordinator.submit({
            schemaVersion: '0.1',
            commandId: 'patch_inspection',
            runId,
            type: 'patch',
            expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
            payload: { kind: 'execution_future', purpose: 'inspect', modelProfile: 'isolated' },
          }).status,
        ).toBe('applied');
      release.open();
      await waitForProjection(new InProcessTransport(coordinator), runId, settled);
      expect(coordinator.getRunSnapshot(runId)?.projectInstructionsRevision).toBe(
        mode === 'isolated' ? undefined : revision,
      );
      expect(received).toEqual(
        new Map([
          ['main', mode === 'isolated' ? undefined : instructions.text],
          ['inspect', mode === 'host' ? instructions.text : undefined],
        ]),
      );
      if (mode === 'isolated') expect(projectInstructions).not.toHaveBeenCalled();
      if (mode === 'host') {
        const archive = exportRunArchive(store, runId, { privateTranscript: true });
        expect(JSON.stringify(archive)).not.toContain(instructions.text);
        const history = openRunArchive(archive);
        expect(history.visibility === 'private' && history.projection).toEqual(
          coordinator.getSnapshot(runId).projection,
        );
      }
    },
  );

  it('later executions use the Run model snapshot, while explicit model patches pin their own resolution', async () => {
    for (const patch of [false, true]) {
      let modelId = 'initial';
      const entered = new Gate(),
        release = new Gate();
      const seen: AgentStartInput[] = [];
      const coordinator = new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        models: {
          resolve: (profile) => ({
            ok: true,
            snapshot: { profile, provider: 'openai', modelId, auth: 'api_key' },
          }),
        },
        agents: new ScriptedAgentAdapter({
          collaborate: true,
          turns: 1,
          script: async (input) => {
            seen.push(input);
            if (input.purpose === 'main') {
              entered.open();
              await release.wait();
            }
            return null;
          },
        }),
      });
      const transport = new InProcessTransport(coordinator);
      const { runId } = coordinator.startRun(investigationRequest({ mode: 'live' }));
      if (!runId) throw new Error('run did not start');
      await entered.wait();
      modelId = 'at_patch';
      if (patch)
        expect(
          coordinator.submit({
            schemaVersion: '0.1',
            commandId: 'patch_model',
            runId,
            type: 'patch',
            expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
            payload: { kind: 'execution_future', purpose: 'inspect', modelProfile: 'model-a' },
          }).status,
        ).toBe('applied');
      modelId = 'changed_after_snapshot';
      release.open();
      await waitForProjection(transport, runId, settled);
      expect(seen.find((input) => input.purpose === 'inspect')?.model.modelId).toBe(
        patch ? 'at_patch' : 'initial',
      );
    }
  });
  const resolver: ModelResolver = {
    resolve: (profile, mode) =>
      mode === 'mock'
        ? { ok: true, snapshot: { profile, provider: null, modelId: null, auth: 'mock' } }
        : profile === 'model-a'
          ? {
              ok: true,
              snapshot: { profile, provider: 'openai', modelId: 'gpt-test', auth: 'oauth' },
            }
          : { ok: false, code: 'CAPABILITY_DENIED', reason: `sign in for ${profile}` },
  };

  it('refuses a live run when this runtime has no live models', async () => {
    const transport = setup(new ScriptedAgentAdapter({ turns: 1 }));
    const { runId, receipt } = await runOnce(transport, 'live');
    expect(runId).toBeNull();
    expect(receipt.error?.code).toBe('COMMAND_NOT_SUPPORTED');
  });

  it('pins the resolved model in run.started and hands it to the agent', async () => {
    const agent = new ManualAgent();
    const transport = setup(agent, { models: resolver });
    const { runId } = await runOnce(transport, 'live');
    const { events } = collect(transport, runId ?? '');
    await agent.started.wait();
    expect(agent.input?.mode).toBe('live');
    expect(agent.input?.model).toEqual({
      profile: 'model-a',
      provider: 'openai',
      modelId: 'gpt-test',
      auth: 'oauth',
    });
    agent.finish('failed');
    await waitForProjection(transport, runId ?? '', settled);
    await Promise.resolve();
    const started = events.find((e) => e.type === 'run.started');
    expect(started?.type === 'run.started' && started.payload.modelProfiles).toEqual([
      { profile: 'model-a', provider: 'openai', modelId: 'gpt-test', auth: 'oauth' },
    ]);
  });

  it('names the profile that cannot run live, and starts nothing', async () => {
    const input = buildRunRequest(request({ mode: 'live', choice: { modelProfile: 'model-b' } }));
    const agent = new ManualAgent();
    const transport = setup(agent, { models: resolver });
    const { runId, receipt } = await transport.startRun(input);
    expect(runId).toBeNull();
    expect(receipt.error).toEqual({
      code: 'CAPABILITY_DENIED',
      message: 'model-b: sign in for model-b',
    });
    expect(agent.input).toBeNull();
  });

  it('an external agent needs no Pi model unless its optional advisor uses one', async () => {
    const start = (advisor: boolean) => {
      const body = buildRunRequest(
        request({
          mode: 'live',
          choice: { modelProfile: 'model-b', externalAgent: { agentId: 'agy' } },
        }),
        { advisor: advisor ? { modelProfile: 'model-b' } : null },
      );
      return setup(new ManualAgent(), {
        models: resolver,
        admitExternalAgents: () => ({ writer: false }),
      }).startRun(body);
    };
    expect((await start(false)).runId).not.toBeNull();
    expect((await start(true)).receipt.error).toEqual({
      code: 'CAPABILITY_DENIED',
      message: 'model-b: sign in for model-b',
    });
  });
});

describe('external agent driver host', () => {
  const models: ModelResolver = {
    resolve: (profile) => ({
      ok: true,
      snapshot: { profile, provider: 'openai', modelId: 'gpt-test', auth: 'oauth' },
    }),
  };
  const sessionHarness = { profileId: 'session', revision: 1 };
  const snapshot = (permissionPolicies: ToolPermissionPolicy[]): EffectiveHarnessSnapshot => ({
    binding: sessionHarness,
    snapshotHash: 'a'.repeat(64),
    piVersion: '1.3.0',
    policyRevision: 1,
    policy: 'trusted-native',
    resources: [],
    allowedTools: [],
    tools: [],
    diagnostics: [],
    permissionPolicies,
  });
  const once: ExternalPermissionOption[] = [
    { optionId: 'yes', kind: 'allow_once' },
    { optionId: 'no', kind: 'reject_once' },
  ];
  const always: ExternalPermissionOption[] = [...once, { optionId: 'ever', kind: 'allow_always' }];
  const execute = (
    toolCallId: string,
    command: string,
    options = once,
  ): ExternalPermissionRequest => ({
    toolCallId,
    kind: 'execute',
    command,
    paths: [],
    options,
    rawInput: { command },
  });
  const terminalExit = { exitCode: 0, signal: null };
  const terminalRunner = () =>
    vi.fn<NonNullable<FileTools['startExternalTerminal']>>(async (_input, _cancel, authorize) => {
      authorize({ worktreeId: 'worktree_terminal', fingerprint: 'b'.repeat(64) } as CommandPlan);
      return {
        output: () => ({ output: '', truncated: false, exitStatus: terminalExit }),
        waitForExit: async () => terminalExit,
        kill: async () => {},
      };
    });

  async function external(
    options: {
      permissionMode?: PermissionMode;
      rules?: ToolPermissionPolicy[];
      deps?: Partial<CoordinatorDeps>;
      sessionId?: string;
    } = {},
  ) {
    const started = new Gate();
    const done = new Gate();
    let settlement: AgentSettlement = { outcome: 'succeeded' };
    const starts: { input: AgentStartInput; host: AgentHost }[] = [];
    const store = new InMemoryRunStore();
    const clock = new FakeClock();
    const coordinator = new Coordinator({
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      store,
      models,
      admitExternalAgents: () => ({ writer: true }),
      harnesses: { resolve: () => snapshot(options.rules ?? []) },
      agents: {
        start: async (input, host) => {
          starts.push({ input, host });
          if (!input.agent.externalAgentId)
            return new ScriptedAgentAdapter({ turns: 1 }).start(input, host);
          started.open();
          return {
            cancel: async () => done.open(),
            waitForSettlement: async () => {
              await done.wait();
              return settlement;
            },
          };
        },
      },
      ...options.deps,
    });
    const body = buildRunRequest(
      request({
        commandId: 'start_external',
        mode: 'live',
        choice: { modelProfile: 'model-a', externalAgent: { agentId: 'fixture-agent' } },
        ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      }),
    );
    const { runId, receipt } = coordinator.startRun(body, undefined, { sessionHarness });
    if (!runId)
      throw new Error(`the external fixture run did not start: ${receipt.error?.message}`);
    await Promise.race([
      started.wait(),
      waitForProjection(new InProcessTransport(coordinator), runId, settled).then((p) => {
        throw new Error(`the run ended before the external agent started: ${p.statusReason}`);
      }),
    ]);
    const first = starts.find((start) => start.input.agent.externalAgentId);
    if (!first) throw new Error('the external agent did not start');
    const projection = () => coordinator.getSnapshot(runId).projection;
    return {
      coordinator,
      clock,
      runId,
      starts,
      host: first.host,
      input: first.input,
      events: () => store.readEvents(runId, 0),
      projection,
      store,
      settle: (next: AgentSettlement) => {
        settlement = next;
        done.open();
      },
      ended: () => waitForProjection(new InProcessTransport(coordinator), runId, settled),
      resolve: async (decision: 'approve' | 'reject', scope?: 'once' | 'conversation') => {
        const approval = await vi.waitFor(
          () => {
            const pending = Object.values(projection().approvals).find(
              (item) => item.status === 'pending',
            );
            if (!pending) throw new Error('no approval is pending');
            return pending;
          },
          { timeout: 10_000 },
        );
        const receipt = coordinator.submit({
          schemaVersion: '0.1',
          commandId: `resolve_${approval.approvalId}`,
          runId,
          type: 'resolve_approval',
          expectedControlRevision: projection().controlRevision,
          payload: {
            approvalId: approval.approvalId,
            decision,
            subjectVersionId: approval.subjectVersionIds[0] ?? '',
            ...(scope ? { scope } : {}),
          },
        });
        expect(receipt.status).toBe('applied');
        return approval;
      },
    };
  }
  it('accepts private child evidence only for the active call and a reported participant', async () => {
    const s = await external();
    const { modelCallId } = await s.host.prepareModelRequest();
    const { executionId } = s.input;
    const inspect = (agent: number) =>
      s.coordinator.getExternalAgentDetail(s.runId, executionId, agent);
    const report = (id: string, agent: number, text: string) =>
      s.host.reportExternalAgentDetail?.(id, agent, {
        authority: 'driver_reported',
        task: { text, truncated: false },
        reply: null,
        tools: { items: [], truncated: false },
      });
    await s.host.modelRequestDispatched!(modelCallId);
    await report(modelCallId, 1, 'unlinked');
    await s.host.reportExternalCollaboration?.({
      kind: 'agent',
      agent: 1,
      parent: 0,
      origin: 'agent',
      state: 'running',
    });
    await report('another-call', 1, 'stale');
    expect(inspect(1)).toBeNull();
    expect(inspect(2)).toBeUndefined();
    await report(
      modelCallId,
      1,
      'Private task /tmp/private.txt token=hidden C:/Users/test/private.txt xoxb-1234-5678-secret',
    );
    expect(inspect(1)?.task?.text).toContain('Private task');
    expect(inspect(1)?.task?.text).not.toMatch(/private.txt|hidden|xoxb-1234/);
    expect(JSON.stringify([s.events(), s.projection()])).not.toContain('Private task');
    const [body] = s.store.listTierBBodies(s.runId);
    if (!body) throw new Error('Expected a private evidence body');
    expect(s.coordinator.getArtifactText(s.runId, body.id)).toBeNull();
    await report(modelCallId, 1, 'replacement');
    expect(inspect(1)?.task?.text).toContain('Private task');
    s.settle({ outcome: 'cancelled' });
    await s.ended();
    await report(modelCallId, 1, 'late');
    expect(inspect(1)).toBeNull();
  });

  it('records native plan changes once, only during their active prompt, without tool calls or public text', async () => {
    const s = await external();
    const { modelCallId } = await s.host.prepareModelRequest();
    const plan = (id: string, status: 'in_progress' | 'completed') =>
      s.host.reportExternalPlan?.(id, [{ title: 'Private plan step', status }]);
    await plan(modelCallId, 'in_progress');
    expect(s.projection().workPlans).toBeUndefined();
    await s.host.modelRequestDispatched!(modelCallId);
    await plan('other', 'in_progress');
    await plan(modelCallId, 'in_progress');
    await plan(modelCallId, 'in_progress');
    await plan(modelCallId, 'completed');
    const timeline = () => s.events().filter((event) => event.type === 'work_plan.updated');
    expect(timeline().map((event) => event.payload.revision)).toEqual([1, 2]);
    expect(s.store.getArtifactText(s.runId, timeline()[0]!.payload.bodyRef)).toContain(
      'in_progress',
    );
    expect(JSON.stringify(s.events())).not.toContain('Private plan step');
    expect(Object.keys(s.projection().toolCalls)).toEqual([]);
    s.settle({ outcome: 'cancelled' });
    await s.ended();
    await plan(modelCallId, 'in_progress');
    expect(timeline()).toHaveLength(2);
    expect(s.coordinator.getArtifactText(s.runId, timeline()[0]!.payload.bodyRef)).toContain(
      'in_progress',
    );
    expect(s.coordinator.getArtifactText(s.runId, timeline()[1]!.payload.bodyRef)).toContain(
      'completed',
    );
  });

  const answered = (events: RunEvent[]) =>
    events.flatMap((event) =>
      event.type === 'external.permission_answered' ? [event.payload] : [],
    );

  it("checks the person's deny rule before the mode, in auto too", async () => {
    const s = await external({
      permissionMode: 'auto',
      rules: [
        {
          default: 'ask',
          rules: [{ tool: 'run_command', action: 'deny', arguments: { command: 'rm -rf build' } }],
        },
      ],
    });
    const asked: PermissionMode[] = [];
    const policy = (mode: PermissionMode) => {
      asked.push(mode);
      return 'allow' as const;
    };
    expect(
      await s.host.answerExternalPermission?.(execute('ext_1', 'rm -rf build'), policy),
    ).toEqual({ outcome: 'rejected', optionId: 'no', basis: 'rule', mode: 'auto' });
    expect(asked).toEqual([]);
    expect(await s.host.answerExternalPermission?.(execute('ext_2', 'ls'), policy)).toEqual({
      outcome: 'allowed',
      optionId: 'yes',
      basis: 'mode',
      mode: 'auto',
    });
    expect(answered(s.events())).toMatchObject([
      { kind: 'execute', basis: 'rule', outcome: 'rejected', mode: 'auto' },
      { kind: 'execute', basis: 'mode', outcome: 'allowed', mode: 'auto' },
    ]);
    expect(JSON.stringify(s.events())).not.toContain('rm -rf build');
    s.settle({ outcome: 'cancelled' });
  });

  it.each([
    ['accept_checks', 'accept_edits'],
    ['legacy', 'auto'],
    ['ask', 'ask'],
  ] as const)('answers %s like %s', async (permissionMode, expected) => {
    const s = await external({ permissionMode });
    const asked: PermissionMode[] = [];
    const answer = await s.host.answerExternalPermission?.(execute('ext_1', 'ls'), (mode) => {
      asked.push(mode);
      return 'allow';
    });
    expect(asked).toEqual([expected]);
    expect(answer).toMatchObject({ outcome: 'allowed', basis: 'mode', mode: permissionMode });
    s.settle({ outcome: 'cancelled' });
  });

  it('asks on the approval card, offering the conversation scope only when the agent offers allow_always', async () => {
    const s = await external({ permissionMode: 'ask' });
    const ask = () => 'ask' as const;
    const first = s.host.answerExternalPermission?.(execute('ext_1', 'npm test'), ask);
    expect((await s.resolve('approve')).tool?.allowScopes).toEqual(['once']);
    expect(await first).toEqual({
      outcome: 'allowed',
      optionId: 'yes',
      basis: 'person',
      mode: 'ask',
    });
    const second = s.host.answerExternalPermission?.(execute('ext_2', 'npm test', always), ask);
    expect((await s.resolve('approve', 'conversation')).tool?.allowScopes).toEqual([
      'once',
      'conversation',
    ]);
    expect(await second).toEqual({
      outcome: 'allowed_always',
      optionId: 'ever',
      basis: 'person',
      mode: 'ask',
    });
    const third = s.host.answerExternalPermission?.(execute('ext_3', 'npm publish', always), ask);
    await s.resolve('reject');
    expect(await third).toEqual({
      outcome: 'rejected',
      optionId: 'no',
      basis: 'person',
      mode: 'ask',
    });
    expect(answered(s.events()).map((payload) => payload.outcome)).toEqual([
      'allowed',
      'allowed_always',
      'rejected',
    ]);
    expect(s.events().some((event) => event.type === 'tool.authorized')).toBe(false);
    expect(JSON.stringify(s.events())).not.toContain('npm publish');
    s.settle({ outcome: 'cancelled' });
  });

  it('offers only conversation approval when the agent cannot grant a single use', async () => {
    const s = await external({ permissionMode: 'ask' });
    const options = always.filter((option) => option.kind !== 'allow_once');
    const waiting = s.host.answerExternalPermission?.(
      execute('ext_1', 'npm test', options),
      () => 'ask',
    );
    const pending = await vi.waitFor(() => {
      const approval = Object.values(s.projection().approvals).find(
        (item) => item.status === 'pending',
      );
      if (!approval) throw new Error('no approval is pending');
      return approval;
    });
    expect(pending.tool?.allowScopes).toEqual(['conversation']);
    for (const scope of [undefined, 'once'] as const) {
      const receipt = s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: `wrong_${scope ?? 'implicit'}`,
        runId: s.runId,
        type: 'resolve_approval',
        expectedControlRevision: s.projection().controlRevision,
        payload: {
          approvalId: pending.approvalId,
          decision: 'approve',
          subjectVersionId: pending.subjectVersionIds[0]!,
          ...(scope ? { scope } : {}),
        },
      });
      expect(receipt.error?.code).toBe('SCHEMA_INVALID');
    }
    await s.resolve('approve', 'conversation');
    expect(await waiting).toMatchObject({
      outcome: 'allowed_always',
      optionId: 'ever',
      basis: 'person',
    });
    s.settle({ outcome: 'cancelled' });
  });

  it('never turns automatic permission into a persistent grant, even when it is the only option', async () => {
    const s = await external({ permissionMode: 'auto' });
    const auto = () => 'allow' as const;
    const answer = s.host.answerExternalPermission!;
    expect(await answer(execute('both', 'npm test', always), auto)).toMatchObject({
      outcome: 'allowed',
      optionId: 'yes',
      basis: 'mode',
    });
    const options = always.filter((option) => option.kind !== 'allow_once');
    const waiting = answer(execute('always', 'npm test', options), auto);
    await vi.waitFor(() => expect(Object.values(s.projection().approvals)).toHaveLength(1));
    expect((await s.resolve('reject')).tool?.allowScopes).toEqual(['conversation']);
    expect(await waiting).toMatchObject({ outcome: 'rejected', optionId: 'no' });
    s.settle({ outcome: 'cancelled' });
  });

  it('cancels a request without allow options and does not leave a tool pending', async () => {
    const s = await external({ permissionMode: 'auto' });
    const request = execute('no-allow', 'npm test', [{ optionId: 'never', kind: 'reject_always' }]);
    expect(await s.host.answerExternalPermission!(request, () => 'allow')).toEqual({
      outcome: 'cancelled',
    });
    expect(answered(s.events())).toMatchObject([{ outcome: 'cancelled' }]);
    expect(s.events().filter((e) => e.type === 'tool.blocked')).toMatchObject([
      { payload: { reason: 'tool_refused' } },
    ]);
    expect(s.projection().approvals).toEqual({});
    s.settle({ outcome: 'cancelled' });
  });

  it('answers cancelled, not a rejection by the person, when the card expires unanswered', async () => {
    const s = await external({ permissionMode: 'ask' });
    const waiting = s.host.answerExternalPermission?.(execute('ext_1', 'npm test'), () => 'ask');
    await vi.waitFor(
      () => {
        if (!Object.values(s.projection().approvals).some((item) => item.status === 'pending'))
          throw new Error('no approval is pending');
      },
      { timeout: 10_000 },
    );
    s.clock.advance(300_000);
    expect(await waiting).toEqual({ outcome: 'cancelled' });
    expect(answered(s.events())).toMatchObject([
      { kind: 'execute', basis: 'mode', outcome: 'cancelled', mode: 'ask' },
    ]);
    expect(
      s.events().flatMap((event) => (event.type === 'tool.blocked' ? [event.payload.reason] : [])),
    ).toEqual(['tool_timeout']);
    expect(s.events().find((event) => event.type === 'tool.blocked')?.payload).toMatchObject({
      errorCode: 'TARGET_TERMINAL',
    });
    s.settle({ outcome: 'cancelled' });
  });

  it('spends a single exact ACP terminal approval in the prompt that obtained it', async () => {
    const startExternalTerminal = terminalRunner();
    const recordedArgs: unknown[] = [];
    const s = await external({
      permissionMode: 'ask',
      deps: {
        files: { available: () => false, execute: async () => ({}), startExternalTerminal },
        evidence: {
          admitTierB: () => false,
          push: (ref) => {
            if (ref.kind === 'tool_args') recordedArgs.push(ref.args);
          },
        },
      },
    });
    const prompt = (): DecisionCancellation => ({ aborted: false, onCancel: () => () => {} });
    const current = prompt();
    const terminal = {
      command: 'node',
      args: ['fixture-script.js'],
      cwd: 'nested',
      env: { FIXTURE_VALUE: 'private-terminal-value' },
    };
    await expect(s.host.startExternalTerminal!(terminal, current)).rejects.toMatchObject({
      code: 'TARGET_TERMINAL',
    });
    const permit = await s.host.prepareModelRequest();
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    const permission = s.host.answerExternalPermission?.(
      { ...execute('terminal-permission', terminal.command), terminal, rawInput: terminal },
      () => 'ask',
      current,
    );
    const recorded = await s.resolve('approve');
    expect(await permission).toMatchObject({ outcome: 'allowed', basis: 'person' });
    const mismatched: [ExternalTerminalRequest, DecisionCancellation][] = [
      [{ ...terminal, cwd: '.' }, current],
      [{ ...terminal, args: ['another.js'] }, current],
      [{ ...terminal, env: {} }, current],
      [terminal, prompt()],
    ];
    for (const [request, scope] of mismatched) {
      await expect(s.host.startExternalTerminal!(request, scope)).rejects.toMatchObject({
        code: 'ACP_TERMINAL_PERMISSION_REQUIRED',
      });
    }
    const handle = await s.host.startExternalTerminal!(terminal, current);
    await expect(handle.waitForExit()).resolves.toEqual(terminalExit);
    await expect(s.host.startExternalTerminal!(terminal, current)).rejects.toMatchObject({
      code: 'ACP_TERMINAL_PERMISSION_REQUIRED',
    });
    expect(startExternalTerminal).toHaveBeenCalledTimes(1);
    expect(s.events().filter((event) => event.type === 'tool.authorized')).toMatchObject([
      { payload: { approvalId: recorded.approvalId, basis: { kind: 'approval' } } },
    ]);
    await s.host.reportExternalTool?.({
      toolCallId: 'terminal-permission',
      kind: 'execute',
      phase: 'started',
      rawInput: terminal,
    });
    const { env: _env, ...evidence } = terminal;
    expect(recordedArgs).toEqual([evidence, evidence]);
    expect(JSON.stringify(s.events())).not.toMatch(/fixture-script|private-terminal-value/);
    s.settle({ outcome: 'cancelled' });
  });

  it('allows a client terminal in auto unless a named command rule denies its arguments', async () => {
    const startExternalTerminal = terminalRunner();
    const s = await external({
      permissionMode: 'auto',
      rules: [
        {
          default: 'ask',
          rules: [
            { tool: 'run_command', action: 'deny', arguments: { command: 'node denied.js' } },
          ],
        },
      ],
      deps: { files: { available: () => false, execute: async () => ({}), startExternalTerminal } },
    });
    const permit = await s.host.prepareModelRequest();
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    const current = { aborted: false, onCancel: () => () => {} };
    const terminal = { command: 'node', cwd: '.', env: {} };
    await expect(
      s.host.startExternalTerminal!({ ...terminal, args: ['denied.js'] }, current),
    ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    const allowed = await s.host.startExternalTerminal!(
      { ...terminal, args: ['allowed.js'] },
      current,
    );
    await expect(allowed.waitForExit()).resolves.toEqual(terminalExit);
    expect(startExternalTerminal).toHaveBeenCalledTimes(1);
    expect(s.events().some((event) => event.type === 'approval.requested')).toBe(false);
    s.settle({ outcome: 'cancelled' });
  });

  it('honors an agent-required terminal approval in auto, including pending, declined and expired requests', async () => {
    const startExternalTerminal = terminalRunner();
    const s = await external({
      permissionMode: 'auto',
      deps: { files: { available: () => false, execute: async () => ({}), startExternalTerminal } },
    });
    const permit = await s.host.prepareModelRequest();
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    const current = { aborted: false, onCancel: () => () => {} };
    const declined = { command: 'node', args: ['declined.js'], cwd: '.', env: {} };
    const ask = (id: string, terminal: ExternalTerminalRequest) =>
      s.host.answerExternalPermission!(
        { ...execute(id, terminal.command), terminal },
        () => 'ask',
        current,
      );
    const pending = ask('declined-command', declined);
    await expect(s.host.startExternalTerminal!(declined, current)).rejects.toMatchObject({
      code: 'ACP_TERMINAL_PERMISSION_REQUIRED',
    });
    await s.resolve('reject');
    expect(await pending).toMatchObject({ outcome: 'rejected' });
    await expect(s.host.startExternalTerminal!(declined, current)).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
    });

    const expired = { ...declined, args: ['expired.js'] };
    const unanswered = ask('expired-command', expired);
    await vi.waitFor(() => {
      expect(s.events().filter((event) => event.type === 'approval.requested')).toHaveLength(2);
    });
    s.clock.advance(300_000);
    expect(await unanswered).toEqual({ outcome: 'cancelled' });
    await expect(s.host.startExternalTerminal!(expired, current)).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
    });

    const approved = { ...declined, args: ['approved.js'] };
    const accepted = ask('approved-command', approved);
    await s.resolve('approve');
    expect(await accepted).toMatchObject({ outcome: 'allowed' });
    await s.host.startExternalTerminal!(approved, current);
    await expect(s.host.startExternalTerminal!(approved, current)).rejects.toMatchObject({
      code: 'ACP_TERMINAL_PERMISSION_REQUIRED',
    });
    expect(startExternalTerminal).toHaveBeenCalledTimes(1);
    s.settle({ outcome: 'cancelled' });
  });

  it("opens a card on the person's ask rule in auto, without consulting the mode", async () => {
    const s = await external({
      permissionMode: 'auto',
      rules: [
        {
          default: 'ask',
          rules: [{ tool: 'run_command', action: 'ask', arguments: { command: 'npm publish' } }],
        },
      ],
    });
    const asked: PermissionMode[] = [];
    const policy = (mode: PermissionMode) => {
      asked.push(mode);
      return 'allow' as const;
    };
    const waiting = s.host.answerExternalPermission?.(execute('ext_1', 'npm publish'), policy);
    expect((await s.resolve('approve')).tool?.allowScopes).toEqual(['once']);
    expect(await waiting).toEqual({
      outcome: 'allowed',
      optionId: 'yes',
      basis: 'person',
      mode: 'auto',
    });
    expect(asked).toEqual([]);
    const unanswered = s.host.answerExternalPermission?.(execute('ext_2', 'npm publish'), policy);
    await vi.waitFor(
      () => {
        if (!Object.values(s.projection().approvals).some((item) => item.status === 'pending'))
          throw new Error('no approval is pending');
      },
      { timeout: 10_000 },
    );
    s.clock.advance(300_000);
    expect(await unanswered).toEqual({ outcome: 'cancelled' });
    expect(answered(s.events())).toMatchObject([
      { basis: 'person', outcome: 'allowed' },
      { basis: 'rule', outcome: 'cancelled' },
    ]);
    expect(asked).toEqual([]);
    s.settle({ outcome: 'cancelled' });
  });

  it('shows form elicitation as a question card in auto', async () => {
    const s = await external({ permissionMode: 'auto' });
    const waiting = s.host.askExternalQuestion?.({
      key: 'login',
      questions: [{ id: 'region', kind: 'text', prompt: 'Private region question' }],
    });
    const request = await vi.waitFor(
      () => {
        const event = s.events().find((item) => item.type === 'user_input.requested');
        if (event?.type !== 'user_input.requested') throw new Error('no question card');
        return event.payload;
      },
      { timeout: 10_000 },
    );
    expect(s.projection().status).toBe('awaiting_user');
    expect(JSON.stringify(s.events())).not.toContain('Private region');
    const answers = [{ questionId: 'region', text: 'eu' }];
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'answer',
        runId: s.runId,
        type: 'answer_user',
        expectedControlRevision: s.projection().controlRevision,
        payload: {
          requestId: request.requestId,
          executionId: s.input.executionId,
          attemptNo: s.input.attemptNo,
          schemaHash: request.schemaHash,
          answers,
        },
      }).status,
    ).toBe('applied');
    expect(await waiting).toEqual({ outcome: 'answered', answers });
    expect(s.events().some((event) => event.type === 'tool.requested')).toBe(false);
    s.settle({ outcome: 'cancelled' });
  });

  it('takes the text of the last prompt as the answer and counts its usage once', async () => {
    const s = await external();
    expect(s.input.agent.allowedCollaborationTools).toEqual([]);
    await s.host.beforeExternalPrompt?.(true);
    const permit = await s.host.prepareModelRequest();
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    const usage = { inputTokens: 11, outputTokens: 7 };
    await s.host.observe({
      kind: 'model_completed',
      modelCallId: permit.modelCallId,
      text: 'The agent answer',
      usage,
    });
    s.host.reportExternalTurn?.({ ...usage, totalTokens: 18 });
    s.settle({ outcome: 'succeeded', finalTextModelCallId: permit.modelCallId });
    const projection = await s.ended();
    expect(projection.status).toBe('succeeded');
    const written = s
      .events()
      .flatMap((event) => (event.type === 'artifact.version_created' ? [event.payload] : []));
    expect(written.map((item) => s.store.getArtifactText(s.runId, item.artifactVersionId))).toEqual(
      ['The agent answer'],
    );
    expect(usageTotals(projection)).toMatchObject({ requests: 1, outputTokens: 7, unknown: 0 });
  });

  it('admits claim reports only during the ACP prompt that offered the bridge tool', async () => {
    const s = await external();
    const claim = { name: 'report_claims', args: { claims: [] } };
    expect(await s.host.invokeTool(claim)).toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_DENIED' },
    });
    const permit = await s.host.prepareModelRequest(undefined, { claimReportOffered: true });
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    expect(s.projection().claimReportOffered).toBe(true);
    expect(await s.host.invokeTool(claim)).toMatchObject({ ok: true });
    await s.host.observe({
      kind: 'model_completed',
      modelCallId: permit.modelCallId,
      text: 'ACP answer',
      usage: { inputTokens: null, outputTokens: null },
    });
    expect(await s.host.invokeTool(claim)).toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_DENIED' },
    });
    s.settle({ outcome: 'succeeded', finalTextModelCallId: permit.modelCallId });
    expect((await s.ended()).status).toBe('succeeded');
  });

  it.each([false, true])(
    'scopes screen proposals to an active ACP offer with the host flag %s',
    async (enabled) => {
      const s = await external({ deps: { screenProposals: enabled } });
      const call = {
        name: 'show_screens',
        args: {
          screens: [{ route: '/', focus: 'Header', reason: 'Shows the new title', files: [] }],
        },
      };
      const denied = { ok: false, error: { code: 'CAPABILITY_DENIED' } };
      const permit = await s.host.prepareModelRequest(undefined, { screenReportOffered: true });
      expect(await s.host.invokeTool(call)).toMatchObject(denied);
      await s.host.modelRequestDispatched?.(permit.modelCallId);
      expect(Boolean(s.projection().screenReportOffered)).toBe(enabled);
      expect(await s.host.invokeTool(call)).toMatchObject(enabled ? { ok: true } : denied);
      await s.host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text: 'ACP answer',
        usage: { inputTokens: null, outputTokens: null },
      });
      expect(await s.host.invokeTool(call)).toMatchObject(denied);
      s.settle({ outcome: 'succeeded', finalTextModelCallId: permit.modelCallId });
      expect((await s.ended()).status).toBe('succeeded');
    },
  );

  it('does not turn a failed ACP tool into a permission decision', async () => {
    const s = await external();
    await s.host.reportExternalTool?.({
      toolCallId: 'ext_failed',
      phase: 'finished',
      kind: 'read',
      outcome: 'failed',
    });
    const finished = s.events().find((event) => event.type === 'tool.finished');
    expect(finished?.payload).toMatchObject({ error: 'tool_failed' });
    expect(finished?.payload).not.toHaveProperty('errorCode');
    expect(s.events().some((event) => event.type === 'tool.blocked')).toBe(false);
    s.settle({ outcome: 'failed' });
    await s.ended();
  });

  it('records agent-reported tools without their raw input, and an evidence failure changes nothing', async () => {
    const pushed: EvidenceRef[] = [];
    const s = await external({
      deps: {
        evidence: {
          push: (ref) => {
            pushed.push(ref);
            throw new Error('evidence store is down');
          },
          admitTierB: () => false,
        },
      },
    });
    const rawInput = { command: 'cat /home/u/secret.txt', cwd: '/home/u' };
    await s.host.reportExternalTool?.({
      toolCallId: 'ext_1',
      phase: 'requested',
      kind: 'execute',
      rawInput,
    });
    await s.host.reportExternalTool?.({ toolCallId: 'ext_1', phase: 'started', kind: 'execute' });
    await s.host.reportExternalTool?.({
      toolCallId: 'ext_1',
      phase: 'finished',
      kind: 'execute',
      outcome: 'succeeded',
      paths: ['/home/u/secret.txt'],
    });
    await s.host.reportExternalTool?.({ toolCallId: 'ext_2', phase: 'finished', kind: 'read' });
    await s.host.reportExternalTool?.({ toolCallId: 'ext_3', phase: 'started', kind: 'edit' });
    const tools = s.events().filter((event) => event.type.startsWith('tool.'));
    expect(tools.slice(0, 3).map((event) => [event.type, event.payload])).toMatchObject([
      ['tool.requested', { name: 'external_execute', validatedArgs: { kind: 'execute' } }],
      ['tool.started', { management: 'driver_reported' }],
      ['tool.finished', { error: null }],
    ]);
    expect(tools.map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.started',
      'tool.finished',
      'tool.requested',
      'tool.started',
      'tool.finished',
      'tool.requested',
      'tool.started',
    ]);
    expect(JSON.stringify(s.events())).not.toMatch(/secret|\/home\/u/);
    expect(pushed).toMatchObject([{ kind: 'tool_args', args: rawInput }]);
    const permit = await s.host.prepareModelRequest();
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    await s.host.observe({
      kind: 'model_completed',
      modelCallId: permit.modelCallId,
      text: 'Done',
      usage: { inputTokens: null, outputTokens: null },
    });
    s.settle({ outcome: 'succeeded', finalTextModelCallId: permit.modelCallId });
    const projection = await s.ended();
    expect(projection.status).toBe('succeeded');
    expect(
      Object.values(projection.effects).filter((effect) => effect.status === 'admitted'),
    ).toEqual([]);
  });

  it('goes on when the restore point before a prompt cannot be taken', async () => {
    const captured: unknown[][] = [];
    const s = await external({
      deps: {
        files: {
          available: () => false,
          execute: async () => ({}),
          captureDirectBoundary: async (...args) => {
            captured.push(args);
            throw new Error('git is unavailable');
          },
        },
      },
    });
    await expect(s.host.beforeExternalPrompt?.(true)).resolves.toBeUndefined();
    await expect(s.host.beforeExternalPrompt?.(false)).resolves.toBeUndefined();
    expect(captured).toEqual([
      [s.runId, s.input.executionId, true],
      [s.runId, s.input.executionId, false],
    ]);
    expect(s.projection().executions[s.input.executionId]?.status).toBe('active');
    s.settle({ outcome: 'cancelled' });
  });

  it('counts a follow-up directive as delivered only when its prompt is sent', async () => {
    const s = await external();
    const status = () => Object.values(s.projection().directives)[0]?.status;
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        runId: s.runId,
        commandId: 'follow_up',
        type: 'steer',
        payload: {
          targetExecutionId: s.input.executionId,
          text: 'Also update the changelog.',
          delivery: 'next_request',
        },
      }).status,
    ).not.toBe('rejected');
    expect(status()).toBe('queued');
    const permit = await s.host.prepareModelRequest();
    expect(permit.directives.map((directive) => directive.text)).toEqual([
      'Also update the changelog.',
    ]);
    expect(status()).toBe('attached_to_request');
    await s.host.modelRequestDispatched?.(permit.modelCallId);
    expect(status()).toBe('delivered');
    s.settle({ outcome: 'cancelled' });
  });
});

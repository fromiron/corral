import {
  type AgentHost,
  type AgentStartInput,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  HarnessResolutionError,
  type McpToolRef,
  ROLE_SKILLS_MINIMAL_BINDING,
  type StartRunRequest,
} from '@corral/contracts';
import { agentConfig, FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import { Coordinator, type HarnessResolver, InMemoryRunStore, sha256Hex } from '../src/index.ts';
import { docsEcho, docsEdit, roleMcpCases } from './harness-role-mcp-cases.ts';

const bound = { profileId: 'work', revision: 2 };
const sessionId = 'session_fixture';
const denied = { runId: null, receipt: { error: { code: 'CAPABILITY_DENIED' } } };

function snapshot(names: string[], servers: string[]): EffectiveHarnessSnapshot {
  return {
    binding: bound,
    policy: 'trusted-native',
    piVersion: '1.3.0',
    policyRevision: 1,
    snapshotHash: sha256Hex(canonicalJson({ names, servers })),
    projectTools: {
      projectId: 'project',
      revision: 1,
      hash: sha256Hex('project'),
      mcpServerIds: servers,
      checkIds: [],
      lspServerIds: [],
    },
    allowedTools: names,
    resources: [],
    tools: [],
    diagnostics: [],
  };
}

function worker(picks?: McpToolRef[], hasBinding = true) {
  const definition = runRequest();
  if (hasBinding) definition.main.harness = bound;
  if (picks !== undefined) definition.main.mcpTools = picks;
  return definition;
}

function setup(
  resolve?: HarnessResolver['resolve'],
  terminationMode: 'normal' | 'unconfirmed' = 'normal',
) {
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  const started = new Gate();
  const ended = new Gate();
  const stop = new Gate();
  let execution!: { host: AgentHost; input: AgentStartInput };
  const startAgent = vi.fn(async (input: AgentStartInput, host: AgentHost) => {
    execution = { input, host };
    started.open();
    return {
      cancel: async () => stop.open(),
      waitForSettlement: async () => {
        await stop.wait();
        return { outcome: 'cancelled' as const, terminationMode };
      },
    };
  });
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    agents: { start: startAgent },
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' },
      }),
    },
    ...(resolve ? { harnesses: { resolve, checkMcpTool: async () => {} } } : {}),
    onRunEnded: () => ended.open(),
    runtimeRecovery: { confirm: async () => {} },
  });
  return {
    store,
    stop,
    ended,
    startAgent,
    coordinator,
    start: (definition: StartRunRequest, options: Partial<StartRunRequest> = {}) =>
      coordinator.startRun({
        ...definition,
        commandId: 'start',
        mode: 'live',
        sessionId,
        ...options,
        options: { ...definition.options, mode: options.mode ?? 'live' },
      }),
    execution: async () => {
      await started.wait();
      return execution;
    },
  };
}

describe('MCP selection at run start', () => {
  it('admits only the bound discovery helper and still refuses an unpicked native tool', async () => {
    const names = Array.from({ length: 16 }, (_, i) => 'mcp__docs__read_' + i);
    const effective = snapshot(names, ['docs']);
    const s = setup(() => effective);
    expect(s.start(worker()).receipt.error).toBeUndefined();
    const { host } = await s.execution();
    try {
      await host.reportHarness!({
        ok: true,
        snapshotHash: effective.snapshotHash,
        diagnostics: [],
        tools: [
          {
            source: 'extension:pi-tool-search@1.3.0',
            name: 'tool_search',
            schemaHash: sha256Hex('search'),
            exposure: 'model-only',
            sideEffect: 'none',
          },
          {
            source: 'extension:pi-mcp@1.3.0',
            name: names[0]!,
            schemaHash: sha256Hex('read'),
            exposure: 'deferred',
            sideEffect: 'none',
          },
        ],
      });
      expect(
        await host.authorizeTool!({ name: 'tool_search', args: { query: 'read', limit: 1 } }),
      ).toMatchObject({ ok: true });
      expect(await host.authorizeTool!({ name: 'mcp__docs__unpicked', args: {} })).toMatchObject({
        ok: false,
      });
    } finally {
      s.stop.open();
    }
  });

  it.each(roleMcpCases)('$title', async (row) => {
    const definition = worker(row.picks, row.binding !== 'none');
    const role = definition.main;
    const effective = snapshot(row.offered ?? [], row.servers ?? []);
    if (row.binding === 'strict') effective.policy = 'strict';
    const resolve = vi.fn<HarnessResolver['resolve']>(() => {
      if (row.problem) {
        const error = new HarnessResolutionError(null, {
          purpose: 'main',
          tools: row.picks!.map((ref) => ({ ...ref, reason: row.problem! })),
        });
        error.message = 'private resolver details: https://example.invalid/token?key=secret';
        throw error;
      }
      return effective;
    });
    const s = setup(resolve);
    const result = s.start(definition);
    const bypass = row.binding === 'none' && !row.picks?.length;
    if (bypass) expect(resolve).not.toHaveBeenCalled();
    else
      expect(resolve).toHaveBeenCalledExactlyOnceWith(role.harness, role, {
        sessionId,
        ...(role.harness ? { projectLead: true } : {}),
      });
    if (row.problem) {
      expect(result).toMatchObject(denied);
      const message = result.receipt.error!.message;
      expect(message).not.toContain(role.name);
      expect(message).toContain('MCP');
      expect(message).toContain(row.problem);
      expect(message).not.toContain(row.picks![0]!.name);
      expect(message).not.toContain('secret');
      expect(s.startAgent).not.toHaveBeenCalled();
      expect(s.store.listRuns()).toEqual([]);
      return;
    }
    expect(result.receipt.error).toBeUndefined();
    const { input } = await s.execution();
    expect(input.agent.mcpTools).toEqual(row.picks);
    expect(input.harness).toEqual(bypass ? undefined : effective);
    expect(s.store.getRun(input.runId)!.snapshot.harnesses).toEqual(
      bypass ? undefined : { main: effective },
    );
    s.stop.open();
  });

  it.each([
    { title: 'empty selection retaining a tool', picks: [], names: [docsEcho.name], servers: [] },
    { title: 'empty selection retaining a server', picks: [], names: [], servers: ['docs'] },
    {
      title: 'additional same-server tool',
      picks: [docsEcho],
      names: [docsEcho.name, docsEdit.name],
      servers: ['docs'],
    },
    {
      title: 'generic resource access',
      picks: [docsEcho],
      names: [docsEcho.name, 'read_mcp_resource'],
      servers: ['docs'],
    },
    {
      title: 'additional server',
      picks: [docsEcho],
      names: [docsEcho.name],
      servers: ['docs', 'other'],
    },
    {
      title: 'missing requested tool',
      picks: [docsEcho, docsEdit],
      names: [docsEcho.name],
      servers: ['docs'],
    },
    { title: 'missing requested server', picks: [docsEcho], names: [docsEcho.name], servers: [] },
  ])('rejects a mismatched resolver snapshot: $title', ({ picks, names, servers }) => {
    const s = setup(() => snapshot(names, servers));
    expect(s.start(worker(picks))).toMatchObject(denied);
    expect(s.startAgent).not.toHaveBeenCalled();
  });

  it.each([false, true])('refuses MCP under an implicit strict baseline (skills: %s)', (skills) => {
    const definition = worker([docsEcho], false);
    if (skills) definition.main.skills = [];
    const s = setup(() => ({
      ...snapshot([docsEcho.name], ['docs']),
      binding: ROLE_SKILLS_MINIMAL_BINDING,
      policy: 'strict',
    }));
    expect(s.start(definition)).toMatchObject(denied);
    expect(s.store.listRuns()).toEqual([]);
  });

  it('keeps the skill-only baseline when the MCP list is empty', async () => {
    const definition = worker([], false);
    definition.main.skills = [];
    const effective = {
      ...snapshot([], []),
      binding: ROLE_SKILLS_MINIMAL_BINDING,
      policy: 'strict' as const,
    };
    const s = setup(() => effective);
    expect(s.start(definition).receipt.error).toBeUndefined();
    expect((await s.execution()).input.harness).toEqual(effective);
    s.stop.open();
  });

  it('refuses meeting MCP picks but keeps an empty meeting selection off the SDK', () => {
    const meeting = { sessionId, roundId: 'round', participantId: 'worker' };
    const resolve = vi.fn(() => snapshot([docsEcho.name], ['docs']));
    const s = setup(resolve);
    const candidate = worker([docsEcho], false);
    candidate.main.allowedCollaborationTools = [];
    expect(s.start(candidate, { meeting })).toMatchObject(denied);
    expect(resolve).not.toHaveBeenCalled();
    const none = worker([], false);
    none.main.allowedCollaborationTools = [];
    const empty = s.start(none, { commandId: 'empty', meeting });
    expect(empty.receipt.error).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
    s.stop.open();
  });

  it.each([{ picks: [] }, { picks: [docsEcho] }])(
    'refuses an advisor with a configured MCP profile ($picks)',
    ({ picks }) => {
      const definition = runRequest({
        advisor: agentConfig({
          name: 'Advisor',
          harness: bound,
          mcpTools: picks,
          allowedCollaborationTools: [],
        }),
      });
      const resolve = vi.fn(() =>
        snapshot(
          picks.map((p) => p.name),
          picks.length ? ['docs'] : [],
        ),
      );
      const s = setup(resolve);
      expect(s.start(definition)).toMatchObject(denied);
      expect(resolve).not.toHaveBeenCalled();
      expect(s.startAgent).not.toHaveBeenCalled();
    },
  );

  it('does not grant the advisor any of the main agent’s MCP tools', async () => {
    const selected = worker([docsEcho]);
    selected.advisor = agentConfig({ name: 'Advisor', allowedCollaborationTools: [] });
    const effective = snapshot([docsEcho.name], ['docs']);
    const resolve = vi.fn(() => effective);
    const s = setup(resolve);
    const result = s.start(selected);
    expect(result.receipt.error).toBeUndefined();
    const pinned = s.store.getRun(result.runId!)!.snapshot;
    expect(pinned.advisor).toBeDefined();
    expect(pinned.advisor?.mcpTools).toBeUndefined();
    expect(pinned.harnesses).toEqual({ main: effective });
    expect(resolve).toHaveBeenCalledTimes(1);
    s.stop.open();
  });

  it('an empty selection cannot call an unselected MCP tool', async () => {
    const empty = snapshot([], []);
    const s = setup(() => empty);
    expect(s.start(worker([])).receipt.error).toBeUndefined();
    const { host, input } = await s.execution();
    expect(s.store.getRun(input.runId)!.snapshot.harnesses).toEqual({ main: empty });
    await host.reportHarness!({
      ok: true,
      snapshotHash: empty.snapshotHash,
      tools: [],
      diagnostics: [],
    });
    const call = await host.authorizeTool({ name: docsEcho.name, args: {} });
    expect(call.ok).toBe(false);
    expect(s.store.readEvents(input.runId, 0)).toContainEqual(
      expect.objectContaining({
        type: 'tool.blocked',
        executionId: input.executionId,
        payload: expect.objectContaining({ toolCallId: call.toolCallId }),
      }),
    );
    s.stop.open();
  });

  it('rejects a changed MCP grant under an unchanged checkpoint hash', async () => {
    const effective = snapshot([], []);
    effective.policy = 'strict';
    const resolve = vi.fn(() => effective);
    const s = setup(resolve);
    expect(s.start(worker([])).receipt.error).toBeUndefined();
    const { host, input } = await s.execution();
    await host.reportHarness!({
      ok: true,
      snapshotHash: effective.snapshotHash,
      tools: [],
      diagnostics: [],
    });
    const context = { messages: [{ role: 'user', content: 'Request', timestamp: 1 }] };
    const saved = await host.checkpointContext!({
      version: 1,
      runtime: 'pi-sdk',
      piVersion: '1.3.0',
      context,
      contextHash: sha256Hex(canonicalJson(context)),
    });
    expect(saved).toBeTruthy();
    const [before] = await s.coordinator.runtimeCheckpoints(input.runId);
    expect(before!.blockers).not.toContain('resources_changed');
    resolve.mockReturnValue({ ...effective, allowedTools: [docsEcho.name] });
    const [after] = await s.coordinator.runtimeCheckpoints(input.runId);
    expect(after!.blockers).toContain('resources_changed');
    s.stop.open();
  });

  it.each(['normal', 'unconfirmed'] as const)('records MCP stop: %s', async (terminationMode) => {
    const effective = snapshot([docsEcho.name], ['docs']);
    const s = setup(() => effective, terminationMode);
    expect(s.start(worker([docsEcho])).receipt.error).toBeUndefined();
    const { host, input } = await s.execution();
    await host.reportHarness!({
      ok: true,
      snapshotHash: effective.snapshotHash,
      tools: [
        {
          source: 'extension:pi-mcp@1.3.0',
          name: docsEcho.name,
          schemaHash: sha256Hex('echo'),
          exposure: 'direct',
          sideEffect: 'none',
          annotations: { readOnlyHint: true },
        },
      ],
      diagnostics: [],
    });
    const call = await host.authorizeTool({ name: docsEcho.name, args: {} });
    expect(call.ok).toBe(true);
    await host.beginNativeTool!(call.toolCallId, sha256Hex(canonicalJson({})));
    const effectId = s.store.getRun(input.runId)!.projection.toolCalls[call.toolCallId]!.effectId;
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop',
      runId: input.runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
    await s.ended.wait();
    await expect(host.finishNativeTool!(call.toolCallId, 'succeeded')).rejects.toThrow();
    const events = s.store.readEvents(input.runId, 0);
    const settled = events.filter(
      (e) => e.type === 'effect.settled' && e.payload.effectId === effectId,
    );
    const finished = events.filter(
      (e) => e.type === 'tool.finished' && e.payload.toolCallId === call.toolCallId,
    );
    if (terminationMode === 'normal') {
      expect(settled).toMatchObject([{ payload: { outcome: 'cancelled' } }]);
      expect(finished).toMatchObject([
        { payload: { resultRef: null, error: 'tool_cancelled', errorCode: 'TARGET_TERMINAL' } },
      ]);
    } else {
      expect(settled).toMatchObject([{ payload: { outcome: 'unknown' } }]);
      expect(finished).toEqual([]);
    }
  });
});

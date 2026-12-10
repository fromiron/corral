import type { AgentHost, EffectiveHarnessSnapshot, ToolDescriptor } from '@corral/contracts';
import { FakeClock, Gate, linearCorral, SequentialIdFactory } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import type { CoordinatorDeps } from '../src/coordinator.ts';
import { Coordinator, InMemoryRunStore, withSessionAdvisor } from '../src/index.ts';

it.each(['auto', 'accept_checks', 'builtin'] as const)(
  'owned preview calls under %s use Coordinator effects and cannot request code or upload tools',
  async (selected) => {
    const permissionMode = selected === 'builtin' ? 'auto' : selected;
    const cleanup = new Gate();
    const closeRun = vi.fn(async () => cleanup.wait());
    const clock = new FakeClock(),
      started = new Gate(),
      done = new Gate(),
      store = new InMemoryRunStore();
    const names = ['preview_file', 'preview_app', 'preview_action'];
    const descriptors: ToolDescriptor[] = names.map((name) => ({
      source: 'corral',
      name,
      schemaHash: 'a'.repeat(64),
      exposure: 'direct',
      sideEffect: 'external',
    }));
    const harness: EffectiveHarnessSnapshot = {
      binding: { profileId: 'preview', revision: 1 },
      snapshotHash: 'b'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'trusted-native',
      resources: [],
      allowedTools: names,
      tools: descriptors,
      diagnostics: [],
    };
    const execute = vi.fn<NonNullable<CoordinatorDeps['previewTools']>['execute']>(
      async (input, _cancel, authorizeTarget) => {
        authorizeTarget?.('preview_one');
        if (input.name === 'preview_action')
          return {
            evidenceId: 'preview_evidence',
            result: { content: [{ type: 'text', text: 'unsaved private preview input' }] },
            recordedResult: { evidenceId: 'preview_evidence', epoch: 2 },
          };
        return { leaseId: 'preview_one', kind: 'service' };
      },
    );
    let host!: AgentHost;
    let ownedCopy = 'copy_one';
    const coordinator = new Coordinator({
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      store,
      files: { ownedWorktree: () => ownedCopy, available: () => true, execute: async () => ({}) },
      harnesses: { resolve: () => harness },
      permissionDefaults: () => ({ kind: 'worktree' }),
      previewTools: { execute, closeRun, closeExecution: async () => {} },
      agents: {
        start: async (_input, h) => {
          host = h;
          started.open();
          return {
            cancel: async () => done.open(),
            waitForSettlement: async () => {
              await done.wait();
              return { outcome: 'cancelled' as const };
            },
          };
        },
      },
    });
    const definition = linearCorral(['writer']),
      role = definition.roles[0]!;
    role.harness = harness.binding;
    role.allowedWorkTools = ['read_file', 'preview_file', 'preview_app', 'preview_action'];
    const result = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'preview_start',
      definition,
      mode: 'mock',
      sessionId: 'session_preview',
      ...(selected === 'builtin' ? {} : { permissionMode }),
    });
    if (!result.runId) throw new Error(result.receipt.error?.message);
    await started.wait();
    if (permissionMode === 'auto') {
      const original = coordinator.getSnapshot(result.runId).projection;
      const leaseId = 'preview_one';
      const at = '2026-12-07T00:00:00.000Z';
      expect(
        coordinator.observePreviewControl(result.runId, {
          type: 'preview.control_taken',
          payload: { leaseId, epoch: 1, at },
        }),
      ).toBe(true);
      expect(
        coordinator.observePreviewControl(result.runId, {
          type: 'preview.control_released',
          payload: { leaseId, epoch: 2, at, reason: 'returned', snapshotRef: 'snapshot_shared' },
        }),
      ).toBe(true);
      expect(
        coordinator.observePreviewControl(result.runId, {
          type: 'preview.control_released',
          payload: { leaseId, epoch: 2, at, reason: 'returned', snapshotRef: 'snapshot_shared' },
        }),
      ).toBe(false);
      const updated = coordinator.getSnapshot(result.runId).projection;
      expect(updated.status).toBe(original.status);
      expect(updated.controlRevision).toBe(original.controlRevision);
      expect(updated.previewControlIntervals).toEqual([
        {
          leaseId,
          takenEpoch: 1,
          startedAt: at,
          releasedEpoch: 2,
          endedAt: at,
          reason: 'returned',
          snapshotRef: 'snapshot_shared',
        },
      ]);
    }
    await host.reportHarness!({
      ok: true,
      snapshotHash: harness.snapshotHash,
      tools: descriptors,
      diagnostics: [],
    });
    expect(
      (
        await host.invokeTool(
          selected === 'auto'
            ? { name: 'preview_file', args: { path: 'index.html' } }
            : {
                name: 'preview_app',
                args: { operationId: 'command_one', port: 3000 },
              },
        )
      ).ok,
    ).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[0]).toMatchObject({
      runId: result.runId,
      attemptNo: 1,
      name: selected === 'auto' ? 'preview_file' : 'preview_app',
    });
    expect(
      store
        .readEvents(result.runId, 0)
        .some((event) => event.type === 'tool.finished' && event.payload.resultRef),
    ).toBe(true);
    const action = await host.invokeTool({
      name: 'preview_action',
      args: { leaseId: 'preview_one', tool: 'browser_snapshot', args: {} },
    });
    expect(action).toMatchObject({
      ok: true,
      result: { result: { content: [{ type: 'text', text: 'unsaved private preview input' }] } },
    });
    const finished = store
      .readEvents(result.runId, 0)
      .find(
        (event) => event.type === 'tool.finished' && event.payload.toolCallId === action.toolCallId,
      );
    if (finished?.type !== 'tool.finished' || !finished.payload.resultRef)
      throw new Error('Missing observed tool result');
    const evidence = store.getArtifactText(result.runId, finished.payload.resultRef);
    if (evidence === null) throw new Error('Missing preview evidence');
    expect(JSON.parse(evidence)).toEqual({
      evidenceId: 'preview_evidence',
      epoch: 2,
    });
    const authorizations = store
      .readEvents(result.runId, 0)
      .filter((e) => e.type === 'tool.authorized');
    expect(authorizations).toHaveLength(2);
    for (const event of authorizations) {
      expect(event.payload).toMatchObject({
        basis: {
          kind: 'mode',
          mode: permissionMode,
          source: selected === 'builtin' ? 'builtin' : 'request',
        },
        targetLease: 'preview_one',
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(event.payload).not.toHaveProperty('approvalId');
    }
    for (const args of [
      { leaseId: 'preview_one', tool: 'browser_run_code', args: { code: 'process.exit()' } },
      {
        leaseId: 'preview_one',
        tool: 'browser_take_screenshot',
        args: { filename: 'outside.png' },
      },
      { leaseId: 'preview_one', tool: 'browser_wait_for', args: { time: 20 } },
    ])
      expect((await host.invokeTool({ name: 'preview_action', args })).ok).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
    if (selected === 'accept_checks') {
      execute.mockImplementationOnce(async (_input, _cancel, grant) => {
        ownedCopy = 'copy_two';
        grant?.('preview_one');
        return {};
      });
      const stale = await host.invokeTool({
        name: 'preview_action',
        args: { leaseId: 'preview_one', tool: 'browser_snapshot', args: {} },
      });
      expect(stale).toMatchObject({
        ok: false,
        error: { code: 'CAPABILITY_DENIED', message: 'preview target changed' },
      });
      expect(
        store
          .readEvents(result.runId, 0)
          .find((e) => e.type === 'tool.finished' && e.payload.toolCallId === stale.toolCallId)
          ?.payload,
      ).toMatchObject({ error: 'tool_target_changed', errorCode: 'CAPABILITY_DENIED' });
    }
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'close_previews',
      runId: result.runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop preview' },
    });
    await vi.waitFor(() => expect(closeRun).toHaveBeenCalledWith(result.runId));
    expect(coordinator.getSnapshot(result.runId).projection.status).not.toBe('cancelled');
    cleanup.open();
    const runId = result.runId;
    await vi.waitFor(() =>
      expect(coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    );
  },
);

it('a team flow started under a session work style gives it only to a role that holds a command or preview tool and no work style of its own', () => {
  const session = { profileId: 'session-default', revision: 3 };
  const own = { profileId: 'writing', revision: 1 };
  const resolve = vi.fn((binding?: { profileId: string; revision: number }) => ({
    binding: binding ?? { profileId: 'role-skills-minimal', revision: 1 },
    snapshotHash: 'c'.repeat(64),
    piVersion: '1.3.0' as const,
    policyRevision: 1,
    policy: binding ? ('trusted-native' as const) : ('strict' as const),
    resources: [],
    allowedTools: [],
    tools: [],
    diagnostics: [],
  }));
  const clock = new FakeClock();
  const store = new InMemoryRunStore();
  const inner = linearCorral(['inner'], 'inner');
  inner.roles[0]?.allowedWorkTools.push('preview_action');
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    harnesses: { resolve },
    corrals: { getDefinition: (id, revision) => (id === 'inner' && revision === 1 ? inner : null) },
    agents: {
      start: async () => ({
        cancel: async () => {},
        waitForSettlement: () => new Promise(() => {}),
      }),
    },
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: {
          profile,
          provider: 'openai-codex',
          modelId: 'gpt-6-luna',
          auth: 'oauth',
          ...(profile === 'model-sealed' ? { workerIsolation: 'linux-bwrap' as const } : {}),
        },
      }),
    },
  });
  const team = () => {
    const definition = withSessionAdvisor(
      linearCorral(['builder', 'breaker', 'reader', 'sealed']),
      { modelProfile: 'model-a' },
    );
    const role = (id: string) => definition.roles.find((candidate) => candidate.id === id);
    for (const id of ['builder_role', 'breaker_role', 'sealed_role'])
      role(id)?.allowedWorkTools.push('run_command');
    Object.assign(role('breaker_role') ?? {}, { harness: own });
    Object.assign(role('sealed_role') ?? {}, { modelProfile: 'model-sealed' });
    const last = definition.nodes.find((node) => node.type === 'output');
    const toOutput = definition.controlEdges.find((edge) => edge.target === last?.id);
    if (last?.type !== 'output' || !toOutput) throw new Error('expected an output');
    definition.nodes.push({
      id: 'T',
      type: 'team',
      label: 'T',
      source: { kind: 'reference', corralId: 'inner', definitionRevision: 1 },
      inputBindings: [{ kind: 'task_output', name: 'previous', sourceNodeId: 'sealed' }],
    });
    Object.assign(toOutput, { target: 'T', targetPort: 'enter' });
    definition.controlEdges.push({
      id: 'to_output',
      source: 'T',
      sourcePort: 'next',
      target: last.id,
      targetPort: 'in',
    });
    last.inputBindings = [{ kind: 'task_output', name: 'previous', sourceNodeId: 'T' }];
    return definition;
  };
  const start = (commandId: string, mode: 'mock' | 'live', scope?: 'review_only') => {
    const definition = team();
    if (scope) definition.input.taskScope = scope;
    return coordinator.startRun(
      { schemaVersion: '0.1', commandId, definition, mode },
      undefined,
      undefined,
      {
        sessionHarness: session,
      },
    );
  };
  const pinned = (runId: string | null) =>
    Object.fromEntries(
      (store.getRun(runId ?? '')?.snapshot.definition.roles ?? []).map((role) => [
        role.id.replace(/^.*inner_role$/, 'inner_role'),
        role.harness ?? null,
      ]),
    );
  const live = start('flow_live', 'live');
  expect(live.receipt.error).toBeUndefined();
  expect(pinned(live.runId)).toEqual({
    builder_role: session,
    breaker_role: own,
    reader_role: null,
    sealed_role: null,
    inner_role: session,
    session_advisor: null,
  });
  const none = { builder_role: null, breaker_role: own, reader_role: null, sealed_role: null };
  expect(pinned(start('flow_mock', 'mock').runId)).toMatchObject({ ...none, inner_role: null });
  expect(pinned(start('flow_review', 'live', 'review_only').runId)).toMatchObject({
    ...none,
    inner_role: null,
  });
  expect(start('flow_live', 'live').runId).toBe(live.runId);
});

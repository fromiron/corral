import {
  type AgentHost,
  type EffectiveHarnessSnapshot,
  ROLE_SKILLS_MINIMAL_BINDING,
  type ToolDescriptor,
} from '@corral/contracts';
import { agentConfig, FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import type { CoordinatorDeps } from '../src/coordinator.ts';
import { Coordinator, InMemoryRunStore } from '../src/index.ts';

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
      permissionDefaults: () => ({}),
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
    const definition = runRequest(),
      role = definition.main;
    role.harness = harness.binding;
    role.allowedWorkTools = ['read_file', 'preview_file', 'preview_app', 'preview_action'];
    const result = coordinator.startRun({
      ...definition,
      commandId: 'preview_start',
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

it('only eligible live main agents inherit the session policy; explicit selections stay pinned', () => {
  const session = { profileId: 'session-default', revision: 3 };
  const own = { profileId: 'writing', revision: 1 };
  const resolve = vi.fn((binding?: { profileId: string; revision: number }) => ({
    binding: binding ?? ROLE_SKILLS_MINIMAL_BINDING,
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
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    harnesses: { resolve },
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
  const start = (
    commandId: string,
    config: Parameters<typeof agentConfig>[0] = {},
    mode: 'mock' | 'live' = 'live',
    reviewOnly = false,
  ) => {
    const req = runRequest({
      commandId,
      mode,
      main: agentConfig({ allowedWorkTools: ['run_command'], ...config }),
      advisor: agentConfig({ name: 'Advisor', allowedCollaborationTools: [] }),
    });
    if (reviewOnly) req.input.taskScope = 'review_only';
    const result = coordinator.startRun(req, undefined, { sessionHarness: session });
    expect(result.receipt.error).toBeUndefined();
    const pinned = store.getRun(result.runId!)!.snapshot;
    expect(pinned.advisor?.harness).toBeUndefined();
    return { runId: result.runId, harness: pinned.main.harness };
  };
  const live = start('command');
  expect(live.harness).toEqual(session);
  expect(start('direct', { harness: own }).harness).toEqual(own);
  expect(start('preview', { allowedWorkTools: ['preview_action'] }).harness).toEqual(session);
  expect(start('reader', { allowedWorkTools: ['read_file'] }).harness).toBeUndefined();
  expect(start('isolated', { modelProfile: 'model-sealed' }).harness).toBeUndefined();
  expect(start('mock', {}, 'mock').harness).toBeUndefined();
  expect(
    start('review', { allowedWorkTools: ['run_command'] }, 'live', true).harness,
  ).toBeUndefined();
  expect(start('command')).toEqual(live);
});

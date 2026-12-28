import type { AgentHost, AgentSettlement, ToolOutcome } from '@corral/contracts';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { expect, it, vi } from 'vitest';
import {
  Coordinator,
  executeOnce,
  InMemoryRunStore,
  InProcessTransport,
  ToolRefusal,
  ToolTerminationUnconfirmed,
  waitForProjection,
} from '../src/index.ts';

async function setup(
  termination: 'normal' | 'error',
  response: 'success' | 'error' | 'unconfirmed' | 'missing' = 'success',
  text = 'late file body',
) {
  const clock = new FakeClock(),
    entered = new Gate(),
    finish = new Gate(),
    release = new Gate();
  const store = new InMemoryRunStore();
  let cancelled = false;
  let pending!: Promise<ToolOutcome>;
  let agentHost!: AgentHost;
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    files: {
      available: () => true,
      execute: async (_input, cancellation) => {
        const off = cancellation.onCancel(() => {
          cancelled = true;
        });
        entered.open();
        await release.wait();
        off();
        if (response === 'error') throw new Error('late backend failure');
        if (response === 'missing')
          throw new ToolRefusal('TARGET_NOT_FOUND', 'the folder is unavailable');
        if (response === 'unconfirmed') throw new ToolTerminationUnconfirmed();
        return { text };
      },
    },
    agents: {
      start: async (_input, host) => {
        agentHost = host;
        pending = host.invokeTool({ name: 'read_file', args: { path: 'file.txt' } });
        return {
          cancel: async () => finish.open(),
          waitForSettlement: async (): Promise<AgentSettlement> => {
            await finish.wait();
            if (termination === 'error') throw new Error('worker disconnected');
            return { outcome: 'failed' };
          },
        };
      },
    },
  });
  const definition = runRequest();
  const role = definition.main;
  if (!role) throw new Error('missing role');
  role.allowedWorkTools = ['read_file'];
  role.allowedCollaborationTools = ['read_artifact'];
  const { runId } = coordinator.startRun({ ...definition, commandId: 'start' });
  if (!runId) throw new Error('run did not start');
  await entered.wait();
  return {
    clock,
    coordinator,
    store,
    runId,
    entered,
    finish,
    release,
    pending: () => pending,
    host: agentHost,
    cancelled: () => cancelled,
    transport: new InProcessTransport(coordinator),
  };
}
const drain = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

it('preserves a safe refusal code in tool history but does not expose generic backend errors', async () => {
  for (const response of ['missing', 'error'] as const) {
    const s = await setup('normal', response);
    s.release.open();
    const result = await s.pending();
    expect(result.ok).toBe(false);
    const call = Object.values(s.coordinator.getSnapshot(s.runId).projection.toolCalls)[0];
    const missing = response === 'missing';
    const code = missing ? 'TARGET_NOT_FOUND' : 'CAPABILITY_DENIED';
    expect(call).toMatchObject({
      errorCode: code,
      reason: missing ? 'tool_target_changed' : 'tool_failed',
    });
    expect(result).toMatchObject({
      error: { code, message: missing ? 'the folder is unavailable' : 'external tool failed' },
    });
    s.finish.open();
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
  }
});

it('admits only safe read_file pages without adding range arguments to other tools', async () => {
  const s = await setup('normal');
  try {
    s.release.open();
    await s.pending();
    const call = (args: Record<string, unknown>) =>
      s.host.invokeTool({ name: 'read_file', args: { path: 'file.txt', ...args } });
    for (const args of [{ offset: 8, limit: 8192 }, { offset: 0 }, { limit: 1 }])
      expect(await call(args)).toMatchObject({ ok: true });
    for (const args of [
      { offset: -1 },
      { offset: 0.5 },
      { limit: 0 },
      { limit: 8193 },
      { offset: '0' },
      { offset: Number.MAX_SAFE_INTEGER + 1 },
      { limit: 1, unknown: true },
    ])
      expect(await call(args)).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
  } finally {
    s.finish.open();
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
  }
});
it('checks each batch item, preserves partial failures and records only successful file reads', async () => {
  const done = new Gate();
  const started = new Gate();
  let host!: AgentHost;
  const store = new InMemoryRunStore();
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async (input, _cancel, grant) => {
        if (input.args.path === 'missing') throw new ToolRefusal('TARGET_NOT_FOUND', 'missing');
        grant?.();
        return {
          path: input.args.path,
          sha256: 'a'.repeat(64),
          text: '💡'.repeat(Number(input.args.limit)),
          offset: 0,
          nextOffset: input.args.limit,
        };
      },
    },
    agents: {
      start: async (_input, h) => {
        host = h;
        started.open();
        return {
          cancel: async () => done.open(),
          waitForSettlement: async () => {
            await done.wait();
            return { outcome: 'failed' as const };
          },
        };
      },
    },
  });
  const definition = runRequest();
  definition.main.allowedWorkTools = ['read_file', 'read_batch'];
  const { runId } = coordinator.startRun({ ...definition, commandId: 'batch' });
  if (!runId) throw new Error('batch role refused');
  await started.wait();
  try {
    const invoke = (items: unknown[]) => host.invokeTool({ name: 'read_batch', args: { items } });
    expect(await invoke(Array.from({ length: 9 }, () => ({ path: 'a' })))).toMatchObject({
      ok: false,
      error: { code: 'SCHEMA_INVALID' },
    });
    expect(await invoke([{ path: 'a', text: 'overwrite' }])).toMatchObject({ ok: false });
    const reply = await invoke([{ path: 'a' }, { path: 'missing' }, { query: 'a' }, { path: 'b' }]);
    expect(reply).toMatchObject({
      ok: true,
      result: {
        items: [
          { ok: true, nextOffset: 1024 },
          { ok: false, code: 'TARGET_NOT_FOUND' },
          { ok: false, code: 'CAPABILITY_DENIED' },
          { ok: true, nextOffset: 1024 },
        ],
      },
    });
    if (!reply.ok) throw Error('not readable');
    const events = store.readEvents(runId, 0);
    expect(
      events.filter((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'read_file'),
    ).toHaveLength(2);
    expect(
      events.some((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'list_files'),
    ).toBe(false);
    const big = await invoke(Array.from({ length: 8 }, (_, i) => ({ path: 'file' + i })));
    expect(big.ok).toBe(true);
    expect(utf8ToBytes(JSON.stringify(big)).length).toBeLessThanOrEqual(65536);
  } finally {
    done.open();
  }
});

it('counts repeated batches and permitted children once per call across replay and repair', async ({
  signal,
}) => {
  const replies: ToolOutcome[] = [];
  const dispatched: string[] = [];
  const ids = new SequentialIdFactory();
  let toolId = 0;
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: {
      next(kind) {
        if (kind === 'run') toolId = 0;
        return kind === 'tool_call' ? `tool_${++toolId}` : ids.next(kind);
      },
    },
    reviewWork: (work, { attemptId, target, criteriaVersionId }) => {
      const evidenceRefs = [target.artifactVersionId];
      const revise = work.round === 1;
      return {
        cancel() {},
        result: Promise.resolve({
          raw: {
            attemptId,
            criteriaVersionId,
            artifactVersionId: target.artifactVersionId,
            verdict: revise ? 'revise' : 'pass',
            summary: 'Check both lists.',
            evidenceRefs,
            findings: revise ? [{ criterion: 1, issue: 'Verify results.', evidenceRefs }] : [],
          },
          criteriaCount: 1,
          evidenceIds: evidenceRefs,
          outputTokens: revise ? 3 : null,
        }),
      };
    },
    files: {
      available: () => true,
      execute: async (input, _cancel, grant) => {
        if (input.args.query === 'missing') throw new ToolRefusal('TARGET_NOT_FOUND', 'missing');
        grant?.();
        dispatched.push(input.name);
        return { files: [{ path: 'a.ts' }] };
      },
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      reply: () => 'ok',
      script: async (_input, host) => {
        for (let i = 0; i < 2; i++) {
          replies.push(
            await host.invokeTool({
              name: 'read_batch',
              args: { items: [{ query: 'a' }, { path: 'forbidden.ts' }, { query: 'missing' }] },
            }),
          );
        }
        return null;
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const subscribe = transport.subscribe.bind(transport);
  transport.subscribe = (id, seq, handlers) =>
    subscribe(id, seq, {
      ...handlers,
      onEvent(event) {
        handlers.onEvent(event);
        handlers.onEvent(event);
      },
    });
  const request = runRequest();
  request.main.allowedWorkTools = ['read_batch', 'list_files'];
  request.reviewer = { modelProfile: 'reviewer' };
  request.options.reviewer = request.reviewer;
  request.options.maxContinuations = 1;
  const result = await executeOnce(
    transport,
    { brief: request.input.brief, choice: request.options.choice },
    'mock',
    {
      signal,
      waitForChange: async () => {},
      start: () => transport.startRun(request),
    },
  );
  expect(result).toMatchObject({
    status: 'succeeded',
    repairRounds: 1,
    modelCalls: 4,
    outputTokens: 7,
    unknownCalls: 1,
    inputTokens: null,
  });
  expect(replies).toHaveLength(4);
  for (const reply of replies)
    expect(reply).toMatchObject({
      ok: true,
      result: {
        items: [
          { ok: true, files: [{ path: 'a.ts' }] },
          { ok: false, code: 'CAPABILITY_DENIED' },
          { ok: false, code: 'TARGET_NOT_FOUND' },
        ],
      },
    });
  expect(dispatched).toEqual(['list_files', 'list_files', 'list_files', 'list_files']);
  expect(result.toolsExecuted.sort()).toEqual([
    'list_files',
    'read_batch',
    'submit_result',
    'write_artifact',
  ]);
  expect(result.toolStarts).toEqual({
    read_batch: 4,
    list_files: 8,
    write_artifact: 2,
    submit_result: 2,
  });
  expect(result.toolDispatches).toEqual({
    read_batch: 4,
    list_files: 4,
    write_artifact: 2,
    submit_result: 2,
  });
});

it('cancels an active batch page before it can deliver or start another item', async () => {
  const started = new Gate(),
    finished = new Gate(),
    done = new Gate();
  const clock = new FakeClock(),
    store = new InMemoryRunStore();
  const paths: unknown[] = [];
  let pending!: Promise<ToolOutcome>;
  const coordinator = new Coordinator({
    store,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async (input, cancel) => {
        paths.push(input.args.path);
        started.open();
        cancel.onCancel(() => finished.open());
        await finished.wait();
        return { path: input.args.path, text: 'late' };
      },
    },
    agents: {
      start: async (_input, host) => {
        pending = host.invokeTool({
          name: 'read_batch',
          args: { items: [{ path: 'a' }, { path: 'b' }] },
        });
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
  const definition = runRequest();
  definition.main.allowedWorkTools = ['read_file', 'read_batch'];
  const { runId } = coordinator.startRun({ ...definition, commandId: 'batch_cancel' });
  if (!runId) throw Error('batch run refused');
  await started.wait();
  await coordinator.submit({
    schemaVersion: '0.1',
    runId,
    commandId: 'cancel',
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'stop' },
  });
  expect(await pending).toMatchObject({ ok: false });
  expect(paths).toEqual(['a']);
  const final = await waitForProjection(
    new InProcessTransport(coordinator),
    runId,
    (p) => p.status === 'cancelled',
  );
  expect(Object.values(final.toolCalls).some((c) => c.resultRef)).toBe(false);
});

it('large tool results keep a scoped immutable source that can be read in ranges', async () => {
  const s = await setup('normal', 'success', '가🙂'.repeat(6000));
  try {
    s.release.open();
    const result = await s.pending();
    if (!result.ok) throw new Error(result.error.message);
    expect(result.result.contextSource).toEqual({ toolCallId: result.toolCallId });
    const first = await s.host.invokeTool({
      name: 'read_artifact',
      args: { toolCallId: result.toolCallId, limit: 128 },
    });
    expect(first).toMatchObject({ ok: true, result: { complete: false, nextOffset: 128 } });
    if (first.ok) expect(Array.from(String(first.result.text))).toHaveLength(128);
    const denied = await s.host.invokeTool({
      name: 'read_artifact',
      args: { toolCallId: 'tool_unowned' },
    });
    expect(denied.ok).toBe(false);
    expect(
      (
        await s.host.invokeTool({
          name: 'read_artifact',
          args: { toolCallId: result.toolCallId, limit: 9000 },
        })
      ).ok,
    ).toBe(false);
    vi.spyOn(s.store, 'getArtifactText').mockReturnValueOnce(null);
    const missing = await s.host.invokeTool({
      name: 'read_artifact',
      args: { toolCallId: result.toolCallId },
    });
    expect(missing).toMatchObject({
      ok: false,
      error: { code: 'TARGET_NOT_FOUND', message: 'original source unavailable' },
    });
    expect(
      s.store
        .readEvents(s.runId, 0)
        .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === missing.toolCallId),
    ).toMatchObject([{ payload: { error: 'tool_target_changed', errorCode: 'TARGET_NOT_FOUND' } }]);
  } finally {
    s.finish.open();
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
  }
});

it('file recovery reserves the idle Coordinator and cannot race an active or uncertain worker', async () => {
  const s = await setup('normal', 'unconfirmed');
  await expect(s.coordinator.withFileRestore(async () => 'must not run')).rejects.toThrow();
  s.release.open();
  await s.pending();
  s.finish.open();
  await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
  await expect(s.coordinator.withFileRestore(async () => 'must not run')).rejects.toThrow();
  const c = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: {
      start: async () => {
        throw new Error('must not start');
      },
    },
  });
  const entered = new Gate(),
    finish = new Gate();
  const restore = c.withFileRestore(async () => {
    entered.open();
    await finish.wait();
    return 'restored';
  });
  await entered.wait();
  expect(c.startRun(runRequest({ commandId: 'start_during_restore' })).receipt.error?.code).toBe(
    'RUN_ALREADY_ACTIVE',
  );
  await expect(c.withFileRestore(async () => 'duplicate')).rejects.toThrow();
  finish.open();
  expect(await restore).toBe('restored');
});

it('a core tool executes the authorized arguments once, even if its caller changes them', async () => {
  const started = new Gate(),
    done = new Gate();
  let host!: AgentHost;
  const paths: unknown[] = [];
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async (input) => {
        paths.push(input.args.path);
        return { text: 'fixture' };
      },
    },
    agents: {
      start: async (_input, value) => {
        host = value;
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
  const definition = runRequest();
  const role = definition.main;
  if (!role) throw new Error('reader role missing');
  role.allowedWorkTools = ['read_file'];
  const { runId } = coordinator.startRun({ ...definition, commandId: 'start' });
  if (!runId) throw new Error('run refused');
  await started.wait();
  try {
    const proposal = { name: 'read_file', args: { path: 'approved.txt' } };
    const authorization = await host.authorizeTool(proposal);
    expect(authorization.ok).toBe(true);
    proposal.args.path = 'changed.txt';
    expect((await host.executeTool(authorization.toolCallId)).ok).toBe(true);
    expect(
      coordinator.getSnapshot(runId).projection.toolCalls[authorization.toolCallId],
    ).toMatchObject({ phase: 'finished' });
    expect((await host.executeTool(authorization.toolCallId)).ok).toBe(false);
    expect(paths).toEqual(['approved.txt']);
  } finally {
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'fixture complete' },
    });
    done.open();
    await waitForProjection(
      new InProcessTransport(coordinator),
      runId,
      (p) => p.status === 'cancelled',
    );
  }
});

it('unconfirmed tool process termination settles unknown and prevents another Run', async () => {
  const s = await setup('normal', 'unconfirmed');
  s.release.open();
  expect((await s.pending()).ok).toBe(false);
  s.finish.open();
  await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
  const events = s.store.readEvents(s.runId, 0);
  const started = events.find((e) => e.type === 'tool.started');
  if (!started || started.type !== 'tool.started') throw new Error('missing tool effect');
  expect(
    events.find(
      (e) => e.type === 'effect.settled' && e.payload.effectId === started.payload.effectId,
    )?.payload,
  ).toMatchObject({ outcome: 'unknown' });
  expect(s.coordinator.startRun(runRequest({ commandId: 'another' })).runId).toBeNull();
});

it('normal and exceptional worker endings cancel and drain an owned tool before settling the execution', async () => {
  for (const termination of ['normal', 'error'] as const) {
    const s = await setup(termination);
    s.finish.open();
    await drain();
    expect(s.cancelled()).toBe(true);
    expect(
      s.store.readEvents(s.runId, 0).filter((e) => e.type === 'execution.settled'),
    ).toHaveLength(0);
    s.release.open();
    expect((await s.pending()).ok).toBe(false);
    await waitForProjection(s.transport, s.runId, (p) => p.status === 'failed');
    expect(
      s.store
        .readEvents(s.runId, 0)
        .some((e) => e.type === 'tool.finished' && e.payload.resultRef !== null),
    ).toBe(false);
  }
});
it('late success and error cannot settle an already unknown effect a second time', async () => {
  for (const response of ['success', 'error'] as const) {
    const s = await setup('normal', response);
    const started = s.store.readEvents(s.runId, 0).find((e) => e.type === 'tool.started');
    if (!started || started.type !== 'tool.started') throw new Error('missing effect');
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cancel',
      runId: s.runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
    await drain();
    s.clock.advance(10001);
    await drain();
    s.release.open();
    await s.pending();
    await drain();
    const settlements = s.store
      .readEvents(s.runId, 0)
      .filter(
        (e) => e.type === 'effect.settled' && e.payload.effectId === started.payload.effectId,
      );
    expect(settlements).toHaveLength(1);
    expect(settlements[0]?.payload).toMatchObject({ outcome: 'unknown' });
  }
});

it('omits contextSource when the effective harness restricts read_artifact', async () => {
  const started = new Gate(),
    done = new Gate();
  let host!: AgentHost;
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async () => ({
        path: 'source.ts',
        sha256: 'a'.repeat(64),
        tag: '1:abcd',
        offset: 1,
        nextOffset: null,
        totalLines: 10,
        complete: true,
        text: 'x'.repeat(2000),
      }),
    },
    harnesses: {
      resolve: () => ({
        binding: { profileId: 'restricted', revision: 1 },
        snapshotHash: 'b'.repeat(64),
        piVersion: '1.3.0',
        policyRevision: 1,
        policy: 'trusted-native',
        resources: [],
        allowedTools: ['read_file', 'read_hashline', 'write_artifact', 'submit_result'],
        tools: ['read_file', 'read_hashline', 'write_artifact', 'submit_result'].map((name) => ({
          source: 'corral' as const,
          name,
          schemaHash: 'a'.repeat(64),
          exposure: 'direct' as const,
          sideEffect: 'none' as const,
        })),
        diagnostics: [],
      }),
    },
    agents: {
      start: async (_input, value) => {
        host = value;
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
  const definition = runRequest();
  const role = definition.main;
  role.allowedWorkTools = ['read_file', 'write_file'];
  role.allowedCollaborationTools = ['read_artifact'];
  role.editingMode = 'hashline';
  role.harness = { profileId: 'restricted', revision: 1 };
  const startedRun = coordinator.startRun({ ...definition, commandId: 'start_restricted' });
  const { runId } = startedRun;
  if (!runId) throw new Error(startedRun.receipt.error?.message ?? 'run refused');
  await started.wait();
  try {
    await host.reportHarness!({
      ok: true,
      snapshotHash: 'b'.repeat(64),
      tools: ['read_file', 'read_hashline', 'write_artifact', 'submit_result'].map((name) => ({
        source: 'corral' as const,
        name,
        schemaHash: 'a'.repeat(64),
        exposure: 'direct' as const,
        sideEffect: 'none' as const,
      })),
      diagnostics: [],
    });
    for (const proposal of [
      { name: 'read_hashline', args: { path: 'source.ts' } },
      { name: 'read_file', args: { path: 'source.ts' } },
    ]) {
      const auth = await host.authorizeTool(proposal);
      expect(auth.ok).toBe(true);
      const exec = await host.executeTool(auth.toolCallId);
      if (!exec.ok) throw new Error('expected tool execution to succeed');
      expect(exec.result).not.toHaveProperty('contextSource');
    }
  } finally {
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_restricted',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'fixture complete' },
    });
    done.open();
    await waitForProjection(
      new InProcessTransport(coordinator),
      runId,
      (p) => p.status === 'cancelled',
    );
  }
});

it('admits only scoped structural reads and records a single graph authorization', async () => {
  const clock = new FakeClock(),
    store = new InMemoryRunStore(),
    entered = new Gate(),
    finish = new Gate();
  let host!: AgentHost;
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    store,
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async () => {
        throw Error('unexpected file edit or read');
      },
      async codeGraph(input, _cancel, dispatch) {
        dispatch();
        return { provenance: 'structural', items: [{ file: input.query.paths[0], name: 'total' }] };
      },
    },
    agents: {
      start: async (_input, h) => {
        host = h;
        entered.open();
        return {
          cancel: async () => finish.open(),
          waitForSettlement: async () => {
            await finish.wait();
            return { outcome: 'failed' as const };
          },
        };
      },
    },
  });
  const definition = runRequest();
  definition.main.allowedWorkTools = ['read_file', 'code_graph'];
  const { runId } = coordinator.startRun({ ...definition, commandId: 'graph' });
  if (!runId) throw new Error('structural tools rejected');
  await entered.wait();
  try {
    const invoke = (args: Record<string, unknown>) => host.invokeTool({ name: 'code_graph', args });
    for (const args of [
      { op: 'outline', paths: ['../file.ts'] },
      { op: 'outline', paths: ['skills/a/file.ts'] },
      { op: 'scan', paths: ['a.ts'], fix: true },
      { op: 'search', paths: ['a.ts'] },
    ])
      expect(await invoke(args)).toMatchObject({ ok: false });
    expect(await invoke({ op: 'calls', paths: ['a.ts'], query: 'total' })).toMatchObject({
      ok: true,
      result: { provenance: 'structural', items: [{ name: 'total' }] },
    });
    expect(
      store
        .readEvents(runId, 0)
        .filter((e) => e.type === 'tool.authorized')
        .map((e) => e.payload.target.tool),
    ).toEqual(['code_graph']);
  } finally {
    finish.open();
  }
});

it('authorizes recall once and withholds its query and excerpts from durable tool evidence', async () => {
  const done = new Gate(),
    ready = new Gate(),
    store = new InMemoryRunStore();
  let host!: AgentHost;
  const recall = vi.fn<NonNullable<import('../src/coordinator.ts').CoordinatorDeps['recall']>>(
    async (_id, _args, _cancel, grant) => {
      grant();
      return {
        trust: 'untrusted_reference',
        ranking: 'lexical',
        hits: [
          {
            source: 'answer',
            sessionId: 'past',
            runId: 'previous',
            sourceHash: 'a'.repeat(64),
            excerpt: 'privateAnswer',
          },
        ],
      };
    },
  );
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    recall,
    agents: {
      async start(_input, h) {
        host = h;
        ready.open();
        return {
          cancel: async () => done.open(),
          waitForSettlement: async () => {
            await done.wait();
            return { outcome: 'failed' as const };
          },
        };
      },
    },
  });
  const definition = runRequest();
  definition.main.allowedWorkTools = ['recall'];
  const { runId } = coordinator.startRun({
    ...definition,
    commandId: 'recall',
    sessionId: 'current',
  });
  expect(runId).toBeTruthy();
  if (!runId) throw Error('recall role rejected');
  await ready.wait();
  try {
    const invoke = (args: Record<string, unknown>) => host.invokeTool({ name: 'recall', args });
    expect(await invoke({ query: 'hiddenQuery', projectId: 'other' })).toMatchObject({
      ok: false,
      error: { code: 'SCHEMA_INVALID' },
    });
    const response = await invoke({ query: 'hiddenQuery' });
    expect(response).toMatchObject({ ok: true, result: { hits: [{ excerpt: 'privateAnswer' }] } });
    expect(recall).toHaveBeenCalledTimes(1);
    const events = store.readEvents(runId, 0);
    expect(
      events.filter((e) => e.type === 'tool.authorized').map((e) => e.payload.target.tool),
    ).toEqual(['recall']);
    const artifact = store.getArtifactText(runId, 'result_' + response.toolCallId);
    expect(artifact).toContain('previous');
    for (const secret of ['privateAnswer', 'hiddenQuery'])
      expect(JSON.stringify([events, artifact])).not.toContain(secret);
  } finally {
    done.open();
  }
});

it('authorizes ci_logs once, keeps what the model received and refuses it without a reader', async () => {
  for (const available of [true, false]) {
    const done = new Gate(),
      ready = new Gate(),
      store = new InMemoryRunStore();
    let host!: AgentHost;
    const log = {
      trust: 'untrusted_reference' as const,
      number: 12,
      headSha: 'a'.repeat(40),
      jobId: '50',
      step: 'Run tests',
      truncated: true,
      errorLines: [412],
      text: '412: Expected 1, received 2',
    };
    const ciLogs = vi.fn<NonNullable<import('../src/coordinator.ts').CoordinatorDeps['ciLogs']>>(
      async (_session, _request, _cancel, grant) => {
        grant();
        return log;
      },
    );
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      ...(available ? { ciLogs } : {}),
      agents: {
        async start(_input, h) {
          host = h;
          ready.open();
          return {
            cancel: async () => done.open(),
            waitForSettlement: async () => {
              await done.wait();
              return { outcome: 'failed' as const };
            },
          };
        },
      },
    });
    const definition = runRequest();
    definition.main.allowedWorkTools = ['ci_logs'];
    const { runId } = coordinator.startRun({
      ...definition,
      commandId: 'ci_logs',
      sessionId: 'current',
    });
    if (!runId) throw Error('ci_logs role rejected');
    await ready.wait();
    try {
      const invoke = (args: Record<string, unknown>) => host.invokeTool({ name: 'ci_logs', args });
      const response = await invoke({ jobId: '50' });
      if (!available) {
        expect(response).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
        continue;
      }
      expect(await invoke({ jobId: '50', repository: 'other/repo' })).toMatchObject({
        ok: false,
        error: { code: 'SCHEMA_INVALID' },
      });
      expect(response).toMatchObject({ ok: true, result: log });
      expect(ciLogs).toHaveBeenCalledTimes(1);
      expect(ciLogs.mock.calls[0]?.slice(0, 2)).toEqual(['current', { jobId: '50' }]);
      const authorized = store
        .readEvents(runId, 0)
        .filter((e) => e.type === 'tool.authorized')
        .map((e) => e.payload.target.tool);
      expect(authorized).toEqual(['ci_logs']);
      expect(JSON.parse(store.getArtifactText(runId, 'result_' + response.toolCallId)!)).toEqual(
        log,
      );
    } finally {
      done.open();
    }
  }
});

import {
  type AgentHost,
  type AgentSettlement,
  canonicalJson,
  type EvidenceRef,
  type EvidenceSink,
} from '@corral/contracts';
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
import { checkpointReferences } from '../src/context-checkpoint.ts';
import {
  Coordinator,
  canReadArtifactBody,
  compileDefinition,
  emptyProjection,
  exportRunArchive,
  forkResultsKept,
  InMemoryRunStore,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '../src/index.ts';

function setup(evidence?: EvidenceSink) {
  const store = new InMemoryRunStore();
  const hosts: AgentHost[] = [];
  const inner = new ScriptedAgentAdapter({
    turns: 1,
    appendNotes: false,
    script: async (input, host) => {
      if (input.inputs.some((part) => part.text === 'FAIL'))
        return { outcome: 'failed', error: 'fixture failure' };
      // A draft the step writes but does not submit.
      if (input.nodeId === 'writer' && input.inputs.some((part) => part.text === 'DRAFT'))
        await host.invokeTool({ name: 'write_artifact', args: { text: 'unsubmitted draft' } });
      if (input.nodeId === 'writer')
        await host.invokeTool({ name: 'read_document', args: { documentId: 'brief' } });
      return null;
    },
  });
  const coordinator = new Coordinator({
    store,
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    tools: { execute: async () => ({ text: 'document body' }) },
    ...(evidence ? { evidence } : {}),
    agents: {
      start: (input, host) => {
        hosts.push(host);
        return inner.start(input, host);
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  return { store, coordinator, transport, hosts };
}
/** The last completed submission of a node. */
function submitted(p: Awaited<ReturnType<typeof finish>>['p'], nodeId: string) {
  for (const id of [...(p.nodeExecutions[nodeId] ?? [])].reverse()) {
    const task = p.tasks[p.executions[id]?.taskId ?? ''];
    if (task?.status === 'completed') return task.submittedArtifactVersionIds;
  }
  return [];
}
function readingCorral(nodes: string[]) {
  const definition = linearCorral(nodes);
  definition.roles = definition.roles.map((role) => ({
    ...role,
    allowedWorkTools: [...(role.allowedWorkTools ?? []), 'read_document'],
  }));
  return definition;
}
async function finish(s: ReturnType<typeof setup>, commandId: string, brief: string) {
  const definition = readingCorral(['writer', 'editor']);
  definition.input.brief = brief;
  const result = s.coordinator.startRun({
    schemaVersion: '0.1',
    commandId,
    definition,
    mode: 'mock',
    sessionId: 'session_retention',
  });
  expect(result.runId).toBeTruthy();
  const p = await waitForProjection(s.transport, result.runId!, (p) => p.status === 'succeeded');
  return { runId: result.runId!, p };
}
describe('artifact body lifetime', () => {
  it('releases intermediate bodies after settlement while retaining provenance, step results and the final result', async () => {
    const s = setup();
    const { runId, p } = await finish(s, 'cmd_first', 'DRAFT');
    const final = p.output!.artifactVersionIds[0]!;
    const step = submitted(p, 'writer')[0]!;
    const old = Object.keys(p.artifacts).filter((id) => id !== final && id !== step);
    expect(old.length).toBeGreaterThan(0);
    for (const id of old) expect(s.store.getArtifactText(runId, id)).toBeNull();
    expect(s.store.getArtifactText(runId, final)).toBeTruthy();
    expect(s.store.getArtifactText(runId, step)).toBeTruthy();
    expect(s.coordinator.getArtifactText(runId, step)).toBeTruthy();
    expect(s.store.readEvents(runId, 0).some((e) => e.type === 'artifact.content_released')).toBe(
      true,
    );
    const archive = exportRunArchive(s.store, runId);
    if (archive.visibility !== 'public') throw new Error('public archive required');
    expect(archive.artifacts?.filter((item) => item.body === 'cleared')).toHaveLength(old.length);
    expect(JSON.stringify(archive)).not.toContain('unsubmitted draft');
    expect(Object.keys(s.coordinator.getSnapshot(runId).projection.artifacts)).toEqual(
      Object.keys(p.artifacts),
    );
  });
  it('keeps active operational bodies until cancellation and every execution settle', async () => {
    const store = new InMemoryRunStore();
    const entered = new Gate();
    const finish = new Gate();
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: {
        async start() {
          entered.open();
          return {
            cancel: async () => {},
            waitForSettlement: async () => {
              await finish.wait();
              return { outcome: 'cancelled' as const };
            },
          };
        },
      },
    });
    const transport = new InProcessTransport(coordinator);
    const { runId } = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_active',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    await entered.wait();
    store.putArtifactText(runId!, 'operational', 'needed by current execution');
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cmd_cancel',
      runId: runId!,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
    expect(store.getArtifactText(runId!, 'operational')).toBe('needed by current execution');
    expect(coordinator.getSnapshot(runId!).projection.status).toBe('cancelling');
    finish.open();
    await waitForProjection(transport, runId!, (p) => p.status === 'cancelled');
    expect(store.getArtifactText(runId!, 'operational')).toBeNull();
    expect(() => store.putArtifactText(runId!, 'operational', 'late')).toThrow();
  });
  it('a failed newer run does not discard the previous successful result or its step results', async () => {
    const s = setup();
    const first = await finish(s, 'cmd_first', 'first');
    const id = first.p.output!.artifactVersionIds[0]!;
    const step = submitted(first.p, 'writer')[0]!;
    const original = s.store.getArtifactText(first.runId, id);
    const definition = linearCorral(['writer']);
    definition.input.brief = 'FAIL';
    const failed = s.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_failed',
      definition,
      mode: 'mock',
      sessionId: 'session_retention',
    });
    await waitForProjection(s.transport, failed.runId!, (p) => p.status === 'failed');
    expect(s.store.getArtifactText(first.runId, id)).toBe(original);
    expect(s.store.getArtifactText(first.runId, step)).toBeTruthy();
    expect(s.coordinator.getConversationTurn(failed.runId!)?.answer).toBeNull();
  });
  it('accepts late usage on a settled run after a newer success without closing admission', async () => {
    const s = setup();
    const first = await finish(s, 'cmd_first', 'first');
    const host = s.hosts[0]!;
    const call = Object.values(first.p.modelCalls)[0]!;
    await finish(s, 'cmd_second', 'second');
    await host.observe({
      kind: 'model_completed',
      modelCallId: call.modelCallId,
      text: 'late text',
      usage: { inputTokens: 10, outputTokens: 10 },
    });
    const third = await finish(s, 'cmd_third', 'third');
    expect(third.p.status).toBe('succeeded');
    expect(
      s.store.getArtifactText(first.runId, first.p.output!.artifactVersionIds[0]!),
    ).toBeTruthy();
  });
  it("keeps the older run's output, step results, responses and tool results after a newer success", async () => {
    const s = setup({ push: () => {}, admitTierB: () => true });
    const first = await finish(s, 'cmd_first', 'first');
    const final = first.p.output!.artifactVersionIds[0]!;
    const step = submitted(first.p, 'writer')[0]!;
    const answer = s.store.getArtifactText(first.runId, final);
    const responses = Object.values(first.p.modelCalls).flatMap((c) =>
      c.responseRef ? [c.responseRef] : [],
    );
    const results = Object.values(first.p.toolCalls).flatMap((c) =>
      c.resultRef ? [c.resultRef] : [],
    );
    expect(responses.length).toBeGreaterThan(0);
    expect(results.length).toBeGreaterThan(0);
    await finish(s, 'cmd_second', 'second');
    const kept = s.coordinator.getSnapshot(first.runId).projection;
    expect(s.store.getArtifactText(first.runId, final)).toBe(answer);
    expect(s.coordinator.getArtifactText(first.runId, step)).toBeTruthy();
    for (const id of [final, step, ...responses, ...results]) {
      expect(canReadArtifactBody(kept, id), id).toBe(true);
      expect(s.coordinator.getArtifactText(first.runId, id), id).toBeTruthy();
    }
    expect(
      s.store
        .readEvents(first.runId, 0)
        .filter((e) => e.type === 'artifact.content_released')
        .map((e) => e.payload.reason),
    ).not.toContain('superseded');
    expect(s.coordinator.getConversationTurn(first.runId)?.answer).toBe(answer);
    expect(() => s.store.putArtifactText(first.runId, 'artv_resurrected', 'late')).toThrow();
  });
  it('pushes evidence only outside a store transaction and never lets the sink change a run', async () => {
    let depth = 0;
    const pushed: { ref: EvidenceRef; depth: number }[] = [];
    const s = setup({
      push: (ref) => {
        pushed.push({ ref, depth });
        throw new Error('sink failed');
      },
      admitTierB: () => {
        throw new Error('ledger failed');
      },
    });
    const transaction = s.store.transaction.bind(s.store);
    s.store.transaction = (write) => {
      depth += 1;
      try {
        return transaction(write);
      } finally {
        depth -= 1;
      }
    };
    const first = await finish(s, 'cmd_first', 'first');
    expect(first.p.status).toBe('succeeded');
    const args = pushed.filter(({ ref }) => ref.kind === 'tool_args');
    expect(args.length).toBeGreaterThan(0);
    expect(pushed.every((entry) => entry.depth === 0)).toBe(true);
    expect(args.map(({ ref }) => ref)).toContainEqual(
      expect.objectContaining({
        runId: first.runId,
        sessionId: 'session_retention',
        args: { documentId: 'brief' },
      }),
    );
    const results = Object.values(first.p.toolCalls).flatMap((call) =>
      call.resultRef?.startsWith('result_') ? [call.resultRef] : [],
    );
    expect(results.length).toBeGreaterThan(0);
    for (const id of results) expect(s.store.getArtifactText(first.runId, id)).toBeNull();
    const second = await finish(s, 'cmd_second', 'second');
    expect(second.p.status).toBe('succeeded');
  });
});

async function liveFailure(evidence?: EvidenceSink, sessionId: string | null = 'session_live') {
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  let host!: AgentHost;
  let settle!: (result: AgentSettlement) => void;
  const started = new Gate();
  const coordinator = new Coordinator({
    store,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    models: {
      resolve: (profile: string) => ({
        ok: true as const,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' as const },
      }),
    },
    runtimeRecovery: { confirm: async () => {} },
    tools: { execute: async () => ({ text: 'document body' }) },
    ...(evidence ? { evidence } : {}),
    agents: {
      async start(_input, started_host) {
        host = started_host;
        started.open();
        const settled = new Promise<AgentSettlement>((resolve) => {
          settle = resolve;
        });
        return {
          cancel: async () => settle({ outcome: 'cancelled' }),
          waitForSettlement: () => settled,
        };
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const { runId } = coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_live',
    definition: readingCorral(['writer']),
    mode: 'live',
    ...(sessionId ? { sessionId } : {}),
  });
  await started.wait();
  const permit = await host.prepareModelRequest();
  await host.modelRequestDispatched!(permit.modelCallId);
  await host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'kept reply',
    usage: { inputTokens: 3, outputTokens: 2 },
  });
  const read = await host.invokeTool({ name: 'read_document', args: { documentId: 'brief' } });
  if (!read.ok) throw new Error(read.error.message);
  const context = { messages: [{ role: 'user', content: 'Assembled request', timestamp: 1 }] };
  const checkpoint = await host.checkpointContext!({
    version: 1,
    piVersion: '1.3.0',
    runtime: 'pi-core',
    context,
    contextHash: bytesToHex(sha256(utf8ToBytes(canonicalJson(context)))),
  });
  if (!checkpoint) throw new Error('fixture wrote no checkpoint');
  const live = store.getRun(runId!)!.projection;
  const tierB = [
    ...new Set([
      live.toolCalls[read.toolCallId]!.resultRef!,
      checkpoint.contextRef,
      checkpoint.manifestRef,
      ...checkpointReferences(JSON.parse(store.getArtifactText(runId!, checkpoint.contextRef)!)),
    ]),
  ];
  const bytes = tierB.reduce(
    (sum, id) => sum + utf8ToBytes(store.getArtifactText(runId!, id)!).length,
    0,
  );
  const responseRef = live.modelCalls[permit.modelCallId]!.responseRef!;
  settle({ outcome: 'failed', error: 'fixture failure' });
  await waitForProjection(transport, runId!, (p) => p.status === 'failed');
  return { store, coordinator, runId: runId!, tierB, bytes, responseRef, checkpoint };
}

describe('tier B bodies at settle', () => {
  it('releases tool results and the assembled context when the budget refuses them', async () => {
    const asked: [string, string, number][] = [];
    const s = await liveFailure({
      push: () => {},
      admitTierB: (sessionId, runId, bytes) => {
        asked.push([sessionId, runId, bytes]);
        return false;
      },
    });
    expect(asked).toEqual([['session_live', s.runId, s.bytes]]);
    for (const id of s.tierB) expect(s.store.getArtifactText(s.runId, id), id).toBeNull();
    expect(s.store.getArtifactText(s.runId, s.responseRef)).toBe('kept reply');
    expect(s.store.listTierBBodies(s.runId)).toEqual([]);
  });
  it('keeps every tier B body of the run once the budget admits its bytes', async () => {
    const asked: number[] = [];
    const s = await liveFailure({
      push: () => {},
      admitTierB: (_sessionId, _runId, bytes) => {
        asked.push(bytes);
        return true;
      },
    });
    expect(asked).toEqual([s.bytes]);
    for (const id of s.tierB) expect(s.store.getArtifactText(s.runId, id), id).toBeTruthy();
    expect(await s.coordinator.runtimeCheckpoints(s.runId)).toEqual([]);
    expect(s.coordinator.readCheckpointContext(s.runId, s.checkpoint.checkpointId)).toMatchObject({
      checkpointId: s.checkpoint.checkpointId,
      bodyAvailable: true,
      context: { messages: [{ role: 'user', content: 'Assembled request' }] },
    });
  });
  it('asks no budget for a run without a session and keeps only tier A', async () => {
    const asked: number[] = [];
    const s = await liveFailure(
      {
        push: () => {},
        admitTierB: (_sessionId, _runId, bytes) => {
          asked.push(bytes);
          return true;
        },
      },
      null,
    );
    expect(asked).toEqual([]);
    for (const id of s.tierB) expect(s.store.getArtifactText(s.runId, id), id).toBeNull();
    expect(s.store.getArtifactText(s.runId, s.responseRef)).toBe('kept reply');
  });
});

it('judges what a fork must copy step by step and path by path', () => {
  const definition = linearCorral(['writer', 'editor']);
  const compiled = compileDefinition(definition);
  if (!compiled.ok) throw new Error('fixture');
  const projection = {
    ...emptyProjection('run_r'),
    nodeExecutions: { writer: ['e1'], editor: ['e2'] },
    executions: {
      e1: { executionId: 'e1', nodeId: 'writer', taskId: 't1' },
      e2: {
        executionId: 'e2',
        nodeId: 'editor',
        taskId: 't2',
        start: {
          inputs: [
            {
              name: 'previous',
              kind: 'task_output',
              sourceNodeId: 'writer',
              artifactVersionIds: ['artv_received'],
            },
          ],
          files: null,
        },
      },
    },
    tasks: { t1: { status: 'completed', submittedArtifactVersionIds: ['artv_last'] } },
    artifacts: {
      artv_last: { artifactVersionId: 'artv_last', bodyAvailable: false },
      artv_received: { artifactVersionId: 'artv_received', bodyAvailable: true },
    },
  } as never as RunProjection;
  const kept = (nodeId: string, files?: 'step_start') =>
    forkResultsKept(projection, definition, compiled.plan, nodeId, files);
  expect(kept('writer')).toBe(true);
  expect(kept('editor')).toBe(false);
  expect(kept('editor', 'step_start')).toBe(true);
  expect(kept('missing')).toBe(false);
});

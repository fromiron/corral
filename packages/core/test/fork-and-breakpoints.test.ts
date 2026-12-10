import {
  type AgentStartInput,
  type ControlEdge,
  type CorralDefinition,
  type CorralNode,
  CorralDefinition as Definition,
  type RunCommand,
  type RunEvent,
  type StepStart,
} from '@corral/contracts';
import {
  collaborationCorral,
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import {
  Coordinator,
  type CoordinatorDeps,
  createAutoStarter,
  type DecisionPolicy,
  type FileTools,
  InMemoryRunStore,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '../src/index.ts';

// docs/specs/features/fork-and-breakpoints.md

const SESSION = 'session_fork';
const finished = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);
const pending = (p: RunProjection) =>
  Object.values(p.approvals).find((a) => a.status === 'pending') ?? null;

let commandNo = 0;
const commandId = () => `cmd_fb_${++commandNo}`;

/**
 * A runtime with saved teams by `corralId@revision`. Agents named in `held` wait at their gate;
 * every started execution is recorded with the inputs it received.
 */
function runtime(
  options: {
    held?: Record<string, Gate>;
    decisions?: DecisionPolicy;
    permissionDefaults?: NonNullable<CoordinatorDeps['permissionDefaults']>;
    files?: FileTools;
    script?: ConstructorParameters<typeof ScriptedAgentAdapter>[0]['script'];
  } = {},
) {
  const saved = new Map<string, CorralDefinition>();
  const store = new InMemoryRunStore();
  const started: { runId: string; input: AgentStartInput }[] = [];
  const waiters: { runId: string; nodeId: string; resolve: () => void }[] = [];
  const clock = new FakeClock();
  const coordinator = new Coordinator({
    store,
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    corrals: { getDefinition: (id, revision) => saved.get(`${id}@${revision}`) ?? null },
    ...(options.decisions ? { decisions: options.decisions } : {}),
    ...(options.permissionDefaults ? { permissionDefaults: options.permissionDefaults } : {}),
    ...(options.files ? { files: options.files } : {}),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      ...(options.script ? { script: options.script } : {}),
      beforeReply: async (_turn, input) => {
        started.push({ runId: input.runId, input });
        for (const waiter of [...waiters])
          if (waiter.runId === input.runId && waiter.nodeId === input.nodeId) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve();
          }
        await options.held?.[input.nodeId]?.wait();
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const save = (id: string, revision: number, definition: CorralDefinition) =>
    saved.set(`${id}@${revision}`, JSON.parse(JSON.stringify(definition)) as CorralDefinition);
  const start = async (
    corralId: string,
    definitionRevision: number,
    extra: Record<string, unknown> = {},
  ) =>
    transport.startRun({
      schemaVersion: '0.1',
      commandId: commandId(),
      corralId,
      definitionRevision,
      mode: 'mock',
      sessionId: SESSION,
      ...extra,
    } as Parameters<InProcessTransport['startRun']>[0]);
  const run = async (corralId: string, revision: number, extra: Record<string, unknown> = {}) => {
    const { runId, receipt } = await start(corralId, revision, extra);
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    return runId;
  };
  /** Resolves once the agent of `nodeId` has started in that run. */
  const reached = (runId: string, nodeId: string) =>
    started.some((s) => s.runId === runId && s.input.nodeId === nodeId)
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiters.push({ runId, nodeId, resolve }));
  const nodesStarted = (runId: string) =>
    started.filter((s) => s.runId === runId).map((s) => s.input.nodeId);
  const inputOf = (runId: string, nodeId: string) =>
    started.find((s) => s.runId === runId && s.input.nodeId === nodeId)?.input;
  const inputsOf = (runId: string, nodeId: string) =>
    started.filter((s) => s.runId === runId && s.input.nodeId === nodeId).map((s) => s.input);
  const events = (runId: string) => store.readEvents(runId, 0);
  const submit = (runId: string, command: Record<string, unknown>) =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: commandId(),
      runId,
      ...command,
    } as RunCommand);
  return {
    clock,
    coordinator,
    transport,
    store,
    save,
    start,
    run,
    nodesStarted,
    reached,
    inputOf,
    inputsOf,
    events,
    submit,
    wait: (runId: string, until: (p: RunProjection) => boolean) =>
      waitForProjection(transport, runId, until),
  };
}

it('a fork of an omitted-mode source keeps legacy even when its target now defaults to auto', async () => {
  const r = runtime({ permissionDefaults: () => ({ kind: 'worktree' }) });
  r.save('old', 1, linearCorral(['a', 'b'], 'old'));
  const source = await r.run('old', 1);
  await r.wait(source, finished);
  const read = r.store.getRun.bind(r.store);
  const old = vi.spyOn(r.store, 'getRun').mockImplementation((id) => {
    const record = read(id);
    if (record && id === source) {
      Reflect.deleteProperty(record.snapshot, 'permissionMode');
      Reflect.deleteProperty(record.snapshot, 'permissionModeSource');
    }
    return record;
  });
  try {
    const fork = await r.run('old', 1, { forkFrom: { runId: source, nodeId: 'b' } });
    expect(r.coordinator.getRunSnapshot(fork)).toMatchObject({
      permissionMode: 'legacy',
      permissionModeSource: 'builtin',
    });
    expect((await r.wait(fork, finished)).status).toBe('succeeded');
  } finally {
    old.mockRestore();
  }
});

/** The last completed submission of a node in a run. */
function submitted(p: RunProjection, nodeId: string): string[] {
  for (const id of [...(p.nodeExecutions[nodeId] ?? [])].reverse()) {
    const task = p.tasks[p.executions[id]?.taskId ?? ''];
    if (task?.status === 'completed') return task.submittedArtifactVersionIds;
  }
  return [];
}

const forkedFrom = (events: RunEvent[]) => {
  const started = events.find((e) => e.type === 'run.started');
  return started?.type === 'run.started' ? started.payload.forkedFrom : undefined;
};

const abc = () => linearCorral(['a', 'b', 'c'], 'abc');

async function crewConversation(r: ReturnType<typeof runtime>, crew: CorralDefinition) {
  const result = await createAutoStarter({
    corral: () => ({ definition: crew, definitionRevision: 1 }),
    startRun: (request) => r.coordinator.startRun(request),
  }).start(
    {
      commandId: commandId(),
      sessionId: SESSION,
      brief: 'Compare the drafts.',
      mode: 'mock',
      choice: { modelProfile: 'model-a' },
      team: { corralId: crew.id },
    },
    { fileTools: false },
  );
  if (!result.runId) throw new Error(JSON.stringify(result.receipt.error));
  const done = await r.wait(result.runId, finished);
  expect(done.status).toBe('succeeded');
  return done;
}

describe('fork', () => {
  it('the borrowed crew contributes no intermediate step, and rerunning its request keeps the recorded graph after an edit', async () => {
    const r = runtime({ files: paddock().files });
    const crew = linearCorral(['draft'], 'crew');
    r.save(crew.id, 1, crew);
    const source = await crewConversation(r, crew);
    const original = r.coordinator.getRunSnapshot(source.runId);
    if (!original) throw new Error('Missing source run');
    const snapshot = JSON.stringify(original);
    const definition = original.definition;
    expect(
      definition.nodes
        .filter((node) => node.type === 'agent' && node.invocation === 'scheduled')
        .map((node) => node.id),
    ).toEqual(['work']);
    const versionId = source.output!.artifactVersionIds[0]!;
    const text = r.store.getArtifactText(source.runId, versionId);
    expect(text).toBeTruthy();

    const body = filesForkBody(crew.id, source.runId, 'work');
    const issue = { code: 'TARGET_NOT_FOUND', message: 'TARGET_NOT_FOUND' };
    expect(r.coordinator.stepStartFork(body)).toEqual({ error: issue });
    expect(
      (await r.start(crew.id, 1, { forkFrom: { runId: source.runId, nodeId: 'work' } })).receipt
        .error,
    ).toEqual(issue);
    r.save(crew.id, 2, linearCorral(['work'], crew.id));
    const point = { sourceRunId: source.runId, requestStart: true as const };
    const rerun = await r.coordinator.branchRun(
      { ...point, commandId: commandId(), expectedHash: r.coordinator.branchPreview(point).hash },
      async () => ({ sessionId: 'session_branch' }),
    );
    expect(rerun.receipt.error).toBeUndefined();
    const done = await r.wait(rerun.runId!, finished);
    expect(done.status).toBe('succeeded');
    expect(done.branchedFrom).toMatchObject({ runId: source.runId, artifactVersionId: null });
    expect(r.coordinator.getRunSnapshot(done.runId)?.definition).toEqual(definition);
    expect(JSON.stringify(r.coordinator.getRunSnapshot(source.runId))).toBe(snapshot);
    expect(r.store.getArtifactText(source.runId, versionId)).toBe(text);
  });

  it('starts a new run at a middle step with the edited team and copies earlier results', async () => {
    const r = runtime();
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1, { permissionMode: 'accept_checks' });
    const done = await r.wait(source, finished);
    expect(done.status).toBe('succeeded');
    const sourceEvents = r.events(source);
    const [aVersion] = submitted(done, 'a');
    const aText = r.store.getArtifactText(source, aVersion ?? '');
    expect(aText).toBeTruthy();

    const edited = abc();
    const bRole = edited.roles.find((role) => role.id === 'b_role');
    if (bRole) bRole.prompt = 'Act as an edited b.';
    edited.input = { brief: 'A different brief.', criteria: ['Different criteria.'] };
    r.save('abc', 2, edited);

    const fork = await r.run('abc', 2, { forkFrom: { runId: source, nodeId: 'b' } });
    const final = await r.wait(fork, finished);
    expect(final.status).toBe('succeeded');
    expect(r.nodesStarted(fork)).toEqual(['b', 'c']);

    const b = r.inputOf(fork, 'b');
    expect(b?.role.prompt).toBe('Act as an edited b.');
    const previous = b?.inputs.find((i) => i.name === 'previous');
    expect(previous?.text).toBe(aText);
    expect(previous?.artifactVersionId).not.toBe(aVersion);
    expect(forkedFrom(r.events(fork))).toEqual({
      runId: source,
      nodeId: 'b',
      carried: [{ nodeId: 'a', artifactVersionIds: [previous?.artifactVersionId] }],
    });
    // The request and criteria come from the source run.
    const snapshot = r.coordinator.getRunSnapshot(fork);
    expect(snapshot).toMatchObject({
      permissionMode: 'accept_checks',
      permissionModeSource: 'request',
    });
    expect(snapshot?.definition.input).toEqual(
      r.coordinator.getRunSnapshot(source)?.definition.input,
    );
    expect(snapshot?.definition.roles.find((role) => role.id === 'b_role')?.prompt).toBe(
      'Act as an edited b.',
    );
    // The source run is unchanged; only its body lifetime ends, a later run having succeeded.
    const after = r.events(source);
    expect(after.slice(0, sourceEvents.length)).toEqual(sourceEvents);
    expect(after.slice(sourceEvents.length).map((e) => e.type)).toEqual([
      'artifact.content_released',
    ]);
  });

  it('forks again from a forked run, copying results the fork carried', async () => {
    const r = runtime();
    const definition = abc();
    const c = definition.nodes.find((n) => n.id === 'c');
    if (c?.type === 'agent' && c.invocation !== 'observer')
      c.inputBindings.push({ kind: 'task_output', name: 'first', sourceNodeId: 'a' });
    r.save('abc', 1, definition);
    const source = await r.run('abc', 1);
    const aText = r.store.getArtifactText(
      source,
      submitted(await r.wait(source, finished), 'a')[0] ?? '',
    );
    const first = await r.run('abc', 1, { forkFrom: { runId: source, nodeId: 'b' } });
    const middle = await r.wait(first, finished);
    expect(middle.status).toBe('succeeded');
    const bText = r.store.getArtifactText(first, submitted(middle, 'b')[0] ?? '');

    const second = await r.run('abc', 1, { forkFrom: { runId: first, nodeId: 'c' } });
    expect((await r.wait(second, finished)).status).toBe('succeeded');
    expect(r.nodesStarted(second)).toEqual(['c']);
    const inputs = r.inputOf(second, 'c')?.inputs ?? [];
    expect(inputs.find((i) => i.name === 'first')?.text).toBe(aText);
    expect(inputs.find((i) => i.name === 'previous')?.text).toBe(bText);
    expect(
      forkedFrom(r.events(second))
        ?.carried.map((c) => c.nodeId)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('starts at a top-level Loop and runs its rounds again', async () => {
    const r = runtime({ decisions: { decide: async () => 'pass' } });
    r.save('looped', 1, looped());
    const source = await r.run('looped', 1);
    expect((await r.wait(source, finished)).status).toBe('succeeded');
    const fork = await r.run('looped', 1, { forkFrom: { runId: source, nodeId: 'loop' } });
    expect((await r.wait(fork, finished)).status).toBe('succeeded');
    expect(r.nodesStarted(fork)).toEqual(['w', 'rv']);
  });

  it('a fork at a top-level Loop gives every round the copied earlier result and round 2 its round-1 draft', async () => {
    // Each run's first round revises and its second passes.
    const decided = new Set<string>();
    const r = runtime({
      decisions: {
        decide: async ({ runId }) => {
          if (decided.has(runId)) return 'pass';
          decided.add(runId);
          return 'revise';
        },
      },
    });
    const definition = looped();
    const w = definition.nodes.find((n) => n.id === 'w');
    if (w?.type === 'agent' && w.invocation !== 'observer')
      w.inputBindings.push({ kind: 'task_output', name: 'before', sourceNodeId: 'start' });
    r.save('looped', 1, definition);
    const source = await r.run('looped', 1);
    expect((await r.wait(source, finished)).status).toBe('succeeded');
    const fork = await r.run('looped', 1, { forkFrom: { runId: source, nodeId: 'loop' } });
    const final = await r.wait(fork, finished);
    expect(final.status).toBe('succeeded');
    expect(final.nodeExecutions.start).toBeUndefined();
    const [copy] = forkedFrom(r.events(fork))?.carried ?? [];
    expect(copy?.nodeId).toBe('start');
    const [w1, w2] = r.inputsOf(fork, 'w');
    const versions = (input: AgentStartInput | undefined, name: string) =>
      input?.inputs.flatMap((i) => (i.name === name ? [i.artifactVersionId] : [])) ?? [];
    expect(versions(w1, 'before')).toEqual(copy?.artifactVersionIds);
    expect(versions(w1, 'draft')).toEqual([]);
    expect(versions(w2, 'before')).toEqual(copy?.artifactVersionIds);
    const [firstWrite] = final.nodeExecutions.w ?? [];
    expect(versions(w2, 'draft')).toEqual(
      final.tasks[final.executions[firstWrite ?? '']?.taskId ?? '']?.submittedArtifactVersionIds,
    );
  });

  it('refuses a step inside a parallel branch or a Loop, an Output, a callable Agent and an unknown step', async () => {
    const r = runtime({ decisions: { decide: async () => 'pass' } });
    r.save('fan', 1, fanOut());
    r.save('looped', 1, looped());
    const fan = await r.run('fan', 1);
    // Its own session, so its success does not end the fan run's step results.
    const loopRun = await r.run('looped', 1, { sessionId: 'session_loop' });
    await r.wait(fan, finished);
    await r.wait(loopRun, finished);
    const runsBefore = r.coordinator.listRuns().length;
    const refusal = async (corralId: string, runId: string, nodeId: string, sessionId = SESSION) =>
      (await r.start(corralId, 1, { sessionId, forkFrom: { runId, nodeId } })).receipt.error?.code;
    expect(await refusal('fan', fan, 'x')).toBe('GRAPH_INVALID');
    expect(await refusal('fan', fan, 'output')).toBe('GRAPH_INVALID');
    expect(await refusal('fan', fan, 'nowhere')).toBe('TARGET_NOT_FOUND');
    expect(await refusal('looped', loopRun, 'w', 'session_loop')).toBe('GRAPH_INVALID');
    expect(r.coordinator.listRuns()).toHaveLength(runsBefore);
    // After the Join, and the start step, can be forked.
    expect(await refusal('fan', fan, 'm')).toBeUndefined();
    expect(await refusal('fan', fan, 'p')).toBeUndefined();
  });

  it('refuses a fork from a callable Agent', async () => {
    const r = runtime();
    const definition = collaborationCorral('collab');
    r.save('collab', 1, definition);
    const source = await r.run('collab', 1);
    await r.wait(source, finished);
    const callable = definition.nodes.find(
      (n) => n.type === 'agent' && n.invocation === 'callable',
    );
    expect(callable).toBeDefined();
    const { receipt } = await r.start('collab', 1, {
      forkFrom: { runId: source, nodeId: callable?.id },
    });
    expect(receipt.error?.code).toBe('GRAPH_INVALID');
  });

  it('refuses when a needed earlier result was never submitted', async () => {
    const a = new Gate();
    const r = runtime({ held: { a } });
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    await r.reached(source, 'a');
    r.submit(source, { type: 'cancel', payload: { scope: { kind: 'run' }, reason: 'test' } });
    a.open();
    expect((await r.wait(source, finished)).status).toBe('cancelled');
    const { runId, receipt } = await r.start('abc', 1, {
      forkFrom: { runId: source, nodeId: 'b' },
    });
    expect(runId).toBeNull();
    expect(receipt.error?.code).toBe('TARGET_NOT_FOUND');
  });

  it('keeps step results until a later run in the session succeeds', async () => {
    const r = runtime();
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    const [aVersion] = submitted(await r.wait(source, finished), 'a');
    expect(r.coordinator.getArtifactText(source, aVersion ?? '')).toBeTruthy();

    const later = await r.run('abc', 1);
    expect((await r.wait(later, finished)).status).toBe('succeeded');
    expect(r.coordinator.getArtifactText(source, aVersion ?? '')).toBeNull();
    const { receipt } = await r.start('abc', 1, { forkFrom: { runId: source, nodeId: 'b' } });
    expect(receipt.error?.code).toBe('TARGET_NOT_FOUND');
    // The later run itself can still be forked.
    const { receipt: fresh } = await r.start('abc', 1, { forkFrom: { runId: later, nodeId: 'b' } });
    expect(fresh.error ?? null).toBeNull();
  });

  it('refuses an unfinished run and a run of another session', async () => {
    const a = new Gate();
    const r = runtime({ held: { a } });
    r.save('abc', 1, abc());
    const running = await r.run('abc', 1);
    await r.reached(running, 'a');
    const busy = await r.start('abc', 1, { forkFrom: { runId: running, nodeId: 'b' } });
    expect(busy.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    a.open();
    await r.wait(running, finished);
    const other = await r.start('abc', 1, {
      sessionId: 'session_other',
      forkFrom: { runId: running, nodeId: 'b' },
    });
    expect(other.receipt.error?.code).toBe('TARGET_NOT_FOUND');
  });

  it('refuses a fork that also sets the input, a start point or references', async () => {
    const r = runtime();
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    await r.wait(source, finished);
    const forkFrom = { runId: source, nodeId: 'b' };
    for (const extra of [
      { input: { brief: 'Other.', criteria: ['x'] } },
      { startFrom: { runId: source, artifactVersionId: 'artifact_version_1' } },
      { references: [{ kind: 'run', runId: source }] },
    ]) {
      const { receipt } = await r.start('abc', 1, { forkFrom, ...extra });
      expect(receipt.error?.code).toBe('SCHEMA_INVALID');
    }
  });

  it('returns the same result for a resent fork', async () => {
    const r = runtime();
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    await r.wait(source, finished);
    const request = {
      schemaVersion: '0.1' as const,
      commandId: 'cmd_fork_again',
      corralId: 'abc',
      definitionRevision: 1,
      mode: 'mock' as const,
      sessionId: SESSION,
      forkFrom: { runId: source, nodeId: 'b' },
    };
    const first = await r.transport.startRun(request);
    const again = await r.transport.startRun(request);
    expect(first.runId).toBeTruthy();
    expect(again).toEqual(first);
  });
});

describe('breakpoints', () => {
  const ab = () => linearCorral(['a', 'b'], 'ab');
  const changed = (events: RunEvent[]) =>
    events.flatMap((e) => (e.type === 'breakpoints.changed' ? [e.payload.nodeIds] : []));

  it('pauses before a step, then starts it with the settings patched meanwhile', async () => {
    const r = runtime();
    r.save('ab', 1, ab());
    const runId = await r.run('ab', 1, { breakpoints: ['b'] });
    const waiting = await r.wait(runId, (p) => pending(p) !== null);
    const approval = pending(waiting);
    expect(approval?.kind).toBe('breakpoint');
    expect(approval?.nodeId).toBe('b');
    expect(approval?.subjectVersionIds).toEqual(submitted(waiting, 'a'));
    expect(r.nodesStarted(runId)).toEqual(['a']);
    expect(changed(r.events(runId))).toEqual([['b']]);

    const patched = r.submit(runId, {
      type: 'patch',
      expectedControlRevision: waiting.controlRevision,
      payload: { kind: 'node_future', nodeId: 'b', prompt: 'Act as a patched b.' },
    });
    expect(patched.error ?? null).toBeNull();
    const now = await r.wait(runId, (p) => p.controlRevision > waiting.controlRevision);
    const resolved = r.submit(runId, {
      type: 'resolve_approval',
      expectedControlRevision: now.controlRevision,
      payload: {
        approvalId: approval?.approvalId,
        decision: 'approve',
        subjectVersionId: approval?.subjectVersionIds[0],
      },
    });
    expect(resolved.error ?? null).toBeNull();
    expect((await r.wait(runId, finished)).status).toBe('succeeded');
    expect(r.inputOf(runId, 'b')?.role.prompt).toBe('Act as a patched b.');
  });

  it('cancels the run when the person stops at a breakpoint', async () => {
    const r = runtime();
    r.save('ab', 1, ab());
    const runId = await r.run('ab', 1, { breakpoints: ['b'] });
    const waiting = await r.wait(runId, (p) => pending(p) !== null);
    const approval = pending(waiting);
    r.submit(runId, {
      type: 'resolve_approval',
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: approval?.approvalId,
        decision: 'reject',
        subjectVersionId: approval?.subjectVersionIds[0],
      },
    });
    expect((await r.wait(runId, finished)).status).toBe('cancelled');
    expect(r.nodesStarted(runId)).toEqual(['a']);
    const cancel = r.events(runId).find((e) => e.type === 'cancel.requested');
    expect(cancel?.type === 'cancel.requested' && cancel.payload).toMatchObject({
      scope: { kind: 'run' },
      reason: 'breakpoint_rejected',
    });
  });

  it('applies a breakpoint set during the run from the next step', async () => {
    const a = new Gate();
    const r = runtime({ held: { a } });
    r.save('abc', 1, abc());
    const runId = await r.run('abc', 1);
    await r.reached(runId, 'a');
    const set = r.submit(runId, { type: 'set_breakpoints', payload: { nodeIds: ['c'] } });
    expect(set.status).toBe('applied');
    // The same list again changes nothing.
    r.submit(runId, { type: 'set_breakpoints', payload: { nodeIds: ['c'] } });
    a.open();
    const waiting = await r.wait(runId, (p) => pending(p) !== null);
    expect(pending(waiting)?.nodeId).toBe('c');
    expect(r.nodesStarted(runId)).toEqual(['a', 'b']);
    expect(changed(r.events(runId))).toEqual([['c']]);
    expect(waiting.breakpoints).toEqual(['c']);
  });

  it('holds only the branch whose step has a breakpoint', async () => {
    const r = runtime();
    r.save('fan', 1, fanOut());
    const runId = await r.run('fan', 1, { breakpoints: ['x'] });
    const waiting = await r.wait(runId, (p) => pending(p) !== null && submitted(p, 'y').length > 0);
    expect(pending(waiting)?.nodeId).toBe('x');
    expect(r.nodesStarted(runId)).not.toContain('x');
    const approval = pending(waiting);
    r.submit(runId, {
      type: 'resolve_approval',
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: approval?.approvalId,
        decision: 'approve',
        subjectVersionId: approval?.subjectVersionIds[0],
      },
    });
    expect((await r.wait(runId, finished)).status).toBe('succeeded');
  });

  it('stops a step inside a Loop before every round', async () => {
    const verdicts = ['revise', 'pass'];
    const r = runtime({ decisions: { decide: async () => verdicts.shift() ?? 'pass' } });
    r.save('looped', 1, looped());
    const runId = await r.run('looped', 1, { breakpoints: ['w'] });
    for (const round of [1, 2]) {
      const waiting = await r.wait(
        runId,
        (p) => pending(p)?.nodeId === 'w' && (p.loopIterations.loop?.length ?? 0) === round,
      );
      const approval = pending(waiting);
      r.submit(runId, {
        type: 'resolve_approval',
        expectedControlRevision: waiting.controlRevision,
        payload: {
          approvalId: approval?.approvalId,
          decision: 'approve',
          subjectVersionId: approval?.subjectVersionIds[0],
        },
      });
    }
    expect((await r.wait(runId, finished)).status).toBe('succeeded');
    expect(r.nodesStarted(runId).filter((id) => id === 'w')).toHaveLength(2);
  });

  it('refuses a breakpoint on an Output or a callable Agent', async () => {
    const a = new Gate();
    const r = runtime({ held: { a } });
    r.save('abc', 1, abc());
    const definition = collaborationCorral('collab');
    r.save('collab', 1, definition);
    const atStart = await r.start('abc', 1, { breakpoints: ['output'] });
    expect(atStart.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    const callable = definition.nodes.find(
      (n) => n.type === 'agent' && n.invocation === 'callable',
    );
    const collab = await r.start('collab', 1, { breakpoints: [callable?.id] });
    expect(collab.receipt.error?.code).toBe('TARGET_NOT_FOUND');

    const runId = await r.run('abc', 1, { breakpoints: ['b'] });
    await r.reached(runId, 'a');
    const set = r.submit(runId, { type: 'set_breakpoints', payload: { nodeIds: ['c', 'output'] } });
    expect(set.error?.code).toBe('TARGET_NOT_FOUND');
    const current = await r.wait(runId, () => true);
    expect(current.breakpoints).toEqual(['b']);
    a.open();
  });

  it('closes an open breakpoint when the run is cancelled', async () => {
    const r = runtime();
    r.save('ab', 1, ab());
    const runId = await r.run('ab', 1, { breakpoints: ['b'] });
    const waiting = await r.wait(runId, (p) => pending(p) !== null);
    const approvalId = pending(waiting)?.approvalId ?? '';
    r.submit(runId, { type: 'cancel', payload: { scope: { kind: 'run' }, reason: 'test' } });
    const final = await r.wait(runId, finished);
    expect(final.status).toBe('cancelled');
    expect(final.approvals[approvalId]?.status).not.toBe('pending');
    expect(r.nodesStarted(runId)).toEqual(['a']);
  });
});

// ── definitions ──────────────────────────────────────────────────────────────

const base = Definition.parse(researchTeam);
let edgeNo = 0;
const edge = (source: string, sourcePort: string, target: string, targetPort = 'in') =>
  ({ id: `fe${++edgeNo}`, source, sourcePort, target, targetPort }) as ControlEdge;
const agent = (id: string, source?: string, parentId?: string): CorralNode => ({
  id,
  type: 'agent',
  label: id,
  roleId: 'writer',
  invocation: 'scheduled',
  inputBindings: source
    ? [{ kind: 'task_output', name: 'input', sourceNodeId: source }]
    : [{ kind: 'run_input', name: 'brief' }],
  outputName: 'draft',
  ...(parentId ? { parentId } : {}),
});
const output = (source: string): CorralNode => ({
  id: 'output',
  type: 'output',
  label: 'output',
  inputBindings: [{ kind: 'task_output', name: 'final', sourceNodeId: source }],
  requireApproval: false,
});
const team = (id: string, entryNodeId: string, nodes: CorralNode[], edges: ControlEdge[]) =>
  Definition.parse({
    ...base,
    id,
    entryNodeId,
    nodes,
    controlEdges: edges,
    capabilityLinks: [],
  });

/** p → x, y → Join j (all) → m → output. */
function fanOut(): CorralDefinition {
  return team(
    'fan',
    'p',
    [
      agent('p'),
      agent('x', 'p'),
      agent('y', 'p'),
      { id: 'j', type: 'join', label: 'j', policy: 'all' },
      agent('m', 'p'),
      output('m'),
    ],
    [
      edge('p', 'out', 'x'),
      edge('p', 'out', 'y'),
      edge('x', 'out', 'j'),
      edge('y', 'out', 'j'),
      edge('j', 'out', 'm'),
      edge('m', 'out', 'output'),
    ],
  );
}

/** start → Loop(w → rv → decision d) → output(w). */
function looped(): CorralDefinition {
  const w: CorralNode = {
    id: 'w',
    type: 'agent',
    label: 'w',
    roleId: 'writer',
    invocation: 'scheduled',
    inputBindings: [
      { kind: 'run_input', name: 'brief' },
      { kind: 'previous_iteration_output', name: 'draft', sourceNodeId: 'w', optional: true },
    ],
    outputName: 'draft',
    parentId: 'loop',
  };
  const rv: CorralNode = {
    id: 'rv',
    type: 'agent',
    label: 'rv',
    roleId: 'reviewer',
    invocation: 'scheduled',
    inputBindings: [
      { kind: 'task_output', name: 'draft', sourceNodeId: 'w' },
      { kind: 'run_input', name: 'criteria' },
    ],
    outputName: 'review',
    parentId: 'loop',
  };
  const d: CorralNode = {
    id: 'd',
    type: 'decision',
    label: 'd',
    mode: 'review',
    rule: 'review_verdict',
    inputBindings: [{ kind: 'task_output', name: 'review', sourceNodeId: 'rv' }],
    parentId: 'loop',
  };
  return team(
    'looped',
    'start',
    [
      agent('start'),
      { id: 'loop', type: 'loop', label: 'loop', maxIterations: 3 } as CorralNode,
      w,
      rv,
      d,
      output('w'),
    ],
    [
      edge('start', 'out', 'loop', 'enter'),
      edge('loop', 'body', 'w'),
      edge('w', 'out', 'rv'),
      edge('rv', 'out', 'd'),
      edge('d', 'pass', 'loop', 'exit'),
      edge('d', 'revise', 'loop', 'repeat'),
      edge('loop', 'next', 'output'),
    ],
  );
}

// docs/specs/features/fork-and-breakpoints.md, 단계 시작 기록 and 그때 파일로 포크.
const TREE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MANIFEST = 'c'.repeat(64);

/** A Paddock whose step-start capture is `capture`, by default an immediate record. */
function paddock(
  capture: (checkpointId: string) => Promise<StepStart['files']> = async (checkpointId) => ({
    checkpointId,
    manifestHash: MANIFEST,
    tree: TREE,
    head: HEAD,
  }),
) {
  const captured: string[] = [];
  const files: FileTools = {
    available: () => true,
    execute: async () => {
      throw new Error('no file tools here');
    },
    captureStepStart: (_runId, checkpointId) => {
      captured.push(checkpointId);
      return capture(checkpointId);
    },
  };
  return { files, captured };
}

const created = (events: RunEvent[]) =>
  events.flatMap((e) => (e.type === 'execution.created' ? [e.payload] : []));

const filesFork = (runId: string, nodeId: string) => ({
  forkFrom: { runId, nodeId, files: 'step_start' as const, title: 'Run 1 · b again' },
});

const filesForkBody = (corralId: string, runId: string, nodeId: string, sessionId = SESSION) => ({
  schemaVersion: '0.1' as const,
  commandId: commandId(),
  corralId,
  definitionRevision: 1,
  mode: 'mock' as const,
  sessionId,
  ...filesFork(runId, nodeId),
});

describe('step start record', () => {
  it('records on each top-level step the inputs it received and the files it started with', async () => {
    const p = paddock();
    const r = runtime({ files: p.files });
    r.save('abc', 1, abc());
    const runId = await r.run('abc', 1);
    const done = await r.wait(runId, finished);
    expect(done.status).toBe('succeeded');
    const starts = Object.fromEntries(created(r.events(runId)).map((c) => [c.nodeId, c.start]));
    expect(starts.a).toEqual({
      inputs: [{ name: 'brief', kind: 'run_input', artifactVersionIds: [] }],
      files: { checkpointId: p.captured[0], manifestHash: MANIFEST, tree: TREE, head: HEAD },
    });
    const received = r.inputOf(runId, 'b')?.inputs.find((i) => i.name === 'previous');
    expect(received?.artifactVersionId).toBeTruthy();
    expect(starts.b).toEqual({
      inputs: [
        {
          name: 'previous',
          kind: 'task_output',
          sourceNodeId: 'a',
          artifactVersionIds: [received?.artifactVersionId],
        },
      ],
      files: { checkpointId: p.captured[1], manifestHash: MANIFEST, tree: TREE, head: HEAD },
    });
    expect(new Set(p.captured).size).toBe(3);
    const [b] = done.nodeExecutions.b ?? [];
    expect(done.executions[b ?? '']?.start).toEqual(starts.b);
  });

  it('keeps two inputs of the same name apart by the step each came from', async () => {
    const r = runtime({ files: paddock().files });
    const twice = abc();
    const c = twice.nodes.find((node) => node.id === 'c');
    if (!c || !('inputBindings' in c) || !c.inputBindings) throw new Error('no c');
    c.inputBindings.push({ kind: 'task_output', name: 'previous', sourceNodeId: 'a' });
    r.save('abc', 1, twice);
    const runId = await r.run('abc', 1);
    const done = await r.wait(runId, finished);
    expect(done.status).toBe('succeeded');
    const start = created(r.events(runId)).find((c) => c.nodeId === 'c')?.start;
    expect(start?.inputs).toEqual([
      {
        name: 'previous',
        kind: 'task_output',
        sourceNodeId: 'b',
        artifactVersionIds: submitted(done, 'b').slice(0, 1),
      },
      {
        name: 'previous',
        kind: 'task_output',
        sourceNodeId: 'a',
        artifactVersionIds: submitted(done, 'a').slice(0, 1),
      },
    ]);
  });

  it('a step without a Paddock still records its inputs, with files null', async () => {
    const r = runtime();
    r.save('abc', 1, abc());
    const runId = await r.run('abc', 1);
    expect((await r.wait(runId, finished)).status).toBe('succeeded');
    const starts = created(r.events(runId)).map((c) => c.start?.files);
    expect(starts).toEqual([null, null, null]);
  });

  it('gives no record to a retry, a Loop round, a parallel branch or a callable Agent', async () => {
    const p = paddock();
    const retried = linearCorral(['r'], 'retried');
    const [first] = retried.nodes;
    if (first?.type !== 'agent' || first.invocation === 'observer') throw new Error('no agent');
    first.retry = { maxAttempts: 1 };
    const r = runtime({
      files: p.files,
      decisions: { decide: async () => 'pass' },
      script: async (input) =>
        input.nodeId === 'r' && input.attemptNo === 1
          ? { outcome: 'failed', error: 'Try again.' }
          : null,
    });
    r.save('retried', 1, retried);
    r.save('looped', 1, looped());
    r.save('fan', 1, fanOut());
    r.save('collab', 1, collaborationCorral('collab'));
    const recorded = async (corralId: string) => {
      const runId = await r.run(corralId, 1, { sessionId: `session_${corralId}` });
      expect((await r.wait(runId, finished)).status).toBe('succeeded');
      return created(r.events(runId)).map(
        (c) => [c.nodeId, c.attemptNo, c.start !== undefined] as const,
      );
    };
    expect(await recorded('retried')).toEqual([
      ['r', 1, true],
      ['r', 2, false],
    ]);
    const loop = await recorded('looped');
    expect(loop.some(([node]) => node === 'w')).toBe(true);
    expect(loop.filter(([, , has]) => has).map(([node]) => node)).toEqual(['start']);
    const fan = await recorded('fan');
    expect(fan.some(([node]) => node === 'x')).toBe(true);
    expect(fan.filter(([, , has]) => has).map(([node]) => node)).toEqual(['p', 'm']);
    const callables = collaborationCorral('collab').nodes.flatMap((n) =>
      n.type === 'agent' && n.invocation === 'callable' ? [n.id] : [],
    );
    const collab = await recorded('collab');
    expect(collab.some(([node]) => callables.includes(node))).toBe(true);
    expect(collab.filter(([node, , has]) => has && callables.includes(node))).toEqual([]);
  });

  it('starts the step with files null when the capture fails', async () => {
    const p = paddock(async () => {
      throw new Error('disk full');
    });
    const r = runtime({ files: p.files });
    r.save('abc', 1, abc());
    const runId = await r.run('abc', 1);
    expect((await r.wait(runId, finished)).status).toBe('succeeded');
    expect(created(r.events(runId)).map((c) => c.start?.files)).toEqual([null, null, null]);
  });

  it('starts the step with files null when the capture takes longer than five seconds', async () => {
    const p = paddock(() => new Promise(() => undefined));
    const r = runtime({ files: p.files });
    r.save('one', 1, linearCorral(['a'], 'one'));
    const runId = await r.run('one', 1);
    await vi.waitFor(() => expect(p.captured).toHaveLength(1), { timeout: 10_000 });
    r.clock.advance(4_999);
    await r.clock.turn();
    expect(created(r.events(runId))).toEqual([]);
    r.clock.advance(1);
    const done = await r.wait(runId, finished);
    expect(done.status).toBe('succeeded');
    expect(created(r.events(runId))[0]?.start).toEqual({
      inputs: [{ name: 'brief', kind: 'run_input', artifactVersionIds: [] }],
      files: null,
    });
  });

  it('a run cancelled while the files are captured ends cancelled and records nothing', async () => {
    const p = paddock(() => new Promise(() => undefined));
    const r = runtime({ files: p.files });
    r.save('abc', 1, abc());
    const runId = await r.run('abc', 1);
    await vi.waitFor(() => expect(p.captured).toHaveLength(1), { timeout: 10_000 });
    r.submit(runId, { type: 'cancel', payload: { scope: { kind: 'run' }, reason: 'test' } });
    expect((await r.wait(runId, finished)).status).toBe('cancelled');
    expect(created(r.events(runId))).toEqual([]);
  });
});

describe('fork with the files from then', () => {
  it('refuses a round with a missing recorded previous output, even for an optional binding', async () => {
    const r = runtime({
      files: paddock().files,
      decisions: { decide: async ({ iteration }) => (iteration?.no === 1 ? 'revise' : 'pass') },
    });
    r.save('looped', 1, looped());
    const source = await r.run('looped', 1);
    const done = await r.wait(source, finished);
    const second = Object.values(done.iterations).find((i) => i.no === 2);
    expect(second?.start?.inputs[0]?.artifactVersionIds).toHaveLength(1);
    r.store.retainArtifactBodies(source, []);
    const body = filesForkBody('looped', source, 'loop');
    const request = { ...body, forkFrom: { ...body.forkFrom, round: 2 } };
    expect(r.coordinator.stepStartFork(request)).toMatchObject({
      error: { code: 'TARGET_NOT_FOUND', forkReason: 'input_unavailable' },
    });
    if (!second) throw new Error('missing second round');
    const { start: _start, ...oldRound } = second;
    const historical = {
      ...done,
      iterations: { ...done.iterations, [second.iterationId]: oldRound },
    };
    r.store.saveProjection(source, historical);
    expect(r.coordinator.stepStartFork(request)).toMatchObject({
      error: { code: 'TARGET_NOT_FOUND', forkReason: 'round_start_missing' },
    });
  });

  it('is refused without the branch conversation its server opens', async () => {
    const r = runtime({ files: paddock().files });
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    await r.wait(source, finished);
    const runs = r.coordinator.listRuns().length;
    const { runId, receipt } = await r.start('abc', 1, filesFork(source, 'b'));
    expect(runId).toBeNull();
    expect(receipt.error?.code).toBe('CAPABILITY_DENIED');
    expect(r.coordinator.listRuns()).toHaveLength(runs);
  });

  it('starts in the bound branch conversation with copies of the versions the step received', async () => {
    const r = runtime({ files: paddock().files });
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    const done = await r.wait(source, finished);
    const [b] = done.nodeExecutions.b ?? [];
    const start = done.executions[b ?? '']?.start;
    const received = start?.inputs[0]?.artifactVersionIds ?? [];
    expect(received).toHaveLength(1);
    const body = filesForkBody('abc', source, 'b');
    expect(r.coordinator.stepStartFork(body)).toEqual({ files: start?.files });
    const branch = { runId: source, nodeId: 'b', sessionId: 'session_branch' };
    const started = r.coordinator.startRun(body, undefined, branch);
    expect(started.sessionId).toBe('session_branch');
    const fork = started.runId ?? '';
    expect((await r.wait(fork, finished)).status).toBe('succeeded');
    expect(r.store.getRun(fork)?.sessionId).toBe('session_branch');
    expect(r.nodesStarted(fork)).toEqual(['b', 'c']);
    const copy = r.inputOf(fork, 'b')?.inputs.find((i) => i.name === 'previous');
    expect(copy?.text).toBe(r.store.getArtifactText(source, received[0] ?? ''));
    expect(forkedFrom(r.events(fork))).toEqual({
      runId: source,
      nodeId: 'b',
      carried: [{ nodeId: 'a', artifactVersionIds: [copy?.artifactVersionId] }],
      files: { checkpointId: start?.files?.checkpointId, tree: TREE },
    });
    expect(r.coordinator.startRun(body, undefined, branch)).toMatchObject({
      runId: fork,
      sessionId: 'session_branch',
    });
  });

  it('a fork keeps two inputs of the same name apart, and so does a fork of that fork', async () => {
    const r = runtime({ files: paddock().files });
    const twice = abc();
    const c = twice.nodes.find((node) => node.id === 'c');
    if (!c || !('inputBindings' in c) || !c.inputBindings) throw new Error('no c');
    c.inputBindings.push({ kind: 'task_output', name: 'previous', sourceNodeId: 'a' });
    r.save('abc', 1, twice);
    const source = await r.run('abc', 1);
    const done = await r.wait(source, finished);
    const texts = ['b', 'a'].map((nodeId) => [
      nodeId,
      [r.store.getArtifactText(source, submitted(done, nodeId)[0] ?? '')],
    ]);
    let origin = source;
    for (const sessionId of ['session_branch', 'session_branch_2']) {
      const started = r.coordinator.startRun(
        filesForkBody('abc', origin, 'c', r.store.getRun(origin)?.sessionId ?? SESSION),
        undefined,
        { runId: origin, nodeId: 'c', sessionId },
      );
      const fork = started.runId ?? '';
      expect(started.receipt.error ?? null).toBeNull();
      expect((await r.wait(fork, finished)).status).toBe('succeeded');
      const start = created(r.events(fork)).find((e) => e.nodeId === 'c')?.start;
      expect(
        start?.inputs.map((input) => [
          input.sourceNodeId,
          input.artifactVersionIds.map((id) => r.store.getArtifactText(fork, id)),
        ]),
      ).toEqual(texts);
      origin = fork;
    }
  });

  it('takes no conversation of its own: a fork carries the one its origin began with', async () => {
    const r = runtime({ files: paddock().files });
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    await r.wait(source, finished);
    const started = r.coordinator.startRun(
      { ...filesForkBody('abc', source, 'b'), conversation: { throughRunId: source } },
      undefined,
      { runId: source, nodeId: 'b', sessionId: 'session_branch' },
    );
    expect(started.runId).toBeNull();
    expect(started.receipt.error?.code).toBe('SCHEMA_INVALID');
  });

  it('refuses a step without a file record, a Loop step and a released input, starting no run', async () => {
    const bare = runtime();
    bare.save('abc', 1, abc());
    const plain = await bare.run('abc', 1);
    await bare.wait(plain, finished);
    expect(bare.coordinator.stepStartFork(filesForkBody('abc', plain, 'b'))).toMatchObject({
      error: { code: 'TARGET_NOT_FOUND' },
    });

    const r = runtime({ files: paddock().files, decisions: { decide: async () => 'pass' } });
    r.save('looped', 1, looped());
    r.save('abc', 1, abc());
    const loopRun = await r.run('looped', 1);
    await r.wait(loopRun, finished);
    const loopBody = filesForkBody('looped', loopRun, 'loop');
    expect(r.coordinator.stepStartFork(loopBody)).toMatchObject({
      error: { code: 'TARGET_NOT_FOUND' },
    });
    const runs = r.coordinator.listRuns().length;
    const loopStart = r.coordinator.startRun(loopBody, undefined, {
      runId: loopRun,
      nodeId: 'loop',
      sessionId: 'session_branch',
    });
    expect(loopStart.runId).toBeNull();
    expect(loopStart.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    expect(r.coordinator.listRuns()).toHaveLength(runs);

    const source = await r.run('abc', 1, { sessionId: 'session_release' });
    await r.wait(source, finished);
    const later = await r.run('abc', 1, { sessionId: 'session_release' });
    expect((await r.wait(later, finished)).status).toBe('succeeded');
    expect(
      r.coordinator.stepStartFork(filesForkBody('abc', source, 'b', 'session_release')),
    ).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
  });

  it('keeps the origin bodies while a branch conversation forked from it exists', async () => {
    const r = runtime({ files: paddock().files });
    r.save('abc', 1, abc());
    const source = await r.run('abc', 1);
    const done = await r.wait(source, finished);
    const kept = [...submitted(done, 'a'), ...(done.output?.artifactVersionIds ?? [])];
    expect(kept.length).toBeGreaterThan(1);
    r.store.addForkBranch(source, 'session_branch');
    const later = await r.run('abc', 1);
    expect((await r.wait(later, finished)).status).toBe('succeeded');
    for (const id of kept) expect(r.coordinator.getArtifactText(source, id)).toBeTruthy();

    r.store.deleteForkBranchSession('session_branch');
    const last = await r.run('abc', 1);
    expect((await r.wait(last, finished)).status).toBe('succeeded');
    for (const id of kept) expect(r.coordinator.getArtifactText(source, id)).toBeNull();
  });
});

it('inherits host-recorded meeting lineage on step forks', async () => {
  const r = runtime();
  r.save('abc', 1, abc());
  const meetingHandoff = {
    sourceSessionId: 'meeting',
    commandId: 'handoff',
    decisionVersionId: 'decision',
    criteriaItemMap: [{ position: 1, itemId: 'criterion' }],
  };
  const { runId } = r.coordinator.startRun(
    {
      schemaVersion: '0.1',
      commandId: 'handoff_start',
      mode: 'mock',
      corralId: 'abc',
      definitionRevision: 1,
      sessionId: SESSION,
    },
    undefined,
    undefined,
    { meetingHandoff },
  );
  await r.wait(runId!, finished);
  const fork = await r.run('abc', 1, { forkFrom: { runId: runId!, nodeId: 'b' } });
  expect(r.coordinator.getRunSnapshot(fork)?.meetingHandoff).toEqual(meetingHandoff);
  expect(r.events(fork).find((e) => e.type === 'run.started')?.payload).toMatchObject({
    meetingHandoff,
  });
  await r.wait(fork, finished);
  const point = { sourceRunId: runId!, requestStart: true as const };
  const replay = await r.coordinator.branchRun(
    { ...point, commandId: 'rerun', expectedHash: r.coordinator.branchPreview(point).hash },
    async () => ({ sessionId: 'sub' }),
  );
  expect(replay.runId, JSON.stringify(replay.receipt.error)).toBeTruthy();
  expect(r.coordinator.getRunSnapshot(replay.runId!)?.meetingHandoff).toEqual(meetingHandoff);
});

import {
  type AgentStartInput,
  type ControlEdge,
  CorralDefinition,
  type RunCommand,
  type RunEvent,
} from '@corral/contracts';
import {
  collaborationCorral,
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import {
  Coordinator,
  type CoordinatorDeps,
  InMemoryRunStore,
  InProcessTransport,
  waitForProjection,
  walkPlan,
} from '../src/index.ts';

const sites = ['router', 'isolated_join', 'check', 'review', 'criteria', 'required_task'] as const;
type Site = (typeof sites)[number];
type Variant =
  | 'problem'
  | 'normal'
  | 'failed'
  | 'stale'
  | 'repeat'
  | 'mixed'
  | 'conflict'
  | 'scheduled';
const terminal = (status: string) =>
  ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(status);
const decisionName = 'workflow.default_selected';
const tree = '1'.repeat(40);

function graph(site: Site, variant: Variant) {
  if (site === 'required_task')
    return variant === 'scheduled' ? linearCorral(['worker']) : collaborationCorral();
  if (site === 'review' || site === 'criteria') {
    const d = CorralDefinition.parse(researchTeam);
    const loop = d.nodes.find((n) => n.type === 'loop');
    if (loop && (variant === 'repeat' || variant === 'mixed')) loop.maxIterations = 6;
    d.nodes = d.nodes.filter((n) => n.id !== 'approval');
    d.controlEdges = d.controlEdges.filter((e) => e.source !== 'approval');
    for (const e of d.controlEdges) if (e.target === 'approval') e.target = 'output';
    const output = d.nodes.find((n) => n.type === 'output');
    if (output) output.requireApproval = false;
    return d;
  }
  const isolated = site === 'isolated_join';
  const d = linearCorral(
    isolated ? ['writer', 'left', 'right', 'after'] : ['writer', 'left', 'right'],
  );
  for (const n of d.nodes) {
    if (n.type === 'agent' && n.invocation !== 'observer')
      n.inputBindings = [{ kind: 'run_input', name: 'brief' }];
    if (n.type === 'output')
      n.inputBindings = [
        { kind: 'task_output', name: 'draft', sourceNodeId: isolated ? 'after' : 'writer' },
      ];
  }
  const bindings = [{ kind: 'task_output' as const, name: 'draft', sourceNodeId: 'writer' }];
  if (isolated)
    d.nodes.push({
      id: 'decision',
      type: 'join',
      label: 'Gather',
      policy: 'all',
      branchWorktrees: 'isolated',
    });
  else if (site === 'router')
    d.nodes.push({
      id: 'decision',
      type: 'decision',
      mode: 'router',
      label: 'Route',
      inputBindings: bindings,
      routes: [
        { id: 'left', label: 'Inspect' },
        { id: 'right', label: 'Publish' },
      ],
    });
  else
    d.nodes.push({
      id: 'decision',
      type: 'decision',
      mode: 'check',
      label: 'Check',
      inputBindings: bindings,
      checkIds: ['types'],
    });
  const edges = isolated
    ? [
        ['writer', 'out', 'left'],
        ['writer', 'out', 'right'],
        ['left', 'out', 'decision'],
        ['right', 'out', 'decision'],
        ['decision', 'out', 'after'],
        ['after', 'out', 'output'],
      ]
    : [
        ['writer', 'out', 'decision'],
        ['decision', site === 'check' ? 'pass' : 'left', 'left'],
        ['decision', site === 'check' ? 'fail' : 'right', 'right'],
        ['left', 'out', 'output'],
        ['right', 'out', 'output'],
      ];
  d.controlEdges = edges.map(
    ([source, sourcePort, target], i) =>
      ({ id: 'edge_' + i, source, sourcePort, target, targetPort: 'in' }) as ControlEdge,
  );
  return d;
}

function defaults(events: readonly RunEvent[], site: Site) {
  return events.filter(
    (e) => String(e.type) === decisionName && 'site' in e.payload && e.payload.site === site,
  );
}

function setup(
  site: Site,
  variant: Variant = 'problem',
  options: { parallel?: 'any' | 'all'; redeliver?: boolean } = {},
) {
  const { parallel, redeliver } = options;
  const clock = new FakeClock(),
    store = new InMemoryRunStore();
  const entered = new Gate(),
    release = new Gate();
  const peer = new Gate();
  let arrived = false;
  const reached = async () => {
    arrived = true;
    entered.open();
    await release.wait();
  };
  const starts: AgentStartInput[] = [];
  const joinChoices: string[] = [];
  let childResult: unknown;
  let target: AgentStartInput | undefined;
  let repeatPatch: (() => void) | undefined;
  const agents = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: (_turn, input) =>
      input.nodeId === 'decision' && site === 'router'
        ? variant === 'normal'
          ? 'left'
          : 'unrecognized private answer'
        : 'draft',
    review(input) {
      if (site === 'criteria' && variant === 'mixed' && input.round === 2) return 'inconclusive';
      if (site !== 'review' || variant === 'normal') return 'pass';
      if (variant === 'failed') return 'invalid private review';
      return input.round === 1 || variant === 'repeat' ? 'inconclusive' : 'pass';
    },
    script: async (input, host) => {
      starts.push(input);
      if (input.nodeId === 'peer') await peer.wait();
      if ((site === 'review' || site === 'criteria') && input.nodeId === 'review') {
        if (input.round === 1) await reached();
        if (input.round === 2) repeatPatch?.();
      }
      if (site === 'router' && input.nodeId === 'decision') {
        await reached();
        if (variant === 'failed') return { outcome: 'failed', error: 'chooser failed' };
      }
      if (site === 'required_task' && input.nodeId === 'research') {
        const spawn = await host.invokeTool({
          name: 'spawn_subagents',
          args: { tasks: [{ targetNodeId: 'helper', brief: 'Read the evidence' }] },
        });
        if (!spawn.ok) throw new Error(spawn.error.message);
        childResult = await host.invokeTool({
          name: 'await_tasks',
          args: { taskIds: spawn.result.taskIds },
        });
      }
      if (site === 'required_task' && ['worker', 'helper'].includes(input.nodeId)) {
        target = input;
        const draft = await host.invokeTool({
          name: 'write_artifact',
          args: { text: 'Preserved private draft' },
        });
        if (!draft.ok) throw new Error(draft.error.message);
        await reached();
      }
      return null;
    },
  });
  const files: NonNullable<CoordinatorDeps['files']> = {
    available: () => true,
    execute: async () => ({}),
    worktreeScope: () => 'fixture',
    createBranchWorktrees: async () => {},
    sealBranchWorktrees: async (runId, splitId, _winner, controlRevision) => {
      await reached();
      if (variant === 'failed') throw new Error('Could not seal this arm');
      return {
        purpose: 'join_worktrees',
        splitActivationId: splitId,
        controlRevision,
        canApply: variant !== 'conflict',
        mergeStatus: variant === 'conflict' ? 'conflict' : 'clean',
        mergedTreeHash: variant === 'conflict' ? null : tree,
        conflictFiles: [],
        arms: [0, 1].map((armIndex) => ({
          armIndex,
          firstStepLabel: 'Arm ' + armIndex,
          ref: 'refs/corral/run/' + runId + '/arm/' + splitId + '/' + armIndex,
          treeHash: String(armIndex + 1).repeat(40),
          changedFiles: ['draft'],
        })),
      };
    },
    finishBranchJoin: async (_run, _gate, choice) => {
      joinChoices.push(choice);
    },
    trustedCheckFingerprints: () => ['d'.repeat(64)],
    planCheck: async (input) => ({
      commandId: input.commandId,
      name: 'Types',
      argv: ['node', 'check.mjs'],
      timeoutMs: 1000,
      configRevision: 1,
      fingerprint: 'd'.repeat(64),
      tree,
      trusted: true,
    }),
    runCheck: async (input, plan) => {
      await reached();
      return {
        verificationId: 'check_fixture',
        owner: {
          kind: 'execution',
          runId: input.runId,
          executionId: input.executionId,
          attemptNo: input.attemptNo,
          effectId: input.effectId,
        },
        sessionId: 'session',
        commandId: input.commandId,
        configRevision: 1,
        fingerprint: plan.fingerprint,
        tree: plan.tree,
        state: variant === 'normal' || variant === 'stale' ? 'completed' : 'error',
        verdict: variant === 'normal' || variant === 'stale' ? 'pass' : 'inconclusive',
        exitCode: null,
        signal: null,
        timedOut: false,
        cleanupConfirmed: true,
        targetUnchanged: variant !== 'stale',
        durationMs: 1,
        startedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
        retainUntil: '2027-01-01T00:00:00.000Z',
        output: { text: '', bytes: 0, hash: 'e'.repeat(64), truncated: false },
        stale: variant === 'stale',
      };
    },
  };
  const c = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    ...(redeliver
      ? {
          runner: {
            run(plan, callbacks, signal) {
              return walkPlan(
                plan,
                {
                  ...callbacks,
                  async decide(...args) {
                    if (!['decision', 'review_decision'].includes(args[0]))
                      return callbacks.decide(...args);
                    const [first] = await Promise.all([
                      callbacks.decide(...args),
                      callbacks.decide(...args),
                    ]);
                    return first;
                  },
                  async joined(...args) {
                    if (site === 'isolated_join')
                      await Promise.all([callbacks.joined(...args), callbacks.joined(...args)]);
                    else await callbacks.joined(...args);
                  },
                },
                signal,
              );
            },
          } satisfies NonNullable<CoordinatorDeps['runner']>,
        }
      : {}),
    agents,
    files,
    harnesses: {
      resolve: () => {
        throw new Error('Unexpected harness');
      },
      projectChecks: (_session, checkIds) => ({
        projectId: 'default',
        revision: 1,
        hash: 'b'.repeat(64),
        checkIds,
        lspServerIds: [],
      }),
    },
  });
  const transport = new InProcessTransport(c);
  const definition = graph(site, variant);
  if (parallel) {
    const original = definition.nodes.find((n) => n.id === 'left');
    if (original?.type !== 'agent') throw new Error('Missing parallel peer');
    definition.nodes.push(
      { ...original, id: 'peer', label: 'Independent work' },
      { id: 'join', type: 'join', label: 'Gather', policy: parallel, branchWorktrees: 'shared' },
    );
    for (const e of definition.controlEdges) if (e.target === 'output') e.target = 'join';
    definition.controlEdges.push(
      { id: 'peer_start', source: 'writer', sourcePort: 'out', target: 'peer', targetPort: 'in' },
      { id: 'peer_join', source: 'peer', sourcePort: 'out', target: 'join', targetPort: 'in' },
      { id: 'join_output', source: 'join', sourcePort: 'out', target: 'output', targetPort: 'in' },
    );
  }
  const request = {
    schemaVersion: '0.1',
    commandId: 'start',
    sessionId: 'session',
    mode: 'mock',
    definition,
  } as const;
  const started = c.startRun(request);
  if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
  const runId = started.runId;
  const snapshot = () => c.getSnapshot(runId).projection;
  const events = (id = runId) => store.readEvents(id, 0);
  const send = (command: RunCommand) => c.submit(command);
  const cancel = (whole: boolean) => {
    const command = {
      schemaVersion: '0.1',
      type: 'cancel',
      commandId: whole ? 'cancel_run' : 'cancel_task',
      runId,
      expectedControlRevision: snapshot().controlRevision,
      payload: {
        scope: whole
          ? { kind: 'run' as const }
          : { kind: 'execution' as const, executionId: target?.executionId ?? '' },
        reason: 'Stop',
      },
    } as const;
    const receipt = send(command);
    expect(receipt.error).toBeUndefined();
    expect(send(command).commandId).toBe(receipt.commandId);
  };
  const patch = (label: string) => {
    const revision = snapshot().currentCriteriaVersionId;
    if (!revision) throw new Error('Missing criteria');
    const command = {
      schemaVersion: '0.1',
      runId,
      type: 'patch',
      commandId: label,
      expectedControlRevision: snapshot().controlRevision,
      payload: { kind: 'criteria', baseCriteriaVersionId: revision, criteria: [label] },
    } satisfies RunCommand;
    const receipt = send(command);
    expect(receipt.status).toBe('applied');
    expect(send(command)).toEqual(receipt);
  };
  async function ready() {
    await Promise.race([
      entered.wait(),
      waitForProjection(
        transport,
        runId,
        (p) => terminal(p.status) || p.status === 'awaiting_user',
      ).then((p) => {
        if (!arrived)
          throw new Error('Unexpected state before fixture input: ' + (p.statusReason ?? p.status));
      }),
    ]);
    if (site === 'required_task' && variant !== 'scheduled')
      await waitForProjection(
        transport,
        runId,
        (p) =>
          Object.values(p.executions).some((e) => e.status === 'waiting_children') ||
          terminal(p.status),
      );
  }
  function trigger() {
    if (site === 'criteria' && variant !== 'normal') {
      patch('criteria_1');
      if (variant === 'repeat') repeatPatch = () => patch('criteria_2');
    }
    if (site === 'review' && variant === 'mixed') repeatPatch = () => patch('changed_after_review');
    if (site === 'required_task' && variant !== 'normal') cancel(false);
    release.open();
  }
  const settled = () =>
    waitForProjection(
      transport,
      runId,
      (p) =>
        terminal(p.status) ||
        (p.status === 'awaiting_user' &&
          (site !== 'required_task' ||
            !target ||
            p.executions[target.executionId]?.status === 'cancelled')),
    );
  return {
    c,
    transport,
    runId,
    starts,
    joinChoices,
    peer,
    ready,
    trigger,
    cancel,
    release,
    settled,
    snapshot,
    events,
    child: () => target,
    childResult: () => childResult,
    replayStart: () => expect(c.startRun(request).runId).toBe(runId),
  };
}

const cases: { site: Site; variant: Variant; rule: string; action: string; status: string }[] = [
  {
    site: 'router',
    variant: 'problem',
    rule: 'router_unresolved',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'router',
    variant: 'failed',
    rule: 'router_unresolved',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'isolated_join',
    variant: 'problem',
    rule: 'join_preserve_arms',
    action: 'continue_without_apply',
    status: 'succeeded',
  },
  {
    site: 'isolated_join',
    variant: 'conflict',
    rule: 'join_preserve_arms',
    action: 'continue_without_apply',
    status: 'succeeded',
  },
  {
    site: 'isolated_join',
    variant: 'failed',
    rule: 'join_seal_unconfirmed',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'check',
    variant: 'problem',
    rule: 'check_unverified',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'check',
    variant: 'stale',
    rule: 'check_unverified',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'review',
    variant: 'problem',
    rule: 'review_recheck_once',
    action: 'take_revise',
    status: 'succeeded',
  },
  {
    site: 'review',
    variant: 'failed',
    rule: 'review_unverified',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'criteria',
    variant: 'problem',
    rule: 'criteria_recheck_once',
    action: 'take_revise',
    status: 'succeeded',
  },
  {
    site: 'required_task',
    variant: 'problem',
    rule: 'required_child_cancelled',
    action: 'return_cancelled',
    status: 'succeeded',
  },
  {
    site: 'required_task',
    variant: 'scheduled',
    rule: 'required_task_stopped',
    action: 'stop_branch',
    status: 'failed',
  },
];

async function countPersonCalls() {
  const clock = new FakeClock(),
    store = new InMemoryRunStore();
  const c = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      review: (input) => (input.round === 1 ? 'inconclusive' : 'pass'),
    }),
  });
  const transport = new InProcessTransport(c);
  const { runId } = c.startRun({
    schemaVersion: '0.1',
    commandId: 'representative',
    mode: 'mock',
    definition: CorralDefinition.parse(researchTeam),
  });
  if (!runId) throw new Error('Research crew did not start');
  const calls: string[] = [];
  for (let i = 0; i < 5; i++) {
    const projection = await waitForProjection(
      transport,
      runId,
      (p) => terminal(p.status) || Object.values(p.approvals).some((a) => a.status === 'pending'),
    );
    if (terminal(projection.status)) {
      expect(projection.status).toBe('succeeded');
      const events = store.readEvents(runId, 0);
      expect(events.filter((e) => e.type === 'approval.requested')).toHaveLength(calls.length);
      return { calls, events };
    }
    const pending = Object.values(projection.approvals).find((a) => a.status === 'pending');
    if (!pending?.subjectVersionIds[0]) throw new Error('Approval has no pinned subject');
    calls.push(pending.kind);
    const receipt = await transport.sendCommand({
      schemaVersion: '0.1',
      runId,
      type: 'resolve_approval',
      commandId: 'answer_' + i,
      expectedControlRevision: projection.controlRevision,
      payload: {
        approvalId: pending.approvalId,
        subjectVersionId: pending.subjectVersionIds[0],
        decision: 'approve',
      },
    });
    expect(receipt.error).toBeUndefined();
  }
  throw new Error('Research crew exceeded the bounded fixture');
}

describe('crew flow defaults', () => {
  it('calls the person only for the two authored approvals in the research crew', async () => {
    const { calls, events } = await countPersonCalls();
    expect(calls).toEqual(['user_action', 'final_output']);
    expect(defaults(events, 'review')).toHaveLength(1);
  });

  it('one press restarts only the stopped delegated task after its parent consumed the result', async () => {
    const f = setup('required_task');
    await f.ready();
    f.trigger();
    const source = await f.settled();
    expect(source.status).toBe('succeeded');
    const old = f.child();
    if (!old) throw new Error('No stopped child');
    const decision = defaults(f.events(), 'required_task')[0];
    expect(decision).toBeDefined();
    const command = {
      schemaVersion: '0.1',
      runId: f.runId,
      commandId: 'recover_child',
      type: 'restart_task',
      expectedControlRevision: source.controlRevision,
      payload: { taskId: old.taskId, previousExecutionId: old.executionId },
    } as const;
    const receipt = await f.transport.sendCommand(command);
    expect(receipt).toMatchObject({ status: 'applied', recoveryRunId: expect.any(String) });
    expect(await f.transport.sendCommand(command)).toEqual(receipt);
    const nextId = 'recoveryRunId' in receipt ? receipt.recoveryRunId : null;
    if (typeof nextId !== 'string') throw new Error('Missing successor');
    expect(nextId).not.toBe(f.runId);
    expect(f.events(nextId).find((e) => e.type === 'run.started')).toMatchObject({
      payload: {
        restartedFromTask: {
          runId: f.runId,
          taskId: old.taskId,
          executionId: old.executionId,
          attemptNo: old.attemptNo,
          defaultEventId: decision?.eventId,
        },
      },
    });

    await waitForProjection(f.transport, nextId, (p) => terminal(p.status));
    const starts = f.starts.filter((i) => i.runId === nextId);
    expect(starts.map((i) => i.nodeId)).toEqual(['helper']);
    expect(starts[0]?.inputs.filter((i) => i.name !== 'previous_attempt_result')).toEqual(
      old.inputs,
    );
    expect(f.snapshot()).toEqual(source);
    const other = await f.transport.sendCommand({ ...command, commandId: 'second_recovery' });
    expect(other.status).toBe('rejected');
    expect(f.starts.filter((i) => i.runId === nextId)).toHaveLength(1);
  });

  it.each(['any', 'all'] as const)(
    '%s joins respect an unresolved route in one arm',
    async (policy) => {
      const f = setup('router', 'problem', { parallel: policy });
      await f.ready();
      f.trigger();
      const boundary = await waitForProjection(
        f.transport,
        f.runId,
        (p) =>
          p.status === 'awaiting_user' ||
          terminal(p.status) ||
          defaults(f.events(), 'router').length > 0,
      );
      try {
        expect(boundary.status).not.toBe('awaiting_user');
        f.peer.open();
        const final = await waitForProjection(f.transport, f.runId, (p) => terminal(p.status));
        expect(final.status).toBe(policy === 'any' ? 'succeeded' : 'failed');
        if (policy === 'all') expect(final.statusReason).toBe('router_unresolved');
        expect(defaults(f.events(), 'router')).toHaveLength(1);
        expect(f.events().filter((e) => e.type === 'output.finalized')).toHaveLength(
          policy === 'any' ? 1 : 0,
        );
      } finally {
        f.peer.open();
      }
    },
  );

  it.each(cases)(
    '$site / $variant records $rule once and reaches $status without a person',
    async ({ site, variant, rule, action, status }) => {
      const f = setup(site, variant);
      await f.ready();
      f.replayStart();
      f.trigger();
      const final = await f.settled();
      const events = f.events();
      expect(final.status).toBe(status);
      if (status === 'failed') expect(final.statusReason).toBe(rule);
      const records = defaults(events, site);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        actor: { kind: 'runtime' },
        causedByEventIds: expect.any(Array),
        payload: {
          site,
          action,
          reasonCode: rule,
          controlRevision: expect.any(Number),
          evidenceRefs: expect.any(Array),
        },
      });
      expect(records[0]?.causedByEventIds.length).toBeGreaterThan(0);
      expect(events.filter((e) => e.type === 'approval.requested')).toHaveLength(0);
      expect(JSON.stringify(records)).not.toMatch(
        /unrecognized private answer|invalid private review|Preserved private draft/,
      );
      if (site === 'router') {
        expect(records[0]).toMatchObject({
          payload: { connectedRouteIds: ['left', 'right'], attemptNo: 1 },
        });
        expect(f.starts.map((i) => i.nodeId)).not.toContain('right');
        expect(f.starts.map((i) => i.nodeId)).not.toContain('left');
      }
      if (site === 'isolated_join') {
        expect(f.joinChoices).not.toContain('apply_and_continue');
        if (variant !== 'failed')
          expect(records[0]).toMatchObject({
            payload: {
              splitActivationId: expect.any(String),
              winningArmIndex: null,
              mergeStatus: variant === 'conflict' ? 'conflict' : 'clean',
            },
          });
      }
      if (site === 'check') {
        expect(records[0]).toMatchObject({
          payload: {
            evidenceRefs: expect.arrayContaining([{ kind: 'check', id: 'check_fixture' }]),
          },
        });
        expect(final.nodeExecutions.decision).toHaveLength(1);
        expect(final.nodeExecutions.right ?? []).toHaveLength(0);
      }
      if (site === 'review' || site === 'criteria') {
        expect(records[0]).toMatchObject({
          payload: {
            evidenceRefs: expect.arrayContaining([
              expect.objectContaining({ kind: 'review' }),
              expect.objectContaining({ kind: 'artifact' }),
            ]),
          },
        });
        expect(final.nodeExecutions.review).toHaveLength(action === 'take_revise' ? 2 : 1);
        if (site === 'criteria') {
          const rounds = Object.values(final.iterations);
          expect(rounds[1]?.criteriaVersionId).not.toEqual(rounds[0]?.criteriaVersionId);
          expect(records[0]).toMatchObject({
            payload: {
              evidenceRefs: expect.arrayContaining([
                { kind: 'criteria_before', id: rounds[0]?.criteriaVersionId },
                { kind: 'criteria_after', id: rounds[1]?.criteriaVersionId },
              ]),
            },
          });
        }
      }
      if (site === 'required_task') {
        const task = f.child();
        if (!task) throw new Error('Missing stopped task');
        expect(records[0]).toMatchObject({
          executionId: task.executionId,
          taskId: task.taskId,
          payload: { attemptNo: 1 },
        });
        expect(final.tasks[task.taskId]?.status).toBe('cancelled');
        expect(f.starts.filter((i) => i.taskId === task.taskId)).toHaveLength(1);
        if (variant !== 'scheduled')
          expect(f.childResult()).toMatchObject({
            ok: true,
            result: {
              tasks: expect.arrayContaining([
                expect.objectContaining({ status: 'cancelled', artifactVersionIds: [] }),
              ]),
            },
          });
      }
      const late = f.c.submit({
        schemaVersion: '0.1',
        runId: f.runId,
        commandId: 'late_approval',
        type: 'resolve_approval',
        expectedControlRevision: final.controlRevision,
        payload: {
          approvalId: 'stale_gate',
          subjectVersionId: 'stale_subject',
          decision: 'approve',
        },
      });
      expect(late.status).toBe('rejected');
      f.replayStart();
      expect(defaults(f.events(), site)).toEqual(records);
    },
  );

  it.each(sites)(
    '%s redelivery of the same activation or scoped command commits one default',
    async (site) => {
      const f = setup(site, 'problem', { redeliver: true });
      await f.ready();
      f.trigger();
      await f.settled();
      expect(defaults(f.events(), site)).toHaveLength(1);
      expect(f.events().filter((e) => e.type === 'approval.requested')).toHaveLength(0);
      if (site === 'check' || site === 'router')
        expect(f.snapshot().nodeExecutions.decision).toHaveLength(1);
      if (site === 'isolated_join')
        expect(f.events().filter((e) => e.type === 'workflow.joined')).toHaveLength(1);
      if (site === 'required_task')
        expect(
          f.events().filter((e) => e.type === 'cancel.confirmed' && e.commandId === 'cancel_task'),
        ).toHaveLength(1);
    },
  );

  it.each(sites)(
    '%s discards evidence delivered after a whole-run cancellation fence',
    async (site) => {
      const f = setup(site);
      await f.ready();
      f.cancel(true);
      f.release.open();
      await waitForProjection(f.transport, f.runId, (p) => terminal(p.status));
      expect(f.snapshot().status).toBe('cancelled');
      expect(defaults(f.events(), site)).toEqual([]);
      expect(f.events().filter((e) => e.type === 'output.finalized')).toEqual([]);
      expect(f.joinChoices).toEqual([]);
    },
  );

  it.each(['router', 'check', 'review', 'criteria', 'required_task'] as const)(
    '%s normal evidence continues without a fallback',
    async (site) => {
      const f = setup(site, 'normal');
      await f.ready();
      f.trigger();
      const final = await f.settled();
      expect(final.status).toBe('succeeded');
      expect(defaults(f.events(), site)).toEqual([]);
    },
  );

  it.each([
    ['criteria', 'review'],
    ['review', 'criteria'],
  ] as const)(
    '%s and %s share a single recheck even with six available rounds',
    async (first, second) => {
      const f = setup(first, 'mixed');
      await f.ready();
      f.trigger();
      const final = await f.settled();
      expect(final).toMatchObject({ status: 'failed', statusReason: second + '_unverified' });
      expect(final.nodeExecutions.review).toHaveLength(2);
      expect(defaults(f.events(), first).map((e) => e.payload)).toMatchObject([
        { action: 'take_revise' },
      ]);
      expect(defaults(f.events(), second).map((e) => e.payload)).toMatchObject([
        { action: 'stop_branch' },
      ]);
    },
  );

  it.each([
    ['criteria', 'criteria_unverified'],
    ['review', 'review_unverified'],
  ] as const)('%s stops after its single automatic recheck', async (site, reason) => {
    const f = setup(site, 'repeat');
    await f.ready();
    f.trigger();
    const final = await f.settled();
    expect(final).toMatchObject({ status: 'failed', statusReason: reason });
    expect(final.nodeExecutions.review).toHaveLength(2);
    expect(defaults(f.events(), site).map((e) => e.payload)).toMatchObject([
      { action: 'take_revise' },
      { action: 'stop_branch', reasonCode: reason },
    ]);
    expect(f.events().filter((e) => e.type === 'approval.requested')).toHaveLength(0);
  });
});

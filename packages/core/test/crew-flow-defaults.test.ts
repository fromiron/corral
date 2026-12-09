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
import { scrubRunEvents } from '../src/public-event.ts';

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
  | 'uncertain'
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
  options: {
    parallel?: 'any' | 'all';
    redeliver?: boolean;
    duplicateRepeat?: boolean;
    configure?: (d: CorralDefinition) => void;
    onStart?: (input: AgentStartInput) => Promise<void>;
    cancelRound?: number;
    applying?: { entered: Gate; release: Gate };
  } = {},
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
  let receiptAtConsumption: unknown;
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
      await options.onStart?.(input);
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
        receiptAtConsumption = c.getReceipt(input.runId, 'cancel_task');
      }
      if (
        site === 'required_task' &&
        ['worker', 'helper'].includes(input.nodeId) &&
        (!options.cancelRound || options.cancelRound === input.round)
      ) {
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
    finishBranchJoin: async (_run, _gate, choice, operationId, guard) => {
      if (options.applying) {
        options.applying.entered.open();
        await options.applying.release.wait();
      }
      guard();
      joinChoices.push(choice);
      return {
        state: variant === 'uncertain' ? 'uncertain' : 'applied',
        beforeCheckpointId: 'before_apply',
        operationId,
      };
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
              let previousReview: Parameters<typeof callbacks.decide> | undefined;
              return walkPlan(
                plan,
                {
                  ...callbacks,
                  async decide(...args) {
                    if (!['decision', 'review_decision'].includes(args[0]))
                      return callbacks.decide(...args);
                    if (args[0] === 'review_decision' && args[1]?.no === 1) previousReview = args;
                    const [first] = await Promise.all([
                      callbacks.decide(...args),
                      callbacks.decide(...args),
                    ]);
                    return first;
                  },
                  async loopEntered(...args) {
                    if (options.duplicateRepeat && args[0] === 'review_loop' && args[1] === 2)
                      await Promise.all([
                        callbacks.loopEntered(...args),
                        callbacks.loopEntered(...args),
                      ]);
                    else await callbacks.loopEntered(...args);
                    if (args[0] === 'review_loop' && args[1] === 2 && previousReview) {
                      expect(await callbacks.decide(...previousReview)).toBeNull();
                    }
                  },
                  async loopLeft(...args) {
                    await callbacks.loopLeft(...args);
                    if (
                      options.duplicateRepeat &&
                      args[0] === 'review_loop' &&
                      args[2] === 'revise'
                    )
                      await callbacks.loopLeft(...args);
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
  options.configure?.(definition);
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
  let scopedCommand: RunCommand | undefined;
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
    if (!whole) scopedCommand = command;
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
    patch,
    cancel,
    release,
    settled,
    snapshot,
    events,
    child: () => target,
    childResult: () => childResult,
    receiptAtConsumption: () => receiptAtConsumption,
    replayCancelAfterRecovery: () => {
      if (!scopedCommand) throw new Error('Missing scoped command');
      const recovered = new Coordinator({
        clock,
        timers: clock,
        store,
        agents,
        ids: new SequentialIdFactory(),
      });
      return {
        read: recovered.getReceipt(runId, scopedCommand.commandId),
        replayed: recovered.submit(scopedCommand),
      };
    },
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
    rule: 'join_applied',
    action: 'apply_and_continue',
    status: 'succeeded',
  },
  {
    site: 'isolated_join',
    variant: 'uncertain',
    rule: 'join_apply_unconfirmed',
    action: 'stop_branch',
    status: 'failed',
  },
  {
    site: 'isolated_join',
    variant: 'conflict',
    rule: 'join_conflict',
    action: 'stop_branch',
    status: 'failed',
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

  it('a missing inner all arm does not consume a surviving outer any', async () => {
    const f = setup('router', 'problem', {
      parallel: 'any',
      configure: (d) => {
        const left = d.nodes.find((n) => n.id === 'left')!;
        d.nodes.push(
          { ...left, id: 'inner' },
          { ...left, id: 'sibling' },
          { id: 'required', type: 'join', label: 'Inner', policy: 'all' },
        );
        d.controlEdges.find((e) => e.target === 'decision')!.target = 'inner';
        for (const edge of d.controlEdges)
          if (['left', 'right'].includes(edge.source)) edge.target = 'required';
        for (const [source, target] of [
          ['inner', 'decision'],
          ['inner', 'sibling'],
          ['sibling', 'required'],
          ['required', 'join'],
        ] as const)
          d.controlEdges.push({
            id: source + '_' + target,
            source,
            target,
            sourcePort: 'out',
            targetPort: 'in',
          });
      },
    });
    await f.ready();
    f.trigger();
    await waitForProjection(
      f.transport,
      f.runId,
      (p) => Object.keys(p.workflowDefaults ?? {}).length > 0 || terminal(p.status),
    );
    f.peer.open();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    expect(
      f
        .events()
        .filter((e) => e.type === 'workflow.joined')
        .map((e) => e.payload.nodeId),
    ).toEqual(['join']);
    expect(defaults(f.events(), 'router')[0]?.payload).toMatchObject({
      splitActivationId: expect.any(String),
      armIndex: expect.any(Number),
    });
  });
  it('both missing any arms produce two scoped choices and one causal Run failure', async () => {
    const f = setup('router', 'problem', {
      parallel: 'any',
      configure: (d) => {
        const router = d.nodes.find((n) => n.type === 'decision')!;
        d.nodes = d.nodes.map((n) => (n.id === 'peer' ? { ...router, id: 'peer' } : n));
        d.controlEdges.find((e) => e.source === 'peer')!.sourcePort = 'left';
      },
    });
    await f.ready();
    f.trigger();
    f.peer.open();
    const final = await f.settled();
    expect(final).toMatchObject({ status: 'failed', statusReason: 'router_unresolved' });
    const choices = Object.values(final.workflowDefaults ?? {});
    expect(new Set(choices.map((d) => d.activationId)).size).toBe(2);
    expect(new Set(choices.map((d) => d.splitActivationId)).size).toBe(1);
    expect(
      f.events().filter((e) => e.type === 'run.state_changed' && e.payload.to === 'failed'),
    ).toHaveLength(1);
  });
  it('keeps a shared Loop round until its remaining any arm reaches the exit', async () => {
    const f = setup('router', 'problem', {
      parallel: 'any',
      configure: (d) => {
        d.nodes.push(
          { id: 'round', type: 'loop', label: 'Round', maxIterations: 2 },
          {
            id: 'end_round',
            type: 'decision',
            mode: 'rule',
            rule: 'required_tasks_submitted',
            label: 'Finish',
            parentId: 'round',
            inputBindings: [{ kind: 'task_output', sourceNodeId: 'writer', name: 'draft' }],
          },
        );
        d.entryNodeId = 'round';
        for (const n of d.nodes) if (!['round', 'output'].includes(n.id)) n.parentId = 'round';
        d.controlEdges.find((e) => e.target === 'output')!.target = 'end_round';
        d.controlEdges.push(
          {
            id: 'end_yes',
            source: 'end_round',
            sourcePort: 'yes',
            target: 'round',
            targetPort: 'exit',
          },
          {
            id: 'end_no',
            source: 'end_round',
            sourcePort: 'no',
            target: 'round',
            targetPort: 'repeat',
          },
        );
        d.controlEdges.push(
          {
            id: 'round_in',
            source: 'round',
            sourcePort: 'body',
            target: 'writer',
            targetPort: 'in',
          },
          {
            id: 'round_out',
            source: 'round',
            sourcePort: 'next',
            target: 'output',
            targetPort: 'in',
          },
        );
      },
    });
    await f.ready();
    f.trigger();
    const open = await waitForProjection(
      f.transport,
      f.runId,
      (p) => Object.keys(p.workflowDefaults ?? {}).length > 0 || terminal(p.status),
    );
    expect(Object.values(open.iterations).map((i) => i.outcome)).toEqual([null]);
    f.peer.open();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.iterations).map((i) => i.outcome)).toEqual(['pass']);
  });
  it('a late valid verdict retains both its original inputs when another Loop promotes the latest of two changes', async () => {
    const peerStart = new Gate(),
      peerRound = new Gate(),
      finishPeer = new Gate();
    const f = setup('criteria', 'problem', {
      redeliver: true,
      onStart: async (input) => {
        if (input.nodeId === 'before_peer') await peerStart.wait();
        if (input.nodeId === 'peer_body') {
          peerRound.open();
          await finishPeer.wait();
        }
      },
      configure: (d) => {
        const agent = d.nodes.find((n) => n.id === 'write')!;
        if (agent.type !== 'agent' || agent.invocation === 'observer')
          throw new Error('missing writer');
        const peer = { ...agent, inputBindings: [{ kind: 'run_input' as const, name: 'brief' }] };
        const { parentId: _, ...outside } = peer;
        d.nodes.push(
          { ...outside, id: 'before_peer' },
          { id: 'other', type: 'loop', label: 'Independent loop', maxIterations: 2 },
          { ...peer, id: 'peer_body', parentId: 'other' },
          {
            id: 'peer_end',
            type: 'decision',
            mode: 'rule',
            rule: 'required_tasks_submitted',
            label: 'Done',
            parentId: 'other',
            inputBindings: [{ kind: 'task_output', sourceNodeId: 'peer_body', name: 'draft' }],
          },
          { id: 'gather', type: 'join', label: 'Finish', policy: 'all' },
        );
        for (const e of d.controlEdges) if (e.target === 'output') e.target = 'gather';
        for (const [source, sourcePort, target, targetPort] of [
          ['research', 'out', 'before_peer', 'in'],
          ['before_peer', 'out', 'other', 'enter'],
          ['other', 'body', 'peer_body', 'in'],
          ['peer_body', 'out', 'peer_end', 'in'],
          ['peer_end', 'yes', 'other', 'exit'],
          ['peer_end', 'no', 'other', 'repeat'],
          ['other', 'next', 'gather', 'in'],
          ['gather', 'out', 'output', 'in'],
        ] as const)
          d.controlEdges.push({
            id: source + '_' + sourcePort + '_' + target,
            source,
            sourcePort,
            target,
            targetPort,
          });
      },
    });
    await f.ready();
    const original = f.snapshot().currentCriteriaVersionId;
    f.patch('first_patch');
    f.patch('last_patch');
    const latest = f.snapshot().currentCriteriaVersionId;
    peerStart.open();
    await peerRound.wait();
    f.release.open();
    finishPeer.open();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    expect(
      Object.values(final.reviews).map((r) => [r.criteriaVersionId, r.verdict, r.stale]),
    ).toEqual([
      [original, 'pass', true],
      [latest, 'pass', false],
    ]);
    expect(Object.values(final.workflowDefaults ?? {})).toMatchObject([
      {
        reasonCode: 'criteria_recheck_once',
        evidenceRefs: expect.arrayContaining([
          { kind: 'criteria_before', id: original },
          { kind: 'criteria_after', id: latest },
        ]),
      },
    ]);
  });
  it('redelivering the automatic repeat at both Loop boundaries opens one second round', async () => {
    const f = setup('review', 'problem', { redeliver: true, duplicateRepeat: true });
    await f.ready();
    f.trigger();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.iterations).map((i) => [i.no, i.outcome])).toEqual([
      [1, 'revise'],
      [2, 'pass'],
    ]);
    expect(final.nodeExecutions.review).toHaveLength(2);
    expect(defaults(f.events(), 'review')).toHaveLength(1);
  });
  it('records no repeat at the final Loop boundary on duplicate delivery', async () => {
    const f = setup('criteria', 'problem', {
      redeliver: true,
      configure: (d) => {
        const loop = d.nodes.find((n) => n.type === 'loop')!;
        loop.maxIterations = 1;
      },
    });
    await f.ready();
    f.trigger();
    const final = await f.settled();
    expect(final.statusReason).toBe('criteria_unverified');
    expect(Object.values(final.workflowDefaults ?? {}).map((d) => d.action)).toEqual([
      'stop_branch',
    ]);
    expect(final.nodeExecutions.review).toHaveLength(1);
  });
  it.each([true, false])(
    'a cancelled prerequisite uses its authored no exit when present (%s)',
    async (wired) => {
      const f = setup('required_task', 'scheduled', {
        configure: (d) => {
          const worker = d.nodes.find((n) => n.id === 'worker')!;
          d.nodes.push(
            {
              id: 'submitted',
              type: 'decision',
              mode: 'rule',
              rule: 'required_tasks_submitted',
              label: 'Inputs',
              inputBindings: [{ kind: 'task_output', sourceNodeId: 'worker', name: 'result' }],
            },
            { ...worker, id: 'fallback' },
          );
          const output = d.nodes.find((n) => n.type === 'output')!;
          output.inputBindings = [
            { kind: 'task_output', sourceNodeId: 'worker', name: 'primary', optional: true },
            { kind: 'task_output', sourceNodeId: 'fallback', name: 'secondary', optional: true },
          ];
          d.controlEdges.find((e) => e.source === 'worker')!.target = 'submitted';
          d.controlEdges.push({
            id: 'yes',
            source: 'submitted',
            sourcePort: 'yes',
            target: 'output',
            targetPort: 'in',
          });
          if (wired)
            d.controlEdges.push(
              {
                id: 'no',
                source: 'submitted',
                sourcePort: 'no',
                target: 'fallback',
                targetPort: 'in',
              },
              {
                id: 'fallback_out',
                source: 'fallback',
                sourcePort: 'out',
                target: 'output',
                targetPort: 'in',
              },
            );
          else d.nodes = d.nodes.filter((n) => n.id !== 'fallback');
          if (!wired)
            output.inputBindings = output.inputBindings.filter((b) => b.sourceNodeId === 'worker');
        },
      });
      await f.ready();
      f.trigger();
      const final = await f.settled();
      expect(final.status).toBe(wired ? 'succeeded' : 'failed');
      const branches = f
        .events()
        .filter((e) => e.type === 'workflow.branch_selected' && e.payload.nodeId === 'submitted');
      if (wired)
        expect(branches).toMatchObject([
          { payload: { selectedPort: 'no', reasonCode: 'tasks_unfinished' } },
        ]);
      else expect(final.statusReason).toBe('required_task_stopped');
    },
  );
  it('revalidates the live session writer after a clean plan and before the first edit', async () => {
    const applying = { entered: new Gate(), release: new Gate() },
      startWriting = new Gate(),
      writing = new Gate(),
      done = new Gate();
    const f = setup('isolated_join', 'problem', {
      applying,
      onStart: async (input) => {
        if (input.nodeId === 'reader') await startWriting.wait();
        if (input.nodeId === 'live_writer') {
          writing.open();
          await done.wait();
        }
      },
      configure: (d) => {
        const agent = d.nodes.find((n) => n.id === 'writer')!;
        if (agent.type !== 'agent') throw new Error('Missing writer');
        d.roles.push({
          ...d.roles.find((r) => r.id === agent.roleId)!,
          id: 'writes_files',
          allowedWorkTools: ['write_artifact', 'write_file'],
        });
        d.nodes.push(
          { ...agent, id: 'outer' },
          { ...agent, id: 'reader' },
          { ...agent, id: 'live_writer', roleId: 'writes_files' },
          { id: 'combined', type: 'join', label: 'Both', policy: 'all' },
        );
        d.entryNodeId = 'outer';
        d.controlEdges.find((e) => e.target === 'output')!.target = 'combined';
        for (const [source, target] of [
          ['outer', 'writer'],
          ['outer', 'reader'],
          ['reader', 'live_writer'],
          ['live_writer', 'combined'],
          ['combined', 'output'],
        ] as const)
          d.controlEdges.push({
            id: source + '_' + target,
            source,
            sourcePort: 'out',
            target,
            targetPort: 'in',
          });
      },
    });
    await f.ready();
    f.trigger();
    await applying.entered.wait();
    startWriting.open();
    await writing.wait();
    applying.release.open();
    try {
      const seen = await waitForProjection(
        f.transport,
        f.runId,
        (p) =>
          Object.values(p.workflowDefaults ?? {}).some((d) => d.site === 'isolated_join') ||
          terminal(p.status),
      );
      expect(Object.values(seen.workflowDefaults ?? {})).toMatchObject([
        { mergeStatus: 'clean', applyState: 'refused', action: 'stop_branch' },
      ]);
      expect(f.joinChoices).toEqual([]);
    } finally {
      done.open();
    }
    expect((await f.settled()).statusReason).toBe('join_apply_unconfirmed');
  });
  it('keeps the Run cancel receipt pending until a guarded Join application exits', async () => {
    const applying = { entered: new Gate(), release: new Gate() };
    const f = setup('isolated_join', 'problem', { applying, redeliver: true });
    await f.ready();
    f.trigger();
    await applying.entered.wait();
    f.cancel(true);
    try {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      expect(f.snapshot().status).toBe('cancelling');
      expect(f.c.getReceipt(f.runId, 'cancel_run')?.status).toBe('accepted');
    } finally {
      applying.release.open();
    }
    await f.settled();
    expect(f.c.getReceipt(f.runId, 'cancel_run')?.status).toBe('applied');
    expect(f.joinChoices).toEqual([]);
    expect(
      f
        .events()
        .filter((e) => e.type === 'workflow.joined' || e.type === 'workflow.default_selected'),
    ).toEqual([]);
  });
  it.each(['authored_no', 'unwired_no', 'step_input', 'output_input'] as const)(
    'finishes the viable arm and handles the cancelled prerequisite at %s',
    async (mode) => {
      const f = setup('required_task', 'scheduled', {
        configure: (d) => {
          const agent = d.nodes.find((n) => n.id === 'worker')!;
          d.entryNodeId = 'origin';
          d.nodes.push(
            { ...agent, id: 'origin' },
            { ...agent, id: 'peer' },
            { ...agent, id: 'recover' },
            { id: 'gather', type: 'join', label: 'First', policy: 'any' },
            {
              id: 'required',
              type: 'decision',
              mode: 'rule',
              rule: 'required_tasks_submitted',
              label: 'Submitted',
              inputBindings: [{ kind: 'task_output', sourceNodeId: 'worker', name: 'result' }],
            },
          );
          const output = d.nodes.find((n) => n.type === 'output')!;
          output.inputBindings = [
            { kind: 'task_output', sourceNodeId: 'recover', name: 'result', optional: true },
            { kind: 'task_output', sourceNodeId: 'worker', name: 'original', optional: true },
          ];
          d.controlEdges = (
            [
              ['origin', 'out', 'worker'],
              ['origin', 'out', 'peer'],
              ['worker', 'out', 'gather'],
              ['peer', 'out', 'gather'],
              ['gather', 'out', 'required'],
              ['required', 'yes', 'output'],
              ['required', 'no', 'recover'],
              ['recover', 'out', 'output'],
            ] as const
          ).map(([source, sourcePort, target], i) => ({
            id: 'e' + i,
            source,
            sourcePort,
            target,
            targetPort: 'in',
          }));
          if (mode === 'unwired_no' || mode === 'output_input') {
            d.nodes = d.nodes.filter((n) => n.id !== 'recover');
            d.controlEdges = d.controlEdges.filter(
              (e) => e.target !== 'recover' && e.source !== 'recover',
            );
            output.inputBindings = [{ kind: 'task_output', sourceNodeId: 'worker', name: 'work' }];
          }
          if (mode === 'step_input' || mode === 'output_input') {
            d.nodes = d.nodes.filter((n) => n.id !== 'required');
            d.controlEdges = d.controlEdges.filter((e) => e.source !== 'required');
            d.controlEdges.find((e) => e.target === 'required')!.target =
              mode === 'step_input' ? 'recover' : 'output';
            const recover = d.nodes.find((n) => n.id === 'recover');
            if (recover?.type === 'agent' && recover.invocation !== 'observer')
              recover.inputBindings = [
                { kind: 'task_output', sourceNodeId: 'worker', name: 'missing' },
              ];
          }
        },
      });
      await f.ready();
      f.trigger();
      await waitForProjection(
        f.transport,
        f.runId,
        (p) =>
          Object.values(p.workflowDefaults ?? {}).some(
            (d) => d.reasonCode === 'required_task_stopped',
          ) || terminal(p.status),
      );
      f.peer.open();
      const final = await f.settled();
      expect(Object.values(final.tasks).find((t) => t.nodeId === 'peer')?.status).toBe('completed');
      expect(
        Object.values(final.tasks).find((t) => t.nodeId === 'worker')?.submittedArtifactVersionIds,
      ).toEqual([]);
      if (mode === 'authored_no') {
        expect(final.status).toBe('succeeded');
        expect(
          f
            .events()
            .filter((e) => e.type === 'workflow.branch_selected')
            .map((e) => e.payload.selectedPort),
        ).toEqual(['no']);
        expect(final.nodeExecutions.recover).toHaveLength(1);
      } else {
        expect(final).toMatchObject({ status: 'failed', statusReason: 'required_task_stopped' });
        const selection = f.events().find((e) => e.type === 'workflow.default_selected');
        expect(
          f.events().find((e) => e.type === 'run.state_changed' && e.payload.to === 'failed')
            ?.causedByEventIds,
        ).toEqual([selection?.eventId]);
        expect(final.output).toBeNull();
      }
    },
  );

  it('a later successful Loop activation clears the earlier cancelled submission from the outgoing rule', async () => {
    const f = setup('required_task', 'scheduled', {
      cancelRound: 1,
      configure: (d) => {
        const worker = d.nodes.find((n) => n.id === 'worker')!;
        worker.parentId = 'round';
        d.entryNodeId = 'round';
        const rule = {
          type: 'decision' as const,
          mode: 'rule' as const,
          rule: 'required_tasks_submitted' as const,
          label: 'Submitted',
          inputBindings: [{ kind: 'task_output' as const, sourceNodeId: 'worker', name: 'result' }],
        };
        d.nodes.push(
          { id: 'round', type: 'loop', label: 'Attempts', maxIterations: 2 },
          { ...rule, id: 'inside', parentId: 'round' },
          { ...rule, id: 'outside' },
        );
        d.controlEdges = (
          [
            ['round', 'body', 'worker', 'in'],
            ['worker', 'out', 'inside', 'in'],
            ['inside', 'yes', 'round', 'exit'],
            ['inside', 'no', 'round', 'repeat'],
            ['round', 'next', 'outside', 'in'],
            ['outside', 'yes', 'output', 'in'],
            ['outside', 'no', 'output', 'in'],
          ] as const
        ).map(([source, sourcePort, target, targetPort], i) => ({
          id: 'e' + i,
          source,
          sourcePort,
          target,
          targetPort,
        }));
      },
    });
    await f.ready();
    f.trigger();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    const decisions = f.events().filter((e) => e.type === 'workflow.branch_selected');
    expect(decisions.map((e) => e.payload.selectedPort)).toEqual(['no', 'yes', 'yes']);
    const recent = final.executions[final.nodeExecutions.worker!.at(-1)!]!;
    expect(decisions.at(-1)?.payload.evidenceRefs).toEqual([{ kind: 'task', id: recent.taskId }]);
  });
  it('a cancelled second attempt cannot borrow the first Loop round submission', async () => {
    const f = setup('required_task', 'scheduled', {
      cancelRound: 2,
      configure: (d) => {
        const worker = d.nodes.find((n) => n.id === 'worker')!;
        const fallback = { ...worker, id: 'fallback' };
        worker.parentId = 'round';
        d.entryNodeId = 'round';
        d.nodes.push({ id: 'round', type: 'loop', label: 'Recheck', maxIterations: 3 }, fallback, {
          id: 'available',
          parentId: 'round',
          type: 'decision',
          mode: 'rule',
          rule: 'required_tasks_submitted',
          label: 'Submitted',
          inputBindings: [{ kind: 'task_output', sourceNodeId: 'worker', name: 'work' }],
        });
        if (fallback.type !== 'agent' || fallback.invocation === 'observer')
          throw new Error('missing fallback');
        fallback.inputBindings = [
          { kind: 'task_output', sourceNodeId: 'worker', name: 'optional', optional: true },
        ];
        const output = d.nodes.find((n) => n.type === 'output')!;
        output.inputBindings = [{ kind: 'task_output', sourceNodeId: 'fallback', name: 'result' }];
        d.controlEdges = (
          [
            ['round', 'body', 'worker', 'in'],
            ['worker', 'out', 'available', 'in'],
            ['available', 'yes', 'round', 'repeat'],
            ['available', 'no', 'round', 'exit'],
            ['round', 'next', 'fallback', 'in'],
            ['fallback', 'out', 'output', 'in'],
          ] as const
        ).map(([source, sourcePort, target, targetPort], i) => ({
          id: 'e' + i,
          source,
          sourcePort,
          target,
          targetPort,
        }));
      },
    });
    await f.ready();
    f.trigger();
    const final = await f.settled();
    expect(final.status).toBe('succeeded');
    expect(
      f
        .events()
        .filter((e) => e.type === 'workflow.branch_selected')
        .map((e) => e.payload.selectedPort),
    ).toEqual(['yes', 'no']);
    expect(
      f.starts.find((i) => i.nodeId === 'fallback')?.inputs.filter((i) => i.name === 'optional'),
    ).toEqual([]);
  });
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
          activationId: expect.any(String),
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
        expect(f.joinChoices).toEqual(
          ['problem', 'uncertain'].includes(variant) ? ['apply_and_continue'] : [],
        );
        if (variant === 'uncertain')
          expect(records[0]?.payload).toMatchObject({
            mergeStatus: 'clean',
            applyState: 'uncertain',
            beforeCheckpointId: 'before_apply',
          });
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
        expect(f.c.getReceipt(f.runId, 'cancel_task')).toMatchObject({
          status: 'applied',
          commandType: 'cancel',
          target: 'execution:' + task.executionId,
        });
        const receipt = f.c.getReceipt(f.runId, 'cancel_task');
        expect(f.replayCancelAfterRecovery()).toEqual({ read: receipt, replayed: receipt });
        expect(f.events()).toEqual(events);
        const confirmed = events.find(
          (e) => e.type === 'cancel.confirmed' && e.commandId === 'cancel_task',
        );
        expect(records[0]).toMatchObject({ payload: { confirmationEventId: confirmed?.eventId } });
        expect(confirmed?.runSeq).toBeLessThan(records[0]!.runSeq);
        expect(
          events.some((e) => e.type === 'run.state_changed' && e.payload.to === 'awaiting_user'),
        ).toBe(false);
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
      if (site === 'required_task' && variant !== 'scheduled')
        expect(f.receiptAtConsumption()).toMatchObject({
          status: 'applied',
          commandType: 'cancel',
        });
      const replay = scrubRunEvents(events);
      const selected = replay.find((e) => e.type === 'workflow.default_selected');
      if (selected?.type !== 'workflow.default_selected')
        throw new Error('missing exported selection');
      expect(replay.map((e) => e.eventId)).toEqual(
        expect.arrayContaining(selected.causedByEventIds),
      );
      if (status === 'failed') {
        const end = replay.find((e) => e.type === 'run.state_changed' && e.payload.to === 'failed');
        expect(end?.payload).toMatchObject({ reasonCode: rule, defaultEventId: selected.eventId });
      }
      if (site === 'required_task') {
        expect(selected.payload).toMatchObject({
          confirmationEventId: replay.find((e) => e.type === 'cancel.confirmed')?.eventId,
        });
        const privateSelection = events.find((e) => e.type === 'workflow.default_selected');
        if (privateSelection?.type !== 'workflow.default_selected')
          throw new Error('missing retained draft');
        const artifact = privateSelection.payload.evidenceRefs.find((r) => r.kind === 'artifact');
        expect(f.c.getArtifactText(f.runId, artifact?.id ?? '')).toBe('Preserved private draft');
        expect(
          selected.payload.evidenceRefs.some(
            (r) =>
              r.kind === 'artifact' &&
              replay.some(
                (e) =>
                  e.type === 'artifact.version_created' && e.payload.artifactVersionId === r.id,
              ),
          ),
        ).toBe(true);
      }
      expect(JSON.stringify(replay)).not.toMatch(
        /unrecognized private answer|invalid private review|Preserved private draft|Inspect|Publish|check.mjs|refs\/corral\//,
      );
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

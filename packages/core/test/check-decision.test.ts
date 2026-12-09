import {
  type ControlEdge,
  type CorralDefinition,
  type CorralNode,
  CorralDefinition as Definition,
  type RunEvent,
  type VerificationReport,
} from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import {
  Coordinator,
  type CoordinatorDeps,
  compileDefinition,
  InMemoryRunStore,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '../src/index.ts';

// The check Decision (docs/specs/features/team-graph.md, "check 실행").

const base = Definition.parse(researchTeam);
const agent = (id: string, source?: string): CorralNode => ({
  id,
  type: 'agent',
  label: id,
  roleId: 'writer',
  invocation: 'scheduled',
  inputBindings: source
    ? [{ kind: 'task_output', name: 'draft', sourceNodeId: source }]
    : [{ kind: 'run_input', name: 'brief' }],
  outputName: 'draft',
});
const edge = (id: string, source: string, sourcePort: string, target: string) =>
  ({ id, source, sourcePort, target, targetPort: 'in' }) as ControlEdge;

/** w → check(types, tests) → pass: ship / fail: fix → output */
function team(): CorralDefinition {
  return Definition.parse({
    ...base,
    entryNodeId: 'w',
    capabilityLinks: [],
    nodes: [
      agent('w'),
      {
        id: 'check',
        type: 'decision',
        label: 'check',
        mode: 'check',
        checkIds: ['types', 'tests'],
        inputBindings: [{ kind: 'task_output', name: 'draft', sourceNodeId: 'w' }],
      },
      agent('ship', 'w'),
      agent('fix', 'w'),
      {
        id: 'output',
        type: 'output',
        label: 'output',
        inputBindings: ['ship', 'fix'].map((id) => ({
          kind: 'task_output' as const,
          name: id,
          sourceNodeId: id,
          optional: true,
        })),
        requireApproval: false,
      },
    ],
    controlEdges: [
      edge('e1', 'w', 'out', 'check'),
      edge('e2', 'check', 'pass', 'ship'),
      edge('e3', 'check', 'fail', 'fix'),
      edge('e4', 'ship', 'out', 'output'),
      edge('e5', 'fix', 'out', 'output'),
    ],
  });
}

type Outcome = 'pass' | 'fail' | 'error' | 'stale';

/** Checks answer from a script per command, in order; a missing answer is `pass`. */
function runtime(
  script: Record<string, Outcome[]>,
  options: {
    sessionId?: string | null;
    trusted?: boolean;
    files?: Partial<NonNullable<CoordinatorDeps['files']>>;
    projectChecks?: (sessionId: string, checkIds: string[]) => unknown;
    definition?: CorralDefinition;
    /** An agent that fails once its gate opens. */
    failing?: { nodeId: string; gate: Gate };
    /** An agent that waits at its gate before it goes on. */
    held?: { nodeId: string; gate: Gate };
    reportGate?: Gate;
    runner?: CoordinatorDeps['runner'];
  } = {},
) {
  const clock = new FakeClock();
  const store = new InMemoryRunStore();
  let n = 0;
  const runCheck = vi.fn<NonNullable<NonNullable<CoordinatorDeps['files']>['runCheck']>>(
    async (input, plan) => {
      if (options.reportGate) await options.reportGate.wait();
      const outcome = script[input.commandId]?.shift() ?? 'pass';
      const report: VerificationReport = {
        verificationId: `check_${++n}`,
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
        state: outcome === 'error' ? 'error' : 'completed',
        verdict:
          outcome === 'pass' || outcome === 'stale'
            ? 'pass'
            : outcome === 'fail'
              ? 'fail'
              : 'inconclusive',
        exitCode: outcome === 'fail' ? 1 : 0,
        signal: null,
        timedOut: false,
        cleanupConfirmed: true,
        targetUnchanged: outcome !== 'stale',
        durationMs: 1,
        startedAt: '2026-10-18T00:00:00.000Z',
        endedAt: '2026-10-18T00:00:00.001Z',
        retainUntil: '2026-10-25T00:00:00.000Z',
        output: { text: outcome, bytes: 1, hash: 'e'.repeat(64), truncated: false },
      };
      return { ...report, stale: outcome === 'stale' };
    },
  );
  const projectChecks = vi.fn(
    options.projectChecks ??
      ((_session: string, checkIds: string[]) => ({
        projectId: 'project',
        revision: 1,
        hash: 'b'.repeat(64),
        checkIds,
        lspServerIds: [],
      })),
  );
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    store,
    ids: new SequentialIdFactory(),
    ...(options.runner ? { runner: options.runner } : {}),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      script: async (input) => {
        if (input.nodeId === options.held?.nodeId) await options.held.gate.wait();
        if (input.nodeId !== options.failing?.nodeId) return null;
        await options.failing.gate.wait();
        return { outcome: 'failed', error: `${input.nodeId} broke` };
      },
    }),
    harnesses: {
      resolve: () => {
        throw new Error('no role harness in these tests');
      },
      projectChecks,
    } as unknown as NonNullable<CoordinatorDeps['harnesses']>,
    files: {
      available: () => true,
      worktreeScope: () => '/worktrees/session',
      execute: async () => ({}),
      planCheck: async (input) => ({
        commandId: input.commandId,
        name: input.commandId,
        argv: ['node', `${input.commandId}.mjs`],
        timeoutMs: 1000,
        configRevision: 1,
        fingerprint: 'd'.repeat(64),
        tree: '1'.repeat(40),
        trusted: options.trusted ?? true,
      }),
      runCheck,
      ...options.files,
    },
  });
  const transport = new InProcessTransport(coordinator);
  const start = () =>
    coordinator.startRun({
      schemaVersion: '0.1',
      commandId: `start_${Math.random()}`,
      definition: options.definition ?? team(),
      mode: 'mock',
      ...(options.sessionId === null ? {} : { sessionId: options.sessionId ?? 'session' }),
    });
  return { coordinator, transport, store, runCheck, projectChecks, start };
}

const finished = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);
const pending = (p: RunProjection) =>
  p.status === 'awaiting_user'
    ? (Object.values(p.approvals).find((a) => a.status === 'pending') ?? null)
    : null;
const attempts = (p: RunProjection, nodeId: string) =>
  (p.nodeExecutions[nodeId] ?? []).map((id) => p.executions[id]!);
const branches = (events: RunEvent[]) =>
  events.flatMap((e) =>
    e.type === 'workflow.branch_selected' && e.payload.nodeId === 'check' ? [e.payload] : [],
  );

async function started(s: ReturnType<typeof runtime>) {
  const result = s.start();
  if (!result.runId) throw new Error(JSON.stringify(result.receipt.error));
  return result.runId;
}

describe('check decision', () => {
  it('compiles a check decision as runnable', () => {
    expect(compileDefinition(team()).ok).toBe(true);
  });

  it('runs every check in its own execution and takes fail when one fails', async () => {
    const s = runtime({ types: ['pass'], tests: ['fail'] });
    const runId = await started(s);
    const final = await waitForProjection(s.transport, runId, finished);
    expect(final.status).toBe('succeeded');
    expect(s.runCheck.mock.calls.map(([input]) => input.commandId)).toEqual(['types', 'tests']);
    // The checks belong to the check node's own execution, with the pinned selection.
    const [checker] = attempts(final, 'check');
    expect(attempts(final, 'check')).toHaveLength(1);
    expect(s.runCheck.mock.calls[0]?.[0]).toMatchObject({
      executionId: checker?.executionId,
      selection: { projectId: 'project', checkIds: ['types', 'tests'] },
    });
    expect(s.projectChecks).toHaveBeenCalledWith('session', ['types', 'tests']);
    expect(attempts(final, 'fix')).toHaveLength(1);
    expect(attempts(final, 'ship')).toHaveLength(0);
    const [selected] = branches(s.store.readEvents(runId, 0));
    expect(selected).toMatchObject({
      mode: 'check',
      selectedPort: 'fail',
      reasonCode: 'check_verdict',
    });
    expect(selected?.evidenceRefs.filter((r) => r.kind === 'check').map((r) => r.id)).toEqual([
      'check_1',
      'check_2',
    ]);
  });

  it('takes pass when every check passes on an unchanged tree', async () => {
    const s = runtime({});
    const runId = await started(s);
    const final = await waitForProjection(s.transport, runId, finished);
    expect(final.status).toBe('succeeded');
    expect(attempts(final, 'ship')).toHaveLength(1);
    expect(branches(s.store.readEvents(runId, 0))[0]?.selectedPort).toBe('pass');
  });

  it('a real failure wins over a check without a verdict', async () => {
    const s = runtime({ types: ['error'], tests: ['fail'] });
    const runId = await started(s);
    const final = await waitForProjection(s.transport, runId, finished);
    expect(attempts(final, 'fix')).toHaveLength(1);
  });

  it.each(['stale', 'error'] as const)(
    'a %s report stops the branch and retains one attempt',
    async (outcome) => {
      const s = runtime({ types: [outcome, 'pass'] });
      const runId = await started(s);
      const final = await waitForProjection(s.transport, runId, finished);
      expect(final).toMatchObject({
        status: 'failed',
        statusReason: 'check_unverified',
        approvals: {},
      });
      expect(attempts(final, 'check')).toHaveLength(1);
      expect(branches(s.store.readEvents(runId, 0))).toEqual([]);
      expect(Object.values(final.workflowDefaults ?? {})).toMatchObject([
        {
          reasonCode: 'check_unverified',
          evidenceRefs: expect.arrayContaining([{ kind: 'check', id: 'check_1' }]),
        },
      ]);
    },
  );

  it('asks before launching an untrusted check, as for any check', async () => {
    const s = runtime({}, { trusted: false });
    const runId = await started(s);
    const waiting = await waitForProjection(s.transport, runId, (p) => pending(p) !== null);
    const launch = pending(waiting);
    expect(launch?.tool).toMatchObject({
      purpose: 'check',
      executionId: attempts(waiting, 'check')[0]?.executionId,
    });
  });

  it('refuses to start without a session, its working copy, an unregistered check or a check runner', () => {
    const refused = (s: ReturnType<typeof runtime>) => {
      const result = s.start();
      expect(result.runId).toBeNull();
      return result.receipt.error?.code;
    };
    expect(refused(runtime({}, { sessionId: null }))).toBe('CAPABILITY_DENIED');
    expect(refused(runtime({}, { files: { worktreeScope: () => null } }))).toBe(
      'CAPABILITY_DENIED',
    );
    expect(
      refused(
        runtime(
          {},
          {
            projectChecks: () => {
              throw new Error('selected project tool is not registered');
            },
          },
        ),
      ),
    ).toBe('CAPABILITY_DENIED');
    expect(refused(runtime({}, { files: { runCheck: undefined } }))).toBe('CAPABILITY_DENIED');
  });

  it.each(['failed', 'succeeded'] as const)(
    'preserves the independent arm outcome %s after an unverified check',
    async (status) => {
      const gate = new Gate();
      const peer = { nodeId: 'a', gate };
      const s = runtime(
        { types: ['stale'] },
        { definition: parallel(), ...(status === 'failed' ? { failing: peer } : { held: peer }) },
      );
      const runId = await started(s);
      const waiting = await waitForProjection(
        s.transport,
        runId,
        (p) =>
          Object.values(p.workflowDefaults ?? {}).some(
            (d) => d.reasonCode === 'check_unverified',
          ) || finished(p),
      );
      expect(waiting.status).toBe('running');
      gate.open();
      const final = await waitForProjection(s.transport, runId, finished);
      expect(final.status).toBe(status);
      expect(Object.values(final.approvals)).toEqual([]);
      expect(attempts(final, 'm')).toHaveLength(status === 'succeeded' ? 1 : 0);
    },
  );

  // "병렬 실행": a check Decision stopped while its checks ran asks the person nothing.
  it('asks nothing once a Join stopped the check while its checks ran', async () => {
    const gate = new Gate();
    let joinNow: () => Promise<void> = async () => {};
    let branch: string | null | undefined;
    const s = runtime(
      {},
      {
        definition: parallel(),
        held: { nodeId: 'check', gate },
        runner: {
          run: async (_plan, callbacks) => {
            await callbacks.activate('p', null);
            await callbacks.activate('w', null);
            joinNow = () => callbacks.joined('j', null, [{ nodeId: 'check', iteration: null }], []);
            branch = await callbacks.decide('check', null);
            await callbacks.activate('m', null);
            await callbacks.finalize('output');
            return { kind: 'finished', outputNodeId: 'output' };
          },
        },
      },
    );
    const runId = await started(s);
    await waitForProjection(s.transport, runId, (p) =>
      attempts(p, 'check').some((e) => e.status === 'active'),
    );
    await joinNow();
    gate.open();
    const final = await waitForProjection(s.transport, runId, finished);
    expect([final.status, final.statusReason]).toEqual(['succeeded', 'output_finalized']);
    expect(branch).toBeNull();
    expect(attempts(final, 'check').map((e) => e.status)).toEqual(['cancelled']);
    expect(Object.values(final.approvals).filter((a) => a.kind === 'check')).toEqual([]);
  });

  it('discards the report after an any winner closes the real check Loop round', async () => {
    const d = parallel();
    for (const node of d.nodes) if (node.id === 'w' || node.id === 'check') node.parentId = 'loop';
    d.nodes.push({ id: 'loop', type: 'loop', label: 'Check loop', maxIterations: 2 });
    for (const edge of d.controlEdges) {
      if (edge.target === 'w') {
        edge.target = 'loop';
        edge.targetPort = 'enter';
      }
      if (edge.source === 'check') {
        edge.target = 'loop';
        edge.targetPort = edge.sourcePort === 'pass' ? 'exit' : 'repeat';
      }
    }
    d.controlEdges.push(
      edge('loop_body', 'loop', 'body', 'w'),
      edge('loop_next', 'loop', 'next', 'j'),
    );
    const peer = new Gate(),
      report = new Gate();
    const s = runtime(
      { types: ['stale'] },
      { definition: d, reportGate: report, held: { nodeId: 'a', gate: peer } },
    );
    const runId = await started(s);
    await vi.waitFor(() => expect(s.runCheck).toHaveBeenCalledOnce(), { timeout: 10000 });
    peer.open();
    await waitForProjection(s.transport, runId, (p) =>
      Object.values(p.iterations).some((i) => i.outcome === 'cancelled'),
    );
    report.open();
    const final = await waitForProjection(s.transport, runId, finished);
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.workflowDefaults ?? {})).toEqual([]);
    expect(branches(s.store.readEvents(runId, 0))).toEqual([]);
    expect(attempts(final, 'check')).toHaveLength(1);
  });
});

// p → a and w → check → Join j → m → output.
function parallel() {
  return Definition.parse({
    ...base,
    entryNodeId: 'p',
    capabilityLinks: [],
    nodes: [
      agent('p'),
      agent('a', 'p'),
      agent('w', 'p'),
      {
        id: 'check',
        type: 'decision',
        label: 'check',
        mode: 'check',
        checkIds: ['types'],
        inputBindings: [{ kind: 'task_output', name: 'draft', sourceNodeId: 'w' }],
      },
      { id: 'j', type: 'join', label: 'j', policy: 'any' },
      agent('m', 'p'),
      {
        id: 'output',
        type: 'output',
        label: 'output',
        inputBindings: [{ kind: 'task_output', name: 'final', sourceNodeId: 'm' }],
        requireApproval: false,
      },
    ],
    controlEdges: [
      edge('f1', 'p', 'out', 'a'),
      edge('f2', 'p', 'out', 'w'),
      edge('f3', 'w', 'out', 'check'),
      edge('f4', 'check', 'pass', 'j'),
      edge('f5', 'check', 'fail', 'j'),
      edge('f6', 'a', 'out', 'j'),
      edge('f7', 'j', 'out', 'm'),
      edge('f8', 'm', 'out', 'output'),
    ],
  });
}

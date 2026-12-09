import {
  type AgentStartInput,
  CorralDefinition,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  type ReviewRecipeRevision,
  type ToolOutcome,
  type VerificationReport,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import team from '../../../examples/research-team.corral.json' with { type: 'json' };
import {
  Coordinator,
  type CoordinatorDeps,
  compileDefinition,
  InMemoryRunStore,
  InProcessTransport,
  waitForProjection,
} from '../src/index.ts';

function fixture(overrides: Partial<ReviewRecipeRevision> = {}) {
  const definition = CorralDefinition.parse(team);
  definition.entryNodeId = 'research';
  definition.roles = definition.roles.filter((role) =>
    ['researcher', 'writer', 'reviewer'].includes(role.id),
  );
  definition.nodes = definition.nodes.filter((node) =>
    ['research', 'review_loop', 'write', 'review', 'review_decision', 'output'].includes(node.id),
  );
  definition.capabilityLinks = [];
  definition.controlEdges = definition.controlEdges.filter(
    (edge) =>
      definition.nodes.some((node) => node.id === edge.source) &&
      definition.nodes.some((node) => node.id === edge.target),
  );
  definition.controlEdges.push({
    id: 'end',
    source: 'review_loop',
    sourcePort: 'next',
    target: 'output',
    targetPort: 'in',
  });
  const writer = definition.nodes.find((node) => node.id === 'write');
  if (writer?.type !== 'agent' || writer.invocation === 'observer')
    throw new Error('missing writer');
  writer.inputBindings = writer.inputBindings.filter((input) => input.sourceNodeId !== 'research');
  writer.inputBindings.push(
    { kind: 'run_input', name: 'brief' },
    { kind: 'run_input', name: 'criteria' },
  );
  const output = definition.nodes.find((node) => node.type === 'output');
  if (output?.type === 'output') output.requireApproval = false;
  const loop = definition.nodes.find((node) => node.type === 'loop');
  if (!loop) throw new Error('missing loop');
  loop.maxIterations = 10;
  const recipe: ReviewRecipeRevision = {
    recipeId: 'quality',
    revision: 1,
    criteriaHash: bytesToHex(sha256(utf8ToBytes(canonicalJson(definition.input.criteria)))),
    candidateNodeId: 'write',
    evaluatorRoleId: 'reviewer',
    checkIds: [],
    criteriaFiles: [],
    maxAttempts: 3,
    maxRepairs: 2,
    ...overrides,
  };
  Object.assign(loop, { reviewRecipe: recipe });
  return definition;
}
function runtime(
  definition = fixture(),
  options: Partial<ScriptedAgentOptions> = {},
  deps: Partial<CoordinatorDeps> = {},
) {
  const clock = new FakeClock(),
    store = new InMemoryRunStore();
  const agent = new ScriptedAgentAdapter({
    turns: 1,
    collaborate: false,
    appendNotes: false,
    reply: (_turn, input) => `${input.nodeId} candidate ${input.round}`,
    ...options,
  });
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    store,
    ids: new SequentialIdFactory(),
    ...deps,
    agents: {
      start: async (input, host) => {
        if (!input.harness) return agent.start(input, host);
        await host.reportHarness!({
          ok: true,
          snapshotHash: input.harness.snapshotHash,
          tools: input.harness.allowedTools.map((name) => ({
            name,
            source: 'corral',
            schemaHash: 'b'.repeat(64),
            exposure: 'direct',
            sideEffect: name === 'run_check' ? 'external' : 'none',
          })),
          diagnostics: [],
        });
        return agent.start(input, {
          ...host,
          prepareModelRequest: () =>
            host.prepareModelRequest({
              purpose: 'turn',
              directiveIds: [],
              contextHash: 'c'.repeat(64),
              contextBytes: 10,
              sections: [],
            }),
        });
      },
    },
  });
  const transport = new InProcessTransport(coordinator);
  const result = coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'start',
    definition,
    mode: 'mock',
  });
  if (!result.runId) throw new Error(JSON.stringify(result.receipt.error));
  const runId = result.runId;
  return { clock, coordinator, transport, store, runId, events: () => store.readEvents(runId, 0) };
}
const terminal = (status: string) => ['succeeded', 'failed', 'cancelled'].includes(status);
describe('bounded review recipes (H6)', () => {
  function checked(
    verdicts: ('pass' | 'fail' | 'error' | 'stale')[],
    {
      changeTree = true,
      finalApproval = false,
      definition = fixture({ checkIds: ['types'] }),
      script,
    }: {
      changeTree?: boolean;
      finalApproval?: boolean;
      definition?: CorralDefinition;
      script?: ScriptedAgentOptions['script'];
    } = {},
  ) {
    const writer = definition.roles.find((role) => role.id === 'writer');
    if (!writer) throw new Error('missing writer');
    const output = definition.nodes.find((node) => node.type === 'output');
    if (output?.type === 'output') output.requireApproval = finalApproval;
    writer.harness = { profileId: 'checked', revision: 1 };
    const selected: EffectiveHarnessSnapshot = {
      binding: writer.harness,
      snapshotHash: 'a'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'strict',
      allowedTools: ['write_artifact', 'submit_result', 'run_check'],
      resources: [],
      tools: [],
      diagnostics: [],
      projectTools: {
        projectId: 'default',
        revision: 1,
        hash: 'b'.repeat(64),
        checkIds: ['types'],
        lspServerIds: [],
      },
    };
    let count = 0,
      tree = '1'.repeat(40);
    let treeRead: (() => Promise<void>) | undefined;
    const runCheck = vi.fn<NonNullable<NonNullable<CoordinatorDeps['files']>['runCheck']>>(
      async (input, plan) => {
        const verdict = verdicts[count++] ?? 'pass';
        const report: VerificationReport = {
          verificationId: `check_${count}`,
          owner: {
            kind: 'execution',
            runId: input.runId,
            executionId: input.executionId,
            attemptNo: input.attemptNo,
            effectId: input.effectId,
          },
          sessionId: 'session',
          commandId: 'types',
          configRevision: 1,
          fingerprint: plan.fingerprint,
          tree: plan.tree,
          state: verdict === 'error' ? 'error' : 'completed',
          verdict: verdict === 'pass' ? 'pass' : verdict === 'fail' ? 'fail' : 'inconclusive',
          exitCode: verdict === 'fail' ? 1 : 0,
          signal: null,
          timedOut: false,
          cleanupConfirmed: true,
          targetUnchanged: true,
          durationMs: 1,
          startedAt: '2026-10-18T00:00:00.000Z',
          endedAt: '2026-10-18T00:00:00.001Z',
          retainUntil: '2026-10-25T00:00:00.000Z',
          output: { text: verdict, bytes: 1, hash: 'e'.repeat(64), truncated: false },
        };
        return { ...report, stale: verdict === 'stale' };
      },
    );
    const s = runtime(
      definition,
      { review: () => 'pass', script },
      {
        harnesses: { resolve: () => selected },
        files: {
          available: () => true,
          execute: async () => ({}),
          planCheck: async () => {
            if (changeTree) tree = String(count + 1).repeat(40);
            return {
              commandId: 'types',
              name: 'Types',
              argv: ['node', 'check.mjs'],
              timeoutMs: 1000,
              configRevision: 1,
              fingerprint: 'd'.repeat(64),
              tree,
              trusted: true,
            };
          },
          runCheck,
          currentTreeForRun: async () => {
            await treeRead?.();
            return tree;
          },
        },
      },
    );
    return {
      ...s,
      runCheck,
      changeTarget: () => {
        tree = 'f'.repeat(40);
      },
      onTreeRead: (fn: () => Promise<void>) => {
        treeRead = fn;
      },
    };
  }
  it('cancellation during the last evidence read cannot publish a final output', async () => {
    const s = checked(['pass'], { finalApproval: true });
    const waiting = await waitForProjection(
      s.transport,
      s.runId,
      (p) => p.status === 'awaiting_user',
    );
    const approval = Object.values(waiting.approvals).find(
      (approval) => approval.status === 'pending',
    );
    if (!approval) throw new Error('missing approval');
    const entered = new Gate(),
      release = new Gate();
    s.onTreeRead(async () => {
      entered.open();
      await release.wait();
    });
    await s.transport.sendCommand({
      schemaVersion: '0.1',
      runId: s.runId,
      commandId: 'approve-final',
      expectedControlRevision: waiting.controlRevision,
      type: 'resolve_approval',
      payload: {
        approvalId: approval.approvalId,
        decision: 'approve',
        subjectVersionId: approval.subjectVersionIds[0]!,
      },
    });
    await entered.wait();
    await s.transport.sendCommand({
      schemaVersion: '0.1',
      runId: s.runId,
      commandId: 'cancel-final',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'user stop' },
    });
    release.open();
    for (let n = 0; n < 30; n++) await Promise.resolve();
    const final = (await s.transport.getSnapshot(s.runId)).projection;
    expect(final.status).toBe('cancelled');
    expect(final.output).toBeNull();
    expect(s.events().some((event) => event.type === 'output.finalized')).toBe(false);
  });
  it('a tree changed during final approval cannot reuse an earlier passing check', async () => {
    const s = checked(['pass'], { finalApproval: true });
    const waiting = await waitForProjection(
      s.transport,
      s.runId,
      (p) => p.status === 'awaiting_user',
    );
    const approval = Object.values(waiting.approvals).find(
      (approval) => approval.status === 'pending',
    );
    if (!approval) throw new Error('missing approval');
    s.changeTarget();
    await s.transport.sendCommand({
      schemaVersion: '0.1',
      runId: s.runId,
      commandId: 'approve-final',
      expectedControlRevision: waiting.controlRevision,
      type: 'resolve_approval',
      payload: {
        approvalId: approval.approvalId,
        decision: 'approve',
        subjectVersionId: approval.subjectVersionIds[0]!,
      },
    });
    const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
    expect(final.status).toBe('failed');
    expect(final.output).toBeNull();
    expect(
      s
        .events()
        .some((event) => event.type === 'recipe.stopped' && event.payload.reason === 'check_stale'),
    ).toBe(true);
  });
  it.each([undefined, 'Recheck the evidence'])(
    'restarts a delegated recipe reviewer with its frozen inputs once (instruction: %s)',
    async (instruction) => {
      const definition = fixture({ checkIds: ['types'] });
      const reviewer = definition.roles.find((role) => role.id === 'reviewer');
      if (!reviewer) throw new Error('missing reviewer');
      reviewer.allowedCollaborationTools.push('spawn_subagents', 'await_tasks');
      definition.nodes.push({
        id: 'helper',
        type: 'agent',
        label: 'Check reader',
        roleId: reviewer.id,
        invocation: 'callable',
        inputBindings: [{ kind: 'run_input', name: 'brief' }],
        outputName: 'review',
      });
      definition.capabilityLinks.push({
        id: 'delegate-helper',
        kind: 'delegate',
        sourceNodeId: 'review',
        targetNodeId: 'helper',
      });
      const attempts: AgentStartInput[] = [];
      const releaseFirst = new Gate(),
        releaseRestart = new Gate(),
        restarted = new Gate();
      const s = checked(['pass'], {
        definition,
        script: async (input, host) => {
          if (input.nodeId === 'review') {
            const child = await host.invokeTool({
              name: 'spawn_subagents',
              args: { tasks: [{ targetNodeId: 'helper', brief: 'Inspect the check' }] },
            });
            if (!child.ok) throw new Error(child.error.message);
            await host.invokeTool({ name: 'await_tasks', args: { taskIds: child.result.taskIds } });
          }
          if (input.nodeId !== 'helper') return null;
          attempts.push(input);
          if (input.attemptNo === 1) {
            const draft = await host.invokeTool({
              name: 'write_artifact',
              args: { text: 'Draft' },
            });
            if (!draft.ok) throw new Error(draft.error.message);
            await releaseFirst.wait();
          } else {
            restarted.open();
            await releaseRestart.wait();
          }
          return { outcome: 'cancelled' };
        },
      });
      try {
        const waiting = await waitForProjection(
          s.transport,
          s.runId,
          (p) =>
            terminal(p.status) ||
            (Object.values(p.executions).some(
              (e) => e.nodeId === 'review' && e.status === 'waiting_children',
            ) &&
              Object.values(p.artifacts).some(
                (a) => a.authorExecutionId === attempts[0]?.executionId,
              )),
        );
        const original = attempts[0];
        if (!original) throw new Error('missing delegated reviewer: ' + waiting.statusReason);
        const originalInputs = original.inputs.map((input) => ({ ...input }));
        expect(originalInputs.filter((i) => i.name === 'recipe_check_types')).toEqual([
          expect.objectContaining({
            kind: 'explicit_version',
            artifactVersionId: expect.any(String),
          }),
        ]);
        const draft = Object.values(waiting.artifacts).find(
          (a) => a.authorExecutionId === original.executionId,
        );
        if (!draft) throw new Error('missing draft');
        const command = { schemaVersion: '0.1', runId: s.runId } as const;
        const cancel = await s.transport.sendCommand({
          ...command,
          type: 'cancel',
          commandId: 'cancel-helper',
          expectedControlRevision: waiting.controlRevision,
          payload: {
            scope: { kind: 'execution', executionId: original.executionId },
            reason: 'Stop',
          },
        });
        expect(cancel.status).toBe('accepted');
        releaseFirst.open();
        const blocked = await waitForProjection(
          s.transport,
          s.runId,
          (p) => p.tasks[original.taskId]?.status === 'blocked',
        );
        const restart = {
          ...command,
          type: 'restart_task',
          commandId: 'restart-helper',
          expectedControlRevision: blocked.controlRevision,
          payload: {
            taskId: original.taskId,
            previousExecutionId: original.executionId,
            ...(instruction && { instruction }),
          },
        } as const;
        const receipt = await s.transport.sendCommand(restart);
        expect(receipt).toMatchObject({
          status: 'applied',
          restartInstructionAdded: !!instruction,
        });
        expect(await s.transport.sendCommand(restart)).toEqual(receipt);
        await restarted.wait();
        expect(attempts).toHaveLength(2);
        expect(attempts[1]?.inputs).toEqual([
          ...originalInputs,
          {
            name: 'previous_attempt_result',
            kind: 'explicit_version',
            artifactVersionId: draft.artifactVersionId,
            text: 'Draft',
          },
          ...(instruction
            ? [
                expect.objectContaining({
                  name: 'restart_instruction',
                  kind: 'run_input',
                  text: instruction,
                }),
              ]
            : []),
        ]);
        expect(
          s
            .events()
            .filter((e) => e.type === 'task.attempt_assigned' && e.commandId === restart.commandId),
        ).toHaveLength(1);
      } finally {
        await s.transport.sendCommand({
          schemaVersion: '0.1',
          type: 'cancel',
          runId: s.runId,
          commandId: 'stop-fixture',
          expectedControlRevision: (await s.transport.getSnapshot(s.runId)).projection
            .controlRevision,
          payload: { scope: { kind: 'run' }, reason: 'Done' },
        });
        releaseFirst.open();
        releaseRestart.open();
        await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
      }
    },
  );
  it('automatically checks each submission and a failed check overrides a passing review', async () => {
    const s = checked(['fail', 'pass']);
    const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
    expect(final.status).toBe('succeeded');
    expect(final.nodeExecutions.write).toHaveLength(2);
    expect(s.runCheck).toHaveBeenCalledTimes(2);
    expect(
      s
        .events()
        .filter((event) => event.type === 'recipe.evaluated')
        .map((event) => event.payload),
    ).toMatchObject([
      { verdict: 'revise', checkReportIds: ['check_1'] },
      { verdict: 'pass', checkReportIds: ['check_2'] },
    ]);
    expect(
      s
        .events()
        .filter((event) => event.type === 'tool.requested' && event.payload.name === 'run_check')
        .every((event) => event.actor.kind === 'runtime'),
    ).toBe(true);
  });
  it.each([
    ['error', 'check_error'],
    ['stale', 'check_stale'],
  ] as const)(
    '%s checks stop without a passing review or generic approval',
    async (result, reason) => {
      const s = checked([result]);
      const final = await waitForProjection(
        s.transport,
        s.runId,
        (p) => terminal(p.status) || p.status === 'awaiting_user',
      );
      expect(final.status).toBe('failed');
      expect(final.nodeExecutions.review ?? []).toHaveLength(0);
      expect(
        s
          .events()
          .some((event) => event.type === 'recipe.stopped' && event.payload.reason === reason),
      ).toBe(true);
    },
  );
  it('the same failed check against an unchanged tree stops even when the report prose changes', async () => {
    const s = checked(['fail', 'fail'], { changeTree: false });
    const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
    expect(final.status).toBe('failed');
    expect(s.runCheck).toHaveBeenCalledTimes(2);
    expect(
      s
        .events()
        .some(
          (event) => event.type === 'recipe.stopped' && event.payload.reason === 'repeated_failure',
        ),
    ).toBe(true);
  });
  it('compiles the existing loop and validates the fixed criteria and evaluator', () => {
    expect(compileDefinition(fixture()).ok).toBe(true);
    expect(compileDefinition(fixture({ criteriaHash: 'a'.repeat(64) })).ok).toBe(false);
    expect(compileDefinition(fixture({ evaluatorRoleId: 'writer' })).ok).toBe(false);
    expect(compileDefinition(fixture({ candidateNodeId: 'output' })).ok).toBe(false);
  });
  it('revises once then passes the exact new candidate under the pinned recipe', async () => {
    const s = runtime();
    const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
    expect(final.status).toBe('succeeded');
    expect(final.nodeExecutions.write).toHaveLength(2);
    expect(
      s
        .events()
        .filter((event) => event.type === 'recipe.evaluated')
        .map((event) => event.payload),
    ).toMatchObject([
      { verdict: 'revise', revision: 1 },
      { verdict: 'pass', revision: 1 },
    ]);
  });
  it.each([
    { maxAttempts: 1, maxRepairs: 9, reason: 'attempt_limit', count: 1 },
    { maxAttempts: 5, maxRepairs: 1, reason: 'repair_limit', count: 2 },
  ])(
    'includes the initial attempt and stops at $reason without requesting an extension',
    async ({ reason, count, ...limits }) => {
      const s = runtime(fixture(limits), { review: () => 'revise' });
      const final = await waitForProjection(
        s.transport,
        s.runId,
        (p) => terminal(p.status) || p.status === 'awaiting_user',
      );
      expect(final.status).toBe('failed');
      expect(final.nodeExecutions.write).toHaveLength(count);
      expect(
        s
          .events()
          .some((event) => event.type === 'recipe.stopped' && event.payload.reason === reason),
      ).toBe(true);
      expect(Object.values(final.approvals)).toHaveLength(0);
    },
  );
  // docs/specs/features/team-graph.md, "루프 실행": a recipe Loop that stops at the recipe's
  // attempts ends with the recipe's reason; one that stops at a lower cap is like any Loop.
  describe('a recipe Loop at its limit', () => {
    const recipeLoop = (definition: CorralDefinition, maxIterations: number) => {
      const loop = definition.nodes.find((node) => node.type === 'loop');
      if (loop?.type !== 'loop') throw new Error('missing loop');
      loop.maxIterations = maxIterations;
      return { definition, loopId: loop.id };
    };
    const revising = { review: () => 'revise' as const };

    it('leaves nothing after the Join when it loses an any Join during its last turn', async () => {
      // research -> [ recipe Loop (3 attempts, no exhausted path) | quick ] -> Join (any) -> after
      const definition = fixture();
      const agent = (id: string): CorralDefinition['nodes'][number] => ({
        id,
        type: 'agent',
        label: id,
        roleId: 'writer',
        invocation: 'scheduled',
        inputBindings: [{ kind: 'run_input', name: 'brief' }],
        outputName: 'draft',
      });
      definition.nodes.push(agent('quick'), agent('after'), {
        id: 'join',
        type: 'join',
        label: 'join',
        policy: 'any',
      });
      definition.controlEdges = definition.controlEdges.filter((e) => e.id !== 'end');
      definition.controlEdges.push(
        { id: 'q1', source: 'research', sourcePort: 'out', target: 'quick', targetPort: 'in' },
        { id: 'q2', source: 'quick', sourcePort: 'out', target: 'join', targetPort: 'in' },
        { id: 'q3', source: 'review_loop', sourcePort: 'next', target: 'join', targetPort: 'in' },
        { id: 'q4', source: 'join', sourcePort: 'out', target: 'after', targetPort: 'in' },
        { id: 'q5', source: 'after', sourcePort: 'out', target: 'output', targetPort: 'in' },
      );
      const output = definition.nodes.find((node) => node.type === 'output');
      if (output?.type !== 'output') throw new Error('missing output');
      output.inputBindings = [{ kind: 'task_output', name: 'draft', sourceNodeId: 'after' }];
      const host = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
      const quick = new Gate();
      // The winner's next step stays running until the turn is over, so the run is still live.
      const after = new Gate();
      const clock = new FakeClock();
      let turns = 0;
      let ref: ReturnType<typeof runtime> | null = null;
      const s = runtime(
        definition,
        {
          ...revising,
          beforeReply: async (_turn, input) => {
            if (input.nodeId === 'quick') await quick.wait();
            if (input.nodeId === 'after') await after.wait();
          },
        },
        {
          timers: {
            after: (ms: number, fn: () => void) => clock.after(ms, fn),
            // The third attempt's turn: quick finishes and wins the Join before the recipe stops.
            turn: async () => {
              turns += 1;
              if (turns !== 3) return;
              quick.open();
              const until = Date.now() + 2_000;
              while (
                !ref?.events().some((event) => event.type === 'workflow.joined') &&
                Date.now() < until
              )
                await new Promise<void>((resolve) => host.setTimeout(resolve, 1));
              host.setTimeout(() => after.open(), 20);
            },
          },
        },
      );
      ref = s;
      const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
      expect(turns).toBe(3);
      expect(final.status).toBe('succeeded');
      expect((final.nodeExecutions.after ?? []).map((id) => final.executions[id]?.status)).toEqual([
        'succeeded',
      ]);
      const events = s.events();
      const joined = events.findIndex((event) => event.type === 'workflow.joined');
      expect(joined).toBeGreaterThan(0);
      expect(
        events
          .slice(joined + 1)
          .filter(
            (event) =>
              event.type === 'recipe.stopped' ||
              (event.payload as { loopNodeId?: string }).loopNodeId === 'review_loop',
          ),
      ).toEqual([]);
    });

    it('ends with the recipe reason at its attempts', async () => {
      const { definition } = recipeLoop(fixture(), 10);
      const s = runtime(definition, revising);
      const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
      expect(final.status).toBe('failed');
      expect(final.statusReason).toBe('review_recipe:attempt_limit');
      expect(final.nodeExecutions.write).toHaveLength(3);
    });

    it('is exhausted like any Loop at a cap below its attempts', async () => {
      const { definition, loopId } = recipeLoop(fixture(), 2);
      const s = runtime(definition, revising);
      const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
      expect(final.status).toBe('failed');
      expect(final.statusReason).toBe(`loop_exhausted: ${loopId} cap_reached`);
      expect(final.nodeExecutions.write).toHaveLength(2);
      expect(s.events().some((event) => event.type === 'recipe.stopped')).toBe(false);
    });

    it('leaves through its exhausted path at its attempts, without stopping the recipe', async () => {
      const { definition, loopId } = recipeLoop(fixture(), 10);
      definition.nodes.push({
        id: 'fallback',
        type: 'agent',
        label: 'fallback',
        roleId: 'writer',
        invocation: 'scheduled',
        inputBindings: [{ kind: 'run_input', name: 'brief' }],
        outputName: 'draft',
      });
      const output = definition.nodes.find((node) => node.type === 'output');
      if (output?.type !== 'output') throw new Error('missing output');
      definition.controlEdges.push(
        {
          id: 'to_fallback',
          source: loopId,
          sourcePort: 'exhausted',
          target: 'fallback',
          targetPort: 'in',
        },
        {
          id: 'fallback_out',
          source: 'fallback',
          sourcePort: 'out',
          target: output.id,
          targetPort: 'in',
        },
      );
      const s = runtime(definition, revising);
      const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
      expect(final.status).toBe('succeeded');
      expect(final.nodeExecutions.write).toHaveLength(3);
      expect(final.nodeExecutions.fallback).toHaveLength(1);
      expect(s.events().some((event) => event.type === 'recipe.stopped')).toBe(false);
    });
  });
  it('stops identical candidate repetition instead of trusting a changed verdict', async () => {
    const refused: ToolOutcome[] = [];
    const s = runtime(fixture(), {
      reply: () => 'Unchanged output',
      script: async (_input, host) => {
        const invoke = host.invokeTool;
        host.invokeTool = async (proposal) => {
          const result = await invoke(proposal);
          if (proposal.name === 'submit_result' && !result.ok) refused.push(result);
          return result;
        };
        return null;
      },
    });
    const final = await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
    expect(final.status).toBe('failed');
    expect(
      s
        .events()
        .some(
          (event) => event.type === 'recipe.stopped' && event.payload.reason === 'repeated_output',
        ),
    ).toBe(true);
    const rejected = s
      .events()
      .find((e) => e.type === 'tool.finished' && e.payload.errorCode === 'LIMIT_REACHED');
    expect(refused).toMatchObject([
      {
        ok: false,
        error: { code: 'LIMIT_REACHED', message: 'review recipe stopped: repeated_output' },
      },
    ]);
    expect(rejected).toMatchObject({
      type: 'tool.finished',
      payload: { error: 'tool_refused', errorCode: 'LIMIT_REACHED' },
    });
    if (rejected?.type === 'tool.finished')
      expect(
        s
          .events()
          .filter(
            (e) =>
              e.type === 'tool.authorized' && e.payload.toolCallId === rejected.payload.toolCallId,
          ),
      ).toEqual([]);
    expect(final.nodeExecutions.review).toHaveLength(1);
  });
  it('malformed review does not become pass through generic human approval', async () => {
    const s = runtime(fixture(), { review: () => 'not JSON' });
    const final = await waitForProjection(
      s.transport,
      s.runId,
      (p) => terminal(p.status) || p.status === 'awaiting_user',
    );
    expect(final.status).toBe('failed');
    expect(
      s
        .events()
        .some(
          (event) => event.type === 'recipe.stopped' && event.payload.reason === 'review_invalid',
        ),
    ).toBe(true);
  });
  it('criteria and loop patches cannot loosen the recipe', async () => {
    const entered = new Gate(),
      release = new Gate();
    const s = runtime(fixture({ maxAttempts: 2 }), {
      beforeReply: async (_turn, input) => {
        if (input.nodeId !== 'write') return;
        entered.open();
        await release.wait();
      },
    });
    await entered.wait();
    const p = (await s.transport.getSnapshot(s.runId)).projection;
    for (const payload of [
      { kind: 'loop_limit' as const, nodeId: 'review_loop', maxIterations: 3 },
      {
        kind: 'criteria' as const,
        baseCriteriaVersionId: p.currentCriteriaVersionId!,
        criteria: ['Weaker'],
      },
    ]) {
      const receipt = await s.transport.sendCommand({
        schemaVersion: '0.1',
        runId: s.runId,
        commandId: `change_${payload.kind}`,
        expectedControlRevision: p.controlRevision,
        type: 'patch',
        payload,
      });
      expect(receipt.status).toBe('rejected');
    }
    release.open();
    await waitForProjection(s.transport, s.runId, (p) => terminal(p.status));
  });
});

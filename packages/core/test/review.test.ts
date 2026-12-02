import {
  type CorralDefinition,
  CorralDefinition as Definition,
  type RunEvent,
} from '@corral/contracts';
import {
  FakeClock,
  ScriptedAgentAdapter,
  type ScriptedAgentOptions,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import {
  applyEvent,
  Coordinator,
  emptyProjection,
  InProcessTransport,
  type RunProjection,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';

const done = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);
/** A pending approval, once its commit (which also moves the run to awaiting_user) applied. */
const pending = (p: RunProjection) =>
  p.status === 'awaiting_user'
    ? (Object.values(p.approvals).find((a) => a.status === 'pending') ?? null)
    : null;

async function drain() {
  for (let i = 0; i < 200; i++) await Promise.resolve();
}

function runtime(options: Partial<ScriptedAgentOptions> = {}, policy = SPEC_HARD_CAPS) {
  const clock = new FakeClock();
  return new InProcessTransport(
    new Coordinator({
      clock,
      ids: new SequentialIdFactory(),
      timers: clock,
      policy,
      agents: new ScriptedAgentAdapter({ turns: 1, ...options }),
    }),
  );
}

async function start(
  transport: InProcessTransport,
  definition: CorralDefinition = Definition.parse(researchTeam),
) {
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_team',
    definition,
    mode: 'mock',
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
  return { runId, events };
}

let commands = 0;
async function resolve(
  transport: InProcessTransport,
  runId: string,
  decision: 'approve' | 'reject',
  override: {
    subjectVersionId?: string;
    approvalId?: string;
    expectedControlRevision?: number;
    commandId?: string;
  } = {},
) {
  const p = await waitForProjection(transport, runId, (x) => pending(x) !== null || done(x));
  const approval = pending(p);
  return transport.sendCommand({
    schemaVersion: '0.1',
    commandId: override.commandId ?? `cmd_resolve_${++commands}`,
    runId,
    type: 'resolve_approval',
    expectedControlRevision: override.expectedControlRevision ?? p.controlRevision,
    payload: {
      approvalId: override.approvalId ?? approval?.approvalId ?? 'appr_missing',
      decision,
      subjectVersionId:
        override.subjectVersionId ?? approval?.subjectVersionIds[0] ?? 'artv_missing',
    },
  });
}

const executionsOf = (p: RunProjection, nodeId: string) =>
  (p.nodeExecutions[nodeId] ?? []).map((id) => p.executions[id]);
const submittedBy = (p: RunProjection, executionId: string | undefined) =>
  p.tasks[p.executions[executionId ?? '']?.taskId ?? '']?.submittedArtifactVersionIds[0];

describe('review loop and approvals', () => {
  it('a real detailed report passes only its declared review scope', async () => {
    for (const scope of ['targeted', 'release'] as const) {
      const fallback = new ScriptedAgentAdapter({ turns: 1 });
      const transport = new InProcessTransport(
        new Coordinator({
          clock: new FakeClock(),
          ids: new SequentialIdFactory(),
          agents: {
            start: async (input, host) => {
              if (input.role.outputContract !== 'review') return fallback.start(input, host);
              const work = (async () => {
                const report = await host.invokeTool({
                  name: 'write_artifact',
                  args: {
                    text: JSON.stringify({
                      scope: {
                        verification: 'targeted',
                        changed_surfaces: ['label'],
                        rationale: 'Label only',
                      },
                      checks: [
                        { id: 'label', required: true, status: 'pass', evidence_state: 'observed' },
                      ],
                    }),
                  },
                });
                if (!report.ok) throw new Error('report refused');
                const review = await host.invokeTool({
                  name: 'write_artifact',
                  args: {
                    text: JSON.stringify({
                      targetArtifactVersionId: input.inputs.find((item) => item.name === 'draft')
                        ?.artifactVersionId,
                      criteriaVersionId: input.criteriaVersionId,
                      verdict: 'pass',
                      issues: [],
                      evidenceRefs: [],
                      design: { reportVersionId: report.result.artifactVersionId, preferences: [] },
                    }),
                  },
                });
                if (!review.ok) throw new Error('review refused');
                await host.invokeTool({
                  name: 'submit_result',
                  args: { artifactVersionIds: [review.result.artifactVersionId] },
                });
                return { outcome: 'succeeded' as const };
              })();
              return { cancel: async () => {}, waitForSettlement: () => work };
            },
          },
        }),
      );
      const definition = Definition.parse(researchTeam);
      definition.input.verificationScope = scope;
      const { runId, events } = await start(transport, definition);
      const p = await waitForProjection(
        transport,
        runId,
        (value) => pending(value) !== null || done(value),
      );
      expect(Object.values(p.reviews)[0]?.verdict).toBe(
        scope === 'targeted' ? 'pass' : 'inconclusive',
      );
      if (scope === 'targeted')
        expect(events.find((event) => event.type === 'review.recorded')?.payload).toMatchObject({
          design: { scope: 'targeted', releaseReady: false },
        });
      await resolve(transport, runId, 'reject');
      await waitForProjection(transport, runId, done);
    }
  });
  it('round 2 reviews the new draft, then two approvals finalize the output', async () => {
    const transport = runtime();
    const { runId, events } = await start(transport);

    // The approval node asks the person once both rounds are reviewed.
    const atApproval = await waitForProjection(transport, runId, (p) => pending(p) !== null);
    expect(atApproval.status).toBe('awaiting_user');
    expect(pending(atApproval)?.kind).toBe('user_action');
    const [write1, write2] = executionsOf(atApproval, 'write');
    const [review1, review2] = executionsOf(atApproval, 'review');
    const draft1 = submittedBy(atApproval, write1?.executionId);
    const draft2 = submittedBy(atApproval, write2?.executionId);
    expect(draft1).not.toBe(draft2);
    // Round 2's reviewer was given round 2's draft, not draft@1.
    const reviews = Object.values(atApproval.reviews);
    expect(reviews.map((r) => [r.targetVersionId, r.verdict])).toEqual([
      [draft1, 'revise'],
      [draft2, 'pass'],
    ]);
    expect(reviews[1]?.reviewVersionId).toBe(submittedBy(atApproval, review2?.executionId));
    expect(reviews[0]?.reviewVersionId).toBe(submittedBy(atApproval, review1?.executionId));
    // draft@1 → draft@2 is one artifact with two versions.
    const [a1, a2] = [atApproval.artifacts[draft1 ?? ''], atApproval.artifacts[draft2 ?? '']];
    expect(a2?.artifactId).toBe(a1?.artifactId);
    expect([a1?.version, a2?.version]).toEqual([1, 2]);
    expect(a2?.parentVersionId).toBe(draft1);
    // Round 2 started with draft@1 and review@1 carried in, pinned.
    const round2 = events.find((e) => e.type === 'loop.iteration_started' && e.payload.no === 2);
    expect(
      round2?.type === 'loop.iteration_started' && [...round2.payload.pinnedCarryInputs].sort(),
    ).toEqual([draft1, reviews[0]?.reviewVersionId].sort());

    expect((await resolve(transport, runId, 'approve')).status).toBe('applied');
    const atFinal = await waitForProjection(
      transport,
      runId,
      (p) => pending(p)?.kind === 'final_output',
    );
    expect(pending(atFinal)?.subjectVersionIds).toEqual([draft2, reviews[1]?.reviewVersionId]);
    expect(pending(atFinal)?.criteriaVersionId).toBe(reviews[1]?.criteriaVersionId);
    await resolve(transport, runId, 'approve');
    const final = await waitForProjection(transport, runId, done);
    expect(final.status).toBe('succeeded');
    expect(final.output?.artifactVersionIds).toEqual([draft2]);
  });

  // docs/specs/technical-design.md §9.3: the review bound with the final approval is the latest
  // valid one of a version being finalised under the current criteria; none when there is none.
  it('the final approval of a later step’s version carries no review of the loop’s draft', async () => {
    const definition = Definition.parse(researchTeam);
    definition.nodes.push({
      id: 'edit',
      type: 'agent',
      label: 'edit',
      roleId: 'writer',
      invocation: 'scheduled',
      inputBindings: [
        { kind: 'run_input', name: 'brief' },
        { kind: 'task_output', name: 'draft', sourceNodeId: 'write' },
      ],
      outputName: 'draft',
    });
    for (const node of definition.nodes)
      if (node.type === 'output')
        node.inputBindings = [{ kind: 'task_output', name: 'final', sourceNodeId: 'edit' }];
    definition.controlEdges = definition.controlEdges.flatMap((e) =>
      e.source === 'approval' && e.target === 'output'
        ? [
            { ...e, target: 'edit' },
            { id: 'e_edit', source: 'edit', sourcePort: 'out', target: 'output', targetPort: 'in' },
          ]
        : [e],
    );
    const transport = runtime();
    const { runId } = await start(transport, definition);
    expect((await resolve(transport, runId, 'approve')).status).toBe('applied');
    const atFinal = await waitForProjection(
      transport,
      runId,
      (p) => pending(p)?.kind === 'final_output',
    );
    const [edited] = executionsOf(atFinal, 'edit');
    const version = submittedBy(atFinal, edited?.executionId);
    // The loop's reviews are of the draft, never of the edited version.
    expect(Object.values(atFinal.reviews).map((r) => r.targetVersionId)).not.toContain(version);
    expect(pending(atFinal)?.subjectVersionIds).toEqual([version]);
    await resolve(transport, runId, 'approve');
    const final = await waitForProjection(transport, runId, done);
    expect(final.status).toBe('succeeded');
    expect(final.output?.artifactVersionIds).toEqual([version]);
  });

  // §9.3: a review recorded again is the latest one.
  it('the final approval binds a review recorded again after a later one', async () => {
    // w → r1 → d1 → r2 → d2 → d3 → output: d1 and d3 both read r1's review, d2 reads r2's.
    const base = Definition.parse(researchTeam);
    const reviewer = (id: string) => ({
      id,
      type: 'agent' as const,
      label: id,
      roleId: 'reviewer',
      invocation: 'scheduled' as const,
      inputBindings: [
        { kind: 'task_output' as const, name: 'draft', sourceNodeId: 'w' },
        { kind: 'run_input' as const, name: 'criteria' },
      ],
      outputName: 'review',
    });
    const decision = (id: string, source: string) => ({
      id,
      type: 'decision' as const,
      label: id,
      mode: 'review' as const,
      rule: 'review_verdict' as const,
      inputBindings: [{ kind: 'task_output' as const, name: 'review', sourceNodeId: source }],
    });
    const link = (id: string, source: string, sourcePort: string, target: string) => ({
      id,
      source,
      sourcePort,
      target,
      targetPort: 'in' as const,
    });
    const definition = Definition.parse({
      ...base,
      entryNodeId: 'w',
      nodes: [
        {
          id: 'w',
          type: 'agent',
          label: 'w',
          roleId: 'writer',
          invocation: 'scheduled',
          inputBindings: [{ kind: 'run_input', name: 'brief' }],
          outputName: 'draft',
        },
        reviewer('r1'),
        decision('d1', 'r1'),
        reviewer('r2'),
        decision('d2', 'r2'),
        decision('d3', 'r1'),
        {
          id: 'output',
          type: 'output',
          label: 'output',
          inputBindings: [{ kind: 'task_output', name: 'final', sourceNodeId: 'w' }],
          requireApproval: true,
        },
      ],
      controlEdges: [
        link('e1', 'w', 'out', 'r1'),
        link('e2', 'r1', 'out', 'd1'),
        link('e3', 'd1', 'pass', 'r2'),
        link('e4', 'r2', 'out', 'd2'),
        link('e5', 'd2', 'pass', 'd3'),
        link('e6', 'd3', 'pass', 'output'),
      ],
      capabilityLinks: [],
    });
    const transport = runtime();
    const { runId, events } = await start(transport, definition);
    const atFinal = await waitForProjection(
      transport,
      runId,
      (p) => pending(p)?.kind === 'final_output' || done(p),
    );
    const draft = submittedBy(atFinal, executionsOf(atFinal, 'w')[0]?.executionId);
    const r1 = submittedBy(atFinal, executionsOf(atFinal, 'r1')[0]?.executionId);
    const r2 = submittedBy(atFinal, executionsOf(atFinal, 'r2')[0]?.executionId);
    expect(
      events.flatMap((e) => (e.type === 'review.recorded' ? [e.payload.reviewVersionId] : [])),
    ).toEqual([r1, r2, r1]);
    expect(pending(atFinal)?.subjectVersionIds).toEqual([draft, r1]);
    expect(Object.keys(atFinal.reviews)).toEqual([r2, r1]);
    await resolve(transport, runId, 'approve');
    expect((await waitForProjection(transport, runId, done)).status).toBe('succeeded');
  });

  it('completion, a passing review and the final approval are separate facts', async () => {
    const transport = runtime();
    const { runId } = await start(transport);
    await resolve(transport, runId, 'approve');
    await resolve(transport, runId, 'approve');
    const final = await waitForProjection(transport, runId, done);
    const finalApproval = Object.values(final.approvals).find((a) => a.kind === 'final_output');
    expect(finalApproval?.status).toBe('approved');
    expect(final.outputApprovalId).toBe(finalApproval?.approvalId);
    const lastWrite = executionsOf(final, 'write').at(-1);
    expect(final.tasks[lastWrite?.taskId ?? '']?.status).toBe('completed');
    expect(Object.values(final.reviews).at(-1)?.verdict).toBe('pass');
  });

  it('keeps the evidence each issue cites, live and replayed', async () => {
    const transport = runtime({
      review: (input) => {
        const draft = input.inputs.find((i) => i.name === 'draft')?.artifactVersionId ?? '';
        return JSON.stringify({
          targetArtifactVersionId: draft,
          criteriaVersionId: input.criteriaVersionId,
          verdict: 'revise',
          issues: [
            {
              criterionId: 'criterion_1',
              reason: 'Cite the source.',
              severity: 'required',
              evidenceRefs: [draft, 'note_7'],
            },
          ],
          evidenceRefs: [],
        });
      },
    });
    const { runId, events } = await start(transport);
    const reviewed = await waitForProjection(
      transport,
      runId,
      (p) => Object.keys(p.reviews).length > 0,
    );
    const [review] = Object.values(reviewed.reviews);
    expect(review?.issues).toEqual([
      {
        criterionId: 'criterion_1',
        reason: 'Cite the source.',
        severity: 'required',
        evidenceRefs: [review?.targetVersionId, 'note_7'],
      },
    ]);
    const replayed = events.reduce(applyEvent, emptyProjection(runId));
    expect(Object.values(replayed.reviews)[0]?.issues).toEqual(review?.issues);
  });

  it('a malformed or mismatched review is never a pass', async () => {
    for (const bad of [
      () => 'not json at all',
      (draft: string, criteria: string) =>
        JSON.stringify({
          targetArtifactVersionId: draft,
          criteriaVersionId: criteria,
          verdict: 'pass',
          issues: [],
          evidenceRefs: [],
          design: { reportVersionId: 'missing_report', preferences: [] },
        }),
      (_draft: string, criteria: string) =>
        JSON.stringify({
          targetArtifactVersionId: 'artv_9999',
          criteriaVersionId: criteria,
          verdict: 'pass',
          issues: [],
          evidenceRefs: [],
        }),
      (draft: string) =>
        JSON.stringify({
          targetArtifactVersionId: draft,
          criteriaVersionId: 'crit_9999',
          verdict: 'pass',
          issues: [],
          evidenceRefs: [],
        }),
      (draft: string, criteria: string) =>
        JSON.stringify({
          targetArtifactVersionId: draft,
          criteriaVersionId: criteria,
          verdict: 'revise',
          issues: [],
          evidenceRefs: [],
        }),
    ]) {
      const transport = runtime({
        review: (input) => {
          const draft = input.inputs.find((i) => i.name === 'draft')?.artifactVersionId ?? '';
          return bad(draft, input.criteriaVersionId);
        },
      });
      const { runId, events } = await start(transport);
      const asked = await waitForProjection(
        transport,
        runId,
        (p) => pending(p) !== null || done(p),
      );
      const recorded = events.filter((e) => e.type === 'review.recorded');
      expect(recorded.map((e) => e.type === 'review.recorded' && e.payload.verdict)).toEqual([
        'inconclusive',
      ]);
      // An inconclusive review goes to the person, not to the next step.
      expect(pending(asked)?.kind).toBe('user_action');
      expect(executionsOf(asked, 'write')).toHaveLength(1);
      await resolve(transport, runId, 'reject');
      const final = await waitForProjection(transport, runId, done);
      expect(final.output).toBeNull();
      expect(final.status).toBe('cancelled');
    }
  });

  it('at the Loop cap no third round starts: the last draft goes on to the team approval', async () => {
    const alwaysRevise = { review: () => 'revise' as const };
    const transport = runtime(alwaysRevise);
    const { runId } = await start(transport);
    const atApproval = await waitForProjection(transport, runId, (p) => pending(p) !== null);
    // The first question is the team's own approval step, about the last round's draft.
    expect(Object.keys(atApproval.approvals)).toHaveLength(1);
    const [, write2] = executionsOf(atApproval, 'write');
    expect(pending(atApproval)?.subjectVersionIds[0]).toBe(
      submittedBy(atApproval, write2?.executionId),
    );
    const [, round2] = atApproval.loopIterations.review_loop ?? [];
    expect(atApproval.iterations[round2 ?? '']?.outcome).toBe('cap_reached');
    // Then the Output's own final approval.
    await resolve(transport, runId, 'approve');
    await resolve(transport, runId, 'approve');
    const final = await waitForProjection(transport, runId, done);
    expect(final.status).toBe('succeeded');
    expect(executionsOf(final, 'write')).toHaveLength(2);
    await drain();
    expect(executionsOf((await transport.getSnapshot(runId)).projection, 'write')).toHaveLength(2);
  });

  it('an approval applies once and refuses a stale subject', async () => {
    const transport = runtime();
    const { runId } = await start(transport);
    const atApproval = await waitForProjection(transport, runId, (p) => pending(p) !== null);
    const approval = pending(atApproval);
    const [write1] = executionsOf(atApproval, 'write');
    const oldDraft = submittedBy(atApproval, write1?.executionId) ?? '';

    const stale = await resolve(transport, runId, 'approve', { subjectVersionId: oldDraft });
    expect(stale.error?.code).toBe('APPROVAL_STALE');
    const behind = await resolve(transport, runId, 'approve', { expectedControlRevision: 7 });
    expect(behind.error?.code).toBe('STALE_CONTROL_REVISION');

    const first = await resolve(transport, runId, 'approve', { commandId: 'cmd_approve' });
    const resent = await resolve(transport, runId, 'approve', {
      commandId: 'cmd_approve',
      approvalId: approval?.approvalId ?? '',
      subjectVersionId: approval?.subjectVersionIds[0] ?? '',
    });
    expect(resent).toEqual(first);
    const again = await resolve(transport, runId, 'approve', {
      approvalId: approval?.approvalId ?? '',
      subjectVersionId: approval?.subjectVersionIds[0] ?? '',
    });
    expect(again.error?.code).toBe('APPROVAL_STALE');
    const p = (await transport.getSnapshot(runId)).projection;
    expect(p.approvals[approval?.approvalId ?? '']?.status).toBe('approved');
  });
});

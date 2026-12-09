import { CorralDefinition } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import { Coordinator, InProcessTransport, waitForProjection } from '../src/index.ts';

it('a criteria patch keeps current round frozen and requires the next round before accepting old pass', async () => {
  const gate = new Gate();
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      review: () => 'pass',
      beforeReply: async (_turn, input) => {
        if (input.role.outputContract === 'review' && input.round === 1) await gate.wait();
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const { runId } = coordinator.startRun(
    {
      schemaVersion: '0.1',
      commandId: 'start',
      definition: CorralDefinition.parse(researchTeam),
      mode: 'mock',
    },
    undefined,
    undefined,
    {
      meetingHandoff: {
        sourceSessionId: 'meeting',
        commandId: 'handoff',
        decisionVersionId: 'version',
        criteriaItemMap: [{ position: 1, itemId: 'item_a' }],
      },
    },
  );
  if (!runId) throw new Error('the criteria fixture run did not start');
  const initial = await waitForProjection(transport, runId, (p) =>
    Object.values(p.executions).some((e) => e.nodeId === 'review' && e.modelCallIds.length === 1),
  );
  const oldCriteria = initial.currentCriteriaVersionId;
  if (!oldCriteria) throw new Error('the run has no initial criteria version');
  const patch = coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'criteria',
    runId,
    type: 'patch',
    expectedControlRevision: 0,
    payload: {
      kind: 'criteria',
      baseCriteriaVersionId: oldCriteria,
      meetingItemIds: ['item_a'],
      criteria: ['Every factual claim cites a primary source.'],
    },
  });
  expect(patch.status).toBe('applied');
  expect(coordinator.getSnapshot(runId).projection.patches.criteria?.after.criteriaItemMap).toEqual(
    [{ position: 1, itemId: 'item_a' }],
  );
  const changed = coordinator.getSnapshot(runId).projection.currentCriteriaVersionId;
  if (!changed) throw new Error('the criteria patch has no version');
  expect(changed).not.toBe(oldCriteria);
  gate.open();
  const final = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'awaiting_user' || p.status === 'failed',
  );
  expect(
    Object.values(final.approvals)
      .filter((a) => a.status === 'pending')
      .map((a) => a.kind),
  ).toEqual(['user_action']);
  expect(Object.values(final.reviews)).toMatchObject([
    { verdict: 'pass', stale: true },
    { verdict: 'pass', stale: false },
  ]);
  expect(Object.values(final.workflowDefaults ?? {})).toMatchObject([
    {
      reasonCode: 'criteria_recheck_once',
      evidenceRefs: expect.arrayContaining([
        { kind: 'criteria_before', id: oldCriteria },
        { kind: 'criteria_after', id: changed },
      ]),
    },
  ]);
  expect(Object.values(final.iterations).map((i) => i.criteriaVersionId)).toEqual([
    oldCriteria,
    changed,
  ]);
  expect(
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'too-late',
      runId,
      type: 'patch',
      expectedControlRevision: 1,
      payload: { kind: 'criteria', baseCriteriaVersionId: changed, criteria: ['Late change'] },
    }).error?.code,
  ).toBe('CRITERIA_CHANGE_REQUIRES_NEW_RUN');
});

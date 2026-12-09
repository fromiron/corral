import { RunEvent } from '@corral/contracts';
import { applyEvent, emptyProjection } from '@corral/core';
import { buildTranscript, executionToolEntries } from '@corral/react';
import { describe, expect, it } from 'vitest';
import {
  actionCopy,
  actionRequired,
  actionTone,
  activityLine,
  agentActivity,
  changesPresentation,
  effectAttention,
  fileChangeCount,
  fileChangeSignals,
  planBodyStatus,
  presentContext,
  presentsLastRun,
  runToolRows,
  selectPresentedPlan,
  toolRows,
  visibleWidgets,
  widgetReadState,
  workPlanOpen,
  workPlanPreferenceKey,
} from './selectors.ts';

const plan = (
  revision: number,
  executionId: string,
  scope: 'execution' | 'team' = 'execution',
) => ({
  scope,
  executionId,
  attemptNo: 1,
  revision,
  criteriaVersionId: 'crit_1',
  bodyRef: `art_${revision}_${executionId}`,
  bodyHash: 'b'.repeat(64),
});

const body = (revision: number, statuses: Array<'pending' | 'in_progress' | 'completed'>) => ({
  revision,
  executionId: 'exec_w',
  attemptNo: 1,
  criteriaVersionId: 'crit_1',
  scope: 'execution' as const,
  items: statuses.map((status, index) => ({
    id: `item_${index + 1}`,
    title: `Step ${index + 1}`,
    status,
  })),
});

describe('chat widget selectors', () => {
  it('explains a completed run with failed tools without changing its successful status', () => {
    const action = actionRequired({
      pendingApprovals: 0,
      pendingQuestions: 0,
      failedEffects: 2,
      unclearEffects: 0,
      runStatus: 'succeeded',
    });
    expect(actionCopy(action)).toEqual(['actionCompletedWithFailures']);
    expect(action.hasFailure).toBe(true);
    expect(actionTone(action)).toBe('warning');
  });
  it('counts only what a person must answer: approvals, questions and unknown results', () => {
    // The live finding: one approval waited while three tool steps had failed.
    const waiting = actionRequired({
      pendingApprovals: 1,
      pendingQuestions: 0,
      failedEffects: 3,
      unclearEffects: 0,
      runStatus: 'awaiting_user',
    });
    expect(waiting).toMatchObject({ visible: true, count: 1, summary: 'approval' });
    expect(actionCopy(waiting)).toEqual(['actionApproval']);
    const several = actionRequired({
      pendingApprovals: 1,
      pendingQuestions: 1,
      failedEffects: 2,
      unclearEffects: 1,
    });
    expect(several).toMatchObject({ count: 3, summary: 'mixed' });
    // Failures alone are still told, without counting as items to answer.
    expect(
      actionRequired({
        pendingApprovals: 0,
        pendingQuestions: 0,
        failedEffects: 2,
        unclearEffects: 0,
      }),
    ).toMatchObject({ visible: true, count: 0, summary: 'failure', hasFailure: true });
  });
  it('tells an ordinary question in the info tone and keeps the warning for what can go wrong', () => {
    const action = (patch: Partial<Parameters<typeof actionRequired>[0]>) =>
      actionRequired({
        pendingApprovals: 0,
        pendingQuestions: 0,
        failedEffects: 0,
        unclearEffects: 0,
        ...patch,
      });
    expect(actionTone(action({ pendingQuestions: 2 }))).toBe('info');
    expect(actionTone(action({ pendingApprovals: 1 }))).toBe('warning');
    expect(actionTone(action({ pendingQuestions: 1, pendingApprovals: 1 }))).toBe('warning');
    expect(actionTone(action({ pendingQuestions: 1, failedEffects: 1 }))).toBe('warning');
    expect(actionTone(action({ unclearEffects: 1 }))).toBe('warning');
  });
  it('refreshes file changes after hashline and shell writes, including partial failures', () => {
    const calls = [
      { name: 'edit_hashline', phase: 'finished' },
      { name: 'run_command', phase: 'failed' },
      { name: 'read_hashline', phase: 'finished' },
      { name: 'edit_hashline', phase: 'allowed' },
    ];
    expect(fileChangeSignals(calls, 'running', true)).toEqual({ revision: 2, poll: false });
  });
  it('keeps service changes live after launch, but never polls an archived or paused run', () => {
    const calls = [{ name: 'run_command', phase: 'finished' }];
    expect(fileChangeSignals(calls, 'running', true)).toEqual({ revision: 1, poll: true });
    expect(fileChangeSignals(calls, 'running', false).poll).toBe(false);
    expect(fileChangeSignals(calls, 'paused', true).poll).toBe(false);
    expect(fileChangeSignals(calls, 'succeeded', true).poll).toBe(false);
    expect(
      fileChangeSignals([{ name: 'run_command', phase: 'allowed' }], 'running', true).poll,
    ).toBe(false);
  });
  it('PLAN-04 shows live-open errors only for their current target', () => {
    const current = {
      presentationRunId: 'run_current',
      projectionRunId: null,
      sharedRunId: 'run_current',
      sharedStreamError: 'Unavailable',
      sharedMissingRunId: null,
      archiveFailed: false,
    };
    expect(widgetReadState(current)).toBe('error');
    expect(widgetReadState({ ...current, sharedRunId: 'run_previous' })).toBe('loading');
    expect(
      widgetReadState({ ...current, sharedStreamError: null, sharedMissingRunId: 'run_current' }),
    ).toBe('error');
    expect(widgetReadState({ ...current, projectionRunId: 'run_current' })).toBe('error');
    expect(widgetReadState({ ...current, sharedStreamError: null })).toBe('loading');
  });
  it('PLAN-02 PLAN-05 PLAN-07 counts items and keeps a manual disclosure', () => {
    const ready = planBodyStatus({
      ref: plan(2, 'exec_w'),
      parsed: { ...body(2, ['completed', 'in_progress', 'pending']), executionId: 'exec_w' },
      textPresent: true,
      failed: false,
      hashMatches: true,
      currentCriteriaVersionId: 'crit_1',
    });
    expect(ready.state).toBe('ready');
    if (ready.state !== 'ready') return;
    expect(ready.completed).toBe(1);
    expect(ready.total).toBe(3);
    expect(ready.runFinished).toBe(false);
    // A new plan starts collapsed; only the person's own choice opens it, and that is kept.
    expect(workPlanOpen('auto')).toBe(false);
    expect(workPlanOpen('open')).toBe(true);
    expect(workPlanOpen('closed')).toBe(false);
    expect(
      workPlanPreferenceKey({
        sessionId: 'ses_1',
        runId: 'run_1',
        scope: 'execution',
        owner: 'exec_w',
        attempt: 1,
      }),
    ).not.toContain(':2');
  });

  it('PLAN-03 PLAN-04 PLAN-06 PLAN-11 ignore stale bodies and keep unfinished items', () => {
    const current = planBodyStatus({
      ref: plan(3, 'exec_w'),
      parsed: { ...body(2, ['completed']), executionId: 'exec_w' },
      textPresent: true,
      failed: false,
      hashMatches: false,
      currentCriteriaVersionId: 'crit_1',
    });
    expect(current.state).toBe('mismatch');

    const otherRun = planBodyStatus({
      ref: plan(1, 'exec_new'),
      parsed: { ...body(1, ['completed']), executionId: 'exec_old' },
      textPresent: true,
      failed: false,
      hashMatches: true,
      currentCriteriaVersionId: 'crit_1',
    });
    expect(otherRun.state).toBe('mismatch');

    const partial = planBodyStatus({
      ref: plan(1, 'exec_w'),
      parsed: { ...body(1, ['completed', 'pending']), executionId: 'exec_w' },
      textPresent: true,
      failed: false,
      hashMatches: true,
      currentCriteriaVersionId: 'crit_1',
      runStatus: 'succeeded',
    });
    expect(partial.state).toBe('ready');
    if (partial.state === 'ready') {
      expect(partial.completed).toBe(1);
      expect(partial.total).toBe(2);
      expect(partial.runFinished).toBe(true);
      expect(partial.planFinished).toBe(false);
    }

    expect(
      planBodyStatus({
        ref: plan(1, 'exec_w'),
        parsed: null,
        textPresent: false,
        failed: false,
        hashMatches: null,
        currentCriteriaVersionId: 'crit_1',
      }).state,
    ).toBe('loading');
    expect(
      planBodyStatus({
        ref: plan(1, 'exec_w'),
        parsed: null,
        textPresent: true,
        failed: true,
        hashMatches: null,
        currentCriteriaVersionId: 'crit_1',
      }).state,
    ).toBe('error');
    const stale = planBodyStatus({
      ref: { ...plan(1, 'exec_w'), criteriaVersionId: 'crit_old' },
      parsed: {
        ...body(1, ['pending']),
        executionId: 'exec_w',
        criteriaVersionId: 'crit_old',
      },
      textPresent: true,
      failed: false,
      hashMatches: true,
      currentCriteriaVersionId: 'crit_new',
    });
    expect(stale.state).toBe('stale-criteria');
  });

  it('PLAN-09 PLAN-10 follows the live execution plan, not a finished team plan', () => {
    const plans = [plan(4, 'exec_planner', 'team'), plan(2, 'exec_worker')];
    const executions = [
      {
        executionId: 'exec_planner',
        roleId: 'planner',
        roleName: 'Planner',
        status: 'succeeded',
        ended: true,
      },
      {
        executionId: 'exec_worker',
        roleId: 'writer',
        roleName: 'Writer',
        status: 'active',
        ended: false,
      },
    ];
    const auto = selectPresentedPlan({ plans, executions, manualKey: null });
    expect(auto.selected?.executionId).toBe('exec_worker');
    expect(auto.selected?.scope).toBe('execution');
    expect(auto.choices.find((choice) => choice.key === 'team')?.lastTeam).toBe(true);
    expect(auto.choices.find((choice) => choice.key === 'team')?.live).toBe(false);

    const manual = selectPresentedPlan({ plans, executions, manualKey: 'team' });
    expect(manual.selected?.scope).toBe('team');
    expect(manual.auto).toBe(false);

    const laterEvent = selectPresentedPlan({
      plans: [plan(9, 'exec_other'), plan(2, 'exec_worker')],
      executions: [
        {
          executionId: 'exec_worker',
          roleId: 'writer',
          roleName: 'Writer',
          status: 'active',
          ended: false,
        },
        {
          executionId: 'exec_other',
          roleId: 'reviewer',
          roleName: 'Reviewer',
          status: 'active',
          ended: false,
        },
      ],
      manualKey: null,
    });
    expect(laterEvent.selected?.executionId).toBe('exec_worker');
  });

  it('PLAN-09 does not present a finished planner as the worker live plan', () => {
    const executions = [
      {
        executionId: 'exec_planner',
        roleId: 'planner',
        roleName: 'Planner',
        status: 'succeeded',
        ended: true,
      },
      {
        executionId: 'exec_worker',
        roleId: 'writer',
        roleName: 'Writer',
        status: 'active',
        ended: false,
      },
    ];
    const plans = [plan(1, 'exec_planner'), plan(2, 'exec_planner', 'team')];
    const selected = selectPresentedPlan({ plans, executions, manualKey: null });
    expect(selected.selected).toBeNull();
    expect(selected.choices).toHaveLength(2);
    expect(
      selectPresentedPlan({ plans, executions, manualKey: 'exec_planner' }).selected?.executionId,
    ).toBe('exec_planner');
  });

  it('PLAN-10 retains a missing manual target instead of silently enabling follow', () => {
    const selected = selectPresentedPlan({
      plans: [plan(1, 'exec_worker')],
      executions: [
        {
          executionId: 'exec_worker',
          roleId: 'writer',
          roleName: 'Writer',
          status: 'active',
          ended: false,
        },
      ],
      manualKey: 'exec_previous',
    });
    expect(selected.auto).toBe(false);
    expect(selected.selectedKey).toBe('exec_previous');
    expect(selected.selected).toBeNull();
  });

  it('PLAN-10 prefers a working child over its waiting parent without event-order hopping', () => {
    const selected = selectPresentedPlan({
      plans: [plan(1, 'exec_parent'), plan(2, 'exec_worker')],
      executions: [
        {
          executionId: 'exec_parent',
          roleId: 'planner',
          roleName: 'Planner',
          status: 'waiting_child',
          ended: false,
        },
        {
          executionId: 'exec_worker',
          roleId: 'writer',
          roleName: 'Writer',
          status: 'active',
          ended: false,
        },
      ],
      manualKey: null,
    });
    expect(selected.selected?.executionId).toBe('exec_worker');
  });

  it('CTX-06 never substitutes another execution for an unmeasured selected role', () => {
    const context = presentContext({
      calls: [
        {
          modelCallId: 'call_writer',
          executionId: 'exec_writer',
          recordedAt: '2026-10-19T00:00:00.000Z',
          coverage: 'request',
          completeness: 'complete',
          messageTokens: 100,
          usedTokens: 120,
          parts: [],
          windowTokens: 1000,
          providerInput: null,
          providerCacheRead: null,
          providerOutput: null,
        },
      ],
      compactions: [],
      selectedExecutionId: 'exec_reviewer',
    });
    expect(context.kind).toBe('empty');
    expect(context.tokens).toBeNull();
    expect(context.percent).toBeNull();
    expect(context.executionId).toBe('exec_reviewer');
  });

  it('CTX-01 CTX-05 CTX-06 CTX-07 keep windows and partial measurements apart', () => {
    const legacy = presentContext({
      calls: [
        {
          modelCallId: 'call_1',
          executionId: 'exec_1',
          recordedAt: '2026-10-19T00:00:00.000Z',
          coverage: 'legacy-messages',
          completeness: 'legacy',
          messageTokens: 1200,
          usedTokens: null,
          parts: [],
          windowTokens: 200_000,
          providerInput: 50,
          providerCacheRead: 20,
          providerOutput: 10,
        },
      ],
      compactions: [],
      selectedExecutionId: 'exec_1',
      composerWindow: 1_000_000,
    });
    expect(legacy.percent).toBeNull();
    expect(legacy.freeTokens).toBeNull();
    expect(legacy.kind).toBe('messages');
    expect(legacy.tokens).toBe(1200);
    expect(legacy.providerInput).toBe(50);

    const waiting = presentContext({
      calls: [
        {
          modelCallId: 'call_1',
          executionId: 'exec_1',
          recordedAt: '2026-10-19T00:00:00.000Z',
          coverage: 'request',
          completeness: 'complete',
          messageTokens: 10,
          usedTokens: 100,
          parts: [
            { category: 'messages', tokens: 40 },
            { category: 'system_prompt', tokens: 60 },
          ],
          windowTokens: 1000,
          providerInput: 80,
          providerCacheRead: 15,
          providerOutput: 5,
        },
      ],
      compactions: [
        {
          executionId: 'exec_1',
          phase: 'completed',
          recordedAt: '2026-10-19T00:01:00.000Z',
        },
      ],
      selectedExecutionId: 'exec_1',
      composerWindow: 50,
    });
    expect(waiting.awaitingRefresh).toBe(true);
    expect(waiting.percent).toBe(10);
    expect(waiting.tokens).toBe(100);
    expect(waiting.windowTokens).toBe(1000);

    const partial = presentContext({
      calls: [
        {
          modelCallId: 'call_1',
          executionId: 'exec_1',
          recordedAt: '2026-10-19T00:00:00.000Z',
          coverage: 'request',
          completeness: 'partial',
          messageTokens: 4,
          usedTokens: 4,
          parts: [{ category: 'messages', tokens: 4, omission: 'unmeasured_image' }],
          windowTokens: 1000,
          providerInput: null,
          providerCacheRead: null,
          providerOutput: null,
        },
      ],
      compactions: [],
      selectedExecutionId: 'exec_1',
    });
    expect(partial.percent).toBeNull();
    expect(partial.freeTokens).toBeNull();

    const ultra = presentContext({
      calls: [
        {
          modelCallId: 'call_a',
          executionId: 'exec_a',
          recordedAt: '2026-10-19T00:00:00.000Z',
          coverage: 'request',
          completeness: 'complete',
          messageTokens: 10,
          usedTokens: 100,
          parts: [{ category: 'messages', tokens: 100 }],
          windowTokens: 1000,
          providerInput: null,
          providerCacheRead: null,
          providerOutput: null,
        },
        {
          modelCallId: 'call_b',
          executionId: 'exec_b',
          recordedAt: '2026-10-19T00:00:01.000Z',
          coverage: 'request',
          completeness: 'unmeasured',
          messageTokens: null,
          usedTokens: null,
          parts: [],
          windowTokens: 8000,
          providerInput: null,
          providerCacheRead: null,
          providerOutput: null,
        },
      ],
      compactions: [],
      selectedExecutionId: null,
    });
    expect(ultra.kind).toBe('highest');
    expect(ultra.percent).toBe(10);
    expect(ultra.windowTokens).toBe(1000);
    expect(ultra.unmeasuredExecutions).toBe(1);
  });

  it('ACTION-01 TOOL-02 keeps decisions and unclear tools visible', () => {
    expect(
      actionRequired({
        pendingApprovals: 1,
        pendingQuestions: 0,
        failedEffects: 0,
        unclearEffects: 0,
      }).visible,
    ).toBe(true);
    expect(
      actionRequired({
        pendingApprovals: 0,
        pendingQuestions: 0,
        failedEffects: 0,
        unclearEffects: 1,
      }).summary,
    ).toBe('unclear');
    const rows = toolRows([
      { toolCallId: 'call_1', name: 'read', phase: 'finished', effect: 'succeeded' },
      { toolCallId: 'call_1', name: 'read', phase: 'finished', effect: 'unknown' },
      { toolCallId: 'call_2', name: 'read', phase: 'finished', effect: 'cancelled' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 'call_1', tone: 'unknown' });
    expect(rows[1]).toMatchObject({ id: 'call_2', tone: 'cancelled' });
  });

  it('ACTION-01 reports failed or interrupted runs even without a tool effect', () => {
    for (const runStatus of ['failed', 'interrupted']) {
      expect(
        actionRequired({
          pendingApprovals: 0,
          pendingQuestions: 0,
          failedEffects: 0,
          unclearEffects: 0,
          runStatus,
        }),
      ).toMatchObject({ visible: true, summary: 'failure', count: 0, needsUser: false });
    }
    // An unknown result is the one item to answer; the failure beside it is not counted.
    expect(
      actionRequired({
        pendingApprovals: 0,
        pendingQuestions: 0,
        failedEffects: 1,
        unclearEffects: 1,
      }),
    ).toMatchObject({ summary: 'unclear', count: 1, needsUser: false, hasFailure: true });
  });

  it('distinguishes active, queued, paused and failed agent states', () => {
    const executions = [
      'active',
      'queued',
      'paused',
      'waiting_children',
      'failed',
      'succeeded',
    ].map((status, index) => ({
      executionId: `exec_${index}`,
      roleId: `role_${index}`,
      roleName: `Role ${index}`,
      status,
      ended: status === 'failed' || status === 'succeeded',
    }));
    expect(agentActivity(executions)).toEqual({ total: 6, working: 1, waiting: 3, failed: 1 });
    expect(agentActivity([executions[4]!])).toEqual({
      total: 1,
      working: 0,
      waiting: 0,
      failed: 1,
    });
  });

  it('SURFACE-02 keeps current work visible and hides idle low-priority chips', () => {
    const chips = visibleWidgets({
      hasContext: true,
      agents: { total: 3, working: 2, waiting: 1, failed: 0, delegated: true },
      changes: changesPresentation({
        baselineApplied: true,
        provisional: true,
        state: 'ready',
        files: 4,
        lines: 12,
        uncounted: 0,
      }),
      environment: { simulated: true, restricted: false },
    });
    expect(chips).toEqual(['context', 'environment', 'agents', 'changes']);
    expect(
      visibleWidgets({
        hasContext: false,
        agents: { total: 1, working: 1, waiting: 0, failed: 0, delegated: false },
        changes: null,
        environment: null,
        toolCount: 9,
        resultCount: 3,
      }),
    ).toEqual(['agents']);
    expect(
      visibleWidgets({
        hasContext: true,
        agents: { total: 1, working: 0, waiting: 0, failed: 0, delegated: false },
        changes: null,
        environment: null,
      }),
    ).toEqual(['context']);
    expect(
      changesPresentation({
        baselineApplied: false,
        provisional: false,
        state: 'unavailable',
        files: 0,
        lines: 0,
        uncounted: 0,
      }).kind,
    ).not.toBe('count');
  });

  it('activity avoids repeating the open plan title and freezes elapsed time', () => {
    const open = activityLine({
      runStatus: 'running',
      startedAt: '2026-10-19T00:00:00.000Z',
      endedAt: null,
      now: '2026-10-19T00:02:00.000Z',
      planTitle: 'Edit the layout',
      planVisible: true,
      toolName: null,
      failed: false,
      needsUser: false,
    });
    expect(open.text).not.toContain('Edit the layout');
    expect(open.elapsedMs).toBe(120_000);
    const done = activityLine({
      runStatus: 'succeeded',
      startedAt: '2026-10-19T00:00:00.000Z',
      endedAt: '2026-10-19T00:03:00.000Z',
      now: '2026-10-19T00:09:00.000Z',
      planTitle: null,
      planVisible: false,
      toolName: null,
      failed: false,
      needsUser: false,
    });
    expect(done.elapsedMs).toBe(180_000);
    expect(done.frozen).toBe(true);
    const unfinished = activityLine({
      runStatus: 'succeeded',
      startedAt: '2026-10-19T00:00:00.000Z',
      endedAt: '2026-10-19T00:03:00.000Z',
      now: '2026-10-19T00:09:00.000Z',
      planTitle: 'Old unfinished item',
      planVisible: false,
      toolName: null,
      failed: false,
      needsUser: false,
    });
    expect(unfinished.text).toBe('elapsed');
    for (const runStatus of ['paused', 'pausing', 'cancelling', 'cancelled', 'interrupted']) {
      expect(
        activityLine({
          runStatus,
          startedAt: '2026-10-19T00:00:00.000Z',
          endedAt: null,
          now: '2026-10-19T00:09:00.000Z',
          planTitle: 'Old stage',
          planVisible: false,
          toolName: 'write_file',
          failed: false,
          needsUser: false,
        }).text,
      ).toBe(runStatus);
    }
    const vague = activityLine({
      runStatus: 'running',
      startedAt: null,
      endedAt: null,
      now: '2026-10-19T00:00:00.000Z',
      planTitle: null,
      planVisible: false,
      toolName: null,
      failed: false,
      needsUser: false,
    });
    expect(vague.text).toBe('working');
    expect(vague.elapsedMs).toBeNull();
  });
});

describe('the last run label (chat-widgets-contract.md 3.1)', () => {
  const runIds = ['run_1', 'run_2', 'run_3'];
  it('calls the newest ended run the last run', () => {
    expect(presentsLastRun({ runIds, presentationRunId: 'run_3', live: false })).toBe(true);
  });
  it('never labels an older run: the conversation presents no run but the active or the last', () => {
    expect(presentsLastRun({ runIds, presentationRunId: 'run_1', live: false })).toBe(false);
  });
  it('has nothing to label while the run goes or none is presented', () => {
    expect(presentsLastRun({ runIds, presentationRunId: 'run_3', live: true })).toBe(false);
    expect(presentsLastRun({ runIds, presentationRunId: null, live: false })).toBe(false);
  });
  it('does not call a run the session does not list yet the last run', () => {
    expect(presentsLastRun({ runIds, presentationRunId: 'run_x', live: false })).toBe(false);
  });
});

it.each(['created', 'validating'])('activity shows startup, not working, for %s', (runStatus) => {
  expect(
    activityLine({
      runStatus,
      startedAt: null,
      endedAt: null,
      now: '2026-10-27T00:00:00Z',
      planTitle: null,
      planVisible: false,
      toolName: null,
      failed: false,
      needsUser: false,
    }).text,
  ).toBe('starting');
});

it('counts only finished file writes as changes', () => {
  expect(
    fileChangeCount([
      { name: 'write_file', phase: 'finished' },
      { name: 'edit_hashline', phase: 'finished' },
      { name: 'write_file', phase: 'failed' },
      { name: 'edit', phase: 'running' },
      { name: 'move_file', phase: 'allowed' },
      { name: 'delete_file' },
      { name: 'run_command', phase: 'finished' },
      { name: 'read_file', phase: 'finished' },
    ]),
  ).toBe(2);
});

it('shows a declined planned command as blocked in the turn head and log without a composer failure', () => {
  const call = { executionId: 'writer', toolCallId: 'call' };
  const events = [
    [
      'execution.created',
      {
        executionId: 'writer',
        parentExecutionId: null,
        nodeId: 'writer',
        taskId: 'task',
        attemptNo: 1,
        depth: 0,
        iterationId: null,
        modelProfile: 'model',
      },
    ],
    ['tool.requested', { ...call, name: 'run_command', validatedArgs: {} }],
    [
      'effect.admitted',
      { effectId: 'effect', kind: 'tool', scope: 'writer', epoch: 1, modelCallId: null },
    ],
    ['tool.started', { ...call, effectId: 'effect' }],
    ['tool.blocked', { ...call, reason: 'approval_declined', errorCode: 'CAPABILITY_DENIED' }],
    ['effect.settled', { effectId: 'effect', outcome: 'cancelled' }],
  ].map(([type, payload], i) =>
    RunEvent.parse({
      schemaVersion: '0.1',
      eventId: 'event_' + i,
      runId: 'run',
      executionId: 'writer',
      runSeq: i + 1,
      recordedAt: '2026-06-01T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    }),
  );
  const p = events.reduce(applyEvent, emptyProjection('run'));
  expect.soft(runToolRows(p)).toEqual([{ id: 'call', name: 'run_command', tone: 'blocked' }]);
  expect
    .soft(executionToolEntries(events).get('writer')?.[0])
    .toMatchObject({ status: 'blocked', detail: 'approval_declined' });
  expect
    .soft(buildTranscript(events, p, {}, 'writer').find((e) => e.kind === 'tool'))
    .toMatchObject({ status: 'blocked', detail: 'approval_declined' });
  expect(
    actionRequired({ pendingApprovals: 0, pendingQuestions: 0, ...effectAttention(p) }),
  ).toMatchObject({ visible: false, hasFailure: false });
});

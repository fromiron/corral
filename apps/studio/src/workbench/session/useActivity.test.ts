import { executionPresence, runPresence } from '@corral/react';
import { describe, expect, it } from 'vitest';
import { type ActivityInput, type ActivityRole, closedLine } from './useActivity.ts';

// The activity bar's closed line (features/composer-flow.md "활동 바"): the first that holds of
// an off-screen waiting request, an off-screen working role, the main agent's activity and the
// idle summary. What a visible run row or card already says is not said again.

const role = (id: string, name: string, activity: string | null = null): ActivityRole => ({
  id,
  name,
  presence: executionPresence({ status: 'active' }),
  activity,
  startedAt: '2026-11-13T00:00:00.000Z',
});

const team = [
  role('exec_lead', 'Implementer', 'Edit file'),
  role('exec_research', 'Researcher', 'Read file'),
  role('exec_review', 'Reviewer'),
];

const input = (change: Partial<ActivityInput> = {}): ActivityInput => ({
  connection: 'ok',
  run: {
    runId: 'run_a',
    presence: runPresence({ status: 'running' }, [], []),
    live: true,
    lead: 'exec_lead',
    roles: team.length,
  },
  roles: team,
  waiting: { count: 0, first: null },
  tray: 'unknown',
  visible: new Set(),
  ...change,
});

describe('closedLine', () => {
  it('says an off-screen waiting request first, before any role', () => {
    const line = closedLine(
      input({
        tray: 'out-of-view',
        waiting: {
          count: 1,
          first: { kind: 'approval', approvalId: 'approval_a', subject: 'Run command' },
        },
      }),
    );
    expect(line).toMatchObject({ kind: 'waiting', count: 1, item: { approvalId: 'approval_a' } });
  });

  it('counts several waiting requests and names none of them', () => {
    const line = closedLine(
      input({
        tray: 'out-of-view',
        waiting: {
          count: 3,
          first: { kind: 'question', subject: 'Which database?' },
        },
      }),
    );
    expect(line).toEqual({ kind: 'waiting', count: 3, item: null });
  });

  it('does not take the tray as off-screen before it is measured, nor while it is in view', () => {
    const waiting = {
      count: 1,
      first: { kind: 'question' as const, subject: 'Which database?' },
    };
    expect(closedLine(input({ tray: 'unknown', waiting })).kind).not.toBe('waiting');
    expect(closedLine(input({ tray: 'in-view', waiting })).kind).not.toBe('waiting');
  });

  it('leaves out the roles whose rows are on screen', () => {
    const line = closedLine(
      input({ visible: new Set(['execution:exec_research', 'execution:exec_review']) }),
    );
    // The lead's row is the run row's body: off-screen too, it is the one left.
    expect(line).toMatchObject({ kind: 'role', role: { id: 'exec_lead' }, others: 0 });
    const all = closedLine(input());
    expect(all).toMatchObject({ kind: 'role', others: 2 });
  });

  it('takes the run row on screen as the lead role on screen', () => {
    const line = closedLine(
      input({
        visible: new Set(['run:run_a', 'execution:exec_research']),
        roles: team.slice(0, 2),
      }),
    );
    // Nothing working is off-screen: the main agent's activity.
    expect(line).toMatchObject({ kind: 'target', role: { id: 'exec_lead' }, stateShown: false });
  });

  it('prefers the main agent even when other workers were listed first', () => {
    const line = closedLine(input({ roles: [...team].reverse() }));
    expect(line).toMatchObject({ kind: 'role', role: { id: 'exec_lead' }, others: 2 });
  });

  it('shows main activity when all workers are visible', () => {
    const line = closedLine(
      input({
        visible: new Set(['run:run_a', 'execution:exec_research', 'execution:exec_review']),
      }),
    );
    expect(line).toMatchObject({ kind: 'target', role: { id: 'exec_lead' } });
    // Its row says its state: the bar says what it does, not the state again.
    expect(line).toMatchObject({ stateShown: false });
  });

  // presence.md "한 화면에 한 번": a role's row on screen says its state's detail beside the state.
  it.each([
    ['waiting_children', 'Waiting for agents'],
    ['waiting_message', 'Waiting for a reply'],
  ] as const)(
    'does not repeat the detail (%s) of a target whose row says it, and says the summary',
    (status, detail) => {
      const waiting: ActivityRole = {
        ...role('exec_research', 'Researcher', detail),
        presence: executionPresence({ status }),
      };
      const roles = [waiting];
      const seen = closedLine(
        input({
          roles,
          run: { ...input().run!, lead: 'exec_research' },
          visible: new Set(['run:run_a', 'execution:exec_research']),
        }),
      );
      expect(seen).toEqual({ kind: 'summary', stateShown: false });
      // Off-screen, its row says nothing: the line says the detail as before.
      const away = closedLine(
        input({ roles, run: { ...input().run!, lead: 'exec_research' }, visible: new Set() }),
      );
      expect(away).toMatchObject({ kind: 'role', role: { id: 'exec_research' } });
    },
  );

  it('still says the lead’s detail: the run row on screen says the run’s state, not its', () => {
    const lead: ActivityRole = {
      ...role('exec_lead', 'Implementer', 'Waiting for agents'),
      presence: executionPresence({ status: 'waiting_children' }),
    };
    const line = closedLine(input({ roles: [lead], visible: new Set(['run:run_a']) }));
    expect(line).toMatchObject({ kind: 'target', role: { id: 'exec_lead' }, stateShown: false });
  });

  it('still says a target’s real work its row does not say', () => {
    const line = closedLine(
      input({
        visible: new Set(['run:run_a', 'execution:exec_research', 'execution:exec_review']),
      }),
    );
    expect(line).toMatchObject({
      kind: 'target',
      role: { id: 'exec_lead', activity: 'Edit file' },
    });
  });

  it('says a single off-screen role as its activity', () => {
    const single = [role('exec_lead', 'Corral')];
    const line = closedLine(
      input({ roles: single, run: { ...input().run!, roles: 1 }, visible: new Set() }),
    );
    // One role: the role is off-screen, and the closed line is its activity.
    expect(line).toMatchObject({ kind: 'role', role: { id: 'exec_lead' } });
  });

  it('ends in the summary of an ended run, without the state its row says', () => {
    const ended = {
      runId: 'run_a',
      presence: runPresence({ status: 'succeeded' }, [], []),
      live: false,
      lead: 'exec_lead',
      roles: 1,
    };
    expect(closedLine(input({ run: ended, roles: [] }))).toEqual({
      kind: 'summary',
      stateShown: true,
    });
    expect(closedLine(input({ run: ended, roles: [], visible: new Set(['run:run_a']) }))).toEqual({
      kind: 'summary',
      stateShown: false,
    });
  });

  it('falls to the summary while the live run has no target to speak of', () => {
    const line = closedLine(input({ roles: [], visible: new Set(['run:run_a']) }));
    expect(line).toEqual({ kind: 'summary', stateShown: false });
  });

  it('has nothing to say without a run', () => {
    expect(closedLine(input({ run: null, roles: [] }))).toEqual({ kind: 'none' });
  });

  it('says a lost connection or record before anything else', () => {
    const waiting = {
      count: 1,
      first: { kind: 'approval' as const, approvalId: 'approval_a', subject: 'Run command' },
    };
    expect(closedLine(input({ connection: 'lost', tray: 'out-of-view', waiting }))).toEqual({
      kind: 'disconnected',
      reason: 'lost',
    });
    expect(closedLine(input({ connection: 'record', run: null, roles: [] }))).toEqual({
      kind: 'disconnected',
      reason: 'record',
    });
  });
});

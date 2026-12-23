import type { SessionEvidenceView } from '@corral/client';
import { type NeedsYouItem, RunStatus } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { runPresence } from '@corral/react';
import { describe, expect, it } from 'vitest';
import {
  SESSION_GROUPS,
  sessionFacts,
  sessionGroups,
  sessionListState,
  sessionLiveStates,
  sessionPresences,
} from './sessionList.ts';

const session = (sessionId: string, projectId = 'alpha') =>
  ({ sessionId, projectId, entries: [], archivedAt: null }) as unknown as WorkSession;
const run = (sessionId: string, status: RunSummary['status'], startedAt: string): RunSummary => ({
  sessionId,
  projectId: 'alpha',
  requestId: `${sessionId}:${startedAt}`,
  round: 1,
  runId: `${sessionId}:${startedAt}`,
  status,
  startedAt,
});
const item = (kind: NeedsYouItem['kind'], sessionId: string): NeedsYouItem => ({
  projectId: 'alpha',
  kind,
  sessionId,
  sessionTitle: sessionId,
  runId: null,
  detail: null,
  ...(kind === 'uncertain_terminal' ? { terminalId: `${sessionId}_pty` } : {}),
});

it('takes the state of a run a view on screen follows over the list’s, and its end is not held unless a queued request is about to start', () => {
  const listed = run('open', 'awaiting_user', '2026-11-01T00:00:00Z');
  const done = runPresence({ status: 'succeeded' }, [], []);
  const state = (followed: Map<string, typeof done>, of = session('open')) =>
    sessionLiveStates([of], [listed], followed).get('open');
  expect(state(new Map())).toMatchObject({ presence: { kind: 'awaiting_user' }, unheld: false });
  expect(state(new Map([[listed.runId, done]]))).toMatchObject({
    presence: { kind: 'succeeded' },
    unheld: true,
  });
  const queued = {
    ...session('open'),
    autoStart: true,
    entries: [{ state: 'queued' }],
  } as unknown as WorkSession;
  expect(state(new Map([[listed.runId, done]]), queued)).toMatchObject({ unheld: false });
  // Started by Corral, its run not listed yet: still the request about to start.
  const starting = {
    ...queued,
    entries: [
      { state: 'started', runId: listed.runId },
      { state: 'started', runId: 'open:next' },
    ],
  } as unknown as WorkSession;
  expect(state(new Map([[listed.runId, done]]), starting)).toMatchObject({ unheld: false });
  const listedAll = { ...queued, entries: [{ state: 'started', runId: listed.runId }] };
  expect(state(new Map([[listed.runId, done]]), listedAll as unknown as WorkSession)).toMatchObject(
    { unheld: true },
  );
});

it('shows the collaboration while a later reviewer is done and uses the report outcome over the raw run', () => {
  const runs = [run('m', 'running', '1'), run('m', 'succeeded', '2')];
  const summary = { ...session('m'), meeting: true, hasContent: true, queued: false, started: [] };
  const before = { ...summary, collaborationStatus: 'running' as const };
  expect(sessionPresences([before], runs).get('m')?.kind).toBe('working');
  const after = { ...summary, collaborationStatus: 'failed' as const };
  const last = run('m', 'succeeded', '3');
  expect(
    sessionLiveStates([after], [last], new Map([[last.runId, runPresence(last, [], [])]])).get('m')
      ?.presence.kind,
  ).toBe('failed');
});

it('lists a session that contains only an imported transcript as ready', () => {
  const date = '2026-12-07T00:00:00.000Z';
  const imported: WorkSession = {
    ...session('imported'),
    imported: {
      source: 'codex',
      messageCount: 2,
      omittedMessageCount: 0,
      observedAt: date,
      importedAt: date,
    },
  };
  expect(sessionListState(imported, [])).toBe('ready');
  expect(sessionListState(session('empty'), [])).toBe('empty');
});

// The project's Sessions tab groups sessions by state (docs/specs/workbench.md#세션-목록의-상태와-처리할-항목).
describe('sessionGroups', () => {
  const listed = (
    sessionId: string,
    change: Partial<WorkSession> = {},
    updatedAt = '2026-11-01T00:00:00Z',
  ) =>
    ({
      sessionId,
      projectId: 'alpha',
      title: sessionId,
      objective: '',
      entries: [],
      pinned: false,
      archivedAt: null,
      updatedAt,
      ...change,
    }) as unknown as WorkSession;
  const ids = (groups: ReturnType<typeof sessionGroups>) =>
    groups.map((group) => [group.id, group.rows.map((row) => row.session.sessionId)]);

  it('keeps unsent drafts out of the empty group without overriding an actual run', () => {
    const sessions = [listed('draft'), listed('empty'), listed('working')];
    const drafts = new Set(['draft', 'working']);
    const runs = [run('working', 'running', '1')];
    const states = sessionLiveStates(sessions, runs, undefined, drafts);
    expect(states.get('draft')?.presence.kind).toBe('ready');
    expect(states.get('empty')?.presence.kind).toBe('empty');
    expect(states.get('working')?.presence.kind).toBe('working');
    const groups = sessionGroups(sessions, runs, [], undefined, drafts);
    expect(groups.find((g) => g.id === 'empty')?.rows.map((r) => r.session.sessionId)).toEqual([
      'empty',
    ]);
    expect(groups.find((g) => g.id === 'ready')?.rows[0]).toMatchObject({
      draft: true,
      empty: false,
    });
  });

  it('marks a conversation whose result needs revision as such, not as done', () => {
    const latest = { ...run('F', 'succeeded', '2026-11-01T00:00:00Z') };
    const shown = (phase: 'needs_revision' | 'completed') =>
      sessionPresences(
        [listed('F')],
        [{ ...latest, work: { phase, revision: 1, paused: false } }],
      ).get('F');
    expect(shown('needs_revision')).toMatchObject({
      glyph: 'failed',
      labelKey: 'state.needs_revision',
    });
    expect(shown('completed')).toMatchObject({ glyph: 'done', labelKey: 'state.succeeded' });
  });

  // A waits for the person, B failed, C runs, D has only a purpose, E finished.
  const sessions = [
    listed('A'),
    listed('B'),
    listed('C'),
    listed('D', { objective: 'Plan the release' }),
    listed('E'),
  ];
  const runs = [
    run('A', 'awaiting_user', '2026-11-01T00:00:00Z'),
    run('B', 'failed', '2026-11-01T00:00:00Z'),
    run('C', 'running', '2026-11-01T00:00:00Z'),
    run('E', 'succeeded', '2026-11-01T00:00:00Z'),
  ];
  const attention = [item('decision', 'A')];

  it('orders the activity groups with settled conversations last', () => {
    expect(SESSION_GROUPS).toEqual([
      'attention',
      'running',
      'ready',
      'completed',
      'cancelled',
      'empty',
      'settled',
    ]);
    expect(ids(sessionGroups(sessions, runs, attention))).toEqual([
      ['attention', ['A']],
      ['running', ['C']],
      ['ready', ['D']],
      ['completed', ['B', 'E']],
    ]);
  });

  it('shows a settled child in Settled while its parent continues running', () => {
    const parent = listed('parent');
    const child = listed('child', {
      parentSessionId: parent.sessionId,
      triage: { settled: true, reason: 'parent_merged' },
    });
    expect(
      ids(
        sessionGroups(
          [parent, child],
          [run(parent.sessionId, 'running', '2026-11-01T00:00:00Z')],
          [],
        ),
      ),
    ).toEqual([
      ['running', [parent.sessionId]],
      ['settled', [child.sessionId]],
    ]);
  });

  it('puts a session with a new run in progress only in running, though its last run failed', () => {
    const later = [...runs, run('B', 'running', '2026-11-02T00:00:00Z')];
    expect(ids(sessionGroups(sessions, later, attention))).toEqual([
      ['attention', ['A']],
      ['running', ['B', 'C']],
      ['ready', ['D']],
      ['completed', ['E']],
    ]);
  });

  it('needs attention for a response item even without a run', () => {
    expect(ids(sessionGroups([listed('F')], [], [item('uncertain_write', 'F')]))).toEqual([
      ['attention', ['F']],
    ]);
    const both = [item('uncertain_write', 'B'), item('decision', 'B')];
    expect(ids(sessionGroups([listed('B')], runs, both))).toEqual([['attention', ['B']]]);
    expect(ids(sessionGroups([listed('G')], [], [item('uncertain_terminal', 'G')]))).toEqual([
      ['attention', ['G']],
    ]);
  });

  it('follows the latest run otherwise, and drops groups without sessions', () => {
    const cancelled = [run('A', 'cancelled', '2026-11-01T00:00:00Z')];
    expect(ids(sessionGroups([listed('A'), listed('Z')], cancelled, []))).toEqual([
      ['cancelled', ['A']],
      ['empty', ['Z']],
    ]);
    expect(sessionGroups([], runs, attention)).toEqual([]);
  });

  it('keeps a failed or interrupted run’s own state on its Completed row', () => {
    for (const status of ['failed', 'interrupted'] as const) {
      const [group] = sessionGroups([listed('B')], [run('B', status, '2026-11-01T00:00:00Z')], []);
      expect([group?.id, group?.rows[0]?.state]).toEqual(['completed', status]);
    }
    const [done] = sessionGroups(
      [listed('E')],
      [run('E', 'succeeded', '2026-11-01T00:00:00Z')],
      [],
    );
    expect([done?.id, done?.rows[0]?.state]).toEqual(['completed', null]);
  });

  it('keeps pinned sessions first, then the most recently updated, inside a group', () => {
    const done = ['P', 'old', 'new', 'Q'].map((id) => run(id, 'succeeded', '2026-11-01T00:00:00Z'));
    const groups = sessionGroups(
      [
        listed('old', {}, '2026-11-01T00:00:00Z'),
        listed('P', { pinned: true }, '2026-10-01T00:00:00Z'),
        listed('new', {}, '2026-11-03T00:00:00Z'),
        listed('Q', { pinned: true }, '2026-10-02T00:00:00Z'),
      ],
      done,
      [],
    );
    expect(ids(groups)).toEqual([['completed', ['Q', 'P', 'new', 'old']]]);
  });

  it('leaves the sidebar state to the run and the terminal', () => {
    const reviewed = sessions[1] as WorkSession;
    expect(sessionListState(reviewed, runs, attention)).toBe('completed');
    expect(sessionListState(listed('F'), [], [item('uncertain_write', 'F')])).toBe('empty');
  });

  // A row says only why it is in Needs attention; the group already says the rest.
  const reasons = (session: WorkSession, sessionRuns: RunSummary[], items: NeedsYouItem[] = []) => {
    const [group] = sessionGroups([session], sessionRuns, items);
    return [group?.id, group?.rows[0]?.attention];
  };

  it('gives a Needs attention row the latest run state that put it there', () => {
    for (const status of ['awaiting_user', 'paused'] as const)
      expect(reasons(listed('A'), [run('A', status, '2026-11-01T00:00:00Z')])).toEqual([
        'attention',
        [status],
      ]);
    for (const status of ['failed', 'interrupted'] as const)
      expect(reasons(listed('A'), [run('A', status, '2026-11-01T00:00:00Z')])).toEqual([
        'completed',
        [],
      ]);
    // The latest run decides; an older failure is not a reason.
    const older = [
      run('A', 'failed', '2026-11-01T00:00:00Z'),
      run('A', 'paused', '2026-11-02T00:00:00Z'),
    ];
    expect(reasons(listed('A'), older)).toEqual(['attention', ['paused']]);
  });

  it('names the response item when no run puts the session in Needs attention', () => {
    // No run at all: never "empty" or "no run yet", only the item.
    expect(reasons(listed('F'), [], [item('uncertain_write', 'F')])).toEqual([
      'attention',
      ['uncertain_write'],
    ]);
    // A decision waits for the person, whatever the newest run is doing.
    const running = [run('F', 'running', '2026-11-01T00:00:00Z')];
    expect(reasons(listed('F'), running, [item('decision', 'F')])).toEqual([
      'attention',
      ['awaiting_user'],
    ]);
    const both = [item('decision', 'F'), item('uncertain_write', 'F')];
    expect(reasons(listed('F'), running, both)).toEqual([
      'attention',
      ['awaiting_user', 'uncertain_write'],
    ]);
    // A run that waits already says it; the items do not repeat it.
    const paused = [run('F', 'paused', '2026-11-01T00:00:00Z')];
    expect(reasons(listed('F'), paused, both)).toEqual(['attention', ['paused']]);
    // A failed run is not a reason: the items are.
    const failed = [run('F', 'failed', '2026-11-01T00:00:00Z')];
    expect(reasons(listed('F'), failed, both)).toEqual([
      'attention',
      ['awaiting_user', 'uncertain_write'],
    ]);
  });

  it('names a terminal to check, beside a run that needs the person', () => {
    const done = [run('G', 'succeeded', '2026-11-01T00:00:00Z')];
    expect(reasons(listed('G'), done, [item('uncertain_terminal', 'G')])).toEqual([
      'attention',
      ['uncertain_terminal'],
    ]);
    expect(reasons(listed('G'), [], [item('uncertain_terminal', 'G')])).toEqual([
      'attention',
      ['uncertain_terminal'],
    ]);
    const paused = [run('G', 'paused', '2026-11-01T00:00:00Z')];
    expect(reasons(listed('G'), paused, [item('uncertain_terminal', 'G')])).toEqual([
      'attention',
      ['uncertain_terminal', 'paused'],
    ]);
  });

  // The group table of docs/specs/features/presence.md, for every Run state of constitution §3.
  it('groups every Run state as the presence table says', () => {
    const expected: Record<RunStatus, string> = {
      created: 'running',
      validating: 'running',
      running: 'running',
      pausing: 'running',
      cancelling: 'running',
      awaiting_user: 'attention',
      failed: 'completed',
      interrupted: 'completed',
      paused: 'attention',
      succeeded: 'completed',
      cancelled: 'cancelled',
    };
    expect(Object.keys(expected).sort()).toEqual([...RunStatus.options].sort());
    for (const status of RunStatus.options) {
      const runs = [run('A', status, '2026-11-01T00:00:00Z')];
      expect([status, sessionListState(listed('A'), runs)]).toEqual([status, expected[status]]);
      expect([status, ids(sessionGroups([listed('A')], runs, []))]).toEqual([
        status,
        [[expected[status], ['A']]],
      ]);
    }
  });

  it('reads each session’s state through the presence rule, latest run first', () => {
    const shown = sessionPresences(
      [listed('A'), listed('D', { objective: 'Plan' }), listed('Z')],
      [
        run('A', 'failed', '2026-11-01T00:00:00Z'),
        run('A', 'created', '2026-11-02T00:00:00Z'),
        run('other', 'running', '2026-11-03T00:00:00Z'),
      ],
    );
    expect(shown.get('A')).toEqual(runPresence({ status: 'created' }, [], []));
    expect(shown.get('D')?.kind).toBe('ready');
    expect(shown.get('Z')?.kind).toBe('empty');
  });

  it('groups by a held presence when one is given, and keeps the badge on the live run', () => {
    // The run ended a moment ago and the list still holds it in progress (presence.md grace).
    const runs = [run('A', 'succeeded', '2026-11-01T00:00:00Z')];
    const held = new Map([['A', runPresence({ status: 'running' }, [], [])]]);
    expect(ids(sessionGroups([listed('A')], runs, [], held))).toEqual([['running', ['A']]]);
    expect(sessionListState(listed('A'), runs, [], held.get('A'))).toBe('running');
    // A terminal to check still puts the row in Needs attention.
    expect(
      sessionListState(listed('A'), runs, [item('uncertain_terminal', 'A')], held.get('A')),
    ).toBe('attention');
  });

  it('gives no reason to rows of any other group', () => {
    const groups = sessionGroups(sessions, runs, attention);
    for (const group of groups.filter((group) => group.id !== 'attention'))
      for (const row of group.rows) expect(row.attention).toEqual([]);
  });
});

// A row's recorded facts (docs/specs/features/session-evidence.md): check · decision · applied.
describe('sessionFacts', () => {
  const evidence = (change: Partial<SessionEvidenceView> = {}): SessionEvidenceView => ({
    sessionId: 'A',
    check: null,
    decision: null,
    integration: null,
    ...change,
  });
  const check = (
    verdict: NonNullable<SessionEvidenceView['check']>['verdict'],
    writesSince = false,
  ) => ({ name: 'Unit tests', verdict, writesSince }) as const;

  it('says the checks passed only for a passing check with no write after it', () => {
    expect(sessionFacts(evidence({ check: check('pass') }))).toEqual(['checks_passed']);
    // A write after the check: it changed since, and never also "passed".
    expect(sessionFacts(evidence({ check: check('pass', true) }))).toEqual([
      'changed_after_checks',
    ]);
  });

  it('says nothing for a check that did not pass, or none that completed', () => {
    // A failure is the Review group's "Checks failed"; cancelled and running checks are null.
    for (const verdict of ['fail', 'inconclusive', 'not_evaluated'] as const) {
      expect(sessionFacts(evidence({ check: check(verdict) }))).toEqual([]);
      expect(sessionFacts(evidence({ check: check(verdict, true) }))).toEqual([]);
    }
    expect(sessionFacts(evidence())).toEqual([]);
    expect(sessionFacts(undefined)).toEqual([]);
  });

  it('says the latest decision only while no write follows it', () => {
    expect(
      sessionFacts(evidence({ decision: { decision: 'approved', writesSince: false } })),
    ).toEqual(['approved']);
    expect(
      sessionFacts(evidence({ decision: { decision: 'changes_requested', writesSince: false } })),
    ).toEqual(['changes_requested']);
    // A write after it is read in its run's result.
    for (const decision of ['approved', 'changes_requested'] as const)
      expect(sessionFacts(evidence({ decision: { decision, writesSince: true } }))).toEqual([]);
  });

  it('says applied only for an applying that finished, never for the other states', () => {
    expect(sessionFacts(evidence({ integration: 'applied' }))).toEqual(['applied']);
    for (const integration of ['applying', 'partial', 'conflict', 'reverted', 'failed'] as const)
      expect(sessionFacts(evidence({ integration }))).toEqual([]);
  });

  it('keeps the order check, decision, applied', () => {
    expect(
      sessionFacts(
        evidence({
          integration: 'applied',
          decision: { decision: 'approved', writesSince: false },
          check: check('pass'),
        }),
      ),
    ).toEqual(['checks_passed', 'approved', 'applied']);
  });
});

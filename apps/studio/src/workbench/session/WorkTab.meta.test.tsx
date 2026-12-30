// @vitest-environment jsdom
import type { AttemptGroup } from '@corral/contracts';
import type { DirectiveView, RunSummary, SessionEntry, WorkSession } from '@corral/core';
import { emptyProjection } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { readDelegationReturn, rememberDelegationReturn } from '../delegationReturn.ts';
import { bundleCheck, resultBundle } from '../runResult.fixture.ts';
import { RunChain } from './AttemptGroups.tsx';
import type { RunRecord, SteerRecord } from './entryMeta.ts';
import type { WatchedExpiry } from './runRecords.ts';
import { WorkTab } from './WorkTab.tsx';

// What WorkTab hands each conversation row about its message (features/composer-flow.md "보낸
// 메시지의 메타 줄"): an instruction's own directive, found by the command it was sent as; the
// request it was carried to, whatever became of it; whether it is held until the session is read
// again; and where a carried request is drawn.

type CardProps = {
  entry: SessionEntry;
  record?: SteerRecord | null;
  carried?: SessionEntry;
  carriedHere?: boolean;
  runOnly?: boolean;
  heldAs?: DirectiveView['status'];
  sourceShown?: boolean;
  runsListed?: boolean;
  arriving?: boolean;
};
const fixture = vi.hoisted(() => ({
  cards: new Map<string, CardProps>(),
  records: new Map<string, RunRecord>(),
  watched: new Map<string, WatchedExpiry>(),
  options: null as null | { started: () => number; onWatchedExpiry: () => void },
  search: {} as Record<string, string>,
  workspaces: null as null | Record<string, unknown>,
  transport: null as null | Record<string, unknown>,
}));
vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    runFor: () => ({ getState: () => ({ open: async () => {} }) }),
    sessionFor: () => ({ getState: () => ({ open: async () => {} }) }),
    retainRun: () => () => {},
    workspaces: fixture.workspaces,
    transport: fixture.transport,
  }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={`${to}${search ? `?${new URLSearchParams(search)}` : ''}`}>{children}</a>,
}));
vi.mock('./runRecords.ts', () => ({
  useRunRecords: (
    _ids: string[],
    _runs: RunSummary[],
    options: { started: () => number; onWatchedExpiry: () => void },
  ) => {
    fixture.options = options;
    return { records: fixture.records, watched: fixture.watched };
  },
}));
vi.mock('../../pages/FilesViews.tsx', () => ({ useBinding: () => ({ binding: null }) }));
vi.mock('../../router.tsx', () => ({ sessionRoute: { useSearch: () => fixture.search } }));
vi.mock('../MeetingHandoff.tsx', () => ({ MeetingHandoffLinks: () => null }));
vi.mock('../WorkFolderNotice.tsx', () => ({ useFolderAccess: () => 'unknown' }));
vi.mock('./SessionEntries.tsx', async () => {
  return {
    EntryCard: (props: CardProps) => {
      fixture.cards.set(props.entry.entryId, props);
      return props.runOnly && !props.entry.runId ? null : (
        <div>
          <p>{props.entry.text}</p>
          {props.entry.entryId === 'origin' ? (
            <div data-chat-part="delegation:task_origin">
              <button data-delegation-focus type="button">
                Open child
              </button>
            </div>
          ) : null}
        </div>
      );
    },
    RunCard: () => null,
  };
});
vi.mock('./Composer.tsx', () => ({ Composer: () => <textarea aria-label="Request" /> }));

const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.cards.clear();
  fixture.records.clear();
  fixture.watched.clear();
  fixture.options = null;
  fixture.search = {};
  fixture.workspaces = null;
  fixture.transport = null;
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) act(dispose);
  vi.unstubAllGlobals();
});

const session = (entries: SessionEntry[]): WorkSession => ({
  sessionId: 'session_meta',
  projectId: 'project',
  choice: null,
  title: 'Session',
  objective: '',
  pinned: false,
  revision: 1,
  createdAt: '2026-11-09T00:00:00Z',
  updatedAt: '2026-11-09T00:00:00Z',
  archivedAt: null,
  autoStart: true,
  entries,
});
const entry = (entryId: string, patch: Partial<SessionEntry> = {}): SessionEntry => ({
  entryId,
  intent: 'steer',
  text: entryId,
  state: 'sent',
  createdAt: '2026-11-09T00:00:00Z',
  runId: 'run_one',
  executionId: 'exec',
  commandId: `cmd_${entryId}`,
  detail: null,
  ...patch,
});
const directive = (directiveId: string, commandId: string, status: DirectiveView['status']) =>
  ({ directiveId, commandId, status, targetExecutionId: 'exec' }) as DirectiveView;
function record(runId: string, directives: DirectiveView[]) {
  const projection = emptyProjection(runId);
  for (const item of directives) projection.directives[item.directiveId] = item;
  fixture.records.set(runId, { projection });
}

async function show(
  entries: SessionEntry[],
  reads = { read: 0, started: () => 0 },
  onChange = vi.fn(),
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const redraw = (next = entries) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkTab
            session={session(next)}
            runs={[]}
            active={null}
            liveRunId={null}
            conversationInoperable={false}
            onChange={onChange}
            sessionReads={reads}
            runsListed={false}
            reference={null}
            onReferenceUsed={() => {}}
            onPanel={() => {}}
          />
        </IntlProvider>,
      ),
    );
  await redraw();
  return { container, onChange, redraw };
}

it.each(['captured', 'link'] as const)(
  'uses later message links after placing a %s delegation return',
  async (kind) => {
    if (kind === 'captured')
      rememberDelegationReturn('session_meta', {
        runId: 'run_origin',
        taskId: 'task_origin',
        offset: 0,
        message: undefined,
      });
    else fixture.search = { delegationRun: 'run_origin', delegationTask: 'task_origin' };
    const { container, redraw } = await show([
      entry('origin', { intent: 'next', runId: 'run_origin' }),
      entry('explicit', { intent: 'next', runId: 'run_other' }),
    ]);
    expect(document.activeElement).toBe(container.querySelector('[data-delegation-focus]'));
    fixture.search = { ...fixture.search, message: 'explicit' };
    await redraw();
    expect(document.activeElement).toBe(container.querySelector('[data-chat-item="explicit"]'));
  },
);

it('places a captured delegation over the parent history message once', async () => {
  fixture.search = { message: 'm1' };
  rememberDelegationReturn('session_meta', {
    runId: 'run_origin',
    taskId: 'task_origin',
    offset: 0,
    message: 'm1',
  });
  const { container, redraw } = await show([
    entry('m1', { intent: 'next', runId: 'run_one' }),
    entry('origin', { intent: 'next', runId: 'run_origin' }),
    entry('m2', { intent: 'next', runId: 'run_other' }),
  ]);
  expect(document.activeElement).toBe(container.querySelector('[data-delegation-focus]'));
  await redraw();
  expect(document.activeElement).toBe(container.querySelector('[data-delegation-focus]'));
  for (const message of ['m2', 'm1']) {
    fixture.search = { message };
    await redraw();
    expect(document.activeElement).toBe(container.querySelector(`[data-chat-item="${message}"]`));
  }
});

it('focuses a different parent message and discards the saved delegation return', async () => {
  fixture.search = { message: 'm2' };
  const departure = { runId: 'run_origin', taskId: 'task_origin', offset: 0, message: 'm1' };
  rememberDelegationReturn('session_meta', departure);
  const { container, redraw } = await show([
    entry('m1', { intent: 'next', runId: 'run_one' }),
    entry('origin', { intent: 'next', runId: 'run_origin' }),
    entry('m2', { intent: 'next', runId: 'run_other' }),
  ]);
  expect(document.activeElement).toBe(container.querySelector('[data-chat-item="m2"]'));
  expect(readDelegationReturn('session_meta')).toBeUndefined();
  fixture.search = { message: 'm1' };
  await redraw();
  expect(document.activeElement).toBe(container.querySelector('[data-chat-item="m1"]'));
});

it('keeps a search-selected parent message pending until its row mounts and receives focus', async () => {
  sessionStorage.clear();
  fixture.search = { message: 'm2' };
  const departure = { runId: 'run_origin', taskId: 'task_origin', offset: 0, message: 'm1' };
  rememberDelegationReturn('session_meta', departure);
  const between = Array.from({ length: 30 }, (_, index) =>
    entry(`between-${index}`, { intent: 'next', runId: null }),
  );
  const initial = [
    entry('m1', { intent: 'next', runId: 'run_one' }),
    entry('origin', { intent: 'next', runId: 'run_origin' }),
  ];
  const { container, redraw } = await show(initial);
  expect(readDelegationReturn('session_meta')).toEqual(departure);
  await redraw([...initial, ...between, entry('m2', { intent: 'next', runId: 'run_two' })]);
  const row = () => container.querySelector('[data-chat-item="m2"]');
  expect(row()).toBeNull();
  expect(readDelegationReturn('session_meta')).toEqual(departure);
  expect(document.activeElement).not.toBe(container.querySelector('[data-delegation-focus]'));

  const timeline = container.querySelector<HTMLElement>('[data-testid="chat-timeline"]');
  if (!timeline) throw new Error('Conversation fixture missing');
  await act(async () => {
    timeline.scrollTop = (between.length + 2) * 260;
    timeline.dispatchEvent(new Event('scroll'));
  });
  expect(row()).not.toBeNull();
  expect(document.activeElement).toBe(row());
  expect(readDelegationReturn('session_meta')).toBeUndefined();
});

it('each instruction gets its own directive, by the command it was sent as', async () => {
  record('run_one', [
    directive('directive_b', 'cmd_b', 'delivered'),
    directive('directive_a', 'cmd_a', 'queued'),
  ]);
  await show([
    entry('a'),
    entry('b'),
    entry('c'),
    entry('d', { runId: 'run_unread', commandId: 'cmd_d' }),
  ]);
  expect(fixture.cards.get('a')?.record?.directive.directiveId).toBe('directive_a');
  expect(fixture.cards.get('b')?.record?.directive.directiveId).toBe('directive_b');
  // Read, and no directive was made for it: not a guess at another's.
  expect(fixture.cards.get('c')?.record).toBeNull();
  // Its run's record is not read yet.
  expect(fixture.cards.get('d')?.record).toBeUndefined();
  // Before the run list is read, a row does not take a missing run to have ended.
  expect(fixture.cards.get('a')?.runsListed).toBe(false);
});

it('an instruction’s carried request is handed to it whatever became of it, removed as well', async () => {
  record('run_one', [directive('directive_a', 'cmd_a', 'expired')]);
  const removed = entry('carried', {
    intent: 'queue',
    state: 'dismissed',
    runId: null,
    carriedFrom: 'directive_a',
  });
  await show([entry('a'), removed]);
  expect(fixture.cards.get('a')?.carried).toEqual(removed);
});

it('an instruction seen to expire is held until a session read asked after it comes back', async () => {
  record('run_one', [directive('directive_a', 'cmd_a', 'expired')]);
  fixture.watched.set('directive_a', { at: 4, before: 'queued' });
  const onChange = vi.fn();
  await show([entry('a')], { read: 4, started: () => 4 }, onChange);
  expect(fixture.cards.get('a')?.heldAs).toBe('queued');
  // Seeing it expire asks for a session read.
  fixture.options?.onWatchedExpiry();
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(fixture.options?.started()).toBe(4);
  await show([entry('a')], { read: 5, started: () => 5 });
  expect(fixture.cards.get('a')?.heldAs).toBeUndefined();
});

it('a carried request is drawn as a run row only right under its source', async () => {
  record('run_one', [
    directive('directive_a', 'cmd_a', 'expired'),
    directive('directive_b', 'cmd_b', 'expired'),
  ]);
  const carriedA = entry('carried_a', {
    intent: 'queue',
    state: 'started',
    runId: 'run_two',
    carriedFrom: 'directive_a',
  });
  const carriedB = entry('carried_b', {
    intent: 'queue',
    state: 'started',
    runId: 'run_three',
    carriedFrom: 'directive_b',
  });
  // Both carried from one run: [A, B, A's request, B's request]. Neither request is right under
  // its source, so each draws its own message; A and B keep only the words.
  await show([entry('a'), entry('b'), carriedA, carriedB]);
  for (const id of ['carried_a', 'carried_b']) expect(fixture.cards.get(id)?.runOnly).toBe(false);
  // Their sources are here and say they were carried: their own lines do not.
  for (const id of ['carried_a', 'carried_b'])
    expect(fixture.cards.get(id)?.sourceShown).toBe(true);
  expect(fixture.cards.get('a')?.carried).toEqual(carriedA);
  expect(fixture.cards.get('b')?.carried).toEqual(carriedB);
  for (const id of ['a', 'b']) expect(fixture.cards.get(id)?.carriedHere).toBe(false);
  // Each right under its source: run rows alone, and the sources take their actions.
  await show([entry('a'), carriedA, entry('b'), carriedB]);
  for (const id of ['carried_a', 'carried_b']) expect(fixture.cards.get(id)?.runOnly).toBe(true);
  for (const id of ['a', 'b']) expect(fixture.cards.get(id)?.carriedHere).toBe(true);
});

it('a link to a carried request drawn as nothing goes to the message it came from', async () => {
  record('run_one', [directive('directive_a', 'cmd_a', 'expired')]);
  const refused = entry('carried', {
    intent: 'queue',
    state: 'refused',
    runId: null,
    detail: 'no such model profile',
    carriedFrom: 'directive_a',
  });
  fixture.search = { message: 'carried' };
  const f = await show([entry('a'), refused]);
  expect(
    f.container.querySelector('[aria-current="location"]')?.getAttribute('data-chat-item'),
  ).toBe('a');
});

it('a request’s run missing from the run list is on its way until two later reads leave it out', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const request = entry('request', { intent: 'next', runId: 'run_new', commandId: null });
  let asked = 3;
  const draw = (read: number, runs: RunSummary[] = []) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <WorkTab
            session={session([request])}
            runs={runs}
            active={null}
            liveRunId={null}
            conversationInoperable={false}
            onChange={() => {}}
            sessionReads={{ read, started: () => asked }}
            reference={null}
            onReferenceUsed={() => {}}
            onPanel={() => {}}
          />
        </IntlProvider>,
      ),
    );
  // First drawn with three reads asked and back: the run is on its way.
  await draw(3);
  expect(fixture.cards.get('request')?.arriving).toBe(true);
  asked = 5;
  await draw(4);
  expect(fixture.cards.get('request')?.arriving).toBe(true);
  // Two reads asked after it was first drawn came back without it: it is not coming.
  await draw(5);
  expect(fixture.cards.get('request')?.arriving).toBe(false);
  // Listed, its run row is the card's own.
  await draw(6, [
    {
      runId: 'run_new',
      status: 'succeeded',
      requestId: 'request_new',
      round: 1,
      projectId: 'project',
      sessionId: 'session_meta',
      startedAt: '2026-11-09T00:00:00Z',
    } as unknown as RunSummary,
  ]);
  expect(fixture.cards.get('request')?.arriving).toBe(false);
});

it('draws one attempt group row, a row per model, where a three-model send was made', async () => {
  const member = (index: number, runId: string | null, modelProfile: string) => ({
    index,
    sessionId: `child_${index}`,
    runId,
    modelProfile,
    status: runId ? ('started' as const) : ('not_started' as const),
    error: runId
      ? null
      : { code: 'CAPABILITY_DENIED' as const, message: 'the setup command failed' },
  });
  const group: AttemptGroup = {
    groupId: 'multi_model:cmd_compare',
    origin: 'multi_model',
    relation: 'alternatives',
    createdAt: '2026-11-09T00:01:00Z',
    requestHash: null,
    startTree: null,
    members: [
      member(0, 'run_a', 'model-a'),
      member(1, 'run_b', 'model-a'),
      member(2, null, 'model-b'),
    ],
  };
  const summary = (runId: string, sessionId: string, status: string) => ({
    runId,
    sessionId,
    status,
    requestId: runId,
    round: 1,
    projectId: 'project',
    startedAt: '2026-11-09T00:01:00Z',
  });
  const runResultBundle = vi.fn(async (sessionId: string, runId: string) =>
    resultBundle({
      sessionId,
      runId,
      checks: [bundleCheck('unit', 'pass')],
      usage: { requests: 1, outputTokens: 1200, unknown: 0 },
    }),
  );
  fixture.workspaces = { attemptGroups: async () => [group], runResultBundle };
  fixture.transport = {
    getSnapshot: async (runId: string) => ({ projection: emptyProjection(runId) }),
    listRuns: async () => [
      summary('run_a', 'child_0', 'succeeded'),
      summary('run_b', 'child_1', 'running'),
    ],
  };
  const { container } = await show([entry('before', { intent: 'next', runId: 'run_before' })]);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const groups = container.querySelectorAll('[data-testid="attempt-group"]');
  expect(groups).toHaveLength(1);
  const shown = groups[0] as HTMLElement;
  const rows = [...shown.querySelectorAll('[data-attempt]')];
  expect(rows.map((row) => row.getAttribute('data-attempt'))).toEqual(['2', 'run_a', 'run_b']);
  expect(rows[0]?.textContent).toContain(messages.Attempts.notStarted);
  expect(rows[0]?.textContent).toContain('the setup command failed');
  expect(rows[1]?.textContent).toContain('Repeat 1 of 2');
  expect(rows[1]?.textContent).toContain('1/1 passed');
  expect(rows[1]?.textContent).toContain('1,200');
  expect(rows[2]?.textContent).toContain('Repeat 2 of 2');
  expect(rows[2]?.textContent).toContain(messages.Attempts.running);
  expect(rows[2]?.textContent).toContain(messages.CheckQueue.waiting);
  expect(runResultBundle.mock.calls.map(([, runId]) => runId)).toEqual(['run_a']);
  expect(shown.textContent).toContain('3 attempts');
  expect(
    [...shown.querySelectorAll('a')]
      .find((link) => link.textContent === messages.Attempts.open)
      ?.getAttribute('href'),
  ).toBe('/compare?session=session_meta&group=multi_model%3Acmd_compare');
});

it('keeps the ACP side apart from repeats of its fallback Pi profile in the parent conversation', async () => {
  const ids = ['run_a', 'run_acp', 'run_b'];
  const start = '2026-11-09T00:01:00Z';
  const group: AttemptGroup = {
    groupId: 'multi_model:mixed',
    origin: 'multi_model',
    relation: 'alternatives',
    createdAt: start,
    requestHash: null,
    startTree: null,
    members: ids.map((runId, index) => ({
      index,
      sessionId: `child_${index}`,
      runId,
      modelProfile: 'model-a',
      status: 'started',
      error: null,
      ...(runId === 'run_acp'
        ? {
            externalAgent: {
              agentId: 'agent_codex',
              name: 'Codex ACP',
              modelId: 'gpt-code',
              preset: 'codex-acp' as const,
            },
          }
        : {}),
    })),
  };
  fixture.workspaces = { attemptGroups: async () => [group] };
  fixture.transport = {
    listRuns: async () =>
      group.members.map(({ runId, sessionId }) => ({
        runId,
        sessionId,
        status: 'running',
        requestId: runId,
        round: 1,
        projectId: 'project',
        startedAt: start,
      })),
  };
  const { container } = await show([]);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const shown = container.querySelector('[data-testid="attempt-group"]');
  const row = (id: string) => shown?.querySelector(`[data-attempt="${id}"]`)?.textContent;
  expect(row('run_a')).toContain('Repeat 1 of 2');
  expect(row('run_acp')).toContain('gpt-code · Codex ACP');
  expect(row('run_acp')).toContain('Model requests not observed');
  expect(row('run_acp')).not.toContain('Repeat');
  expect(row('run_b')).toContain('Repeat 2 of 2');
});

it('draws goal rounds as a chain whose arrows open the changes between neighbouring rounds', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(() => {
    root.unmount();
    container.remove();
  });
  const group: AttemptGroup = {
    groupId: 'goal_round:session_meta:goal_1',
    origin: 'goal_round',
    relation: 'sequence',
    createdAt: '2026-11-09T00:01:00Z',
    requestHash: null,
    startTree: null,
    members: ['run_1', 'run_2', 'run_3'].map((runId, index) => ({
      index,
      sessionId: 'session_meta',
      runId,
      modelProfile: null,
      status: 'started' as const,
      error: null,
    })),
  };
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunChain group={group} runId="run_2" />
      </IntlProvider>,
    ),
  );
  const chain = container.querySelector('[data-testid="run-chain"]');
  expect(chain?.textContent).toBe('Round 1→2→3');
  expect(chain?.querySelector('[aria-current="step"]')?.textContent).toBe('2');
  expect(
    [...(chain?.querySelectorAll('a') ?? [])].map((link) => link.getAttribute('href')),
  ).toEqual([
    '/sessions/$sessionId/review?scope=runs&runId=run_1&otherRunId=run_2',
    '/sessions/$sessionId/review?scope=runs&runId=run_2&otherRunId=run_3',
  ]);
});

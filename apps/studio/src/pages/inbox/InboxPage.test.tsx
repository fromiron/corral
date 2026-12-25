// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { type NeedsYouItem, type Receipt, RunEvent } from '@corral/contracts';
import {
  emptyProjection,
  type ProjectSummary,
  type RunProjection,
  type RuntimeTransport,
  toolPermissionPlan,
} from '@corral/core';
import { createRunSession, type RunSessionStore } from '@corral/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { inboxEntries } from '../../workbench/inbox.ts';
import { notificationDestination } from '../../workbench/notifications.ts';
import { SETTLE_MS } from '../../workbench/session/settle.ts';
import { InboxPage, validateInboxSearch } from './InboxPage.tsx';

// docs/specs/features/inbox.md: the global Needs you column, answered in place.

const fixture = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  navigate: (() => {}) as (...args: unknown[]) => void,
  search: {} as Record<string, unknown>,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', async (original) => {
  const hrefOf = (
    to: string,
    params: Record<string, string> = {},
    search: Record<string, string | undefined> = {},
  ) => {
    const path = Object.entries(params).reduce(
      (current, [key, value]) => current.replace(`$${key}`, encodeURIComponent(value)),
      to,
    );
    const query = Object.entries(search)
      .flatMap(([key, value]) =>
        value === undefined ? [] : [`${key}=${encodeURIComponent(value)}`],
      )
      .join('&');
    return query ? `${path}?${query}` : path;
  };
  return {
    ...(await original<typeof import('@tanstack/react-router')>()),
    Link: ({
      to,
      params,
      search,
      children,
      ...rest
    }: {
      to: string;
      params?: Record<string, string>;
      search?: Record<string, string>;
      children?: React.ReactNode;
    }) => (
      <a href={hrefOf(to, params, search)} {...rest}>
        {children}
      </a>
    ),
    useNavigate: () => fixture.navigate,
    useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
      select({ location: { href: '/inbox', search: fixture.search } }),
  };
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const project = (projectId: string, name: string): ProjectSummary => ({
  projectId,
  name,
  description: '',
  revision: 1,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  archivedAt: null,
});
const ALPHA = project('alpha', 'Alpha');
const BETA = project('beta', 'Beta');

const item = (
  kind: NeedsYouItem['kind'],
  sessionId: string,
  sessionTitle: string,
  extra: Partial<NeedsYouItem> = {},
): NeedsYouItem => ({
  projectId: 'alpha',
  kind,
  sessionId,
  sessionTitle,
  runId: null,
  detail: null,
  ...extra,
});
const decisionA = item('decision', 's_a', 'Fix login', { runId: 'run_a' });
const decisionB = item('decision', 's_b', 'Ship it', { runId: 'run_b' });
const terminalC = item('uncertain_terminal', 's_c', 'Write docs', { terminalId: 'pty_c' });
const writesD = item('uncertain_write', 's_d', 'Tidy tests', { detail: '3' });

const waiting = (runId: string): RunProjection => ({
  ...emptyProjection(runId),
  status: 'awaiting_user',
  approvals: {
    [`approval_${runId}`]: {
      approvalId: `approval_${runId}`,
      kind: 'user_action',
      subjectVersionIds: ['artv_subject'],
      criteriaVersionId: null,
      status: 'pending',
    },
  },
});
const answered = (runId: string): RunProjection => {
  const projection = waiting(runId);
  const approval = projection.approvals[`approval_${runId}`];
  return {
    ...projection,
    status: 'running',
    approvals: approval ? { [approval.approvalId]: { ...approval, status: 'approved' } } : {},
  };
};
const applied = (runId: string): Receipt => ({
  commandId: `cmd_${runId}`,
  runId,
  status: 'applied',
  acceptedSeq: 2,
  target: `approval:approval_${runId}`,
  requestedBoundary: 'immediate',
  relatedEventIds: [],
});

interface RunFixture {
  store: RunSessionStore;
  sent: Deferred<Receipt>[];
  sendCommand: ReturnType<typeof vi.fn>;
}
function runFixture(runId: string): RunFixture {
  const sent: Deferred<Receipt>[] = [];
  const sendCommand = vi.fn(() => {
    const reply = deferred<Receipt>();
    sent.push(reply);
    return reply.promise;
  });
  const transport = { sendCommand, getReceipt: vi.fn(async () => null) };
  const store = createRunSession(transport as unknown as RuntimeTransport, () => `cmd_${runId}`);
  store.setState({ runId, projection: waiting(runId), open: async () => {} });
  return { store, sent, sendCommand };
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fixture.search = {};
  fixture.navigate = () => {};
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

async function mount({
  projects = [ALPHA],
  inbox,
  requests = {},
  words = {},
  messages = en,
}: {
  projects?: ProjectSummary[];
  inbox: (projectId: string) => Promise<NeedsYouItem[]>;
  /** What the person asked, by run. */
  requests?: Record<string, string>;
  /** What a finished model call said, by its body. */
  words?: Record<string, string>;
  messages?: typeof en;
}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const stores = new Map<string, RunFixture>();
  const releases: string[] = [];
  const perProject = vi.fn(inbox);
  // The server's one global read: every project's items, each stamped with its project.
  const allInbox = vi.fn(async () =>
    (
      await Promise.all(
        projects.map(async ({ projectId }) =>
          (await perProject(projectId)).map((listed) => ({ ...listed, projectId })),
        ),
      )
    ).flat(),
  );
  const services = {
    repository: {
      listProjects: vi.fn(async () => projects),
      getSession: vi.fn(async () => ({
        entries: Object.entries(requests).map(([runId, text]) => ({ runId, intent: 'next', text })),
      })),
    },
    transport: { getArtifactText: vi.fn(async (_run: string, ref: string) => words[ref] ?? null) },
    workspaces: {
      inbox: perProject,
      allInbox,
      runEvidence: vi.fn(async (_run: string): Promise<unknown> => null),
    },
    runFor: vi.fn((runId: string) => {
      let run = stores.get(runId);
      if (!run) {
        run = runFixture(runId);
        stores.set(runId, run);
      }
      return run.store;
    }),
    retainRun: vi.fn((runId: string) => () => {
      releases.push(runId);
    }),
  };
  fixture.services = services;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale={messages === en ? 'en' : 'ko'} messages={messages} timeZone="UTC">
        <InboxPage />
      </IntlProvider>,
    ),
  );
  await flush();
  const rowButton = (title: string) =>
    [...container.querySelectorAll<HTMLElement>('[data-inbox-row]')]
      .map((row) => row.querySelector('button'))
      .find((button) => button?.getAttribute('aria-label')?.includes(` · ${title} · `));
  const openItems = () => [...container.querySelectorAll<HTMLElement>('[data-inbox-item]')];
  const titleOf = (item: HTMLElement) => item.querySelector('h2')?.lastChild?.textContent;
  const openItem = (title = 'Fix login') =>
    openItems().find((item) => titleOf(item) === title) ?? null;
  const doneLines = () =>
    [...container.querySelectorAll<HTMLElement>('[data-inbox-done]')].map((line) => [
      ...[...line.querySelectorAll('span')].map((part) => part.textContent).filter(Boolean),
      line.getAttribute('href'),
    ]);
  const click = async (element: HTMLElement | null | undefined) => {
    expect(element).toBeTruthy();
    await act(async () => element?.click());
    await flush();
  };
  const buttonIn = (scope: HTMLElement | null, text: string) =>
    [...(scope?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (button) => button.textContent === text || button.getAttribute('aria-label') === text,
    );
  const refocus = async () => {
    await act(async () => window.dispatchEvent(new Event('focus')));
    await flush();
  };
  return {
    container,
    services,
    stores,
    releases,
    rowButton,
    openItems,
    openItem,
    titleOf,
    doneLines,
    click,
    buttonIn,
    refocus,
  };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/** The waiting run after model calls whose bodies are the given ones. */
const withCalls = (runId: string, refs: string[]): RunProjection => ({
  ...waiting(runId),
  modelCalls: Object.fromEntries(
    refs.map((responseRef) => [responseRef, { modelCallId: responseRef, responseRef }]),
  ) as unknown as RunProjection['modelCalls'],
});
/** The run takes the approval and its receipt comes. */
const finish = async (run: RunFixture | undefined, runId: string) => {
  await act(async () => {
    run?.store.setState({ projection: answered(runId) });
    run?.sent[0]?.resolve(applied(runId));
  });
  await flush();
};
/** Past the moment after a move in which a press is not taken. */
const settledColumn = () =>
  act(async () => new Promise((done) => setTimeout(done, SETTLE_MS + 20)));

/** The run closes the given approval as decided. */
const decided = (store: RunSessionStore, approvalId: string, status: 'approved' | 'rejected') => {
  const projection = store.getState().projection as RunProjection;
  const approvals = {
    ...projection.approvals,
    [approvalId]: { ...projection.approvals[approvalId], status },
  } as RunProjection['approvals'];
  const waits = Object.values(approvals).some((approval) => approval.status === 'pending');
  store.setState({
    projection: { ...projection, approvals, status: waits ? 'awaiting_user' : 'running' },
  });
};
/** Clicks a control the way a keyboard does: focus on it first. */
const press = async (button: HTMLElement | null | undefined) => {
  expect(button).toBeTruthy();
  await act(async () => {
    button?.focus();
    button?.click();
  });
  await flush();
};

it('keeps only an in-app return address', () => {
  expect(validateInboxSearch({ returnTo: '/sessions/session_a?panel=run#result' })).toEqual({
    returnTo: '/sessions/session_a?panel=run#result',
  });
  for (const returnTo of [
    'https://example.org',
    '//example.org',
    '/\\example.org',
    '/settings?section=general',
    'sessions/session_a',
    ['/inbox'],
  ])
    expect(validateInboxSearch({ returnTo })).toEqual({});
});

it('names the screen from its own messages and offers the way back it was given', async () => {
  fixture.search = { returnTo: '/sessions/s_a?panel=files' };
  const navigate = vi.fn();
  fixture.navigate = navigate;
  const { container, click, buttonIn } = await mount({ inbox: async () => [] });
  expect(container.querySelector('h1')?.textContent).toBe('Needs you');
  await click(buttonIn(container, 'Back'));
  expect(navigate).toHaveBeenCalledWith({ href: '/sessions/s_a?panel=files' });
});

it('shows what a decision needs without a press: the request, the agent’s reason and the answers', async () => {
  const waited = { ...decisionA, waits: ['approval'], since: minutesAgo(5) } satisfies NeedsYouItem;
  const { stores, services, openItem, buttonIn } = await mount({
    inbox: async () => [waited],
    requests: { run_a: 'Find out why login fails.\nThen fix it.' },
    words: { said_first: 'Reading the code.', said_last: 'I will run the tests **first**.' },
  });
  const run = stores.get('run_a') as RunFixture;
  await act(async () =>
    run.store.setState({ projection: withCalls('run_a', ['said_first', 'said_last', 'silent']) }),
  );
  await flush();
  const shown = openItem();
  expect(shown?.querySelector('h2 a')?.getAttribute('href')).toBe(
    '/sessions/s_a?panel=run&view=run&run=run_a&respond=true',
  );
  expect(shown?.textContent).toContain('Find out why login fails.');
  expect(shown?.textContent).not.toContain('Then fix it.');
  // The last call said nothing, so the one before it is what the agent last said.
  expect(shown?.querySelector('[data-last-words]')?.textContent).toBe(
    'I will run the tests first.',
  );
  expect(shown?.querySelector('[data-last-words] strong')?.textContent).toBe('first');
  expect(shown?.querySelector('time')?.textContent).toBe('5 minutes ago');
  expect(buttonIn(shown, 'Continue with this version')).toBeTruthy();
  expect([...(shown?.querySelectorAll('h1, h2, h3, h4') ?? [])]).toHaveLength(1);
  expect(services.retainRun.mock.calls).toEqual([['run_a']]);
});

it('shows between the reason and the answers what the agent did, and unfolds the failure behind the ask', async () => {
  const failure = { exitCode: 1, output: { text: 'setup\n✖ second token\n  false !== true\n' } };
  const { stores, services, openItem, buttonIn, click } = await mount({
    inbox: async () => [decisionA],
    words: { result_test: JSON.stringify(failure) },
  });
  services.workspaces.runEvidence.mockResolvedValue({
    runId: 'run_a',
    reads: [],
    commands: [{ effectId: 'eff_test', program: 'npm', action: 'test', exitCode: 1 }],
  });
  const calls = [
    ['load', 'load_tools', {}],
    ['one', 'read_file', { path: 'src/login.js' }],
    ['two', 'read_file', { path: 'test/login.test.js' }],
    ['test', 'run_command', {}],
    ['fix', 'edit', { path: 'src/login.js' }],
  ] as const;
  const events = calls.flatMap(([id, name, validatedArgs], index) =>
    (['tool.requested', 'tool.finished'] as const).slice(0, id === 'fix' ? 1 : 2).map((type, end) =>
      RunEvent.parse({
        schemaVersion: '0.1',
        eventId: `evt_${id}_${end}`,
        runId: 'run_a',
        runSeq: index * 2 + end + 1,
        recordedAt: `2026-12-24T00:00:0${index + end}Z`,
        actor: { kind: 'agent', id: 'exec_lead' },
        executionId: 'exec_lead',
        causedByEventIds: [],
        type,
        payload: {
          executionId: 'exec_lead',
          toolCallId: id,
          ...(type === 'tool.requested'
            ? { name, validatedArgs }
            : { resultRef: `result_${id}`, error: null }),
        },
      }),
    ),
  );
  await act(async () =>
    stores.get('run_a')?.store.setState({
      events,
      projection: {
        ...waiting('run_a'),
        executionOrder: ['exec_lead'],
        toolCalls: {
          test: {
            toolCallId: 'test',
            effectId: 'eff_test',
            name: 'run_command',
            phase: 'finished',
          },
        } as unknown as RunProjection['toolCalls'],
      },
    }),
  );
  await vi.waitFor(() => expect(openItem()?.textContent).toContain('npm test'));
  const grounds = () => openItem()?.querySelector<HTMLElement>('[data-grounds]') ?? null;
  const line = grounds()?.querySelector('button');
  expect(line?.textContent).toBe('2 reads·npm testfailed');
  expect(line?.getAttribute('aria-expanded')).toBe('false');
  expect(services.transport.getArtifactText).not.toHaveBeenCalledWith('run_a', 'result_test');
  await click(line);
  expect(
    [...(grounds()?.querySelectorAll('[data-step] code') ?? [])].map(
      (target) => target.textContent,
    ),
  ).toEqual(['src/login.js', 'test/login.test.js', 'npm test']);
  expect(grounds()?.querySelector('pre')?.textContent).toBe('✖ second token\n  false !== true');
  await click(buttonIn(grounds(), 'Full output'));
  expect(grounds()?.querySelector('pre')?.textContent).toContain('setup');
  expect(buttonIn(openItem(), 'Continue with this version')).toBeTruthy();
});

it('does not say a request its title already says, and answers without the texts it cannot read', async () => {
  const { services, openItem, buttonIn, container } = await mount({
    inbox: async () => [decisionA],
    requests: { run_a: 'Fix login' },
  });
  expect(container.textContent?.split('Fix login')).toHaveLength(2);
  expect(openItem()?.querySelector('[data-last-words]')).toBeNull();
  services.repository.getSession.mockRejectedValue(new Error('offline'));
  services.transport.getArtifactText.mockRejectedValue(new Error('offline'));
  expect(buttonIn(openItem(), 'Continue with this version')).toBeTruthy();
});

it('folds a long reason until the person asks for all of it', async () => {
  const { stores, openItem, buttonIn, click } = await mount({
    inbox: async () => [decisionA],
    words: { long: 'One line of reasons.\n\n'.repeat(10) },
  });
  await act(async () =>
    stores.get('run_a')?.store.setState({ projection: withCalls('run_a', ['long']) }),
  );
  await flush();
  const more = buttonIn(openItem(), 'Show more');
  expect(more?.getAttribute('aria-expanded')).toBe('false');
  await click(more);
  expect(buttonIn(openItem(), 'Show less')?.getAttribute('aria-expanded')).toBe('true');
});

const five = ['a', 'b', 'c', 'd', 'e'].map((id, index) =>
  item('decision', `s_${id}`, `Item ${id}`, {
    runId: `run_${id}`,
    waits: index === 3 ? ['question', 'approval'] : ['approval'],
    since: minutesAgo(50 - index),
  }),
);

it('opens the three that waited longest and keeps the rest as rows without a run store', async () => {
  const { services, releases, openItems, titleOf, rowButton, click } = await mount({
    inbox: async () => [...five].reverse(),
  });
  const opened = () => openItems().map(titleOf);
  expect(opened()).toEqual(['Item a', 'Item b', 'Item c']);
  expect(rowButton('Item d')?.getAttribute('aria-label')).toBe(
    'Alpha · Item d · Question, Approval · 47 minutes ago',
  );
  expect(services.retainRun.mock.calls.flat().sort()).toEqual(['run_a', 'run_b', 'run_c']);
  await click(rowButton('Item e'));
  expect(opened()).toEqual(['Item a', 'Item b', 'Item c', 'Item e']);
  expect(document.activeElement).toBe(openItems().at(-1));
  // One row at a time is unfolded beyond the three.
  await click(rowButton('Item d'));
  expect(opened()).toEqual(['Item a', 'Item b', 'Item c', 'Item d']);
  expect(releases).toEqual(['run_e']);
});

it('names a waiting row’s kinds in Korean too', async () => {
  const { rowButton } = await mount({ inbox: async () => five, messages: ko });
  expect(rowButton('Item d')?.getAttribute('aria-label')).toBe(
    'Alpha · Item d · 질문, 승인 필요 · 47분 전',
  );
});

it('names the call a folded row waits on, once its body is the one the approval pinned', async () => {
  const plan = toolPermissionPlan(
    { snapshotHash: 'c'.repeat(64), policyRevision: 1 },
    {
      name: 'edit',
      source: 'corral',
      schemaHash: 'd'.repeat(64),
      exposure: 'direct',
      sideEffect: 'workspace',
    },
    { path: 'src/retry.ts', edits: [{ oldText: 'one', newText: 'two' }] },
  );
  const call = (fingerprint: string) => ({
    waits: ['approval' as const],
    call: { bodyRef: 'plan', fingerprint },
  });
  const { rowButton, services } = await mount({
    inbox: async () =>
      five.map((place, index) =>
        index < 3 ? place : { ...place, ...call(index === 3 ? plan.fingerprint : 'e'.repeat(64)) },
      ),
    words: { plan: JSON.stringify(plan) },
  });
  expect(rowButton('Item d')?.getAttribute('aria-label')).toBe(
    `Alpha · Item d · Approval · ${en.Turn.tool.edit} · src/retry.ts · 47 minutes ago`,
  );
  expect(rowButton('Item e')?.getAttribute('aria-label')).toBe(
    'Alpha · Item e · Approval · 46 minutes ago',
  );
  expect(services.retainRun).toHaveBeenCalledTimes(3);
});

it('always says which project and which conversation, wherever the item stands', async () => {
  const one = await mount({ inbox: async () => [decisionA, terminalC] });
  expect(one.openItem()?.querySelector('h2')?.textContent).toBe('Alpha / Fix login');
  const two = await mount({
    projects: [ALPHA, BETA],
    inbox: async (projectId) => (projectId === 'alpha' ? five : [terminalC]),
  });
  expect(two.openItem('Write docs')?.querySelector('h2')?.textContent).toBe('Beta / Write docs');
  expect(two.rowButton('Item d')?.closest('[data-inbox-row]')?.textContent).toContain(
    'Alpha / Item d',
  );
});

it('keeps an answered decision until its success receipt, then folds it and focuses the next item', async () => {
  let listed = [decisionA, decisionB];
  const { stores, openItem, doneLines, buttonIn } = await mount({
    inbox: async () => listed,
  });
  const approve = buttonIn(openItem(), 'Continue with this version');
  await press(approve);
  const run = stores.get('run_a');
  expect(run?.sent).toHaveLength(1);
  expect(approve?.disabled).toBe(true);
  // The run moving on is not the receipt: the item still waits for it.
  await act(async () => run?.store.setState({ projection: answered('run_a') }));
  await flush();
  expect(openItem()).not.toBeNull();
  listed = [decisionB];
  await act(async () => run?.sent[0]?.resolve(applied('run_a')));
  await flush();
  expect(openItem()).toBeNull();
  // Nothing waits there now, so the line opens the run as its record, not its response area.
  expect(doneLines()).toEqual([
    ['Alpha / Fix login', 'Allowed', '/sessions/s_a?panel=run&view=run&run=run_a'],
  ]);
  // The item itself, never the button that answers it.
  expect(document.activeElement).toBe(openItem('Ship it'));

  await settledColumn();
  await press(buttonIn(openItem('Ship it'), en.Approvals.rejectAs.user_action));
  const next = stores.get('run_b');
  listed = [];
  await act(async () => {
    decided(next?.store as RunSessionStore, 'approval_run_b', 'rejected');
    next?.sent[0]?.resolve(applied('run_b'));
  });
  await flush();
  expect(doneLines().map(([title, outcome]) => [title, outcome])).toEqual([
    ['Alpha / Fix login', 'Allowed'],
    ['Alpha / Ship it', 'Declined'],
  ]);
  expect(document.activeElement?.tagName).toBe('H1');
  expect(document.activeElement?.textContent).toBe('Needs you');
});

it('goes back to an earlier item when the last one is answered', async () => {
  const { stores, openItem, buttonIn } = await mount({ inbox: async () => [decisionA, decisionB] });
  await press(buttonIn(openItem('Ship it'), 'Continue with this version'));
  await finish(stores.get('run_b'), 'run_b');
  expect(document.activeElement).toBe(openItem());
});

it('leaves focus where the person already works when an earlier answer’s receipt comes', async () => {
  const { stores, openItem, buttonIn, doneLines } = await mount({
    inbox: async () => [decisionA, decisionB, terminalC],
  });
  await press(buttonIn(openItem(), 'Continue with this version'));
  const elsewhere = openItem('Write docs')?.querySelector('a');
  await act(async () => elsewhere?.focus());
  await finish(stores.get('run_a'), 'run_a');
  expect(doneLines()).toHaveLength(1);
  expect(document.activeElement).toBe(elsewhere);
});

it('takes no pointer press or held key as an answer to what moved under it', async () => {
  const { stores, openItem, buttonIn } = await mount({ inbox: async () => [decisionA, decisionB] });
  await press(buttonIn(openItem(), 'Continue with this version'));
  await finish(stores.get('run_a'), 'run_a');
  const approve = () => buttonIn(openItem('Ship it'), 'Continue with this version');
  const pointer = () =>
    act(async () =>
      approve()?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })),
    );
  await pointer();
  const held = new KeyboardEvent('keydown', {
    key: 'Enter',
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  approve()?.dispatchEvent(held);
  expect(held.defaultPrevented).toBe(true);
  expect(stores.get('run_b')?.sendCommand).not.toHaveBeenCalled();
  await settledColumn();
  await pointer();
  expect(stores.get('run_b')?.sendCommand).toHaveBeenCalledOnce();
});

it('treats Escape as neither a denial nor a cancel', async () => {
  const { stores, openItem } = await mount({ inbox: async () => [decisionA] });
  await act(async () =>
    openItem()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  await flush();
  expect(openItem()).not.toBeNull();
  expect(stores.get('run_a')?.sendCommand).not.toHaveBeenCalled();
});

it('never brings back a handled item from a reply that was already on its way, but takes a new wait last', async () => {
  const replies: Deferred<NeedsYouItem[]>[] = [];
  const { stores, openItem, openItems, titleOf, doneLines, buttonIn, refocus } = await mount({
    inbox: () => {
      const reply = deferred<NeedsYouItem[]>();
      replies.push(reply);
      return reply.promise;
    },
  });
  const reply = async (index: number, items: NeedsYouItem[]) => {
    await act(async () => replies[index]?.resolve(items));
    await flush();
  };
  await reply(0, [decisionA, decisionB]);
  // A refresh leaves before the answer and returns after it.
  await refocus();
  expect(replies).toHaveLength(2);
  await press(buttonIn(openItem(), 'Continue with this version'));
  await finish(stores.get('run_a'), 'run_a');
  expect(openItem()).toBeNull();
  // The read asked after the answer leaves once the earlier one is back.
  expect(replies).toHaveLength(2);
  await reply(1, [decisionA, decisionB]);
  expect(openItem()).toBeNull();
  expect(replies).toHaveLength(3);
  await reply(2, [decisionB]);
  expect(openItem()).toBeNull();
  expect(doneLines()).toHaveLength(1);
  // The same run asks again: a new item at the end, and its folded line leaves.
  await refocus();
  await reply(3, [decisionA, decisionB]);
  expect(openItems().map(titleOf)).toEqual(['Ship it', 'Fix login']);
  expect(doneLines()).toEqual([]);
});

it('folds in place an item handled elsewhere', async () => {
  let listed = [terminalC, writesD];
  const { container, openItems, titleOf, doneLines, refocus } = await mount({
    inbox: async () => listed,
  });
  listed = [writesD];
  await refocus();
  expect(doneLines().map(([title, outcome]) => [title, outcome])).toEqual([
    ['Alpha / Write docs', 'Handled'],
  ]);
  expect(openItems().map(titleOf)).toEqual(['Tidy tests']);
  expect(container.querySelector('li')?.textContent).toContain('Write docs');
});

it('says once that the list could not be read, keeps what it last read and clears on the next read', async () => {
  let fails = false;
  const { container, openItem, refocus } = await mount({
    projects: [ALPHA, BETA],
    inbox: async (projectId) => {
      if (fails) throw new Error('offline');
      return projectId === 'alpha' ? [decisionA] : [terminalC];
    },
  });
  fails = true;
  await refocus();
  const alerts = [...container.querySelectorAll<HTMLElement>('[role="alert"]')];
  expect(alerts.map((alert) => alert.textContent)).toEqual([en.Sessions.reviewLoadFailed]);
  expect(openItem()).not.toBeNull();
  expect(openItem('Write docs')).not.toBeNull();
  fails = false;
  await refocus();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('says what an uncertain write or terminal is and leads to the exact screen a notification opens', async () => {
  const garbled = item('uncertain_write', 's_x', 'Garbled count', { detail: '2 files' });
  const listed = [writesD, garbled, terminalC];
  const { container, services, openItem } = await mount({ inbox: async () => listed });
  const source = {
    getSession: async () => ({ projectId: 'alpha', archivedAt: null }),
    inbox: async () => listed,
  };
  for (const [title, line, action, entry] of [
    ['Tidy tests', '3 file writes with unknown outcomes', 'Check changes', writesD],
    ['Garbled count', 'File writes with unknown outcome', 'Check changes', garbled],
    ['Write docs', 'Terminal exit needs checking', 'Check terminal', terminalC],
  ] as const) {
    const shown = openItem(title);
    expect(shown?.textContent).toBe(`Alpha / ${title}${line}${action}`);
    expect([...(shown?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))).toEqual([
      await notificationDestination(entry, source),
    ]);
  }
  expect(container.textContent).not.toContain('2 files');
  expect(services.runFor).not.toHaveBeenCalled();
});

it('offers resuming a paused run alone, keeping it until the receipt', async () => {
  const pausedE = item('decision', 's_e', 'Hold the release', { runId: 'run_e', detail: 'paused' });
  let listed = [pausedE, terminalC];
  const { stores, openItem, doneLines, buttonIn } = await mount({ inbox: async () => listed });
  const run = stores.get('run_e');
  await act(async () =>
    run?.store.setState({ projection: { ...emptyProjection('run_e'), status: 'paused' } }),
  );
  await flush();
  const shown = openItem('Hold the release');
  // Its run opens without the response area: resuming is done here.
  expect(shown?.querySelector('a')?.getAttribute('href')).toBe(
    '/sessions/s_e?panel=run&view=run&run=run_e',
  );
  expect(shown?.textContent).toBe('Alpha / Hold the releasePausedResume run');
  const resume = buttonIn(shown, 'Resume run');
  await press(resume);
  expect(run?.sendCommand).toHaveBeenCalledOnce();
  expect(JSON.stringify(run?.sendCommand.mock.calls[0])).toContain('"type":"resume"');
  expect(resume?.disabled).toBe(true);
  expect(openItem('Hold the release')).not.toBeNull();
  listed = [terminalC];
  await act(async () => {
    run?.store.setState({ projection: { ...emptyProjection('run_e'), status: 'running' } });
    run?.sent[0]?.resolve(applied('run_e'));
  });
  await flush();
  expect(doneLines()[0]?.slice(0, 2)).toEqual(['Alpha / Hold the release', 'Resumed']);
  expect(document.activeElement).toBe(openItem('Write docs'));
});

/** The address key of one listed item, as the page writes it. */
const keyOf = (listed: NeedsYouItem) => inboxEntries([listed])[0]?.key ?? '';
/** A navigate that moves the address the page reads on its next render, as the router does. */
const addressNavigate = () =>
  vi.fn((options: { search?: Record<string, unknown> }) => {
    fixture.search = options.search ?? {};
  });

it('keeps the item last worked on in the address, replacing it as focus moves on', async () => {
  const navigate = addressNavigate();
  fixture.navigate = navigate as (...args: unknown[]) => void;
  fixture.search = { returnTo: '/sessions/s_a?panel=files' };
  const { openItem } = await mount({ inbox: async () => [decisionA, terminalC] });
  expect(navigate).not.toHaveBeenCalled();
  for (const [title, listed] of [
    ['Write docs', terminalC],
    ['Fix login', decisionA],
  ] as const) {
    await act(async () => openItem(title)?.querySelector('a')?.focus());
    await flush();
    expect(navigate).toHaveBeenLastCalledWith({
      to: '/inbox',
      search: { returnTo: '/sessions/s_a?panel=files', item: keyOf(listed) },
      replace: true,
    });
  }
  expect(navigate).toHaveBeenCalledTimes(2);
  const key = keyOf(terminalC);
  expect(validateInboxSearch({ item: key })).toEqual({ item: key });
  expect(validateInboxSearch({ item: ['x'] })).toEqual({});
  expect(validateInboxSearch({ item: '' })).toEqual({});
});

it('opens and focuses the item the address names, as when coming Back from its conversation', async () => {
  const last = five[4] as NeedsYouItem;
  fixture.search = { item: keyOf(last) };
  const navigate = vi.fn();
  fixture.navigate = navigate;
  const { openItem } = await mount({ inbox: async () => five });
  expect(openItem('Item e')).not.toBeNull();
  expect(document.activeElement).toBe(openItem('Item e'));
  expect(navigate).not.toHaveBeenCalled();
});

it('clears an unknown or handled item from the address quietly', async () => {
  const navigate = addressNavigate();
  fixture.navigate = navigate as (...args: unknown[]) => void;
  fixture.search = { item: keyOf(item('uncertain_write', 's_gone', 'Gone')) };
  const reply = deferred<NeedsYouItem[]>();
  const { container, openItems, titleOf } = await mount({ inbox: () => reply.promise });
  // Nothing is decided before the list is read.
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => reply.resolve([writesD]));
  await flush();
  expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: '/inbox', search: {}, replace: true });
  expect(openItems().map(titleOf)).toEqual(['Tidy tests']);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('says the list is loading until the first read settles, and not on later reads', async () => {
  const replies: Deferred<NeedsYouItem[]>[] = [];
  const { container, refocus } = await mount({
    inbox: () => {
      const reply = deferred<NeedsYouItem[]>();
      replies.push(reply);
      return reply.promise;
    },
  });
  const loading = () =>
    [...container.querySelectorAll<HTMLElement>('[role="status"]')].find(
      (element) => element.textContent === 'Loading…',
    );
  expect(loading()).toBeDefined();
  expect(container.textContent).not.toContain('All quiet in the Corral');
  await act(async () => replies[0]?.resolve([]));
  await flush();
  expect(loading()).toBeUndefined();
  expect(container.textContent).toContain('All quiet in the Corral');
  await refocus();
  expect(replies).toHaveLength(2);
  expect(loading()).toBeUndefined();
});

it('reads the list again every five seconds, as the Needs you badge does', async () => {
  vi.useFakeTimers();
  const { container, services } = await mount({ inbox: async () => [] });
  expect(container.textContent).toContain('All quiet in the Corral');
  expect(services.workspaces.allInbox).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_999);
  });
  expect(services.workspaces.allInbox).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(services.workspaces.allInbox).toHaveBeenCalledTimes(2);
});

// An open decision is the run's one response area, as the conversation's needed-now tray draws
// it, continue-or-stop decisions included.

it('answers a decision in the same response area the conversation’s tray draws', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const area = /import \{ RunResponseArea \} from '([^']+)';/;
  // Both resolve to apps/studio/src/workbench/RunResponseArea.tsx.
  expect(source('./WaitingItem.tsx').match(area)?.[1]).toBe('../../workbench/RunResponseArea.tsx');
  expect(source('../../workbench/session/PendingTray.tsx').match(area)?.[1]).toBe(
    '../RunResponseArea.tsx',
  );
  expect(source('./WaitingItem.tsx')).toMatch(/<RunResponseArea\b/);
  expect(source('../../workbench/session/PendingTray.tsx')).toMatch(/<RunResponseArea\b/);
});

const limit = { kind: 'no_progress', used: 3, max: 3 } as const;
/** A run that waits on the given approvals: a continue-or-stop decision, an approval, or both. */
const waitingOn = (runId: string, ...approvals: ('limit' | 'approval')[]): RunProjection => ({
  ...emptyProjection(runId),
  status: 'awaiting_user',
  approvals: Object.fromEntries(
    approvals.map((kind, index) => {
      const approvalId = `${kind}_${runId}_${index}`;
      return [
        approvalId,
        {
          approvalId,
          kind: 'user_action',
          subjectVersionIds: kind === 'approval' ? ['artv_subject'] : [],
          criteriaVersionId: null,
          status: 'pending',
          ...(kind === 'limit' ? { limit } : {}),
        },
      ];
    }),
  ) as RunProjection['approvals'],
});
const receiptFor = (runId: string, approvalId: string, error?: string): Receipt => {
  const receipt: Receipt = {
    commandId: `cmd_${runId}`,
    runId,
    status: error ? 'rejected' : 'applied',
    acceptedSeq: error ? null : 2,
    target: `approval:${approvalId}`,
    requestedBoundary: 'immediate',
    relatedEventIds: [],
  };
  if (error) receipt.error = { code: 'STALE_CONTROL_REVISION', message: error };
  return receipt;
};
const frames = () => act(async () => new Promise((done) => setTimeout(done, 40)));

for (const [choice, label, command] of [
  ['continue', en.Approvals.limit.approve, 'approve'],
  ['stop', en.Approvals.limit.reject, 'reject'],
] as const)
  it(`answers a continue-or-stop decision with ${choice}, keeping it until its receipt, then focuses the next item`, async () => {
    let listed = [decisionA, decisionB];
    const { stores, openItem, doneLines } = await mount({
      inbox: async () => listed,
    });
    const run = stores.get('run_a') as RunFixture;
    await act(async () => run.store.setState({ projection: waitingOn('run_a', 'limit') }));
    await flush();
    // The same card as in the conversation; something waits, so no line says nothing does.
    const card = openItem()?.querySelector('[data-continue-decisions]');
    expect(card?.textContent).toContain(
      en.Approvals.limit.title.no_progress.replace('{used}', '3'),
    );
    expect(openItem()?.textContent).not.toContain(en.Inbox.nothingWaiting);
    // One title above the card, the session's; no state title again.
    expect(
      [...(openItem()?.querySelectorAll('h1, h2, h3, h4') ?? [])].map((h) => h.textContent),
    ).toEqual(['Alpha / Fix login']);
    expect(openItem()?.textContent).not.toContain(en.Presence.state.awaiting_user);
    const buttonsOf = () => [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    await press(buttonsOf().find((button) => button.textContent === label));
    // One command, sent at once; both answers wait for its receipt and the item stays.
    expect(run.sendCommand).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(run.sendCommand.mock.calls[0])).toContain(command);
    expect(buttonsOf().every((button) => button.disabled)).toBe(true);
    await press(buttonsOf()[0]);
    expect(run.sendCommand).toHaveBeenCalledTimes(1);
    expect(openItem()).not.toBeNull();
    listed = [decisionB];
    await act(async () => {
      decided(run.store, 'limit_run_a_0', command === 'approve' ? 'approved' : 'rejected');
      run.sent[0]?.resolve(receiptFor('run_a', 'limit_run_a_0'));
    });
    await flush();
    await frames();
    expect(openItem()).toBeNull();
    // Focus goes to the next item, never to a request box (there is none here) or the page.
    expect(document.activeElement).toBe(openItem('Ship it'));
    expect(doneLines()[0]?.slice(0, 2)).toEqual(['Alpha / Fix login', 'Answered']);
  });

it('focuses the list’s heading once the last continue-or-stop decision is answered', async () => {
  let listed = [decisionA];
  const { stores, openItem } = await mount({ inbox: async () => listed });
  const run = stores.get('run_a') as RunFixture;
  await act(async () => run.store.setState({ projection: waitingOn('run_a', 'limit') }));
  await flush();
  await press(
    [
      ...(openItem()?.querySelectorAll<HTMLButtonElement>('[data-continue-decisions] button') ??
        []),
    ].find((button) => button.textContent === en.Approvals.limit.approve),
  );
  listed = [];
  await act(async () => {
    decided(run.store, 'limit_run_a_0', 'approved');
    run.sent[0]?.resolve(receiptFor('run_a', 'limit_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement?.tagName).toBe('H1');
});

it('moves focus to the main action of what still waits on the same run', async () => {
  const { stores, openItem } = await mount({ inbox: async () => [decisionA] });
  const run = stores.get('run_a') as RunFixture;
  const primaryOf = (approvalId: string) =>
    openItem()?.querySelector<HTMLButtonElement>(
      `[data-approval="${approvalId}"] [data-approval-action="primary"]`,
    );
  // Two approvals: answering one hands focus to the other's main action.
  await act(async () =>
    run.store.setState({ projection: waitingOn('run_a', 'approval', 'approval') }),
  );
  await flush();
  await press(primaryOf('approval_run_a_0'));
  await act(async () => {
    decided(run.store, 'approval_run_a_0', 'approved');
    run.sent[0]?.resolve(receiptFor('run_a', 'approval_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement).toBe(primaryOf('approval_run_a_1'));
  expect(openItem()).not.toBeNull();

  // A continue-or-stop decision beside an approval: answering it hands focus to the approval.
  await act(async () =>
    run.store.setState({ projection: waitingOn('run_a', 'limit', 'approval') }),
  );
  await flush();
  await press(
    [
      ...(openItem()?.querySelectorAll<HTMLButtonElement>('[data-continue-decisions] button') ??
        []),
    ].find((button) => button.textContent === en.Approvals.limit.approve),
  );
  await act(async () => {
    decided(run.store, 'limit_run_a_0', 'approved');
    run.sent[1]?.resolve(receiptFor('run_a', 'limit_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement).toBe(primaryOf('approval_run_a_1'));

  // An approval beside a continue-or-stop decision: answering it hands focus to that decision.
  await act(async () =>
    run.store.setState({ projection: waitingOn('run_a', 'approval', 'limit') }),
  );
  await flush();
  await press(primaryOf('approval_run_a_0'));
  await act(async () => {
    decided(run.store, 'approval_run_a_0', 'approved');
    run.sent[2]?.resolve(receiptFor('run_a', 'approval_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement).toBe(
    openItem()?.querySelector<HTMLButtonElement>('[data-continue-decisions] button:not(:disabled)'),
  );
  expect(document.activeElement?.textContent).toBe(en.Approvals.limit.approve);
});

it('frees a refused continue-or-stop decision and says why in its place', async () => {
  const { stores, openItem } = await mount({ inbox: async () => [decisionA] });
  const run = stores.get('run_a') as RunFixture;
  await act(async () => run.store.setState({ projection: waitingOn('run_a', 'limit') }));
  await flush();
  const buttonsOf = () => [
    ...(openItem()?.querySelectorAll<HTMLButtonElement>('[data-continue-decisions] button') ?? []),
  ];
  await press(buttonsOf().find((button) => button.textContent === en.Approvals.limit.approve));
  expect(buttonsOf().every((button) => button.disabled)).toBe(true);
  await act(async () =>
    run.sent[0]?.resolve(receiptFor('run_a', 'limit_run_a_0', 'The run moved on.')),
  );
  await flush();
  expect(buttonsOf().length).toBeGreaterThan(0);
  expect(buttonsOf().every((button) => !button.disabled)).toBe(true);
  const reason = openItem()?.querySelector('[data-continue-decisions] [role="alert"]');
  expect(reason?.textContent).toContain('The run moved on.');
  expect(openItem()).not.toBeNull();
});

/** A run waiting on one approval and one written request: a question or an extension's input. */
function questionBeside(
  store: RunSessionStore,
  runId: string,
  round = 1,
  kind: 'question' | 'extension' = 'question',
) {
  const executionId = `exec_${runId}`;
  const requestId = `${kind}_${runId}_${round}`;
  const projection = waitingOn(runId, 'approval');
  projection.executions[executionId] = {
    executionId,
    purpose: 'main',
    name: 'writer',
    taskId: `task_${executionId}`,
    attemptNo: 1,
    parentExecutionId: null,
    previousExecutionId: null,
    depth: 0,

    modelProfile: 'model-a',
    configRevision: 0,
    criteriaVersionId: null,
    status: 'waiting_approval',
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: null,
  } as RunProjection['executions'][string];
  projection.executionOrder.push(executionId);
  const event = (runSeq: number, type: string, payload: Record<string, unknown>) =>
    RunEvent.parse({
      schemaVersion: '0.1',
      eventId: `event_${requestId}_${runSeq}`,
      runId,
      runSeq,
      recordedAt: '2026-11-13T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    });
  const target = { requestId, executionId, attemptNo: 1 };
  const asked =
    kind === 'question'
      ? event(round * 2 - 1, 'user_input.requested', {
          ...target,
          bodyRef: `body_${requestId}`,
          schemaHash: 'b'.repeat(64),
          deadline: '2099-11-13T00:01:00.000Z',
        })
      : event(round * 2 - 1, 'extension.ui_requested', {
          ...target,
          kind: 'input',
          bodyRef: `body_${requestId}`,
          bodyHash: 'b'.repeat(64),
          deadline: '2099-11-13T00:01:00.000Z',
        });
  store.setState({
    projection,
    events: [asked],
    artifactTexts: {
      [`body_${requestId}`]: JSON.stringify(
        kind === 'question'
          ? {
              key: 'layout',
              questions: [{ id: 'layout', kind: 'text', prompt: 'Which layout should I keep?' }],
            }
          : { kind: 'input', title: 'Name the build', placeholder: 'nightly', timeoutMs: 60_000 },
      ),
    },
  });
  const answer = () =>
    store.setState({
      events: [
        asked,
        event(round * 2, kind === 'question' ? 'user_input.answered' : 'extension.ui_answered', {
          requestId,
          executionId,
          attemptNo: 1,
          answerRef: `answer_${requestId}`,
          answerHash: 'c'.repeat(64),
        }),
      ],
    });
  return { requestId, answer };
}

/** Types into a controlled field as a person does. */
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Sends from a focused control; a browser drops focus from it once it is disabled. */
const sendFrom = async (button: HTMLElement | null | undefined) => {
  await press(button);
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body && active.matches(':disabled'))
    // jsdom keeps focus on a disabled control and will not blur it: pass it through a stand-in.
    await act(async () => {
      const standIn = document.createElement('input');
      document.body.append(standIn);
      standIn.focus();
      standIn.remove();
    });
};

it('moves focus between a question and an approval waiting on the same run', async () => {
  const { stores, openItem, buttonIn } = await mount({
    inbox: async () => [decisionA],
  });
  const run = stores.get('run_a') as RunFixture;
  const first = questionBeside(run.store, 'run_a');
  await flush();
  const primary = () =>
    openItem()?.querySelector<HTMLButtonElement>(
      '[data-approval="approval_run_a_0"] [data-approval-action="primary"]',
    );
  const inputOf = (requestId: string) =>
    openItem()?.querySelector<HTMLInputElement>(`[data-question="${requestId}"] form input`);
  expect(inputOf(first.requestId)).toBeTruthy();
  expect(primary()).toBeTruthy();

  // The question answered: focus goes to the approval's main action.
  await typeInto(inputOf(first.requestId) as HTMLInputElement, 'Wide');
  await sendFrom(buttonIn(openItem(), en.Harness.sendAnswer));
  expect(run.sendCommand).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(document.body);
  await act(async () =>
    run.sent[0]?.resolve({
      ...receiptFor('run_a', first.requestId),
      target: `user_input:${first.requestId}`,
    }),
  );
  await flush();
  await frames();
  expect(document.activeElement).toBe(primary());
  await act(async () => first.answer());
  await flush();

  // Asked again beside the approval: the approval answered, focus goes to the question.
  const second = questionBeside(run.store, 'run_a', 2);
  await flush();
  await sendFrom(primary());
  await act(async () => {
    decided(run.store, 'approval_run_a_0', 'approved');
    run.sent[1]?.resolve(receiptFor('run_a', 'approval_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement).toBe(inputOf(second.requestId));
});

it('moves focus between an extension’s request and an approval waiting on the same run', async () => {
  const { stores, openItem } = await mount({ inbox: async () => [decisionA] });
  const run = stores.get('run_a') as RunFixture;
  const first = questionBeside(run.store, 'run_a', 1, 'extension');
  await flush();
  const primary = () =>
    openItem()?.querySelector<HTMLButtonElement>(
      '[data-approval="approval_run_a_0"] [data-approval-action="primary"]',
    );
  const cardOf = (requestId: string) =>
    openItem()?.querySelector<HTMLElement>(`[data-extension="${requestId}"]`);
  const inputOf = (requestId: string) =>
    cardOf(requestId)?.querySelector<HTMLInputElement>('input');
  expect(inputOf(first.requestId)).toBeTruthy();

  // The extension's request answered: focus goes to the approval's main action.
  await typeInto(inputOf(first.requestId) as HTMLInputElement, 'nightly');
  await sendFrom(cardOf(first.requestId)?.querySelector('[data-extension-action="primary"]'));
  expect(run.sendCommand).toHaveBeenCalledTimes(1);
  await act(async () =>
    run.sent[0]?.resolve({
      ...receiptFor('run_a', first.requestId),
      target: `extension_ui:${first.requestId}`,
    }),
  );
  await flush();
  await frames();
  expect(document.activeElement).toBe(primary());
  await act(async () => first.answer());
  await flush();

  // Asked again beside the approval: the approval answered, focus goes to the request's field.
  const second = questionBeside(run.store, 'run_a', 2, 'extension');
  await flush();
  await sendFrom(primary());
  await act(async () => {
    decided(run.store, 'approval_run_a_0', 'approved');
    run.sent[1]?.resolve(receiptFor('run_a', 'approval_run_a_0'));
  });
  await flush();
  await frames();
  expect(document.activeElement).toBe(inputOf(second.requestId));
});

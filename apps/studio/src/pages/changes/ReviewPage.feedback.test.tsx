// @vitest-environment jsdom

import type { ReviewCommentView } from '@corral/client';
import type { CreateRunRequest } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { builtinPlaybooks } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { selectionOf } from '../../workbench/playbook.ts';
import type { ProfileInfo } from '../../workbench/useModels.ts';
import { CommentsPanel, ReviewContent } from './ReviewPage.tsx';

const fixture = vi.hoisted(() => ({
  services: {},
  profiles: null as ProfileInfo[] | null,
  catalog: null as typeof messages | null,
  session: null as WorkSession | null,
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../FilesViews.tsx', () => ({ useBinding: () => ({ binding: null }) }));
vi.mock('./LspProposals.tsx', () => ({ LspProposals: () => null }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => () => {} }));
vi.mock('../../workbench/useModels.ts', () => ({
  useModelProfiles: () => fixture.profiles,
}));
vi.mock('@corral/react/components', async (original) => ({
  ...(await original<typeof import('@corral/react/components')>()),
  Select: ({
    value,
    onValueChange,
    options,
    label,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    options: { value: string; label: string }[];
    label: string;
  }) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('use-intl', async (original) => {
  const actual = await original<typeof import('use-intl')>();
  return {
    ...actual,
    // Key names by default; the English catalog where a test reads the shown text, failing on
    // a key the catalog does not have.
    useTranslations: (namespace: string) =>
      fixture.catalog
        ? actual.createTranslator({
            locale: 'en',
            messages: fixture.catalog,
            namespace: namespace as never,
            onError: (error) => {
              throw error;
            },
          })
        : Object.assign((key: string) => `${namespace}.${key}`, { has: () => true }),
    useFormatter: () => actual.createFormatter({ locale: 'en', timeZone: 'UTC' }),
  };
});
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  fixture.catalog = null;
  for (const cleanup of cleanups.splice(0)) await cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const date = '2026-10-26T00:00:00Z';
function run(runId: string, status: RunSummary['status'] = 'succeeded'): RunSummary {
  return {
    runId,
    status,
    requestId: runId,
    round: 1,
    projectId: 'project',
    sessionId: 'session',
    startedAt: date,
  };
}
async function mount(
  options: {
    playbook?: WorkSession['playbook'];
    mode?: 'server' | 'browser';
    choice?: WorkSession['choice'];
    profiles?: ProfileInfo[] | null;
    page?: boolean;
    getWorkRequest?: (id: string) => Promise<unknown>;
    onSessionChange?: () => void | Promise<void>;
  } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.profiles =
    options.profiles === undefined
      ? ([
          {
            profileId: 'chosen-model',
            label: 'Chosen model',
            available: true,
            reasoningCapabilities: { levels: ['high'], providerDefault: true },
          },
        ] as ProfileInfo[])
      : options.profiles;
  const session: WorkSession = {
    sessionId: `session_${crypto.randomUUID()}`,
    projectId: 'project',
    playbook: options.playbook ?? null,
    choice:
      options.choice === undefined
        ? { modelProfile: 'chosen-model', reasoning: { mode: 'fixed', level: 'high' } }
        : options.choice,
    title: 'Session',
    objective: '',
    pinned: false,
    revision: 1,
    createdAt: date,
    updatedAt: date,
    archivedAt: null,
    autoStart: true,
    entries: [],
  };
  fixture.session = session;
  let listedRuns = [run('latest'), run('older')].map((item) => ({
    ...item,
    sessionId: session.sessionId,
  }));
  const listRuns = vi.fn(async () => structuredClone(listedRuns));
  let comments: ReviewCommentView[] = [
    {
      commentId: 'comment_1',
      from: 'a'.repeat(40),
      to: 'b'.repeat(40),
      path: 'README.md',
      side: 'after',
      startLine: 1,
      endLine: 1,
      quote: '# Setup',
      body: 'Clarify the setup.',
      state: 'draft',
      batchId: null,
      createdAt: date,
    },
  ];
  const prepareRun = vi.fn(async () => ({
    ready: true,
    problems: [] as { code: string; field: string; message: string }[],
  }));
  const startRun = vi.fn(async (request: CreateRunRequest) => ({
    runId: 'followup',
    receipt: { commandId: request.commandId, error: null },
  }));
  const recordFeedback = vi.fn(
    async (_id: string, batch: { sent: boolean; commentIds: string[] }) => {
      if (batch.sent)
        comments = comments.map((comment) =>
          batch.commentIds.includes(comment.commentId)
            ? { ...comment, state: 'submitted' }
            : comment,
        );
      return { batchId: 'batch' };
    },
  );
  const addSessionEntry = vi.fn(async () => ({ ok: true, session }));
  const feedbackText = vi.fn(
    async () => 'Review README.md:1 (current text): # Setup\nClarify the setup.',
  );
  const sendCommand = vi.fn(async () => ({ error: null }));
  const getSnapshot = vi.fn(async () => ({
    projection: {
      output: null,
      artifacts: {},
      executionOrder: ['execution'],
      executions: { execution: { status: 'running', purpose: 'main', name: 'Writer' } },
    },
  }));
  fixture.services = {
    mode: options.mode ?? 'server',
    live: true,
    workspaceId: 'review-test-host',
    repository: {
      getSession: vi.fn(async () => session),
      addSessionEntry,
    },
    transport: {
      prepareRun,
      startRun,
      sendCommand,
      listRuns,
      getSnapshot,
      getWorkRequest: options.getWorkRequest,
    },
    workspaces: {
      feedbackText,
      recordFeedback,
      comments: vi.fn(async () => comments),
      worktree: vi.fn(async () => ({ missing: false })),
      changes: vi.fn(async () => ({ from: null, to: null, files: [] })),
      verifications: vi.fn(async () => []),
      fileOperations: vi.fn(async () => []),
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  let root = createRoot(container);
  const render = async (runs = [run('latest'), run('older')]) => {
    await act(async () =>
      root.render(
        <IntlProvider locale="en">
          {options.page ? (
            options.onSessionChange ? (
              <ReviewContent
                session={session}
                search={{}}
                onSearch={() => {}}
                onSessionChange={options.onSessionChange}
              />
            ) : (
              <ReviewContent session={session} search={{}} onSearch={() => {}} />
            )
          ) : (
            <CommentsPanel
              session={session}
              runs={runs}
              comments={comments}
              current={null}
              onChange={async () => {}}
            />
          )}
        </IntlProvider>,
      ),
    );
  };
  const remount = async (runs: RunSummary[]) => {
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(runs);
  };
  const clickSend = async () => {
    const button = [...container.querySelectorAll('button')].find((node) =>
      [
        'Review.sendReview',
        'Review.retrySend',
        messages.Review.sendReview,
        messages.Review.retrySend,
      ].includes(node.textContent ?? ''),
    );
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(false);
    await act(async () => button?.click());
  };
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await render();
  return {
    session,
    container,
    listRuns,
    setListedRuns: (runs: RunSummary[]) => {
      listedRuns = runs.map((item) => ({ ...item, sessionId: session.sessionId }));
    },
    render,
    remount,
    clickSend,
    prepareRun,
    startRun,
    recordFeedback,
    addSessionEntry,
    feedbackText,
    sendCommand,
    getSnapshot,
    comments: () => comments,
    addDraft: () => {
      comments = [
        ...comments,
        { ...(comments[0] as ReviewCommentView), commentId: 'comment_2', state: 'draft' },
      ];
    },
  };
}

const selected = selectionOf(builtinPlaybooks()[0]!);
it.each([
  { name: 'plain conversation', playbook: null, mode: 'server' as const, expectedMode: 'live' },
  { name: 'pinned playbook', playbook: selected, mode: 'server' as const, expectedMode: 'live' },
  { name: 'browser demo', playbook: null, mode: 'browser' as const, expectedMode: 'mock' },
])('review follows the ordinary conversation for $name', async ({ expectedMode, ...options }) => {
  const view = await mount(options);
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  expect(view.startRun.mock.calls[0]?.[0]).toMatchObject({
    sessionId: view.session.sessionId,
    brief: await view.feedbackText(),
    choice: view.session.choice,
    mode: expectedMode,
    ...(options.playbook ? { playbook: options.playbook } : {}),
    conversation: { throughRunId: 'latest' },
  });
  expect(view.startRun.mock.calls[0]?.[0]).not.toHaveProperty('startFrom');
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ commentIds: ['comment_1'], sent: true, runId: 'followup' }),
  );
  expect(view.addSessionEntry).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({
      state: 'started',
      commandId: view.startRun.mock.calls[0]?.[0].commandId,
      // The start the server would use, as the composer's new requests record it.
      start: {
        choice: view.session.choice,
        ...(options.playbook ? { playbook: options.playbook } : {}),
        mode: expectedMode,
      },
    }),
  );
});

it('a refused request preserves draft comments and never reports Sent', async () => {
  const view = await mount({ playbook: selected });
  view.startRun.mockResolvedValueOnce({
    runId: null,
    receipt: {
      commandId: 'refused',
      error: { code: 'TARGET_NOT_FOUND', message: 'The selected playbook no longer exists.' },
    },
  } as never);
  await view.clickSend();
  expect(view.comments()[0]?.state).toBe('draft');
  expect(view.startRun.mock.calls[0]?.[0].playbook).toEqual(selected);
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ sent: false, runId: null }),
  );
  expect(view.container.textContent).toContain('The selected playbook no longer exists.');
  expect(view.container.textContent).not.toContain('Review.sent');
});

it('an unknown start retries the original command, model, playbook, context and comments after remount', async () => {
  const view = await mount({ playbook: selected });
  view.startRun.mockRejectedValueOnce(new Error('response lost'));
  await view.clickSend();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  const original = structuredClone(view.startRun.mock.calls[0]?.[0]);
  view.session.choice = { modelProfile: 'changed-model' };
  view.session.playbook = null;
  view.addDraft();
  await view.remount([run('possibly_started', 'running'), run('newer_ended'), run('latest')]);
  await view.clickSend();
  expect(view.startRun.mock.calls[1]?.[0]).toEqual(original);
  expect(view.feedbackText).toHaveBeenCalledTimes(1);
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ commentIds: ['comment_1'], text: original?.brief, sent: true }),
  );
  expect(view.comments().find((comment) => comment.commentId === 'comment_2')?.state).toBe('draft');
  expect(view.sendCommand).not.toHaveBeenCalled();
});

it('a failed session record cannot turn an accepted follow-up into another run', async () => {
  const view = await mount();
  view.addSessionEntry.mockRejectedValueOnce(new Error('entry response lost'));
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  const original = structuredClone(view.startRun.mock.calls[0]?.[0]);
  expect(view.comments()[0]?.state).toBe('submitted');
  await view.remount([run('followup', 'running'), run('latest')]);
  await view.clickSend();
  expect(view.startRun.mock.calls[1]?.[0]).toEqual(original);
  expect(view.addSessionEntry).toHaveBeenLastCalledWith(
    view.session.sessionId,
    expect.objectContaining({ runId: 'followup', commandId: original?.commandId }),
  );
});

it('with one destination there is no destination choice; the send button says what happens', async () => {
  const view = await mount();
  expect(view.container.querySelector('select[aria-label="Review.sendTo"]')).toBeNull();
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
});

it('with two running executions the destination is chosen before sending', async () => {
  const view = await mount();
  view.getSnapshot.mockImplementation(async () => ({
    projection: {
      output: null,
      artifacts: {},
      executionOrder: ['execution', 'reviewer_execution'],
      executions: {
        execution: { status: 'running', purpose: 'main', name: 'Writer' },
        reviewer_execution: { status: 'running', purpose: 'inspect', name: 'Investigator' },
      },
    },
  }));
  await view.render([run('active', 'running')]);
  await act(async () => {});
  const select = view.container.querySelector<HTMLSelectElement>(
    'select[aria-label="Review.sendTo"]',
  );
  if (!select) throw new Error('missing feedback destination');
  expect([...select.options].map((option) => option.value)).toEqual([
    'execution',
    'reviewer_execution',
  ]);
  const send = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Review.sendReview',
  );
  expect(send?.disabled).toBe(true);
  await act(async () => {
    select.value = 'reviewer_execution';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await view.clickSend();
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'steer',
      runId: 'active',
      payload: expect.objectContaining({ targetExecutionId: 'reviewer_execution' }),
    }),
  );
});

it('active execution feedback keeps the Run controls path', async () => {
  const view = await mount();
  await view.render([run('active', 'running')]);
  await act(async () => {});
  // The running execution is the only destination, so it is the one sending goes to.
  expect(view.container.querySelector('select[aria-label="Review.sendTo"]')).toBeNull();
  await view.clickSend();
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'steer',
      runId: 'active',
      payload: {
        targetExecutionId: 'execution',
        text: await view.feedbackText(),
        delivery: 'next_request',
      },
    }),
  );
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ intent: 'steer', executionId: 'execution', sent: true }),
  );
});

it('model loading cannot freeze an invented default before the connected model is known', async () => {
  const view = await mount({ choice: null, profiles: null });
  const send = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Review.sendReview',
  );
  expect(send?.disabled).toBe(true);
  await act(async () => send?.click());
  expect(view.startRun).not.toHaveBeenCalled();
  fixture.profiles = [{ profileId: 'connected-other', label: 'Connected model', available: true }];
  await view.render();
  await view.clickSend();
  expect(view.startRun.mock.calls[0]?.[0].choice).toEqual({ modelProfile: 'connected-other' });
});

it.each([
  {
    name: 'disconnected model',
    profile: { profileId: 'chosen-model', label: 'Chosen model', available: false },
    note: 'Sessions.modelNotReady',
  },
  {
    name: 'unsupported reasoning',
    profile: { profileId: 'chosen-model', label: 'Chosen model', available: true },
    note: 'Composer.reasoningUnsupportedHint',
  },
])('new feedback waits for a valid choice with $name', async ({ profile, note }) => {
  const view = await mount({ profiles: [profile] });
  const send = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Review.sendReview',
  );
  expect(send?.disabled).toBe(true);
  await act(async () => send?.click());
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain(note);
});

it('keeps review run state current so the next comment follows the reply just completed', async () => {
  vi.useFakeTimers();
  // The shown text, so a key missing from the catalog fails here instead of showing its name.
  fixture.catalog = messages;
  const view = await mount({ page: true });
  view.startRun.mockImplementationOnce(async (request) => {
    view.setListedRuns([run('followup', 'running'), run('latest'), run('older')]);
    view.addDraft();
    return {
      runId: 'followup',
      receipt: { commandId: request.commandId, error: null },
    };
  });
  await view.clickSend();
  expect(view.listRuns).toHaveBeenCalledTimes(2);
  // While the reply runs, a new run is not a destination: the reply's one execution is, so
  // there is nothing to choose, and sending is ready to go there.
  expect(view.container.querySelector(`select[aria-label="${messages.Review.sendTo}"]`)).toBeNull();
  const steer = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === messages.Review.sendReview,
  );
  expect(steer?.disabled).toBe(false);
  view.setListedRuns([run('followup'), run('latest'), run('older')]);
  view.listRuns.mockRejectedValueOnce(new Error('offline'));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(view.container.textContent).toContain(messages.Sessions.connectionLost);
  expect(view.container.textContent).toContain(messages.Widgets.runLoading);
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  await view.clickSend();
  expect(view.startRun.mock.calls[1]?.[0].conversation).toEqual({ throughRunId: 'followup' });
});

it('ignores late Run controls targets from the run just left', async () => {
  const view = await mount();
  let resolve!: (snapshot: Awaited<ReturnType<typeof view.getSnapshot>>) => void;
  view.getSnapshot.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await view.render([run('old-active', 'running')]);
  await view.render([run('new-active', 'running')]);
  await act(async () =>
    resolve({
      projection: {
        output: null,
        artifacts: {},
        executionOrder: ['ended-execution'],
        executions: { 'ended-execution': { status: 'running', purpose: 'main', name: 'Writer' } },
      },
    } as unknown as Awaited<ReturnType<typeof view.getSnapshot>>),
  );
  // The new run's one execution stays the only destination: no choice appears, and sending
  // goes there rather than to the execution the late answer named.
  expect(view.container.querySelector('select[aria-label="Review.sendTo"]')).toBeNull();
  await view.clickSend();
  expect(view.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'steer',
      runId: 'new-active',
      payload: expect.objectContaining({ targetExecutionId: 'execution' }),
    }),
  );
});

it('notifies the embedded session owner after feedback is recorded, not on initial render', async () => {
  const changed = vi.fn(async () => {});
  const view = await mount({ page: true, onSessionChange: changed });
  expect(changed).not.toHaveBeenCalled();
  changed.mockImplementation(async () => {
    expect(view.recordFeedback).toHaveBeenCalled();
    expect(view.addSessionEntry).toHaveBeenCalled();
    expect(view.comments()[0]?.state).toBe('submitted');
  });
  await view.clickSend();
  expect(changed).toHaveBeenCalledTimes(1);
});
it('shows and reuses the reviewed request selection even if the conversation default changed', async () => {
  const view = await mount();
  view.session.entries.push({
    intent: 'next',
    runId: 'latest',
    state: 'started',
    start: { mode: 'live', choice: { modelProfile: 'chosen-model' }, playbook: selected },
  } as WorkSession['entries'][number]);
  await view.render();
  expect(view.container.textContent).toContain('Playbooks.names.fix-bug');
  await view.clickSend();
  expect(view.startRun.mock.calls[0]?.[0].playbook).toEqual(selected);
});
it('keeps draft comments unsent when the selected playbook can no longer be prepared', async () => {
  const view = await mount({ playbook: selected });
  view.prepareRun.mockResolvedValueOnce({
    ready: false,
    problems: [{ code: 'TARGET_NOT_FOUND', field: 'playbook', message: 'The playbook changed.' }],
  });
  await view.clickSend();
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.comments()[0]?.state).toBe('draft');
  expect(view.container.textContent).toContain('The playbook changed.');
});

it('previews the saved checks, review, approval and limit from the request behind a revision before sending', async () => {
  fixture.catalog = messages;
  const lookup = Promise.withResolvers<unknown>();
  const view = await mount({
    playbook: selected,
    getWorkRequest: async (id) => (id === 'original' ? lookup.promise : null),
  });
  const latest = {
    ...run('revision'),
    requestId: 'original',
    round: 2,
    work: { phase: 'completed' as const, revision: 6, paused: false },
  };
  await view.render([latest]);
  const send = [...view.container.querySelectorAll('button')].find(
    (node) => node.textContent === messages.Review.sendReview,
  );
  expect(send?.disabled).toBe(true);
  const saved = {
    ...builtinPlaybooks()[1]!,
    scope: 'project' as const,
    content: {
      ...builtinPlaybooks()[1]!.content,
      name: 'Local checks',
      checkIds: ['check-tax'],
      independentReview: true,
      userApproval: true,
      maxContinuations: 2,
    },
  };
  const options = {
    choice: { modelProfile: 'chosen-model' },
    playbook: selectionOf(saved),
    reviewer: { modelProfile: 'judge-model' },
  };
  await act(async () => lookup.resolve({ playbook: saved, options }));
  for (const text of ['Local checks', 'check-tax', 'judge-model', messages.Playbooks.approval, '2'])
    expect(view.container.textContent).toContain(text);
  await view.clickSend();
  expect(view.startRun.mock.calls[0]?.[0]).toMatchObject({
    ...options,
    conversation: { throughRunId: 'revision' },
  });
});

it('does not start another request while the finished run is waiting for result adoption', async () => {
  const view = await mount();
  await view.render([
    { ...run('latest'), work: { phase: 'awaiting_approval', revision: 5, paused: false } },
  ]);
  const send = [...view.container.querySelectorAll('button')].find(
    (node) => node.textContent === 'Review.sendReview',
  );
  expect(send?.disabled).toBe(true);
  await act(async () => send?.click());
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.recordFeedback).not.toHaveBeenCalled();
});

// @vitest-environment jsdom

import { ApiError, type ReviewCommentView } from '@corral/client';
import type { CreateRunRequest, RunCommand } from '@corral/contracts';
import { planSessionEntry, type RunSummary, type WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import korean from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { NEW_MEETING, type NewMeetingRequest } from '../../workbench/newMeetingRequest.ts';
import type { ProfileInfo } from '../../workbench/useModels.ts';
import type { ReviewRequest } from './CommentsPanel.tsx';
import { CommentsPanel, ReviewContent } from './ReviewPage.tsx';
import { pendingReviewSend } from './reviewSend.ts';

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
  const setCommentState = vi.fn(async (_id: string, commentId: string, state: string) => {
    comments = comments.flatMap((comment) =>
      comment.commentId !== commentId
        ? [comment]
        : state === 'deleted'
          ? []
          : [{ ...comment, state: state as ReviewCommentView['state'] }],
    );
  });
  const addSessionEntry = vi.fn(async () => ({ ok: true, session }));
  const feedbackText = vi.fn(
    async () => 'Review README.md:1 (current text): # Setup\nClarify the setup.',
  );
  const sendCommand = vi.fn(async (command: RunCommand) => ({
    commandId: command.commandId,
    error: null as { message: string } | null,
  }));
  const getSnapshot = vi.fn(async () => ({
    projection: {
      output: null,
      artifacts: {},
      tasks: {},
      executionOrder: ['execution'],
      executions: { execution: { status: 'active', purpose: 'main', name: 'Writer' } },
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
      setCommentState,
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
  const draw = (runs: RunSummary[], request?: ReviewRequest, shown?: ReviewCommentView[]) =>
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
            comments={shown ?? comments}
            current={null}
            request={request}
            onChange={async () => draw(runs, request)}
          />
        )}
      </IntlProvider>,
    );
  const render = (
    runs = [run('latest'), run('older')],
    request?: ReviewRequest,
    shown?: ReviewCommentView[],
  ) => act(async () => draw(runs, request, shown));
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
        'Review.finishRecord',
        'ReviewBar.send',
        messages.ReviewBar.send,
        messages.Review.sendReview,
        korean.Review.sendReview,
        messages.Review.retrySend,
      ].includes(node.textContent ?? ''),
    );
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(false);
    await act(async () => button?.click());
  };
  const openRequest = async () => {
    const button = [...container.querySelectorAll('button')].find((node) =>
      ['ReviewBar.requestCount', `${messages.ReviewBar.requestChanges} (1)`].includes(
        node.textContent ?? '',
      ),
    );
    expect(button).toBeDefined();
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
    openRequest,
    prepareRun,
    startRun,
    recordFeedback,
    addSessionEntry,
    feedbackText,
    setCommentState,
    sendCommand,
    getSnapshot,
    comments: () => comments,
    addDraft: (commentId = 'comment_2') => {
      comments = [
        ...comments,
        { ...(comments[0] as ReviewCommentView), commentId, state: 'draft' },
      ];
    },
  };
}

it.each([
  { name: 'plain conversation', mode: 'server' as const, expectedMode: 'live' },
  { name: 'browser demo', mode: 'browser' as const, expectedMode: 'mock' },
])('review follows the ordinary conversation for $name', async ({ expectedMode, ...options }) => {
  const view = await mount(options);
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  expect(view.startRun.mock.calls[0]?.[0]).toMatchObject({
    sessionId: view.session.sessionId,
    brief: await view.feedbackText(),
    choice: view.session.choice,
    mode: expectedMode,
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
        mode: expectedMode,
      },
    }),
  );
});

it('a refused request preserves draft comments and never reports Sent', async () => {
  const view = await mount();
  view.startRun.mockResolvedValueOnce({
    runId: null,
    receipt: {
      commandId: 'refused',
      error: { code: 'TARGET_NOT_FOUND', message: 'The selected model no longer exists.' },
    },
  } as never);
  await view.clickSend();
  expect(view.comments()[0]?.state).toBe('draft');
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ sent: false, runId: null }),
  );
  expect(view.container.textContent).toContain('The selected model no longer exists.');
  expect(view.container.textContent).not.toContain('Review.sent');
});

it('an unknown start retries the original command, model, context and comments after remount', async () => {
  const view = await mount();
  view.startRun.mockRejectedValueOnce(new Error('response lost'));
  await view.clickSend();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  const original = structuredClone(view.startRun.mock.calls[0]?.[0]);
  view.session.choice = { modelProfile: 'changed-model' };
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
  expect(view.container.textContent).toContain('Review.recordUnfinished');
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
  expect(view.recordFeedback).toHaveBeenCalledTimes(1);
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

it('always sends feedback to the main agent while a parallel investigation runs', async () => {
  const view = await mount();
  view.getSnapshot.mockImplementation(async () => ({
    projection: {
      output: null,
      artifacts: {},
      tasks: {},
      executionOrder: ['execution', 'reviewer_execution'],
      executions: {
        execution: { status: 'active', purpose: 'main', name: 'Writer' },
        reviewer_execution: { status: 'active', purpose: 'inspect', name: 'Investigator' },
      },
    },
  }));
  await view.render([run('active', 'running')]);
  await act(async () => {});
  const select = view.container.querySelector<HTMLSelectElement>(
    'select[aria-label="Review.sendTo"]',
  );
  expect(select).toBeNull();
  await view.clickSend();
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.sendCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'steer',
      runId: 'active',
      payload: expect.objectContaining({ targetExecutionId: 'execution' }),
    }),
  );
});

it('active execution feedback keeps the current conversation', async () => {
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
        delivery: 'interrupt',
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
  await view.openRequest();
  await view.clickSend();
  expect(view.listRuns).toHaveBeenCalledTimes(2);
  // Sent, the request closes; the draft written since asks for the next one.
  expect(view.container.querySelector('[data-testid="review-request"]')).toBeNull();
  await view.openRequest();
  // While the reply runs, a new run is not a destination: the reply's one execution is, so
  // there is nothing to choose, and sending is ready to go there.
  expect(view.container.querySelector(`select[aria-label="${messages.Review.sendTo}"]`)).toBeNull();
  const steer = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === messages.ReviewBar.send,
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

it('ignores late receivers from the run just left', async () => {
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
        tasks: {},
        executionOrder: ['ended-execution'],
        executions: { 'ended-execution': { status: 'active', purpose: 'main', name: 'Writer' } },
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
  await view.openRequest();
  await view.clickSend();
  expect(changed).toHaveBeenCalledTimes(1);
});

it('sends words alone as the next request, with no comment to record', async () => {
  const request = { note: ' Keep the old name. ', onNote: vi.fn(), onCancel: vi.fn() };
  const onSent = vi.fn(async () => {});
  const view = await mount();
  await view.render(undefined, { ...request, onSent }, []);
  await view.clickSend();
  expect(view.startRun.mock.calls[0]?.[0].brief).toBe('Keep the old name.');
  expect(view.feedbackText).not.toHaveBeenCalled();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.addSessionEntry).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ intent: 'next', text: 'Keep the old name.', state: 'started' }),
  );
  expect(onSent).toHaveBeenCalledTimes(1);
});

it('puts the words after the comments, and offers nothing to send while there are neither', async () => {
  const request = { onNote: vi.fn(), onCancel: vi.fn(), onSent: async () => {} };
  const view = await mount();
  await view.render(undefined, { ...request, note: '  ' }, []);
  const send = [...view.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'ReviewBar.send',
  );
  expect(send?.disabled).toBe(true);
  await view.render(undefined, { ...request, note: 'And run the tests.' });
  await view.clickSend();
  expect(view.startRun.mock.calls[0]?.[0].brief).toBe(
    `${await view.feedbackText()}\n\nAnd run the tests.`,
  );
});

it('keeps draft comments unsent when the selected model can no longer be prepared', async () => {
  const view = await mount();
  view.prepareRun.mockResolvedValueOnce({
    ready: false,
    problems: [{ code: 'TARGET_NOT_FOUND', field: 'model', message: 'The model changed.' }],
  });
  await view.clickSend();
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.comments()[0]?.state).toBe('draft');
  expect(view.container.textContent).toContain('The model changed.');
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

it('takes the draft comments to a new meeting without sending or changing them', async () => {
  const view = await mount();
  const asked: NewMeetingRequest[] = [];
  const hear = (event: Event) => asked.push((event as CustomEvent<NewMeetingRequest>).detail);
  window.addEventListener(NEW_MEETING, hear);
  const button = [...view.container.querySelectorAll('button')].find(
    (item) => item.textContent === 'Review.discuss',
  );
  await act(async () => button?.click());
  window.removeEventListener(NEW_MEETING, hear);
  expect(asked).toHaveLength(1);
  expect(view.feedbackText).toHaveBeenCalledWith(
    expect.any(String),
    [view.comments()[0]?.commentId],
    {
      withChange: true,
    },
  );
  expect(asked[0]).toMatchObject({
    projectId: 'project',
    seed: {
      title: 'Session',
      draft: {
        text: 'Review.discussQuestion',
        attachments: [{ text: await view.feedbackText(), mime: 'text/plain' }],
      },
    },
  });
  expect(view.comments()[0]?.state).toBe('draft');
  expect(view.recordFeedback).not.toHaveBeenCalled();
  expect(view.startRun).not.toHaveBeenCalled();
});

it('takes and sends only the chosen comments, leaving the others as drafts', async () => {
  const view = await mount();
  expect(view.container.querySelector('[role="checkbox"]')).toBeNull();
  view.addDraft();
  await view.render();
  const boxes = () => [
    ...view.container.querySelectorAll<HTMLElement>('[role="checkbox"][aria-label]'),
  ];
  const button = (name: string) =>
    [...view.container.querySelectorAll('button')].find((item) => item.textContent === name);
  expect(boxes().map((box) => box.getAttribute('aria-checked'))).toEqual(['true', 'true']);
  await act(async () => boxes()[0]?.click());
  await act(async () => button('Review.discuss')?.click());
  expect(view.feedbackText).toHaveBeenLastCalledWith(view.session.sessionId, ['comment_2'], {
    withChange: true,
  });
  await act(async () => boxes()[1]?.click());
  expect(button('Review.discuss')?.disabled).toBe(true);
  expect(button('Review.sendReview')?.disabled).toBe(true);
  await act(async () => boxes()[1]?.click());
  await view.clickSend();
  expect(view.recordFeedback).toHaveBeenCalledWith(
    view.session.sessionId,
    expect.objectContaining({ commentIds: ['comment_2'] }),
  );
  expect(view.comments().map((comment) => comment.state)).toEqual(['draft', 'submitted']);
});

it('says so instead of opening a meeting when the comments cannot be read', async () => {
  const view = await mount();
  view.feedbackText.mockRejectedValueOnce(new Error('No connection'));
  const asked = vi.fn();
  window.addEventListener(NEW_MEETING, asked);
  const button = [...view.container.querySelectorAll('button')].find(
    (item) => item.textContent === 'Review.discuss',
  );
  await act(async () => button?.click());
  window.removeEventListener(NEW_MEETING, asked);
  expect(asked).not.toHaveBeenCalled();
  expect(view.container.textContent).toContain('No connection');
});

const steering = async () => {
  const view = await mount();
  await view.render([run('active', 'running')]);
  await act(async () => {});
  return view;
};

it('retries a steer whose reply was lost against the same run, even after that run ended', async () => {
  const view = await steering();
  view.sendCommand.mockRejectedValueOnce(new Error('response lost'));
  await view.clickSend();
  expect(view.recordFeedback).not.toHaveBeenCalled();
  const original = structuredClone(view.sendCommand.mock.calls[0]?.[0]);
  view.addDraft();
  await view.remount([run('active'), run('latest')]);
  expect(view.container.textContent).toContain('Review.sendUnconfirmed');
  expect(view.container.textContent).toContain('ReviewBar.steer');
  expect(view.container.textContent).not.toContain('Review.sendNext');
  view.sendCommand.mockResolvedValueOnce({ commandId: 'cmd_first_receipt', error: null });
  await view.clickSend();
  expect(view.sendCommand.mock.calls[1]?.[0]).toEqual(original);
  expect(view.startRun).not.toHaveBeenCalled();
  expect(view.feedbackText).toHaveBeenCalledTimes(1);
  const recorded = {
    commandId: 'cmd_first_receipt',
    intent: 'steer',
    runId: 'active',
    executionId: 'execution',
  };
  expect(view.recordFeedback).toHaveBeenCalledExactlyOnceWith(
    view.session.sessionId,
    expect.objectContaining({ ...recorded, commentIds: ['comment_1'], sent: true }),
  );
  expect(view.addSessionEntry).toHaveBeenCalledExactlyOnceWith(
    view.session.sessionId,
    expect.objectContaining(recorded),
  );
  expect(view.comments().map((comment) => comment.state)).toEqual(['submitted', 'draft']);
});

it.each(['recordFeedback', 'addSessionEntry'] as const)(
  'finishes only the record when %s fails after a delivered steer',
  async (failing) => {
    const view = await steering();
    view[failing].mockRejectedValueOnce(new Error('record reply lost'));
    await view.clickSend();
    expect(view.container.textContent).toContain('Review.recordUnfinished');
    await view.remount([run('active'), run('latest')]);
    await view.clickSend();
    expect(view.sendCommand).toHaveBeenCalledTimes(1);
    expect(view.startRun).not.toHaveBeenCalled();
    const commandId = view.sendCommand.mock.calls[0]?.[0].commandId;
    const batches = view.recordFeedback.mock.calls.map(([, batch]) => batch);
    expect(batches).toHaveLength(failing === 'recordFeedback' ? 2 : 1);
    for (const batch of batches) expect(batch).toEqual({ ...batches[0], commandId });
    expect(view.addSessionEntry).toHaveBeenCalledTimes(failing === 'recordFeedback' ? 1 : 2);
    expect(view.container.textContent).not.toContain('Review.recordUnfinished');
  },
);

const refusal = (view: { container: HTMLElement }) =>
  view.container.querySelector('[role="alert"]')?.textContent;

it.each(['en', 'ko'] as const)(
  'ends a delivered steer whose conversation is full, with the reason in %s',
  async (locale) => {
    const copy = locale === 'en' ? messages : korean;
    fixture.catalog = copy as typeof messages;
    const view = await steering();
    const entry = { intent: 'steer', text: 'Clarify.', state: 'sent' } as const;
    const full = { ...view.session, entries: Array.from({ length: 1_000 }, () => ({})) };
    view.addSessionEntry.mockResolvedValue(
      planSessionEntry(full as never, view.session.sessionId, entry as never, {
        now: date,
        entryId: 'entry',
      }) as never,
    );
    await view.clickSend();
    expect(refusal(view)).toBe(copy.Review.recordFull);
    expect(pendingReviewSend(view.session.sessionId)).toBeNull();
    expect(view.container.textContent).not.toContain(copy.Review.recordUnfinished);
    expect(view.container.textContent).not.toContain(copy.Review.finishRecord);
    expect(document.activeElement).toBe(
      view.container.querySelector('[data-testid="review-comments"]'),
    );
    await view.render([run('active', 'running')]);
    expect(refusal(view)).toBe(copy.Review.recordFull);
    await view.remount([run('active', 'running')]);
    expect(view.container.textContent).not.toContain(copy.Review.finishRecord);
    expect(view.sendCommand).toHaveBeenCalledTimes(1);
    expect(view.addSessionEntry).toHaveBeenCalledTimes(1);
  },
);

it.each(['en', 'ko'] as const)(
  'says in %s that the delivered request is already recorded with other content',
  async (locale) => {
    const copy = locale === 'en' ? messages : korean;
    fixture.catalog = copy as typeof messages;
    const view = await steering();
    const entry = { intent: 'steer', text: 'Clarify.', state: 'sent', commandId: 'same' } as const;
    const recorded = { ...view.session, entries: [{ ...entry, text: 'Another request.' }] };
    view.addSessionEntry.mockResolvedValue(
      planSessionEntry(recorded as never, view.session.sessionId, entry as never, {
        now: date,
        entryId: 'entry',
      }) as never,
    );
    await view.clickSend();
    expect(refusal(view)).toBe(
      copy.Review.recordRefused.replace('{message}', copy.Review.recordConflict),
    );
    expect(pendingReviewSend(view.session.sessionId)).toBeNull();
  },
);

it('retries only the record while storage is down, then ends it once the record is refused', async () => {
  const view = await steering();
  view.addSessionEntry.mockResolvedValueOnce({
    ok: false,
    error: 'storage_unavailable',
    message: 'offline',
  } as never);
  await view.clickSend();
  expect(view.container.textContent).toContain('Review.recordUnfinished');
  expect(refusal(view)).toBeUndefined();
  view.addSessionEntry.mockResolvedValueOnce({
    ok: false,
    error: 'not_found',
    message: 'The session is gone.',
  } as never);
  await view.clickSend();
  expect(refusal(view)).toBe('Review.recordRefused');
  expect(pendingReviewSend(view.session.sessionId)).toBeNull();
  expect(view.sendCommand).toHaveBeenCalledTimes(1);
  expect(view.recordFeedback).toHaveBeenCalledTimes(1);
  expect(view.addSessionEntry).toHaveBeenCalledTimes(2);
});

it('lets go of a request the server refused outright and keeps the drafts for another', async () => {
  const view = await steering();
  view.sendCommand.mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'The run is gone.'));
  await view.clickSend();
  expect(view.container.textContent).toContain('The run is gone.');
  expect(view.comments()[0]?.state).toBe('draft');
  await view.render([run('latest')]);
  await view.clickSend();
  expect(view.startRun).toHaveBeenCalledTimes(1);
});

const draftRow = (view: { container: HTMLElement }, id: string) =>
  view.container.querySelector<HTMLElement>(`[data-comment="${id}"]`);
const removeDraft = (view: { container: HTMLElement }, id: string) =>
  act(async () => {
    const button = draftRow(view, id)?.querySelector<HTMLButtonElement>(
      'button[aria-label="Review.deleteDraft"]',
    );
    button?.focus();
    button?.click();
  });

it('moves the focus to the next draft, then the previous one, then the request field', async () => {
  const request = { note: '', onNote: vi.fn(), onCancel: vi.fn(), onSent: async () => {} };
  const view = await mount();
  view.addDraft('comment_2');
  view.addDraft('comment_3');
  await view.render(undefined, request);
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = function () {
    scrolled(this);
  };
  await removeDraft(view, 'comment_2');
  expect(document.activeElement).toBe(draftRow(view, 'comment_3'));
  expect(scrolled).toHaveBeenLastCalledWith(document.activeElement);
  await removeDraft(view, 'comment_3');
  expect(document.activeElement).toBe(draftRow(view, 'comment_1'));
  await removeDraft(view, 'comment_1');
  expect(draftRow(view, 'comment_1')).toBeNull();
  expect(document.activeElement).toBe(view.container.querySelector('textarea'));
});

it('keeps a draft that could not be deleted, says so beside it and leaves the action', async () => {
  const view = await mount();
  view.addDraft();
  await view.render();
  view.setCommentState.mockRejectedValueOnce(new Error('offline'));
  await removeDraft(view, 'comment_1');
  const row = draftRow(view, 'comment_1');
  expect(row?.querySelector('[role="alert"]')?.textContent).toBe('Review.deleteFailed');
  expect(row?.contains(document.activeElement)).toBe(true);
  await removeDraft(view, 'comment_1');
  expect(draftRow(view, 'comment_1')).toBeNull();
});

it('keeps a sent comment open and says its status was not updated', async () => {
  const view = await mount();
  await view.clickSend();
  view.setCommentState.mockRejectedValueOnce(new Error('offline'));
  const button = [...view.container.querySelectorAll('button')].find(
    (item) => item.textContent === 'Review.markAddressed',
  );
  await act(async () => button?.click());
  expect(refusal(view)).toBe('Review.stateFailed');
  expect(view.comments()[0]?.state).toBe('submitted');
});

it('returns to the request field once the send is confirmed', async () => {
  const onSent = vi.fn(async () => {});
  const request = { note: 'Again.', onNote: vi.fn(), onCancel: vi.fn(), onSent };
  const view = await mount();
  await view.render(undefined, request, []);
  await view.clickSend();
  expect(onSent).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(view.container.querySelector('textarea'));
});

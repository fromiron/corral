import type { InboxItemView } from '@corral/client';
import { expect, it, vi } from 'vitest';
import {
  completionBody,
  inboxNotificationTargets,
  notificationDestination,
  presentRunCompletion,
} from './notifications.ts';

const decision: InboxItemView = {
  kind: 'decision',
  sessionId: 'session_a',
  runId: 'run_a',
  sessionTitle: 'Private title',
  detail: 'Private body',
};
const session: { sessionId: string; projectId: string; archivedAt: string | null } = {
  sessionId: 'session_a',
  projectId: 'project_a',
  archivedAt: null,
};

it('inbox targets exclude private text and detect equal-count replacements without duplicates', () => {
  const first = inboxNotificationTargets([decision, decision]);
  expect(first).toEqual([{ kind: 'decision', sessionId: 'session_a', runId: 'run_a' }]);
  expect(inboxNotificationTargets([decision], first)).toEqual([]);
  expect(inboxNotificationTargets([{ ...decision, runId: 'run_b' }], first)).toEqual([
    { kind: 'decision', sessionId: 'session_a', runId: 'run_b' },
  ]);
});

it('a live notification opens its exact run or review, never the latest run', async () => {
  const source = { getSession: vi.fn(async () => session), inbox: vi.fn(async () => [decision]) };
  // A decision opens that run's response area, not just the run.
  expect(await notificationDestination(decision, source)).toBe(
    '/sessions/session_a?panel=run&view=run&run=run_a&respond=true',
  );
  const review = { ...decision, kind: 'unreviewed' as const, runId: null };
  source.inbox.mockResolvedValue([review]);
  expect(await notificationDestination(review, source)).toBe('/sessions/session_a/review');
  // A failed check opens that review's Checks view.
  const check = { ...decision, kind: 'check_failed' as const, runId: null };
  source.inbox.mockResolvedValue([check]);
  expect(await notificationDestination(check, source)).toBe('/sessions/session_a?panel=checks');
  // A PR item opens the session's Changes tab (features/pull-requests.md).
  const pullRequest = { ...decision, kind: 'pull_request' as const, runId: null };
  source.inbox.mockResolvedValue([pullRequest]);
  expect(await notificationDestination(pullRequest, source)).toBe(
    '/sessions/session_a?panel=changes',
  );
});

it('deleted, archived, resolved or mismatched notification targets cannot navigate', async () => {
  const source = {
    getSession: vi.fn(async (): Promise<typeof session | null> => session),
    inbox: vi.fn(async (): Promise<InboxItemView[]> => [decision]),
  };
  expect(await notificationDestination({ ...decision, runId: 'run_other' }, source)).toBeNull();
  source.inbox.mockResolvedValue([]);
  expect(await notificationDestination(decision, source)).toBeNull();
  source.getSession.mockResolvedValue(null);
  expect(await notificationDestination(decision, source)).toBeNull();
  source.getSession.mockResolvedValue({ ...session, archivedAt: 'now' });
  expect(await notificationDestination(decision, source)).toBeNull();
});

it('opens only the exact still-uncertain terminal and keeps two terminal identities separate', async () => {
  const terminal = {
    ...decision,
    kind: 'uncertain_terminal' as const,
    runId: null,
    terminalId: 'terminal_a',
  };
  const source = { getSession: vi.fn(async () => session), inbox: vi.fn(async () => [terminal]) };
  expect(inboxNotificationTargets([terminal, { ...terminal, terminalId: 'terminal_b' }])).toEqual([
    { kind: 'uncertain_terminal', sessionId: 'session_a', runId: null, terminalId: 'terminal_a' },
    { kind: 'uncertain_terminal', sessionId: 'session_a', runId: null, terminalId: 'terminal_b' },
  ]);
  expect(await notificationDestination(terminal, source)).toBe(
    '/sessions/session_a?panel=terminal&terminal=terminal_a',
  );
  expect(
    await notificationDestination({ ...terminal, terminalId: 'terminal_other' }, source),
  ).toBeNull();
  expect(await notificationDestination({ ...terminal, terminalId: undefined }, source)).toBeNull();
  source.inbox.mockResolvedValue([]);
  expect(await notificationDestination(terminal, source)).toBeNull();
});

it('an advice target names its execution row, and only an advice carries one', async () => {
  const advice: InboxItemView = {
    kind: 'advice',
    sessionId: 'session_a',
    sessionTitle: 'Private title',
    runId: 'run_a',
    executionId: 'exec_a',
    severity: 'concern',
    detail: 'Private advice',
  };
  const other = { ...advice, executionId: 'exec_b' };
  const targets = inboxNotificationTargets([advice, other, { ...decision, executionId: 'exec_a' }]);
  expect(targets).toEqual([
    { kind: 'advice', sessionId: 'session_a', runId: 'run_a', executionId: 'exec_a' },
    { kind: 'advice', sessionId: 'session_a', runId: 'run_a', executionId: 'exec_b' },
    { kind: 'decision', sessionId: 'session_a', runId: 'run_a' },
  ]);
  const [first, second] = targets;
  if (!first || !second) throw new Error('targets');
  const source = { getSession: vi.fn(async () => session), inbox: vi.fn(async () => [advice]) };
  // The conversation's row of its run, with that row's advice open (features/inbox.md).
  expect(await notificationDestination(first, source)).toBe('/sessions/session_a?advice=run_a');
  // That row's advice is no longer listed: the notification leads nowhere.
  expect(await notificationDestination(second, source)).toBeNull();
});

it('opens the conversation from a completion even when there is no inbox item', async () => {
  const source = { getSession: vi.fn(async () => session), inbox: vi.fn(async () => []) };
  expect(
    await notificationDestination(
      { kind: 'completion', sessionId: 'session_a', runId: 'run_a' },
      source,
    ),
  ).toBe('/sessions/session_a');
  expect(source.inbox).not.toHaveBeenCalled();
});

it('presents success and failure with the conversation title, a silent OS alert and only the selected cue', async () => {
  const events: {
    title: string;
    options: NotificationOptions;
    close: ReturnType<typeof vi.fn>;
    onclick: (() => void) | null;
  }[] = [];
  vi.stubGlobal(
    'Notification',
    class {
      static permission = 'granted';
      onclick: (() => void) | null = null;
      close = vi.fn();
      title: string;
      options: NotificationOptions;
      constructor(title: string, options: NotificationOptions) {
        this.title = title;
        this.options = options;
        events.push(this);
      }
    },
  );
  let focused = false;
  const play = vi.fn(),
    open = vi.fn(),
    native = vi.fn(async () => true);
  const labels = { succeeded: 'Run finished', failed: 'Run failed' };
  const surface = { labels, name: async () => 'Design review', focused: () => focused, play, open };
  const success = { sessionId: 'session_one', runId: 'run_one', outcome: 'succeeded' } as const;
  const failure = { ...success, runId: 'run_two', outcome: 'failed' } as const;
  try {
    await presentRunCompletion(success, 'off', surface);
    expect(events).toHaveLength(0);
    expect(play).not.toHaveBeenCalled();
    await presentRunCompletion(success, 'notifications', surface);
    expect(events[0]).toMatchObject({
      title: 'Run finished',
      options: { body: 'Design review', silent: true },
    });
    expect(play).not.toHaveBeenCalled();
    events[0]!.onclick?.();
    expect(open).toHaveBeenCalledWith({
      kind: 'completion',
      sessionId: 'session_one',
      runId: 'run_one',
    });
    await presentRunCompletion(failure, 'notifications-and-sound', { ...surface, native });
    expect(native).toHaveBeenCalledWith('Run failed', 'Design review', {
      kind: 'completion',
      sessionId: 'session_one',
      runId: 'run_two',
    });
    expect(play).toHaveBeenCalledWith('failed');
    focused = true;
    await presentRunCompletion(success, 'notifications-and-sound', surface);
    expect(events).toHaveLength(1);
    expect(play).toHaveBeenCalledWith('succeeded');
    focused = false;
    await presentRunCompletion(failure, 'sound', surface);
    expect(events).toHaveLength(1);
    expect(play).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('uses the project name if the title is missing or a local path, and never uses a raw ID as the notification body', () => {
  for (const title of [
    '',
    'session_a',
    'Edit `/private/source`',
    'C:/private/notes',
    '/home/person/private',
    'file:///home/person/private',
    'Open C:\\private\\notes.txt',
  ]) {
    expect(completionBody({ ...session, title }, 'Design')).toBe('Design');
  }
  expect(completionBody({ ...session, title: 'Design review' }, 'Design')).toBe('Design review');
  expect(completionBody({ ...session, title: '' }, 'project_a')).toBeNull();
});

// @vitest-environment jsdom
import type { NeedsYouItem } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import {
  completionBody,
  inboxNotificationTargets,
  notificationDestination,
  presentRunCompletion,
} from './notifications.ts';
import { bundleCheck, resultBundle } from './runResult.fixture.ts';

const decision: NeedsYouItem = {
  projectId: 'project_a',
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
  const writes = { ...decision, kind: 'uncertain_write' as const, runId: null, detail: '2' };
  source.inbox.mockResolvedValue([writes]);
  expect(await notificationDestination(writes, source)).toBe('/sessions/session_a/review');
});

it('deleted, archived, resolved or mismatched notification targets cannot navigate', async () => {
  const source = {
    getSession: vi.fn(async (): Promise<typeof session | null> => session),
    inbox: vi.fn(async (): Promise<NeedsYouItem[]> => [decision]),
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

it('opens the conversation from a completion even when there is no inbox item', async () => {
  const source = { getSession: vi.fn(async () => session), inbox: vi.fn(async () => []) };
  expect(
    await notificationDestination(
      { kind: 'completion', sessionId: 'session_a', runId: 'run_a' },
      source,
    ),
  ).toBe('/sessions/session_a');
  expect(
    await notificationDestination(
      { kind: 'completion', sessionId: 'session_a', runId: null, roundId: 'refused' },
      source,
    ),
  ).toBe('/sessions/session_a');
  expect(source.inbox).not.toHaveBeenCalled();
});

const brief = {
  kind: 'completion',
  sessionId: session.sessionId,
  runId: 'run_a',
  destination: 'brief',
} as const;
const copy = {
  sessionId: session.sessionId,
  projectId: session.projectId,
  hostId: 'host',
  bindingId: 'binding',
  copyGeneration: 1,
};

it('opens a late completion with only its own recorded review, without a file in the address', async () => {
  const run = resultBundle({
    sessionId: session.sessionId,
    runId: brief.runId,
    target: copy,
    checks: [bundleCheck('private check', 'fail')],
    observedCommands: [
      {
        operationId: 'check_1',
        outcome: 'exited',
        exitCode: 0,
        signal: null,
        durationMs: 20,
        endedAt: '2026-12-01T00:00:00.000Z',
        changedDuring: false,
        differsFromEnd: false,
        display: 'pnpm test',
        cwd: '.',
        kind: 'test',
        registrationCandidate: { name: 'test', argv: ['pnpm', 'test'] },
        earlier: [],
        truncated: false,
      },
    ],
    observedCommandsTruncated: true,
    source: 'pr_review',
    reviewComparison: {
      baseTree: 'a'.repeat(40),
      headTree: 'b'.repeat(40),
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      mergeBase: '3'.repeat(40),
    },
  });
  const source = {
    getSession: async () => ({ ...session, readState: { latestRunId: 'newer' } }),
    runResultBundle: vi.fn(async () => run),
    inbox: vi.fn(async () => []),
  };
  expect(await notificationDestination(brief, source)).toEqual({
    href: '/sessions/session_a?panel=changes&review=true&scope=run&runId=run_a',
    opening: {
      sessionId: session.sessionId,
      runId: brief.runId,
      from: 'a'.repeat(40),
      to: 'b'.repeat(40),
      recorded: {
        from: 'a'.repeat(40),
        to: 'b'.repeat(40),
        files: run.changes.kind === 'snapshot' ? run.changes.files : [],
        unavailable: null,
      },
      notice: null,
      evidence: true,
      checks: run.checks,
      checkQueue: run.checkQueue,
      criteria: run.criteria,
      target: copy,
      observedCommands: run.observedCommands,
      observedCommandsTruncated: true,
    },
  });
  expect(source.runResultBundle.mock.calls).toEqual([['session_a', 'run_a', { scope: 'run' }]]);
  expect(source.inbox).not.toHaveBeenCalled();
});

it('keeps direct and missing comparisons on the exact run and refuses unrelated or cancelled evidence', async () => {
  const run = resultBundle({ sessionId: session.sessionId, runId: brief.runId });
  const source = {
    getSession: vi.fn(async () => session),
    runResultBundle: vi.fn(async () => run),
    inbox: vi.fn(async () => []),
  };
  for (const recorded of [
    resultBundle({ ...run, source: 'direct', status: 'failed' }),
    resultBundle({
      ...run,
      source: 'none',
      changes: { kind: 'unavailable', reason: 'no_workspace' },
    }),
    resultBundle({
      ...run,
      target: copy,
      changes: { kind: 'unavailable', reason: 'copy_replaced' },
    }),
  ]) {
    source.runResultBundle.mockResolvedValueOnce(recorded);
    expect(await notificationDestination(brief, source)).toEqual({
      href: '/sessions/session_a?panel=run&view=run&run=run_a',
    });
  }
  for (const unrelated of [
    resultBundle({ ...run, runId: 'newer' }),
    resultBundle({ ...run, sessionId: 'foreign' }),
    resultBundle({ ...run, target: { ...copy, projectId: 'other' } }),
    resultBundle({ ...run, target: { ...copy, sessionId: 'foreign' } }),
    resultBundle({ ...run, status: 'cancelled' }),
    resultBundle({ ...run, status: 'interrupted' }),
  ]) {
    source.runResultBundle.mockResolvedValueOnce(unrelated);
    expect(await notificationDestination(brief, source)).toBeNull();
  }
  expect(
    await notificationDestination(brief, { getSession: source.getSession, inbox: source.inbox }),
  ).toBeNull();
  source.getSession.mockResolvedValueOnce({ ...session, archivedAt: 'later' });
  source.runResultBundle.mockClear();
  expect(await notificationDestination(brief, source)).toBeNull();
  expect(source.runResultBundle).not.toHaveBeenCalled();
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
  const failure = {
    ...success,
    runId: 'run_two',
    outcome: 'failed',
    destination: 'brief',
  } as const;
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
      destination: 'brief',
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
    await presentRunCompletion(
      { ...success, outcome: 'failed', runId: null, roundId: 'question' },
      'notifications',
      {
        ...surface,
        native,
      },
    );
    expect(native).toHaveBeenLastCalledWith('Run failed', 'Design review', {
      kind: 'completion',
      sessionId: 'session_one',
      runId: null,
      roundId: 'question',
    });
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
  expect(completionBody({ ...session, title: 'run_a' }, 'Design', decision)).toBe('Design');
  expect(
    completionBody({ ...session, title: 'round_a' }, 'project_a', {
      kind: 'completion',
      sessionId: session.sessionId,
      runId: null,
      roundId: 'round_a',
    }),
  ).toBeNull();
});

it('shows only safe background completions in the foreground, independently of OS sounds', async () => {
  const add = vi.fn(),
    native = vi.fn(async () => true),
    play = vi.fn();
  let path = '/sessions/session_a';
  const surface = {
    labels: { succeeded: 'Done', failed: 'Failed' },
    name: async () => '',
    focused: () => true,
    play,
    native,
    open: vi.fn(),
    toast: {
      add,
      pathname: () => path,
      activate: vi.fn(),
      actionLabel: 'Open conversation',
      briefLabel: 'View Brief',
    },
  };
  const fact = { sessionId: 'session_a', runId: 'run_a', outcome: 'succeeded' } as const;
  for (path of [
    '/sessions/session_a',
    '/sessions/session_a/review',
    '/sessions/session_a/more/nested',
  ])
    await presentRunCompletion(fact, 'off', surface);
  expect(add).not.toHaveBeenCalled();
  for (path of ['/inbox', '/issues', '/library/skills', '/sessions/session_ab'])
    await presentRunCompletion(fact, 'off', surface);
  expect(add).toHaveBeenCalledTimes(4);
  expect(add.mock.calls[0]![0]).toMatchObject({ type: 'success', title: 'Done' });
  expect(add.mock.calls[0]![0].description).toBeUndefined();
  expect(play).not.toHaveBeenCalled();
  await presentRunCompletion({ ...fact, destination: 'brief' }, 'off', surface);
  expect(add.mock.lastCall?.[0].actionLabel).toBe('View Brief');
  await add.mock.lastCall?.[0].onAction();
  expect(surface.toast.activate).toHaveBeenCalledWith(brief);
  await presentRunCompletion(
    { ...fact, runId: null, roundId: 'round_a', outcome: 'failed' },
    'notifications-and-sound',
    surface,
  );
  expect(add).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: 'error',
      title: 'Failed',
      actionLabel: 'Open conversation',
    }),
  );
  expect(native).not.toHaveBeenCalled();
  expect(play.mock.calls).toEqual([['failed']]);
});

it('rechecks the destination, focus, dialog, preference and workspace after resolving a name without changing channels', async () => {
  const { changePreferences } = await import('./preferences.ts');
  const fact = { sessionId: 'session_a', runId: 'run_a', outcome: 'succeeded' } as const;
  const add = vi.fn(),
    native = vi.fn(async () => true);
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'alertdialog');
  const state = { path: '/issues', focused: true, current: true };
  const surface = {
    labels: { succeeded: 'Done', failed: 'Failed' },
    name: async () => 'Safe',
    focused: () => state.focused,
    current: () => state.current,
    play: vi.fn(),
    native,
    open: vi.fn(),
    toast: { add, pathname: () => state.path, activate: vi.fn(), actionLabel: 'Open conversation' },
  };
  try {
    for (const change of [
      () => {
        state.path = '/sessions/session_a/review';
      },
      () => {
        state.focused = false;
      },
      () => {
        state.current = false;
      },
      () => document.body.append(dialog),
      () => changePreferences({ inAppNotifications: false }),
    ]) {
      const pending = presentRunCompletion(fact, 'notifications', surface);
      change();
      await pending;
      dialog.remove();
      Object.assign(state, { path: '/issues', focused: true, current: true });
    }
    changePreferences({ inAppNotifications: true });
    state.focused = false;
    const background = presentRunCompletion(fact, 'notifications', surface);
    state.focused = true;
    await background;
    expect(native).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    await presentRunCompletion(fact, 'notifications', surface);
    expect(add).toHaveBeenCalledOnce();
  } finally {
    dialog.remove();
    changePreferences({ inAppNotifications: true });
  }
});

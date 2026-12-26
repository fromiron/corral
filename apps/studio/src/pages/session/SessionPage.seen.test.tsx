// @vitest-environment jsdom
import { MeetingService, type RunSummary } from '@corral/core';
import { FakeClock } from '@corral/testkit';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { demoConversationSignals } from '../../demo/conversation-signals.ts';
import { readDraft } from '../../workbench/sessionDraft.ts';
import {
  createShellWorld,
  type MountedShell,
  mountShell,
  type ShellWorld,
  settle,
  stubBrowser,
  WIDE,
} from './sessionShell.fixture.tsx';

vi.setConfig({ testTimeout: 20_000 });

const cleanups: (() => Promise<void> | void)[] = [];
beforeEach(() => {
  cleanups.push(stubBrowser());
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(world: ShellWorld, address: string): Promise<MountedShell> {
  const shell = await mountShell(world, [address], { width: WIDE });
  cleanups.push(() => shell.unmount());
  await settle();
  return shell;
}

async function until(check: () => boolean | Promise<boolean>, ms = 4000) {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
}

const seen = async (world: ShellWorld) =>
  (await world.services.repository.getSession(world.sessionId))?.readState;

it('entering a conversation writes when, and a run that ends while it is open becomes the seen run', async () => {
  const world = await createShellWorld();
  const runId = await world.startRun();
  await world.working(runId, 1);
  const before = Date.now();
  await open(world, `/sessions/${world.sessionId}`);
  await until(async () => (await seen(world))?.openedAt != null);
  const entered = await seen(world);
  expect(Date.parse(entered?.openedAt ?? '')).toBeGreaterThanOrEqual(before - 1000);
  // Still running: nothing is seen yet (counterexample).
  expect(entered?.seenRunId ?? null).toBeNull();

  await world.releaseReplies();
  await world.runReaches(runId, ['succeeded']);
  await until(async () => (await seen(world))?.seenRunId === runId);
  expect((await seen(world))?.seenRunId).toBe(runId);
});

it('a run that ended before the entry is seen once the run list answers', async () => {
  const world = await createShellWorld({ holds: () => false });
  const runId = await world.startRun();
  await world.runReaches(runId, ['succeeded']);
  await open(world, `/sessions/${world.sessionId}`);
  await until(async () => (await seen(world))?.seenRunId === runId);
  expect((await seen(world))?.seenRunId).toBe(runId);
});

it('a run that ends while open is seen from its live record, before the run list says so', async () => {
  const world = await createShellWorld();
  const runId = await world.startRun();
  await world.working(runId, 1);
  await open(world, `/sessions/${world.sessionId}`);
  await until(async () => (await seen(world))?.openedAt != null);
  const release = world.holdListings();
  try {
    await world.releaseReplies();
    await world.runReaches(runId, ['succeeded']);
    await until(async () => (await seen(world))?.seenRunId === runId);
    expect((await seen(world))?.seenRunId).toBe(runId);
  } finally {
    release();
  }
});

it('marks a foreground meeting opened and reads a participant Run when its answer appears', async () => {
  const world = await createShellWorld();
  const config = {
    version: 1 as const,
    participants: ['writer', 'reader'].map((name) => ({
      participantId: name,
      name,
      prompt: '',
      modelProfile: 'mock',
    })),
    secretary: { modelProfile: 'mock' },
  };
  const meeting = await world.services.repository.createSession({
    projectId: world.projectId,
    title: 'Meeting',
    meeting: config,
  });
  if (!meeting.ok) throw new Error(meeting.message);
  const { sessionId } = meeting.session;
  const meetings = new MeetingService({
    repository: world.services.repository,
    transport: world.transport,
    clock: new FakeClock(),
    newRoundId: () => 'round_read',
    random: () => 0,
  });
  world.services.meetings.view = (id) => meetings.view(id);
  const sent = await meetings.send(sessionId, {
    kind: 'message',
    mode: 'mock',
    commandId: 'meeting_read',
    text: 'One answer',
    mentions: ['writer'],
  });
  expect(sent.ok).toBe(true);
  const round = await meetings.view(sessionId);
  const runId = round?.rounds[0]?.answers[0]?.runId;
  if (!runId) throw new Error('Participant Run did not start');
  await world.working(runId, 1);
  const read = async () => (await world.services.repository.getSession(sessionId))?.readState;
  vi.mocked(document.hasFocus).mockReturnValue(false);
  await open(world, `/sessions/${sessionId}`);
  expect((await read())?.openedAt).toBeNull();
  vi.mocked(document.hasFocus).mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await until(async () => (await read())?.openedAt != null);
  expect((await read())?.openedAt).toEqual(expect.any(String));
  expect((await read())?.seenRunId).toBeNull();
  await world.releaseReplies();
  await world.runReaches(runId, ['succeeded']);
  await until(async () => (await read())?.seenRunId === runId);
  expect((await read())?.seenRunId).toBe(runId);
  expect((await seen(world))?.openedAt).toBeNull();
});

it('counts the meeting outcome once in demo memory even after a failed verification', async () => {
  const world = await createShellWorld({ holds: () => false });
  const { repository, workspaces } = world.services;
  const result = await repository.createSession({
    projectId: world.projectId,
    title: 'Meeting',
    meeting: {
      version: 1,
      participants: [
        { participantId: 'first', name: 'First', modelProfile: 'model-a', prompt: '' },
        { participantId: 'second', name: 'Second', modelProfile: 'model-b', prompt: '' },
      ],
      secretary: { modelProfile: 'model-a' },
    },
  });
  if (!result.ok) throw new Error(result.message);
  const { sessionId } = result.session;
  let id = 0;
  const meetings = new MeetingService({
    repository,
    transport: world.transport,
    clock: new FakeClock(),
    newRoundId: () => `round_${++id}`,
    random: () => 0,
  });
  await workspaces!.setRunNotificationMode('sound', 0);
  const start = await workspaces!.runCompletions();
  await meetings.send(sessionId, {
    kind: 'message',
    mode: 'mock',
    commandId: 'joint',
    text: 'Review.',
    collaboration: 'verify',
  });
  await meetings.idle(sessionId);
  const answer = (await meetings.view(sessionId))!.rounds.at(-1)!.answers[0]!;
  expect(answer.status).toBe('failed');
  expect((await workspaces!.runCompletions(start.cursor)).facts).toEqual([
    { sessionId, runId: answer.runId, outcome: 'failed' },
  ]);
  expect(await repository.getSession(sessionId)).toMatchObject({
    collaborationStatus: 'failed',
    readState: { latestRunId: answer.runId, unread: true },
  });
});

it('answers the desktop and web completion contract in demo memory and keeps the sidebar watermark separate from polling', async () => {
  const world = await createShellWorld({ holds: () => false }),
    api = world.services.workspaces!;
  expect(await api.runNotificationSettings()).toEqual({ mode: 'off', revision: 0 });
  expect(await api.setRunNotificationMode('sound', 0)).toEqual({ mode: 'sound', revision: 1 });
  const before = await api.runCompletions();
  const runId = await world.startRun();
  await world.runReaches(runId, ['succeeded']);
  const page = await api.runCompletions(before.cursor);
  expect(page.facts).toEqual([{ sessionId: world.sessionId, runId, outcome: 'succeeded' }]);
  expect((await api.runCompletions(page.cursor)).facts).toEqual([]);
  expect(
    (await api.sessionSidebar()).find((row) => row.sessionId === world.sessionId)?.readState.unread,
  ).toBe(true);
  expect(await api.markSessionOpened(world.sessionId, runId)).toMatchObject({
    seenRunId: runId,
    unread: false,
  });
});

it('keeps an explicitly unread open demo conversation unread until re-entry, and undoes its settle at its row revision', async () => {
  const world = await createShellWorld({ holds: () => false }),
    api = world.services.workspaces!,
    id = world.sessionId;
  const runId = await world.startRun();
  await world.runReaches(runId, ['succeeded']);
  const shell = await open(world, `/sessions/${id}`);
  await until(async () => (await seen(world))?.seenRunId === runId);
  expect(await api.markSessionUnread(id, runId)).toMatchObject({ unread: true });
  await settle();
  expect((await seen(world))?.unread).toBe(true);
  const uri = await world.createConversation('Elsewhere');
  await act(async () => {
    await shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: uri } });
  });
  await act(async () => {
    await shell.router.navigate({ to: '/sessions/$sessionId', params: { sessionId: id } });
  });
  await until(async () => (await seen(world))?.unread === false);
  expect((await seen(world))?.unread).toBe(false);
  const before = await world.services.repository.getSession(id);
  const result = await api.settleSession(id, { settled: true, expectedRevision: before!.revision });
  expect(await api.sessionTriage()).toContainEqual(
    expect.objectContaining({ sessionId: id, triage: expect.objectContaining({ settled: true }) }),
  );
  expect((await world.services.repository.getSession(id))?.triage?.settled).toBe(true);
  expect(await api.undoSessionSettle(id, result.undoRevision!)).toMatchObject({ triage: null });
  expect((await world.services.repository.getSession(id))?.triage).toBeUndefined();
  await expect(api.undoSessionSettle(id, result.undoRevision!)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
});

it('demo restores the previous pin and triage once and refuses stale updates and undo', async () => {
  const { services, sessionId: id, projectId } = await createShellWorld();
  const { repository } = services;
  const api = services.workspaces!;
  const revision = (await repository.getSession(id))!.revision;
  const first = await api.settleSession(id, { settled: true, expectedRevision: revision });
  expect(
    (await repository.updateSession(id, { pinned: true, expectedRevision: revision })).ok,
  ).toBe(false);
  expect((await repository.getSession(id))?.triage?.settled).toBe(true);
  const pin = await repository.updateSession(id, {
    pinned: true,
    expectedRevision: first.undoRevision!,
  });
  const active = {
    settled: false,
    reason: 'manual',
    settledAt: first.settledAt,
    resurfaced: { reason: 'manual' },
  };
  expect(pin).toMatchObject({ ok: true, session: { pinned: true, triage: active } });
  expect(await repository.listSessions(projectId)).toMatchObject([
    { pinned: true, triage: active },
  ]);
  const token = await api.settleSession(id, { settled: true, expectedRevision: revision + 2 });
  expect(await repository.getSession(id)).toMatchObject({
    revision: revision + 3,
    pinned: false,
    triage: { settled: true },
  });
  await api.undoSessionSettle(id, token.undoRevision!);
  expect(await repository.getSession(id)).toMatchObject({
    revision: revision + 4,
    pinned: true,
    triage: active,
  });
  await expect(api.undoSessionSettle(id, token.undoRevision!)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
  const again = await api.settleSession(id, { settled: true, expectedRevision: revision + 4 });
  await repository.updateSession(id, { title: 'Renamed', expectedRevision: again.undoRevision! });
  await expect(api.undoSessionSettle(id, again.undoRevision!)).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  });
});

function openConversationAction(toast: Element) {
  const action = [...toast.querySelectorAll('button')].find((button) =>
    button.textContent.endsWith('Open conversation'),
  );
  if (!action) throw new Error('Missing Open conversation action');
  return action;
}

it('keeps composer focus, F6 and unread state through a toast, then opens the next completion in-app with the draft intact', async () => {
  const world = await createShellWorld({ holds: () => false });
  const here = await world.createConversation('Current');
  const shell = await open(world, `/sessions/${here}`);
  const composer = document.querySelector<HTMLTextAreaElement>('[data-composer-input]')!;
  const toast = () =>
    document.querySelector<HTMLElement>('[role="group"][data-type="success"]:not([hidden])');
  const complete = async () => {
    await act(async () => {
      const id = await world.startRun();
      await world.runReaches(id, ['succeeded']);
      window.dispatchEvent(new Event('online'));
    });
    await until(() => !!toast(), 2200);
    expect(toast()?.textContent).toContain('Run finished');
    expect(toast()?.textContent).not.toContain('Request');
  };
  await act(async () => {
    composer.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      composer,
      'Unsent draft',
    );
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await complete();
  expect(document.activeElement).toBe(composer);
  expect((await seen(world))?.unread).toBe(true);
  const reachedWindow = vi.fn();
  window.addEventListener('keydown', reachedWindow);
  cleanups.push(() => window.removeEventListener('keydown', reachedWindow));
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.closest('[data-focus-region="sidebar"],[data-focus-region="composer"]')
      ? new DOMRect(0, 0, 100, 30)
      : new DOMRect();
  });
  const press = async (shiftKey: boolean) => {
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F6', shiftKey, bubbles: true, cancelable: true }),
      );
    });
  };
  await press(false);
  expect(document.activeElement?.closest('[data-focus-region="sidebar"]')).toBeTruthy();
  await press(true);
  expect(document.activeElement).toBe(composer);
  const close = toast()!.querySelector<HTMLElement>('[aria-label="Close notification"]')!;
  await act(async () => close.focus());
  await press(false);
  expect(document.activeElement?.closest('[data-focus-region="sidebar"]')).toBeTruthy();
  expect(reachedWindow).not.toHaveBeenCalled();
  await press(true);
  await act(async () => close.click());
  expect(toast()).toBeNull();
  expect(shell.router.state.location.pathname).toBe(`/sessions/${here}`);
  expect((await seen(world))?.unread).toBe(true);
  await complete();
  await act(async () => openConversationAction(toast()!).click());
  await settle();
  expect(shell.router.state.location.pathname).toBe(`/sessions/${world.sessionId}`);
  expect(shell.router.state.location.state).not.toHaveProperty('corralEntry', 'outside');
  expect(readDraft(here)).toBe('Unsent draft');
});

it('distinguishes tied demo completions from attention for the same run and skips cancelled and interrupted work', async () => {
  const world = await createShellWorld();
  const { sessionId, projectId, services } = world;
  const runs: RunSummary[] = [];
  const clock = new FakeClock();
  const feed = demoConversationSignals(
    services.repository,
    { ...world.transport, listRuns: async () => runs },
    clock,
  );
  const api = services.workspaces!;
  api.runCompletions = feed.runCompletions;
  let waiting = false;
  api.allInbox = async () =>
    waiting
      ? [
          {
            sessionId,
            projectId,
            kind: 'decision',
            sessionTitle: 'Private',
            runId: 'shared',
            detail: 'Private',
          },
        ]
      : [];
  const poll = async () => {
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await settle();
  };
  const add = (runId: string, status: RunSummary['status']) =>
    runs.unshift({
      sessionId,
      projectId,
      runId,
      status,
      requestId: runId,
      round: 1,
      startedAt: clock.nowIso(),
    });
  add('old', 'succeeded');
  const shell = await open(world, '/library/skills');
  const alerts = () =>
    [...document.querySelectorAll('[role="group"][data-type]:not([hidden])')]
      .map((node) => node.getAttribute('data-type'))
      .sort();
  expect(alerts()).toEqual([]);
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  document.body.append(dialog);
  try {
    add('under-dialog', 'failed');
    await poll();
  } finally {
    dialog.remove();
  }
  vi.mocked(document.hasFocus).mockReturnValue(false);
  add('away', 'succeeded');
  await poll();
  vi.mocked(document.hasFocus).mockReturnValue(true);
  await poll();
  expect(alerts()).toEqual([]);
  waiting = true;
  add('cancel', 'cancelled');
  add('stop', 'interrupted');
  await poll();
  expect(alerts()).toEqual(['attention']);
  add('shared', 'succeeded');
  await poll();
  add('another', 'failed');
  await poll();
  await poll();
  expect(alerts()).toEqual(['attention', 'error', 'success']);
  const success = openConversationAction(document.querySelector('[data-type="success"]')!);
  const session = await services.repository.getSession(sessionId);
  await act(async () => {
    await services.repository.updateSession(sessionId, {
      archived: true,
      expectedRevision: session!.revision,
    });
    success.click();
  });
  await settle();
  expect(alerts()).toEqual(['attention', 'error']);
  expect(shell.router.state.location.pathname).toBe('/library/skills');
});

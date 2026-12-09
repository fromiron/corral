// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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

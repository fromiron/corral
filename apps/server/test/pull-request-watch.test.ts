import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PR_BODY_SETTINGS,
  OBSERVATION_KEYS,
  PR_BLOCK_START,
  type PrBlockInput,
  type PrBodySettings,
  PullRequestWakeEvent,
  type RunResultBundle,
} from '@corral/contracts';
import {
  emptyProjection,
  type NewSessionEntry,
  renderPrBlock,
  type SessionResult,
  type WorkSession,
} from '@corral/core';
import {
  type Db,
  openDatabase,
  SqliteCorralRepository,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import { FakeClock, Gate, runSnapshot } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { PrBlockInputs } from '../src/pull-requests/block-inputs.ts';
import { PrBodyWriter } from '../src/pull-requests/body.ts';
import type { RecordedChecks } from '../src/pull-requests/evidence.ts';
import type { GhResult } from '../src/pull-requests/gh.ts';
import {
  PullRequestWatcher,
  type PullRequestWatcherDeps,
  readWatchedPullRequest,
  type WatchedPr,
} from '../src/pull-requests/watch.ts';
import { SessionSearch } from '../src/session-search.ts';
import { SessionTriage } from '../src/session-triage.ts';
import { drawn, scriptedBlock } from './fixtures/pr-block.ts';

// docs/specs/features/pull-requests.md 감시·깨우기·확인 필요, with a real store and fake timers.

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const START = { choice: { modelProfile: 'model-a' }, mode: 'mock' } as const;

function pr(overrides: Partial<WatchedPr> = {}): WatchedPr {
  return {
    number: 12,
    url: 'https://github.com/acme/widgets/pull/12',
    state: 'OPEN',
    headRefOid: HEAD_A,
    statusCheckRollup: [],
    reviewDecision: '',
    mergeable: 'MERGEABLE',
    comments: [],
    reviews: [],
    ...overrides,
  };
}
const openOf = (prs: readonly WatchedPr[]) => prs.find((item) => item.state === 'OPEN') ?? null;
const failing = (...names: string[]) =>
  names.map((name) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    detailsUrl: `https://ci/${name}`,
  }));

async function setup(
  options: {
    started?: boolean;
    failSave?: () => boolean;
    read?: () => Promise<boolean>;
    startedFirst?: boolean;
    db?: Db;
    sessionId?: string;
    body?: PullRequestWatcherDeps['body'];
  } = {},
) {
  const db = options.db ?? openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
  });
  let sessionId = options.sessionId;
  if (!sessionId) {
    const created = await repository.createSession({ projectId: 'default', title: 'Login fix' });
    if (!created.ok) throw new Error(created.message);
    sessionId = created.session.sessionId;
  }
  if (options.started !== false) {
    const first = await repository.addSessionEntry(sessionId, {
      intent: 'next',
      state: 'started',
      text: 'Fix the login check',
      start: START as unknown as NewSessionEntry['start'],
    } as NewSessionEntry);
    if (!first.ok) throw new Error(first.message);
  }
  let listed = [pr()];
  let branch: string | null = 'corral/login-fix';
  const contextOf = (on: string) => ({
    branch: on,
    base: 'main',
    repo: 'acme/widgets',
    head: HEAD_A,
    copyGeneration: 1,
  });
  const timers: (() => void)[] = [];
  const queued = vi.fn();
  const watcher: PullRequestWatcher = new PullRequestWatcher({
    db,
    now: () => '2026-11-25T00:00:00.000Z',
    timers: {
      after: (_ms, fn) => {
        timers.push(fn);
        return () => {
          const at = timers.indexOf(fn);
          if (at >= 0) timers.splice(at, 1);
        };
      },
      turn: async () => {},
    },
    getSession: (id) => repository.getSession(id),
    addEntry: (id, entry): Promise<SessionResult> =>
      options.failSave?.()
        ? Promise.resolve({ ok: false, error: 'storage_unavailable', message: 'disk' })
        : repository.addSessionEntry(id, entry),
    dismissEntry: async (id, entryId, reason) => {
      if (options.startedFirst)
        await repository.updateSessionEntry(id, entryId, { state: 'started' });
      const dismissed = await repository.updateSessionEntry(id, entryId, {
        state: 'dismissed',
        dismissal: { by: 'corral', reason },
      });
      return dismissed.ok;
    },
    read: async (id) => {
      if (options.read) return options.read();
      if (branch) await watcher.observe(id, contextOf(branch), listed, 'server', openOf(listed));
    },
    branch: async () => branch,
    queued,
    ...(options.body ? { body: options.body } : {}),
  });
  const sweep = async () => {
    const fire = timers.shift();
    expect(fire, 'a sweep is armed').toBeDefined();
    fire?.();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const wakes = async () =>
    ((await repository.getSession(sessionId)) as WorkSession).entries.filter(
      (entry) => entry.pullRequest,
    );
  return {
    db,
    repository,
    sessionId,
    watcher,
    queued,
    timers,
    sweep,
    wakes,
    set: (next: WatchedPr) => {
      listed = [next];
    },
    move: (to: string | null, prs: WatchedPr[] = []) => {
      branch = to;
      listed = prs;
    },
    watch: () =>
      db
        .prepare('SELECT number, branch, ended_at FROM pull_request_watches WHERE session_id=?')
        .get(sessionId) as { number: number; branch: string; ended_at: string | null },
    screen: (next: WatchedPr) =>
      watcher.observe(
        sessionId,
        contextOf(branch ?? 'corral/login-fix'),
        [next],
        'screen',
        openOf([next]),
      ),
  };
}

it('arms no sweep while nothing is watched', async () => {
  const f = await setup();
  f.watcher.resume();
  expect(f.timers).toHaveLength(0);
});

it('keeps its queued wake on the first background refresh after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-pr-watch-restart-'));
  const path = join(directory, 'state.db');
  let db = openDatabase(path);
  try {
    const initial = await setup({ db, started: false });
    const saved = await initial.repository.addSessionEntry(initial.sessionId, {
      intent: 'queue',
      state: 'queued',
      text: 'Inspect this PR check',
      pullRequest: { number: 12, headSha: HEAD_A },
    });
    if (!saved.ok) throw new Error(saved.message);
    const entry = saved.session.entries[0];
    if (!entry) throw new Error('missing wake request');
    db.prepare(`INSERT INTO pull_request_watches
      (session_id, branch, number, url, base, head_sha, failed_checks_json, conflicting,
        copy_generation,repository,associated_head_sha,remarks_seen,remarks_now,pending_entry,needs,started_at)
      VALUES (?, 'corral/login-fix', 12, ?, 'main', ?, '["test"]', 0, 1, 'acme/widgets', ?, 0, 0, ?, NULL, ?)`).run(
      initial.sessionId,
      pr().url,
      HEAD_A,
      HEAD_A,
      entry.entryId,
      '2026-11-24T00:00:00.000Z',
    );
    initial.watcher.close();
    db.close();

    db = openDatabase(path);
    const watch = db.prepare('SELECT * FROM pull_request_watches WHERE session_id=?');
    expect(watch.get(initial.sessionId)).toMatchObject({
      needs: null,
      copy_generation: 1,
      repository: 'acme/widgets',
    });
    const resumed = await setup({ db, sessionId: initial.sessionId, started: false });
    try {
      resumed.set(pr({ statusCheckRollup: failing('test') }));
      await resumed.watcher.onRunEnded(initial.sessionId);
      expect(watch.get(initial.sessionId)).toMatchObject({
        needs: null,
        pending_entry: entry.entryId,
        started_at: '2026-11-24T00:00:00.000Z',
        copy_generation: 1,
        repository: 'acme/widgets',
        associated_head_sha: HEAD_A,
      });
      const session = await resumed.repository.getSession(initial.sessionId);
      if (!session) throw new Error('missing watched session');
      expect(session.entries).toEqual([entry]);
      expect(readWatchedPullRequest(db, session.sessionId)).toMatchObject({
        number: 12,
        reason: null,
      });
      expect(resumed.watcher.wakeLog(initial.sessionId, 12)).toEqual([]);
    } finally {
      resumed.watcher.close();
    }
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('does not carry a saved watch across repositories when a fork reuses branch and PR number', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-pr-watch-fork-restart-'));
  const path = join(directory, 'state.db');
  let db = openDatabase(path);
  try {
    const initial = await setup({ db, started: false });
    const saved = await initial.repository.addSessionEntry(initial.sessionId, {
      intent: 'queue',
      state: 'queued',
      text: 'Inspect this PR check',
      pullRequest: { number: 12, headSha: HEAD_A },
    });
    if (!saved.ok) throw new Error(saved.message);
    const entry = saved.session.entries[0];
    if (!entry) throw new Error('missing wake request');
    db.prepare(`INSERT INTO pull_request_watches
      (session_id, branch, number, url, base, head_sha, failed_checks_json, conflicting,
        copy_generation,repository,associated_head_sha,remarks_seen,remarks_now,pending_entry,needs,started_at)
      VALUES (?, 'corral/login-fix', 12, ?, 'main', ?, '["test"]', 0, 1, 'acme/widgets', ?, 0, 0, ?, NULL, ?)`).run(
      initial.sessionId,
      'https://github.com/acme/widgets/pull/12',
      HEAD_A,
      HEAD_A,
      entry.entryId,
      '2026-11-24T00:00:00.000Z',
    );
    initial.watcher.close();
    db.close();

    db = openDatabase(path);
    const resumed = await setup({ db, sessionId: initial.sessionId, started: false });
    try {
      await resumed.watcher.observe(
        initial.sessionId,
        {
          branch: 'corral/login-fix',
          base: 'main',
          repo: 'other-team/widgets',
          head: HEAD_A,
          copyGeneration: 1,
        },
        [
          pr({
            url: 'https://github.com/other-team/widgets/pull/12',
            statusCheckRollup: failing('test'),
          }),
        ],
        'server',
      );
      expect(
        db
          .prepare(
            'SELECT needs,pending_entry,repository,url FROM pull_request_watches WHERE session_id=?',
          )
          .get(initial.sessionId),
      ).toEqual({
        needs: null,
        pending_entry: null,
        repository: 'other-team/widgets',
        url: 'https://github.com/other-team/widgets/pull/12',
      });
      const session = await resumed.repository.getSession(initial.sessionId);
      if (!session) throw new Error('missing watched session');
      expect(session.entries[0]).toMatchObject({
        entryId: entry.entryId,
        state: 'dismissed',
        dismissal: { by: 'corral', reason: 'watch_ended' },
      });
      expect(readWatchedPullRequest(db, session.sessionId)).toMatchObject({
        number: 12,
        reason: null,
      });
    } finally {
      resumed.watcher.close();
    }
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('keeps a settled conversation settled across new and replayed PR review observations', async () => {
  const f = await setup({ started: false });
  try {
    const clock = new FakeClock('2026-11-25T00:00:00.000Z');
    const triage = new SessionTriage(f.db, clock);
    const initial = await f.repository.getSession(f.sessionId);
    await f.watcher.onRunEnded(f.sessionId);
    expect(triage.set(f.sessionId, true, initial?.revision ?? -1)).toMatchObject({ ok: true });
    f.set(pr({ mergeable: 'CONFLICTING' }));
    await f.watcher.onRunEnded(f.sessionId);
    triage.refresh(f.sessionId);
    expect(triage.read(f.sessionId)).toMatchObject({ settled: true });
    expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({ reason: 'no_start' });
    await f.watcher.onRunEnded(f.sessionId);
    triage.refresh(f.sessionId);
    expect(triage.read(f.sessionId)).toMatchObject({ settled: true });

    f.set(pr({ mergeable: 'CONFLICTING', statusCheckRollup: failing('lint') }));
    await f.watcher.onRunEnded(f.sessionId);
    triage.refresh(f.sessionId);
    expect(triage.read(f.sessionId)).toMatchObject({ settled: true });
  } finally {
    f.watcher.close();
    f.db.close();
  }
});

it('updates searchable PR URLs on fresh screen and background reads', async () => {
  const f = await setup();
  try {
    const search = new SessionSearch(f.db);
    const hits = (query: string) => search.search({ query, includeTranscript: false }).hits;
    const original = pr().url;
    const transferred = 'https://github.com/acme/new-widgets/pull/12';
    const renamed = 'https://github.com/acme/renamed-widgets/pull/12';
    await f.watcher.onRunEnded(f.sessionId);
    expect(hits(original)).toMatchObject([{ sessionId: f.sessionId }]);

    await f.screen(pr({ url: transferred }));
    expect(hits(transferred)).toMatchObject([{ sessionId: f.sessionId }]);
    expect(hits(original)).toEqual([]);

    f.set(pr({ url: renamed }));
    await f.watcher.onRunEnded(f.sessionId);
    expect(hits(renamed)).toMatchObject([{ sessionId: f.sessionId }]);
    expect(hits(transferred)).toEqual([]);

    f.set(pr({ state: 'CLOSED', url: original }));
    await f.watcher.onRunEnded(f.sessionId);
    expect(hits(original)).toMatchObject([{ sessionId: f.sessionId }]);
    expect(hits(renamed)).toEqual([]);
  } finally {
    f.watcher.close();
    f.db.close();
  }
});

it('takes a failure already there as a baseline, then wakes once for a new one', async () => {
  const f = await setup();
  f.set(pr({ statusCheckRollup: failing('lint') }));
  await f.watcher.onRunEnded(f.sessionId);
  expect(await f.wakes()).toEqual([]);
  f.set(pr({ statusCheckRollup: failing('lint', 'test') }));
  await f.sweep();
  const [wake] = await f.wakes();
  expect(wake).toMatchObject({
    intent: 'queue',
    state: 'queued',
    pullRequest: { number: 12, headSha: HEAD_A },
    start: START,
  });
  expect(wake?.text).toContain('  - test https://ci/test');
  expect(wake?.text).not.toContain('  - lint');
  expect(f.queued).toHaveBeenCalledWith(f.sessionId);
  await f.sweep();
  expect(await f.wakes()).toHaveLength(1);
});

it('watches the base the PR targets on GitHub, not the default branch', async () => {
  const f = await setup();
  f.set(pr({ baseRefName: 'corral/parent' }));
  await f.watcher.onRunEnded(f.sessionId);
  const base = () =>
    (f.db.prepare('SELECT base FROM pull_request_watches').get() as { base: string }).base;
  expect(base()).toBe('corral/parent');
  f.set(pr({ baseRefName: 'corral/parent', mergeable: 'CONFLICTING' }));
  await f.sweep();
  const [wake] = await f.wakes();
  expect(wake?.text).toContain('The branch now conflicts with corral/parent.');
  f.set(pr({ baseRefName: 'main', mergeable: 'CONFLICTING' }));
  await f.sweep();
  expect(base()).toBe('main');
});

it.each(['server', 'screen'] as const)(
  'retires the old base’s waiting wake and takes a new baseline when a %s read sees the PR retargeted',
  async (source) => {
    const f = await setup();
    await f.watcher.onRunEnded(f.sessionId);
    f.set(pr({ mergeable: 'CONFLICTING' }));
    await f.sweep();
    expect((await f.wakes()).map((wake) => wake.state)).toEqual(['queued']);
    const retargeted = pr({ baseRefName: 'corral/parent', mergeable: 'CONFLICTING' });
    if (source === 'server') {
      f.set(retargeted);
      await f.sweep();
    } else await f.screen(retargeted);
    expect((await f.wakes()).map((wake) => [wake.state, wake.dismissal?.reason])).toEqual([
      ['dismissed', 'base_changed'],
    ]);
    expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
      outcome: 'discarded',
      reason: 'base_changed',
      headSha: HEAD_A,
    });
    expect(f.db.prepare('SELECT base, conflicting FROM pull_request_watches').get()).toEqual({
      base: 'corral/parent',
      conflicting: 1,
    });
    f.set(retargeted);
    await f.sweep();
    expect((await f.wakes()).filter((wake) => wake.state === 'queued')).toEqual([]);
  },
);

it('keeps one unstarted wake, and removes it when the head moves', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  f.set(pr({ statusCheckRollup: failing('test'), mergeable: 'CONFLICTING' }));
  await f.sweep();
  expect((await f.wakes()).filter((wake) => wake.state === 'queued')).toHaveLength(1);
  f.set(pr({ headRefOid: HEAD_B, statusCheckRollup: [] }));
  await f.sweep();
  expect((await f.wakes()).map((wake) => [wake.state, wake.dismissal?.reason])).toEqual([
    ['dismissed', 'newer_push'],
  ]);
});

it('records why it woke, why it held back a second wake and why it dropped the waiting one', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  const [wake] = await f.wakes();
  f.set(pr({ statusCheckRollup: failing('test'), mergeable: 'CONFLICTING' }));
  await f.sweep();
  f.set(pr({ headRefOid: HEAD_B, statusCheckRollup: [] }));
  await f.sweep();
  expect(f.watcher.wakeLog(f.sessionId, 12)).toEqual([
    {
      at: '2026-11-25T00:00:00.000Z',
      number: 12,
      outcome: 'discarded',
      reason: 'newer_push',
      headSha: HEAD_A,
      nextHeadSha: HEAD_B,
      changes: [],
      checks: [],
    },
    {
      at: '2026-11-25T00:00:00.000Z',
      number: 12,
      outcome: 'skipped',
      reason: 'pending_wake',
      headSha: HEAD_A,
      nextHeadSha: null,
      changes: ['conflicting'],
      checks: [],
    },
    {
      at: '2026-11-25T00:00:00.000Z',
      number: 12,
      outcome: 'woke',
      reason: 'new_change',
      headSha: HEAD_A,
      nextHeadSha: null,
      changes: ['checks_failed'],
      checks: ['test'],
    },
  ]);
  expect(wake?.state).toBe('queued');
  expect(f.watcher.wakeLog(f.sessionId, 13)).toEqual([]);
});

it('records a closed PR dropping its waiting wake, and nothing for a baseline or a quiet read', async () => {
  const f = await setup();
  f.set(pr({ statusCheckRollup: failing('lint') }));
  await f.watcher.onRunEnded(f.sessionId);
  await f.sweep();
  expect(f.watcher.wakeLog(f.sessionId, 12)).toEqual([]);
  f.set(pr({ statusCheckRollup: failing('lint', 'test') }));
  await f.sweep();
  f.set(pr({ state: 'CLOSED', statusCheckRollup: failing('lint', 'test') }));
  await f.sweep();
  expect(f.watcher.wakeLog(f.sessionId, 12).map((event) => [event.outcome, event.reason])).toEqual([
    ['discarded', 'pr_closed'],
    ['woke', 'new_change'],
  ]);
});

it('wakes for a new failure on every new head, the fourth in a row included', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  const heads = ['1', '2', '3', '4'].map((digit) => digit.repeat(40));
  for (const head of heads) {
    f.set(pr({ headRefOid: head, statusCheckRollup: failing('test') }));
    await f.sweep();
    for (const wake of await f.wakes())
      if (wake.state === 'queued')
        await f.repository.updateSessionEntry(f.sessionId, wake.entryId, { state: 'started' });
  }
  expect(await f.wakes()).toHaveLength(4);
  expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
    outcome: 'woke',
    reason: 'new_change',
    headSha: '4'.repeat(40),
    checks: ['test'],
  });
  expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({ number: 12, reason: null });
});

const run = (
  name: string,
  conclusion: string,
  times: { startedAt?: string; completedAt?: string },
  status = 'COMPLETED',
) => ({
  __typename: 'CheckRun',
  name,
  workflowName: name === 'deploy' ? 'Deploy' : 'CI',
  status,
  conclusion,
  detailsUrl: `https://ci/${name}`,
  ...times,
});

it('takes a cancelled check that a newer run of it on the same head replaced as no failure', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  const replaced = run('test', 'CANCELLED', {
    startedAt: '2026-11-25T00:00:00Z',
    completedAt: '2026-11-25T00:01:00Z',
  });
  const cancelledAlone = run('deploy', 'CANCELLED', {
    startedAt: '2026-11-25T00:00:00Z',
    completedAt: '2026-11-25T00:02:00Z',
  });
  f.set(
    pr({
      statusCheckRollup: [
        replaced,
        run('test', '', { startedAt: '0001-01-01T00:00:00Z' }, 'QUEUED'),
        cancelledAlone,
      ],
    }),
  );
  await f.sweep();
  expect(f.watcher.wakeLog(f.sessionId, 12)).toMatchObject([
    { outcome: 'woke', checks: ['deploy'] },
  ]);
  for (const wake of await f.wakes())
    await f.repository.updateSessionEntry(f.sessionId, wake.entryId, { state: 'started' });
  f.set(
    pr({
      statusCheckRollup: [
        replaced,
        run('test', 'FAILURE', {
          startedAt: '2026-11-25T00:01:00Z',
          completedAt: '2026-11-25T00:04:00Z',
        }),
        cancelledAlone,
      ],
    }),
  );
  await f.sweep();
  expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
    outcome: 'woke',
    checks: ['test'],
  });
  expect(await f.wakes()).toHaveLength(2);
});

it('moves on only once the wake is saved', async () => {
  let failing_ = true;
  const f = await setup({ failSave: () => failing_ });
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  expect(await f.wakes()).toEqual([]);
  failing_ = false;
  await f.sweep();
  expect(await f.wakes()).toHaveLength(1);
});

it('records why the watch cannot wake without a prior start choice', async () => {
  const f = await setup({ started: false });
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  expect(await f.wakes()).toEqual([]);
  expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({
    number: 12,
    reason: 'no_start',
  });
  expect(f.watcher.wakeLog(f.sessionId, 12)).toMatchObject([
    { outcome: 'skipped', reason: 'no_start' },
  ]);
  f.watcher.onPersonRequest(f.sessionId);
  expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({ number: 12, reason: null });
});

it('retains the observed review and comment reason until the PR screen reads it', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ reviewDecision: 'CHANGES_REQUESTED', comments: [{}] }));
  await f.sweep();
  expect(await f.wakes()).toEqual([]);
  expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({ number: 12, reason: 'review' });
  await f.screen(pr({ reviewDecision: 'CHANGES_REQUESTED', comments: [{}] }));
  expect(readWatchedPullRequest(f.db, f.sessionId)).toMatchObject({ number: 12, reason: null });
});

it('ends the watch when the PR closes', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ state: 'MERGED' }));
  await f.sweep();
  expect(f.timers).toHaveLength(0);
  const ended = f.db
    .prepare('SELECT ended_at FROM pull_request_watches WHERE session_id=?')
    .get(f.sessionId) as { ended_at: string | null };
  expect(ended.ended_at).not.toBeNull();
});

it('ends the watch, and drops its unstarted wake, once the session is archived', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  expect((await f.wakes()).map((wake) => wake.state)).toEqual(['queued']);
  const session = (await f.repository.getSession(f.sessionId)) as WorkSession;
  const archived = await f.repository.updateSession(f.sessionId, {
    archived: true,
    expectedRevision: session.revision,
  });
  expect(archived.ok).toBe(true);
  await f.sweep();
  expect(f.timers).toHaveLength(0);
  const ended = f.db
    .prepare('SELECT ended_at FROM pull_request_watches WHERE session_id=?')
    .get(f.sessionId) as { ended_at: string | null };
  expect(ended.ended_at).not.toBeNull();
  expect((await f.wakes()).map((wake) => [wake.state, wake.dismissal?.reason])).toEqual([
    ['dismissed', 'watch_ended'],
  ]);
  expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
    outcome: 'discarded',
    reason: 'session_archived',
  });
});

const queuedWake = async (f: Awaited<ReturnType<typeof setup>>) => {
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  expect((await f.wakes()).map((wake) => wake.state)).toEqual(['queued']);
};
const settled = async (f: Awaited<ReturnType<typeof setup>>) =>
  (await f.wakes()).map((wake) => [wake.state, wake.dismissal?.reason]);
const log = (f: Awaited<ReturnType<typeof setup>>, number: number) =>
  f.watcher.wakeLog(f.sessionId, number).map((event) => [event.outcome, event.reason]);

it('ends the watch and drops its waiting wake when the copy moves to a branch without a PR', async () => {
  const f = await setup();
  await queuedWake(f);
  f.move('corral/other');
  await f.watcher.onRunEnded(f.sessionId);
  expect(await settled(f)).toEqual([['dismissed', 'watch_ended']]);
  expect(log(f, 12)[0]).toEqual(['discarded', 'branch_changed']);
  expect(f.watch().ended_at).not.toBeNull();
});

it('discards a previous head wake as soon as the screen sees a push', async () => {
  const f = await setup();
  await queuedWake(f);
  await f.screen(pr({ headRefOid: HEAD_B }));
  expect(await settled(f)).toEqual([['dismissed', 'newer_push']]);
  expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
    outcome: 'discarded',
    reason: 'newer_push',
    headSha: HEAD_A,
    nextHeadSha: HEAD_B,
  });
  f.set(pr({ headRefOid: HEAD_B, statusCheckRollup: failing('test') }));
  await f.sweep();
  expect((await f.wakes()).filter((entry) => entry.state === 'queued')).toMatchObject([
    { pullRequest: { headSha: HEAD_B } },
  ]);
});

it('ends archived watches even if the remote is unreachable and the screen reads again', async () => {
  const options: { read?: () => Promise<boolean> } = {};
  const f = await setup(options);
  await queuedWake(f);
  const session = f.repository.session(f.sessionId);
  if (!session) throw new Error('Missing session to archive');
  await f.repository.updateSession(f.sessionId, {
    expectedRevision: session.revision,
    archived: true,
  });
  options.read = async () => false;
  await f.sweep();
  expect(await settled(f)).toEqual([['dismissed', 'watch_ended']]);
  await f.screen(pr());
  expect(f.watcher.watched(f.sessionId)).toBeNull();
});

it('checks the watched head again before dispatching an old queued entry', async () => {
  const f = await setup();
  await f.screen(pr({ headRefOid: HEAD_B }));
  const wake = { number: 12, headSha: HEAD_A };
  const saved = await f.repository.addSessionEntry(f.sessionId, {
    intent: 'queue',
    state: 'queued',
    text: 'Check the previous failure',
    pullRequest: wake,
    start: START,
  });
  if (!saved.ok) throw new Error(saved.message);
  const entry = saved.session.entries.at(-1);
  if (!entry) throw new Error('Missing queued wake');
  expect(await f.watcher.canStart(f.sessionId, entry.entryId, wake)).toBe(false);
  expect(await settled(f)).toEqual([['dismissed', 'newer_push']]);
});

it('drops the old PR’s waiting wake before it watches the PR of the branch it moved to', async () => {
  const f = await setup();
  await queuedWake(f);
  f.move('corral/other', [pr({ number: 13, url: 'https://github.com/acme/widgets/pull/13' })]);
  await f.watcher.onRunEnded(f.sessionId);
  expect(await settled(f)).toEqual([['dismissed', 'watch_ended']]);
  expect(log(f, 12)[0]).toEqual(['discarded', 'branch_changed']);
  expect(log(f, 13)).toEqual([]);
  expect(f.watch()).toMatchObject({ number: 13, branch: 'corral/other', ended_at: null });
});

it('drops the waiting wake when another PR replaces it on the same branch', async () => {
  const f = await setup();
  await queuedWake(f);
  f.move('corral/login-fix', [
    pr({ state: 'CLOSED', statusCheckRollup: failing('test') }),
    pr({ number: 13, url: 'https://github.com/acme/widgets/pull/13' }),
  ]);
  await f.watcher.onRunEnded(f.sessionId);
  expect(await settled(f)).toEqual([['dismissed', 'watch_ended']]);
  expect(log(f, 12)[0]).toEqual(['discarded', 'pr_replaced']);
  expect(f.watch()).toMatchObject({ number: 13, ended_at: null });
});

it('ends the watch when the copy is on another branch, a detached HEAD or the default branch, and keeps it on its own', async () => {
  const f = await setup();
  await queuedWake(f);
  await f.watcher.leave(f.sessionId, 'corral/login-fix');
  expect(await settled(f)).toEqual([['queued', undefined]]);
  expect(f.watch().ended_at).toBeNull();
  f.move(null);
  await f.watcher.leave(f.sessionId, null);
  expect(await settled(f)).toEqual([['dismissed', 'watch_ended']]);
  expect(log(f, 12)[0]).toEqual(['discarded', 'branch_changed']);
  expect(f.watch().ended_at).not.toBeNull();
  f.move('corral/other');
  await f.watcher.leave(f.sessionId, 'corral/other');
  expect(log(f, 12)).toHaveLength(2);
});

it('ignores a leave from a read that saw a branch the copy has since left', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.move('corral/other', [pr({ number: 13, url: 'https://github.com/acme/widgets/pull/13' })]);
  await f.watcher.onRunEnded(f.sessionId);
  await f.watcher.leave(f.sessionId, 'corral/login-fix');
  expect(f.watch()).toMatchObject({ number: 13, branch: 'corral/other', ended_at: null });
  expect(log(f, 13)).toEqual([]);
});

it('drops a GitHub answer that comes after the copy left the branch it was asked for', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.move('corral/other', [pr({ number: 13, url: 'https://github.com/acme/widgets/pull/13' })]);
  await f.watcher.onRunEnded(f.sessionId);
  await f.watcher.observe(
    f.sessionId,
    {
      branch: 'corral/login-fix',
      base: 'main',
      repo: 'acme/widgets',
      head: HEAD_A,
      copyGeneration: 1,
    },
    [pr()],
    'server',
    pr(),
  );
  expect(f.watch()).toMatchObject({ number: 13, branch: 'corral/other', ended_at: null });
  expect(log(f, 13)).toEqual([]);
});

it('wakes once when two reads see the same new failure at the same time', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await Promise.all([f.watcher.onRunEnded(f.sessionId), f.watcher.onRunEnded(f.sessionId)]);
  expect(await f.wakes()).toHaveLength(1);
  expect(log(f, 12)).toEqual([['woke', 'new_change']]);
});

it('records no discard when the queue started the wake before it could be dropped', async () => {
  const f = await setup({ startedFirst: true });
  await queuedWake(f);
  f.set(pr({ headRefOid: HEAD_B }));
  await f.sweep();
  expect(await settled(f)).toEqual([['started', undefined]]);
  expect(log(f, 12)).toEqual([['woke', 'new_change']]);
});

it('keeps check names in the wake log without credentials, paths or unbounded length', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(
    pr({
      statusCheckRollup: failing(
        'deploy token=ghp_abcdef123456',
        'lint /home/dev/acme/cfg.yml',
        'x'.repeat(300),
      ),
    }),
  );
  await f.sweep();
  const [event] = f.watcher.wakeLog(f.sessionId, 12);
  expect(event?.checks).toEqual(['deploy [credential redacted]', 'lint [path]', 'x'.repeat(120)]);
});

it('reads back an older wake log row in the same redacted, bounded shape', async () => {
  const f = await setup();
  const names = [
    'deploy token=ghp_abcdef123456',
    'lint /home/dev/acme/cfg.yml',
    'x'.repeat(300),
    ...Array.from({ length: 9 }, (_, index) => `check ${index}`),
  ];
  f.db
    .prepare(
      `INSERT INTO pull_request_wake_events (session_id, number, at, outcome, reason, head_sha,
         next_head_sha, changes_json, checks_json, entry_id)
       VALUES (?, 12, '2026-11-25T00:00:00.000Z', 'woke', 'new_change', ?, NULL, '["checks_failed"]', ?, NULL)`,
    )
    .run(f.sessionId, HEAD_A, JSON.stringify(names));
  const events = f.watcher.wakeLog(f.sessionId, 12);
  expect(events[0]?.checks).toEqual([
    'deploy [credential redacted]',
    'lint [path]',
    'x'.repeat(120),
    ...Array.from({ length: 7 }, (_, index) => `check ${index}`),
  ]);
  expect(events.every((event) => PullRequestWakeEvent.safeParse(event).success)).toBe(true);
});

it('excludes review sessions from registration, restart polling, wake enqueue and inbox even with a leftover watch', async () => {
  const f = await setup({ started: false });
  const origin = JSON.stringify({
    repository: 'acme/widgets',
    number: 12,
    baseRefName: 'main',
    headRefName: 'topic',
    baseSha: HEAD_B,
    headSha: HEAD_A,
    mergeBase: HEAD_B,
    observedAt: '2026-11-25T00:00:00.000Z',
  });
  const originUpdate = f.db.prepare('UPDATE work_sessions SET review_pr_origin_json=? WHERE id=?');
  originUpdate.run(origin, f.sessionId);
  await f.screen(pr());
  expect(f.watch()).toBeUndefined();
  originUpdate.run(null, f.sessionId);
  await f.screen(pr());
  f.watcher.close();
  originUpdate.run(origin, f.sessionId);
  f.db
    .prepare("UPDATE pull_request_watches SET needs='no_start' WHERE session_id=?")
    .run(f.sessionId);
  const restarted = await setup({ db: f.db, sessionId: f.sessionId, started: false });
  restarted.watcher.resume();
  await restarted.watcher.onRunEnded(f.sessionId);
  await restarted.screen(pr({ statusCheckRollup: failing('CI') }));
  expect(restarted.timers).toHaveLength(0);
  expect(restarted.queued).not.toHaveBeenCalled();
  expect(await restarted.wakes()).toEqual([]);
  expect(readWatchedPullRequest(f.db, f.sessionId)).toBeNull();
  restarted.watcher.close();
  f.db.close();
});

it('finishes an in-flight PR read after server shutdown without writing a watch failure', async () => {
  const pending = new Gate();
  const started = new Gate();
  const f = await setup({
    read: async () => {
      started.open();
      await pending.wait();
      return false;
    },
  });
  await f.screen(pr());
  const session = await f.repository.getSession(f.sessionId);
  if (!session) throw new Error('Missing session');
  await f.watcher.setCommentWatch(session, 12, true);
  const read = f.watcher.onRunEnded(f.sessionId);
  await started.wait();
  f.watcher.close();
  f.db.close();
  pending.open();
  await expect(read).resolves.toBeUndefined();
});

const TREE_A = 'c'.repeat(40);
const TREE_B = 'd'.repeat(40);
const blockInput = (verdict: 'passed' | 'failed' | 'running' | 'not_run'): PrBlockInput => ({
  v: 1,
  asOf: '2026-11-25T00:00:00.000Z',
  testing: {
    state: 'ready',
    value: { tree: TREE_A, checks: [{ label: 'unit', verdict, elsewhere: null }] },
  },
  proofBrief: { state: 'missing', reason: 'not_recorded' },
  attempt: { state: 'missing', reason: 'no_group' },
  files: { state: 'ready', value: [] },
  claims: { state: 'missing', reason: 'not_reported' },
  howItRan: { state: 'missing', reason: 'not_recorded' },
  summaryOrigin: null,
});

async function bodies(
  options: { body?: string; headSha?: string; hang?: Gate; workflow?: string } = {},
) {
  const remote = { body: options.body ?? '', headRefOid: options.headSha ?? HEAD_A };
  const state = {
    settings: { ...DEFAULT_PR_BODY_SETTINGS } as PrBodySettings,
    input: blockInput('running') as PrBlockInput | null,
    edit: null as GhResult | null,
    report: null as (() => Promise<void>) | null,
  };
  const calls: string[] = [];
  const data = mkdtempSync(join(tmpdir(), 'corral-pr-body-'));
  let writer: PrBodyWriter | null = null;
  const pending: Promise<unknown>[] = [];
  const f = await setup({
    body: (sessionId, target) => {
      if (writer) pending.push(writer.sweep(sessionId, target));
    },
  });
  writer = new PrBodyWriter({
    db: f.db,
    now: () => '2026-11-25T00:00:00.000Z',
    dataDir: data,
    block: scriptedBlock,
    settings: async () => state.settings,
    copy: () => ({ worktree: '/copy' }),
    git: async (_root, args) =>
      args[0] === 'ls-tree' && options.workflow
        ? '.github/workflows/ci.yml\0'
        : args[0] === 'show'
          ? (options.workflow ?? '')
          : '',
    input: async () => ({ input: state.input, prPaths: [], headTree: TREE_A }),
    report: async () => state.report?.(),
    gh: async (args) => {
      calls.push(args.slice(0, 2).join(' '));
      if (args[1] === 'view') {
        if (options.hang) await options.hang.wait();
        return { code: 0, stdout: JSON.stringify(remote) };
      }
      if (state.edit) return state.edit;
      remote.body = readFileSync(args[args.indexOf('--body-file') + 1] ?? '', 'utf8');
      return { code: 0, stdout: '' };
    },
  });
  const settle = async () => {
    await Promise.all(pending.splice(0));
  };
  return {
    ...f,
    remote,
    state,
    calls,
    writer,
    dataDir: data,
    verifyBody: async () => ({
      body: remote.body,
      identity: {
        viewer: 'v',
        copyGeneration: 1,
        baseSha: HEAD_A,
        headSha: remote.headRefOid,
        mergeBase: HEAD_A,
        baseTree: TREE_B,
        headTree: TREE_A,
      },
    }),
    edits: () => calls.filter((call) => call === 'pr edit').length,
    written: () =>
      f.db
        .prepare(
          'SELECT head_sha, edits_at_head, state FROM pull_request_body_writes WHERE session_id=? AND number=12',
        )
        .get(f.sessionId) as { head_sha: string; edits_at_head: number; state: string } | undefined,
    push: async (headSha: string) => {
      remote.headRefOid = headSha;
      f.set(pr({ headRefOid: headSha }));
      await f.sweep();
      await settle();
    },
    again: async () => {
      await f.sweep();
      await settle();
    },
    close: () => {
      f.watcher.close();
      f.db.close();
      rmSync(data, { recursive: true, force: true });
    },
  };
}
const blockAt = (headSha: string, settings = DEFAULT_PR_BODY_SETTINGS) =>
  drawn(blockInput('running'), settings, headSha);

it('rewrites only the block on a new head and keeps the person text around it', async () => {
  const f = await bodies({ body: `## Summary\n\nMine.\n\n${blockAt(HEAD_A)}\n\nAdded on GitHub.` });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  await f.again();
  expect(f.calls).toEqual([]);

  await f.push(HEAD_B);
  expect(f.edits()).toBe(1);
  expect(f.remote.body).toBe(`## Summary\n\nMine.\n\n${blockAt(HEAD_B)}\n\nAdded on GitHub.`);
  expect(f.written()).toEqual({ head_sha: HEAD_B, edits_at_head: 1, state: 'written' });
  expect(await f.wakes()).toEqual([]);
  expect(readdirSync(f.dataDir)).toEqual([]);
  f.close();
});

it('writes a head at most twice, never for an unchanged input, and never because a switch was saved', async () => {
  const f = await bodies({ body: blockAt(HEAD_A) });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });

  f.state.settings = { ...DEFAULT_PR_BODY_SETTINGS, attempts: false };
  await f.again();
  expect(f.calls).toEqual([]);

  for (const verdict of ['passed', 'failed', 'not_run'] as const) {
    f.state.input = blockInput(verdict);
    await f.again();
  }
  expect(f.edits()).toBe(2);
  expect(f.written()).toMatchObject({ head_sha: HEAD_A, edits_at_head: 2 });
  expect(f.remote.body).not.toContain('| Attempt |');
  expect(f.remote.body).toContain('"failed"');

  const before = f.calls.length;
  await f.again();
  expect(f.calls).toHaveLength(before);

  await f.push(HEAD_B);
  expect(f.edits()).toBe(3);
  expect(f.remote.body).toContain(`head ${HEAD_B.slice(0, 7)}`);
  expect(f.remote.body).not.toContain('| Attempt |');

  f.state.settings = { ...DEFAULT_PR_BODY_SETTINGS, rewriteOnNewHead: false };
  const quiet = f.calls.length;
  await f.push('e'.repeat(40));
  expect(f.calls).toHaveLength(quiet);
  expect(f.remote.body).toContain(`head ${HEAD_B.slice(0, 7)}`);
  f.close();
});

it('never touches a PR without markers until the person adds the block, once and without asking', async () => {
  const f = await bodies({ body: 'Opened on GitHub.' });
  await f.screen(pr());
  await f.again();
  expect(f.calls).toEqual(['pr view']);
  expect(f.written()).toMatchObject({ state: 'no_markers' });
  await f.push(HEAD_B);
  expect(f.calls).toEqual(['pr view']);
  expect(f.remote.body).toBe('Opened on GitHub.');

  const target = f.watcher.bodyTarget(f.sessionId);
  if (!target) throw new Error('not watched');
  expect(await f.writer.insert(f.sessionId, target, f.verifyBody)).toBe('written');
  expect(f.edits()).toBe(1);
  expect(f.remote.body).toBe(`Opened on GitHub.\n\n${blockAt(HEAD_B)}`);
  expect(await f.writer.insert(f.sessionId, target, f.verifyBody)).toBe('written');
  expect(f.edits()).toBe(1);
  expect(await f.wakes()).toEqual([]);

  f.state.settings = {
    ...DEFAULT_PR_BODY_SETTINGS,
    testing: false,
    proofBrief: false,
    evidence: false,
  };
  const off = await bodies({ body: 'Opened on GitHub.' });
  off.state.settings = f.state.settings;
  await off.screen(pr());
  await off.again();
  const offTarget = off.watcher.bodyTarget(off.sessionId);
  if (!offTarget) throw new Error('not watched');
  expect(await off.writer.insert(off.sessionId, offTarget, off.verifyBody)).toBe('no_markers');
  expect(off.edits()).toBe(0);
  off.close();
  f.close();
});

it('stops for good once the markers are deleted or broken', async () => {
  const f = await bodies({ body: blockAt(HEAD_A) });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  f.remote.body = 'The person removed the block.';
  await f.push(HEAD_B);
  expect(f.written()).toMatchObject({ state: 'no_markers' });
  const calls = f.calls.length;
  await f.push('e'.repeat(40));
  expect(f.calls).toHaveLength(calls);
  expect(f.edits()).toBe(0);
  f.close();

  const broken = await bodies({ body: blockAt(HEAD_A) });
  await broken.screen(pr());
  broken.writer.opened(broken.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: broken.state.input,
  });
  broken.remote.body = `${PR_BLOCK_START}\nhalf`;
  await broken.push(HEAD_B);
  expect(broken.written()).toMatchObject({ state: 'section_removed' });
  const target = broken.watcher.bodyTarget(broken.sessionId);
  if (!target) throw new Error('not watched');
  expect(await broken.writer.insert(broken.sessionId, target, broken.verifyBody)).toBe(
    'section_removed',
  );
  await broken.push('e'.repeat(40));
  expect(broken.edits()).toBe(0);
  expect(broken.remote.body).toBe(`${PR_BLOCK_START}\nhalf`);
  broken.close();
});

it('records a denied body edit without a retry on that head, a card or a wake', async () => {
  const f = await bodies({ body: blockAt(HEAD_A) });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  f.state.edit = { code: 1, stdout: '', stderr: 'GraphQL: Resource not accessible by integration' };
  await f.push(HEAD_B);
  expect(f.edits()).toBe(1);
  expect(f.written()).toEqual({ head_sha: HEAD_B, edits_at_head: 0, state: 'body_write_denied' });
  f.state.input = blockInput('passed');
  await f.again();
  await f.again();
  expect(f.edits()).toBe(1);
  expect(await f.wakes()).toEqual([]);
  expect(f.queued).not.toHaveBeenCalled();
  expect(((await f.repository.getSession(f.sessionId)) as WorkSession).entries).toHaveLength(1);
  expect(readdirSync(f.dataDir)).toEqual([]);
  f.close();
});

it('tries a new head again after an edit that failed without a denial, the input unchanged', async () => {
  const f = await bodies({ body: blockAt(HEAD_A) });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  f.state.edit = { code: 1, stdout: '', stderr: 'dial tcp: i/o timeout' };
  await f.push(HEAD_B);
  expect(f.edits()).toBe(1);
  expect(f.remote.body).toBe(blockAt(HEAD_A));
  expect(f.written()).toMatchObject({ head_sha: HEAD_B, edits_at_head: 0 });

  f.state.edit = null;
  await f.again();
  expect(f.edits()).toBe(2);
  expect(f.remote.body).toBe(blockAt(HEAD_B));
  expect(f.written()).toEqual({ head_sha: HEAD_B, edits_at_head: 1, state: 'written' });

  await f.again();
  expect(f.edits()).toBe(2);
  expect(await f.wakes()).toEqual([]);
  f.close();
});

it('makes no automatic edit where a workflow reruns on an edited pull request', async () => {
  const f = await bodies({
    body: blockAt(HEAD_A),
    workflow: 'on:\n  pull_request:\n    types: [opened, edited]\n',
  });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  await f.push(HEAD_B);
  await f.again();
  expect(f.calls).toEqual([]);
  expect(f.written()).toMatchObject({ state: 'edited_listener' });
  expect(f.remote.body).toBe(blockAt(HEAD_A));
  f.close();
});

it('still writes the block when the evidence report cannot be uploaded', async () => {
  const f = await bodies({ body: blockAt(HEAD_A) });
  await f.screen(pr());
  f.writer.opened(f.sessionId, 12, {
    repo: 'acme/widgets',
    headSha: HEAD_A,
    block: blockAt(HEAD_A),
    input: f.state.input,
  });
  const report = vi.fn(async () => {
    throw new Error('upload_failed');
  });
  f.state.report = report;
  f.state.settings = { ...DEFAULT_PR_BODY_SETTINGS, reportCommit: true };
  await f.push(HEAD_B);
  expect(report).toHaveBeenCalledOnce();
  expect(f.remote.body).toBe(blockAt(HEAD_B));
  expect(f.written()).toMatchObject({ state: 'written' });
  f.close();
});

it('does not hold a second session wake behind a hanging body read in the same sweep', async () => {
  const hang = new Gate();
  const f = await bodies({ body: blockAt(HEAD_A), hang });
  const second = await f.repository.createSession({ projectId: 'default', title: 'Second' });
  if (!second.ok) throw new Error(second.message);
  const other = second.session.sessionId;
  const started = await f.repository.addSessionEntry(other, {
    intent: 'next',
    state: 'started',
    text: 'Second request',
    start: START as unknown as NewSessionEntry['start'],
  } as NewSessionEntry);
  if (!started.ok) throw new Error(started.message);
  await f.screen(pr());
  await f.watcher.observe(
    other,
    {
      branch: 'corral/login-fix',
      base: 'main',
      repo: 'acme/widgets',
      head: HEAD_A,
      copyGeneration: 1,
    },
    [pr()],
    'screen',
    pr(),
  );
  f.remote.headRefOid = HEAD_B;
  f.set(pr({ headRefOid: HEAD_B, statusCheckRollup: failing('test') }));
  await f.sweep();
  const woken = async (id: string) =>
    ((await f.repository.getSession(id)) as WorkSession).entries.filter(
      (entry) => entry.pullRequest,
    );
  expect(await woken(f.sessionId)).toHaveLength(1);
  expect(await woken(other)).toHaveLength(1);
  expect(f.calls.filter((call) => call === 'pr view').length).toBeGreaterThan(0);
  expect(f.edits()).toBe(0);
  hang.open();
  f.close();
});

it('stores one allow-listed input per end tree and leaves the run alone when the builder throws', async () => {
  const f = await setup();
  const changed = (path: string, provenance: 'managed_agent' | 'external_observed') => ({
    path,
    status: 'modified' as const,
    additions: 1,
    deletions: 0,
    binary: false,
    beforeBlob: null,
    afterBlob: null,
    provenance,
  });
  let bundle: () => RunResultBundle = () => {
    throw new Error('bundle failed');
  };
  const diff = { names: ['README.md', 'src/a.ts'], headTree: TREE_A };
  const checks = vi.fn(
    (): RecordedChecks => ({
      registered: [
        { id: 'unit', name: 'unit ghp_0123456789abcdefghijklmnopqrstuvwxyz' },
        { id: 'types', name: 'Types' },
      ],
      runsNewestFirst: [
        { commandId: 'unit', name: 'unit', tree: TREE_A, state: 'running', verdict: null },
        { commandId: 'unit', name: 'unit', tree: TREE_A, state: 'completed', verdict: 'pass' },
      ],
    }),
  );
  const inputs = new PrBlockInputs({
    db: f.db,
    bundle: async () => bundle(),
    checks,
    git: async (_root, args) =>
      args[0] === 'rev-parse'
        ? diff.headTree
        : args[0] === 'merge-base'
          ? HEAD_A
          : diff.names.join('\0'),
  });
  new SqliteRunStore(f.db).insertRun({
    runId: 'run_a',
    sessionId: f.sessionId,
    snapshot: runSnapshot({ requestId: 'request_a', startedAt: '2026-11-25T00:00:00.000Z' }),
    projection: { ...emptyProjection('run_a'), status: 'succeeded', lastSeq: 1 },
  });
  f.db
    .prepare(
      "INSERT INTO run_events (run_id, seq, event_id, type, event_json) VALUES ('run_a', 1, 'event_1', 'run.succeeded', ?)",
    )
    .run(JSON.stringify({ recordedAt: '2026-11-25T00:01:00.000Z', payload: {} }));

  await expect(inputs.record('run_a', f.sessionId)).resolves.toBeUndefined();
  expect(f.db.prepare('SELECT count(*) FROM pr_block_inputs').pluck().get()).toBe(0);
  expect(f.db.prepare("SELECT status FROM runs WHERE id='run_a'").pluck().get()).toBe('succeeded');

  bundle = () =>
    ({
      changes: {
        kind: 'snapshot',
        from: TREE_B,
        to: TREE_A,
        files: [
          changed('src/a.ts', 'managed_agent'),
          changed('/home/u/secret.txt', 'managed_agent'),
        ],
      },
      observation: Object.fromEntries(OBSERVATION_KEYS.map((key) => [key, { level: 'observed' }])),
    }) as unknown as RunResultBundle;
  await inputs.record('run_a', f.sessionId);
  const stored = f.db.prepare('SELECT end_tree, run_id, input_json FROM pr_block_inputs').all() as {
    end_tree: string;
    run_id: string;
    input_json: string;
  }[];
  expect(stored).toMatchObject([{ end_tree: TREE_A, run_id: 'run_a' }]);
  const kept = JSON.parse(stored[0]?.input_json ?? '{}') as PrBlockInput;
  expect(kept.asOf).toBe('2026-11-25T00:01:00.000Z');
  expect(kept.files).toEqual({
    state: 'ready',
    value: [
      {
        path: 'src/a.ts',
        status: 'modified',
        origin: 'write_tool',
        attempt: null,
        afterAttempt: false,
      },
    ],
  });
  expect(kept.attempt).toEqual({ state: 'missing', reason: 'no_group' });
  expect(kept.claims).toEqual({ state: 'missing', reason: 'not_reported' });

  f.db
    .prepare(`INSERT INTO background_checks (id, session_id, run_id, tree, command_id,
    config_revision, state, reason, enqueued_at, updated_at)
    VALUES ('types_queue', ?, 'run_a', ?, 'types', 1, 'waiting', 'slots_held', ?, ?)`)
    .run(f.sessionId, TREE_A, kept.asOf, kept.asOf);
  const exact = await inputs.forHead(f.sessionId, '/copy', HEAD_A, 'main');
  expect(exact.headTree).toBe(TREE_A);
  expect(exact.prPaths).toEqual(['README.md', 'src/a.ts']);
  expect(exact.input?.testing).toMatchObject({
    state: 'ready',
    value: { tree: TREE_A, checks: [{ verdict: 'passed' }, { verdict: 'queued' }] },
  });

  diff.headTree = TREE_B;
  const later = await inputs.forHead(f.sessionId, '/copy', HEAD_B, 'main');
  expect(later.input?.files).toEqual({
    state: 'ready',
    value: [
      {
        path: 'src/a.ts',
        status: 'modified',
        origin: 'unknown',
        attempt: null,
        afterAttempt: true,
      },
      {
        path: 'README.md',
        status: 'modified',
        origin: 'unknown',
        attempt: null,
        afterAttempt: true,
      },
    ],
  });
  expect(later.input?.testing).toMatchObject({
    value: {
      tree: TREE_B,
      checks: [{ verdict: 'not_run', elsewhere: 'passed' }, { verdict: 'not_run' }],
    },
  });

  checks.mockImplementationOnce(() => {
    throw new Error('checks unavailable');
  });
  const unavailable = await inputs.forHead(f.sessionId, '/copy', HEAD_B, 'main');
  expect(unavailable.input?.testing).toEqual({ state: 'missing', reason: 'unavailable' });
  expect(unavailable.input?.files).toEqual(later.input?.files);

  const recorded = bundle();
  bundle = () => ({
    ...recorded,
    claimReport: 'present',
    claims: Array.from({ length: 9 }, (_, i) => ({
      claimId: `claim_${i}`,
      executionId: `exec_${i}`,
      toolCallId: `tool_${i}`,
      kind: 'tests',
      text: 'Private claim body',
      status: 'backed',
      cites: [
        {
          ref: '/home/u/private.txt',
          evidenceId: 'check_1',
          outcome: 'pass_end',
          lines: null,
          linesValid: null,
        },
      ],
    })),
    checks: [
      {
        verificationId: 'check_1',
        name: 'Unit ghp_0123456789abcdefghijklmnopqrstuvwxyz /home/u/private.txt',
        commandId: 'unit',
        configRevision: 1,
        fingerprint: TREE_A.padEnd(64, 'a'),
        tree: TREE_A,
        state: 'completed',
        verdict: 'pass',
        match: 'end_tree',
        matchesFinalTree: true,
        qualifiesForRunEnd: false,
      },
    ],
  });
  await inputs.record('run_a', f.sessionId);
  const withClaim = inputs.forTree(f.sessionId, TREE_A);
  const markdown = renderPrBlock(withClaim, DEFAULT_PR_BODY_SETTINGS, {
    headSha: HEAD_A,
    prPaths: ['src/a.ts'],
  });
  expect(markdown).toContain('Claims: tests backed by `Unit');
  expect(markdown?.match(/tests backed by/g)).toHaveLength(8);
  expect(markdown).not.toMatch(/Private claim body|ghp_|\/home\/u|check_1/);
  f.watcher.close();
  f.db.close();
});

import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PullRequestWakeEvent } from '@corral/contracts';
import type { NewSessionEntry, SessionResult, WorkSession } from '@corral/core';
import { type Db, MIGRATIONS, openDatabase, SqliteCorralRepository } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { PullRequestWatcher, type WatchedPr } from '../src/pull-requests/watch.ts';
import { SessionSearch } from '../src/session-search.ts';
import { SessionTriage } from '../src/session-triage.ts';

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
  } = {},
) {
  const db = options.db ?? openDatabase(':memory:');
  const repository = new SqliteCorralRepository(db, {
    clock: new FakeClock(),
    newCorralId: () => 'corral_x',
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

it('keeps legacy wake limits, Inbox attention and the queued wake on the first background refresh after migration', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-pr-watch-migration-'));
  const path = join(directory, 'state.db');
  const Database = createRequire(import.meta.resolve('@corral/storage-sqlite'))(
    'better-sqlite3',
  ) as new (
    path: string,
  ) => Db;
  let db = new Database(path);
  try {
    const legacyVersion = MIGRATIONS.findIndex(
      (migration) => migration.name === '0064_session_triage_provenance',
    );
    expect(legacyVersion).toBeGreaterThan(0);
    for (const migration of MIGRATIONS.slice(0, legacyVersion)) {
      db.exec(migration.sql);
      migration.data?.(db);
    }
    db.pragma(`user_version=${legacyVersion}`);
    const legacy = await setup({ db, started: false });
    const saved = await legacy.repository.addSessionEntry(legacy.sessionId, {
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
        wakes, remarks_seen, remarks_now, pending_entry, needs, started_at)
      VALUES (?, 'corral/login-fix', 12, ?, 'main', ?, '["test"]', 0, 3, 0, 0, ?, 'wakes_stopped', ?)`).run(
      legacy.sessionId,
      pr().url,
      HEAD_A,
      entry.entryId,
      '2026-11-24T00:00:00.000Z',
    );
    legacy.watcher.close();
    db.close();

    db = openDatabase(path);
    const watch = db.prepare(
      'SELECT wakes,needs,pending_entry,started_at,copy_generation,repository,associated_head_sha FROM pull_request_watches WHERE session_id=?',
    );
    expect(watch.get(legacy.sessionId)).toMatchObject({
      wakes: 3,
      copy_generation: null,
      repository: null,
    });
    const resumed = await setup({ db, sessionId: legacy.sessionId, started: false });
    try {
      resumed.set(pr({ statusCheckRollup: failing('test') }));
      await resumed.watcher.onRunEnded(legacy.sessionId);
      expect(watch.get(legacy.sessionId)).toEqual({
        wakes: 3,
        needs: 'wakes_stopped',
        pending_entry: entry.entryId,
        started_at: '2026-11-24T00:00:00.000Z',
        copy_generation: 1,
        repository: 'acme/widgets',
        associated_head_sha: HEAD_A,
      });
      const session = await resumed.repository.getSession(legacy.sessionId);
      if (!session) throw new Error('missing watched session');
      expect(session.entries).toEqual([entry]);
      expect(resumed.watcher.inboxItems([session])).toMatchObject([
        { sessionId: session.sessionId, kind: 'pull_request', detail: '#12 wakes_stopped' },
      ]);
    } finally {
      resumed.watcher.close();
    }
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('does not carry a migrated watch across repositories when a fork reuses branch and PR number', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-pr-watch-fork-migration-'));
  const path = join(directory, 'state.db');
  const Database = createRequire(import.meta.resolve('@corral/storage-sqlite'))(
    'better-sqlite3',
  ) as new (
    path: string,
  ) => Db;
  let db = new Database(path);
  try {
    const legacyVersion = MIGRATIONS.findIndex(
      (migration) => migration.name === '0064_session_triage_provenance',
    );
    expect(legacyVersion).toBeGreaterThan(0);
    for (const migration of MIGRATIONS.slice(0, legacyVersion)) {
      db.exec(migration.sql);
      migration.data?.(db);
    }
    db.pragma(`user_version=${legacyVersion}`);
    const legacy = await setup({ db, started: false });
    const saved = await legacy.repository.addSessionEntry(legacy.sessionId, {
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
        wakes, remarks_seen, remarks_now, pending_entry, needs, started_at)
      VALUES (?, 'corral/login-fix', 12, ?, 'main', ?, '["test"]', 0, 3, 0, 0, ?, 'wakes_stopped', ?)`).run(
      legacy.sessionId,
      'https://github.com/acme/widgets/pull/12',
      HEAD_A,
      entry.entryId,
      '2026-11-24T00:00:00.000Z',
    );
    legacy.watcher.close();
    db.close();

    db = openDatabase(path);
    const resumed = await setup({ db, sessionId: legacy.sessionId, started: false });
    try {
      await resumed.watcher.observe(
        legacy.sessionId,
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
            'SELECT wakes,needs,pending_entry,repository,url FROM pull_request_watches WHERE session_id=?',
          )
          .get(legacy.sessionId),
      ).toEqual({
        wakes: 0,
        needs: null,
        pending_entry: null,
        repository: 'other-team/widgets',
        url: 'https://github.com/other-team/widgets/pull/12',
      });
      const session = await resumed.repository.getSession(legacy.sessionId);
      if (!session) throw new Error('missing watched session');
      expect(session.entries[0]).toMatchObject({
        entryId: entry.entryId,
        state: 'dismissed',
        dismissal: { by: 'corral', reason: 'watch_ended' },
      });
      expect(resumed.watcher.inboxItems([session])).toEqual([]);
    } finally {
      resumed.watcher.close();
    }
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('resurfaces for a locally observed PR need and ignores a replay of that need', async () => {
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
    expect(triage.read(f.sessionId)).toMatchObject({
      settled: false,
      resurfaced: { reason: 'pr_attention' },
    });
    const active = await f.repository.getSession(f.sessionId);
    expect(triage.set(f.sessionId, true, active?.revision ?? -1)).toMatchObject({ ok: true });
    await f.watcher.onRunEnded(f.sessionId);
    triage.refresh(f.sessionId);
    expect(triage.read(f.sessionId)).toMatchObject({ settled: true });

    f.set(pr({ mergeable: 'CONFLICTING', statusCheckRollup: failing('lint') }));
    await f.watcher.onRunEnded(f.sessionId);
    triage.refresh(f.sessionId);
    expect(triage.read(f.sessionId)).toMatchObject({
      settled: false,
      resurfaced: { reason: 'pr_attention' },
    });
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

it('stops after three wakes in a row and asks the person, until the person sends a request', async () => {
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
  expect(await f.wakes()).toHaveLength(3);
  expect(f.watcher.wakeLog(f.sessionId, 12)[0]).toMatchObject({
    outcome: 'skipped',
    reason: 'wake_limit',
    headSha: '4'.repeat(40),
    checks: ['test'],
  });
  const session = (await f.repository.getSession(f.sessionId)) as WorkSession;
  expect(f.watcher.inboxItems([session])).toEqual([
    expect.objectContaining({ kind: 'pull_request', detail: '#12 wakes_stopped' }),
  ]);
  f.watcher.onPersonRequest(f.sessionId);
  expect(f.watcher.inboxItems([session])).toEqual([]);
  f.set(pr({ headRefOid: '5'.repeat(40), statusCheckRollup: failing('test') }));
  await f.sweep();
  expect(await f.wakes()).toHaveLength(4);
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

it('asks the person when no request left a start choice to wake with', async () => {
  const f = await setup({ started: false });
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ statusCheckRollup: failing('test') }));
  await f.sweep();
  expect(await f.wakes()).toEqual([]);
  const session = (await f.repository.getSession(f.sessionId)) as WorkSession;
  expect(f.watcher.inboxItems([session])).toEqual([
    expect.objectContaining({ detail: '#12 no_start' }),
  ]);
  expect(f.watcher.wakeLog(f.sessionId, 12)).toMatchObject([
    { outcome: 'skipped', reason: 'no_start' },
  ]);
});

it('raises reviews and comments for the person, never for the agent, and a screen read clears them', async () => {
  const f = await setup();
  await f.watcher.onRunEnded(f.sessionId);
  f.set(pr({ reviewDecision: 'CHANGES_REQUESTED', comments: [{}] }));
  await f.sweep();
  expect(await f.wakes()).toEqual([]);
  const session = (await f.repository.getSession(f.sessionId)) as WorkSession;
  expect(f.watcher.inboxItems([session])).toEqual([
    expect.objectContaining({ detail: '#12 review' }),
  ]);
  await f.screen(pr({ reviewDecision: 'CHANGES_REQUESTED', comments: [{}] }));
  expect(f.watcher.inboxItems([session])).toEqual([]);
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
  expect(restarted.watcher.inboxItems(await f.repository.listSessions('default'))).toEqual([]);
  restarted.watcher.close();
  f.db.close();
});

it('finishes an in-flight PR read after server shutdown without writing a watch failure', async () => {
  const pending = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<void>();
  const f = await setup({
    read: () => {
      started.resolve();
      return pending.promise;
    },
  });
  await f.screen(pr());
  const session = await f.repository.getSession(f.sessionId);
  if (!session) throw new Error('Missing session');
  await f.watcher.setCommentWatch(session, 12, true);
  const read = f.watcher.onRunEnded(f.sessionId);
  await started.promise;
  f.watcher.close();
  f.db.close();
  pending.resolve(false);
  await expect(read).resolves.toBeUndefined();
});

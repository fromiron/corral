import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const failing = (...names: string[]) =>
  names.map((name) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    detailsUrl: `https://ci/${name}`,
  }));

async function setup(
  options: { started?: boolean; failSave?: () => boolean; db?: Db; sessionId?: string } = {},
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
  let current = pr();
  const context = {
    branch: 'corral/login-fix',
    base: 'main',
    repo: 'acme/widgets',
    head: HEAD_A,
    copyGeneration: 1,
  };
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
      await repository.updateSessionEntry(id, entryId, {
        state: 'dismissed',
        dismissal: { by: 'corral', reason },
      });
    },
    read: async (id) => {
      await watcher.observe(id, context, [current], 'server');
    },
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
      current = next;
    },
    screen: (next: WatchedPr) => watcher.observe(sessionId, context, [next], 'screen'),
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
      (migration) => migration.name === '0062_session_triage_provenance',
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
      (migration) => migration.name === '0062_session_triage_provenance',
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
});

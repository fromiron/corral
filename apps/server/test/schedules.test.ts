import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResolvedPermissionMode, ScheduleDraft } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { type ScheduleDependencies, ScheduleService } from '../src/schedules/service.ts';
import { ScheduleStore } from '../src/schedules/store.ts';
import { nextScheduleTime } from '../src/schedules/time.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});
const draft: ScheduleDraft = {
  title: 'Morning report',
  projectId: 'default',
  timezone: 'UTC',
  destination: { kind: 'existing', sessionId: 'conversation' },
  rule: { kind: 'daily', time: '09:00' },
  condition: 'always',
  request: { brief: 'Summarize the notes.', choice: { modelProfile: 'model-a' }, mode: 'mock' },
};

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'corral-schedule-'));
  const dbPath = join(dir, 'state.db');
  const db = openDatabase(dbPath);
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let now = '2026-10-19T08:00:00.000Z',
    counter = 0;
  let permission: ResolvedPermissionMode = { mode: 'auto', source: 'builtin' };
  let refusal: 'folder_unavailable' | 'project_missing' | null = null;
  let pause: Gate | undefined;
  let busy = false;
  let seen: string | null = 'first';
  const failed = new Set<string>();
  const active = new Set<string>();
  const results = new Map<
    string,
    { runId: string; sessionId: string; permission: ResolvedPermissionMode }
  >();
  const started: string[] = [],
    recorded: string[] = [];
  const deps: ScheduleDependencies = {
    now: () => now,
    id: () => 'schedule_' + ++counter,
    timers: new FakeClock(),
    validate: () => {},
    inspect: () => ({ permission, target: 'direct', problem: refusal }),
    busy: () => busy,
    active: (id) => active.has(id),
    succeeded: (id) => !failed.has(id),
    observe: async () => seen,
    previous: (id) => results.get(id) ?? null,
    async start(s, o, signal, admit) {
      await pause?.wait();
      admit();
      if (signal.aborted) throw new Error('cancelled');
      const runId = 'run_' + (started.length + 1);
      started.push(runId);
      const run = {
        runId,
        sessionId: s.destination.kind === 'existing' ? s.destination.sessionId : 'new_conversation',
        permission,
      };
      results.set(o.commandId, run);
      active.add(runId);
      return run;
    },
    record: (_s, o) => {
      recorded.push(o.id);
    },
    cleanup: async () => {},
  };
  const store = new ScheduleStore(db);
  const service = new ScheduleService(store, deps);
  return {
    dbPath,
    store,
    service,
    deps,
    active,
    results,
    started,
    recorded,
    failed,
    see: (value: string | null) => {
      seen = value;
    },
    set: (value: string) => {
      now = value;
    },
    policy: (p: ResolvedPermissionMode) => {
      permission = p;
    },
    refuse: (r: typeof refusal) => {
      refusal = r;
    },
    occupy: () => {
      busy = true;
    },
    hold: () => {
      pause = new Gate();
      return pause;
    },
  };
}

it('claims one due slot across two SQLite connections and ticks, and resolves permission again at the next fire', async () => {
  const s = fixture(),
    schedule = s.service.create(draft);
  const db2 = openDatabase(s.dbPath);
  try {
    const other = new ScheduleService(new ScheduleStore(db2), s.deps);
    s.set('2026-10-19T09:00:00.000Z');
    await Promise.all([s.service.tick(), other.tick(), s.service.tick()]);
    expect(s.started).toEqual(['run_1']);
    s.active.clear();
    s.policy({ mode: 'ask', source: 'conversation' });
    s.set('2026-10-20T09:00:00.000Z');
    await other.tick();
    expect(s.service.history(schedule.id).occurrences).toMatchObject([
      {
        dueAt: '2026-10-20T09:00:00.000Z',
        outcome: 'started',
        runId: 'run_2',
        permissionMode: 'ask',
        permissionModeSource: 'conversation',
        target: 'direct',
      },
      {
        dueAt: '2026-10-19T09:00:00.000Z',
        outcome: 'started',
        runId: 'run_1',
        permissionMode: 'auto',
        permissionModeSource: 'builtin',
      },
    ]);
    expect(s.recorded).toHaveLength(2);
  } finally {
    db2.close();
  }
});

it('advances a new revision due at the same instant after a clock rollback', async () => {
  const s = fixture();
  const sc = s.service.create(draft);
  const due = '2026-10-19T09:00:00.000Z';
  s.set(due);
  await s.service.tick();
  s.active.clear();
  s.set('2026-10-19T08:59:59.000Z');
  s.service.update(sc.id, { ...draft, title: 'Edited' }, 1);
  s.set(due);
  await s.service.tick();
  await s.service.tick();
  expect(s.service.list()[0]?.nextAt).toBe('2026-10-20T09:00:00.000Z');
  expect(s.service.history(sc.id).occurrences).toMatchObject([
    { revision: 2, dueAt: due, outcome: 'started' },
    { revision: 1, dueAt: due, outcome: 'started' },
  ]);
});

it('starts once on a new project even when both projects have identical files', async () => {
  const s = fixture();
  const watch: ScheduleDraft = {
    ...draft,
    destination: { kind: 'new', target: 'worktree' },
    condition: 'files_changed',
  };
  const sc = s.service.create(watch);
  s.set('2026-10-19T09:00:00.000Z');
  await s.service.tick();
  s.active.clear();
  s.service.update(sc.id, { ...watch, projectId: 'other' }, 1);
  s.set('2026-10-20T09:00:00.000Z');
  await s.service.tick();
  s.active.clear();
  s.set('2026-10-21T09:00:00.000Z');
  await s.service.tick();
  expect(s.service.history(sc.id).occurrences).toMatchObject([
    { revision: 2, reason: 'unchanged' },
    { revision: 2, outcome: 'started' },
    { revision: 1, outcome: 'started' },
  ]);
});

it('starts a conditional schedule only when what it watches changed since the last successful run', async () => {
  const s = fixture();
  let schedule = s.service.create({ ...draft, condition: 'files_changed' });
  let day = 19;
  const fire = async () => {
    s.active.clear();
    s.set(`2026-10-${day++}T09:00:00.000Z`);
    await s.service.tick();
    return s.service.history(schedule.id).occurrences[0];
  };
  const unchanged = { outcome: 'skipped', reason: 'unchanged', runId: null, basis: null };
  expect(await fire()).toMatchObject({ outcome: 'started', basis: 'first' });
  expect(await fire()).toMatchObject(unchanged);
  s.see('second');
  expect(await fire()).toMatchObject({ outcome: 'started', basis: 'second' });
  s.see('written by the run');
  s.service.workEnded((runId) => runId === 'run_2');
  await vi.waitFor(() =>
    expect(s.store.lastStarted(schedule.id)?.basis).toBe('written by the run'),
  );
  expect(await fire()).toMatchObject(unchanged);
  s.failed.add('run_2');
  expect(await fire()).toMatchObject({ outcome: 'started' });
  s.see(null);
  expect(await fire()).toMatchObject({ outcome: 'blocked', reason: 'condition_unreadable' });
  s.see('written by the run');
  expect(await fire()).toMatchObject(unchanged);
  schedule = s.service.update(
    schedule.id,
    { ...draft, condition: 'files_changed', request: { ...draft.request, brief: 'Another.' } },
    schedule.revision,
  );
  expect(await fire()).toMatchObject({ outcome: 'started' });
  s.active.clear();
  expect(await s.service.runNow(schedule.id, schedule.revision, 'by_hand')).toMatchObject({
    outcome: 'started',
    manual: true,
  });
  expect(s.started).toHaveLength(5);
});

it('compresses obsolete wall-clock slots and fires the latest only inside Harbor’s inclusive ten-minute grace', async () => {
  const s = fixture(),
    sc = s.service.create(draft);
  s.set('2026-10-23T09:10:00.000Z');
  await s.service.recover();
  await s.service.tick();
  expect(s.service.history(sc.id).occurrences).toMatchObject([
    { outcome: 'started', dueAt: '2026-10-23T09:00:00.000Z', firedAt: '2026-10-23T09:10:00.000Z' },
    {
      outcome: 'skipped',
      reason: 'missed_window',
      dueAt: '2026-10-19T09:00:00.000Z',
      missedThrough: '2026-10-22T09:00:00.000Z',
      sessionId: null,
      runId: null,
    },
  ]);
  s.set('2026-10-27T09:10:00.001Z');
  await s.service.tick();
  expect(s.service.history(sc.id).occurrences[0]).toMatchObject({
    reason: 'missed_window',
    missedThrough: '2026-10-27T09:00:00.000Z',
  });
  expect(s.started).toHaveLength(1);
});

it.each([
  { kind: 'interval', everyMs: 60_000 },
  { kind: 'once', at: '2026-10-19T08:01:00.000Z' },
] as const)('fires an overdue $kind once without filling an offline backlog', async (rule) => {
  const s = fixture(),
    sc = s.service.create({ ...draft, rule });
  s.set('2026-10-23T10:00:00.000Z');
  await s.service.recover();
  await s.service.tick();
  expect(s.started).toHaveLength(1);
  expect(s.service.history(sc.id).occurrences).toHaveLength(1);
  expect(s.service.list()[0]?.nextAt).toBe(
    rule.kind === 'once' ? null : '2026-10-23T10:01:00.000Z',
  );
});

it('records a busy earlier occurrence and an independently occupied conversation without delivering another request', async () => {
  const s = fixture(),
    sc = s.service.create(draft);
  await s.service.runNow(sc.id, 1, 'first');
  expect(await s.service.runNow(sc.id, 1, 'overlap')).toMatchObject({
    outcome: 'skipped',
    reason: 'previous_running',
    runId: null,
    sessionId: null,
  });
  s.active.clear();
  s.occupy();
  expect(await s.service.runNow(sc.id, 1, 'busy')).toMatchObject({
    outcome: 'skipped',
    reason: 'conversation_busy',
  });
  expect(s.recorded).toHaveLength(1);
  expect(s.started).toHaveLength(1);
});

it('records the next due occurrence while an earlier request is still preparing', async () => {
  const s = fixture();
  const sc = s.service.create({ ...draft, rule: { kind: 'interval', everyMs: 60_000 } });
  const gate = s.hold();
  s.set('2026-10-19T08:01:00.000Z');
  const first = s.service.tick();
  s.set('2026-10-19T08:02:00.000Z');
  const second = s.service.tick();
  try {
    expect(s.service.history(sc.id).occurrences).toMatchObject([
      { reason: 'previous_running', outcome: 'skipped' },
      { outcome: null },
    ]);
  } finally {
    gate.open();
    await Promise.all([first, second]);
  }
  expect(s.started).toHaveLength(1);
});

it.each(['pause', 'edit', 'delete'] as const)(
  'does not admit an old request if %s wins while its due fire is preparing',
  async (change) => {
    const s = fixture(),
      sc = s.service.create(draft),
      gate = s.hold();
    s.set('2026-10-19T09:00:00.000Z');
    const pending = s.service.tick();
    try {
      expect(s.service.history(sc.id).occurrences[0]?.outcome).toBeNull();
      if (change === 'pause') s.service.enable(sc.id, 1, false);
      else if (change === 'edit') s.service.update(sc.id, { ...draft, title: 'Replacement' }, 1);
      else s.service.remove(sc.id, 1);
    } finally {
      gate.open();
    }
    await pending;
    expect(s.started).toEqual([]);
    expect(s.recorded).toEqual([]);
    expect(s.service.history(sc.id).occurrences).toMatchObject([
      {
        outcome: 'skipped',
        reason: { pause: 'schedule_paused', edit: 'schedule_edited', delete: 'schedule_deleted' }[
          change
        ],
        runId: null,
        sessionId: null,
      },
    ]);
  },
);

it('returns the same run-now after edit and deletion and refuses another payload with its command ID', async () => {
  const s = fixture(),
    sc = s.service.create(draft),
    once = await s.service.runNow(sc.id, 1, 'retry');
  const edit = s.service.update(sc.id, { ...draft, title: 'New' }, 1);
  expect(await s.service.runNow(sc.id, 1, 'retry')).toEqual(once);
  await expect(s.service.runNow(sc.id, edit.revision, 'retry')).rejects.toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
  });
  s.service.remove(sc.id, edit.revision);
  expect(await s.service.runNow(sc.id, 1, 'retry')).toEqual(once);
  expect(s.started).toHaveLength(1);
  expect(s.service.list()).toEqual([]);
});

it.each(['with_run', 'before_run'] as const)(
  'recovers the claimed request %s from its own command without firing it again',
  async (stage) => {
    const s = fixture(),
      sc = s.service.create(draft);
    const o = s.store.claim(sc, '2026-10-19T09:00:00.000Z', '2026-10-19T09:00:00.000Z', {
      manualId: 'reboot',
    });
    if (!o) throw new Error('missing claim');
    if (stage === 'with_run')
      s.results.set(o.commandId, {
        runId: 'saved_run',
        sessionId: 'conversation',
        permission: { mode: 'ask', source: 'project' },
      });
    await s.service.recover();
    await s.service.recover();
    const expected =
      stage === 'with_run'
        ? {
            outcome: 'started',
            runId: 'saved_run',
            permissionMode: 'ask',
            permissionModeSource: 'project',
          }
        : { outcome: 'failed_to_start', reason: 'host_interrupted', runId: null, sessionId: null };
    expect(s.service.history(sc.id).occurrences).toMatchObject([expected]);
    expect(s.started).toEqual([]);
    expect(s.recorded).toHaveLength(stage === 'with_run' ? 1 : 0);
  },
);

it.each(['folder_unavailable', 'project_missing'] as const)(
  'retains a blocked history only when the target becomes %s',
  async (reason) => {
    const s = fixture(),
      sc = s.service.create({ ...draft, destination: { kind: 'new', target: 'worktree' } });
    s.refuse(reason);
    const o = await s.service.runNow(sc.id, 1, reason);
    expect(o).toMatchObject({
      outcome: 'blocked',
      reason,
      sessionId: null,
      runId: null,
      target: null,
    });
    expect(s.started).toEqual([]);
    expect(s.recorded).toEqual([]);
  },
);

it('skips nonexistent local times, uses one repeated time and preserves a weekly schedule through a DST gap', () => {
  expect(
    nextScheduleTime(
      { kind: 'daily', time: '02:30' },
      'America/New_York',
      '2026-03-08T05:00:00.000Z',
    ),
  ).toBe('2026-03-09T06:30:00.000Z');
  expect(
    nextScheduleTime(
      { kind: 'daily', time: '01:30' },
      'America/New_York',
      '2026-11-01T05:30:00.000Z',
    ),
  ).toBe('2026-11-02T06:30:00.000Z');
  expect(
    nextScheduleTime(
      { kind: 'weekly', time: '02:30', weekdays: [0] },
      'America/New_York',
      '2026-03-01T08:00:00.000Z',
    ),
  ).toBe('2026-03-15T06:30:00.000Z');
});

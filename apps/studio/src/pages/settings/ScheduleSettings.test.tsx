// @vitest-environment jsdom
import type { Schedule, ScheduledOccurrence } from '@corral/contracts';
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { Schedules } from './ScheduleSettings.tsx';

// features/scheduled-runs.md "화면".

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    search,
    params,
  }: {
    children?: ReactNode;
    search?: Record<string, unknown>;
    params?: Record<string, string>;
  }) => (
    <a href="#link" data-search={JSON.stringify(search)} data-session={params?.sessionId}>
      {children}
    </a>
  ),
}));
Element.prototype.getAnimations ??= () => [];

const words = messages.Schedules;
const PROJECT = 'project_one';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function schedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 'schedule_one',
    title: 'Morning check',
    projectId: PROJECT,
    destination: { kind: 'new', target: 'worktree' },
    timezone: 'UTC',
    rule: { kind: 'weekly', time: '09:00', weekdays: [1, 2, 3, 4, 5] },
    condition: 'always',
    request: { brief: 'Read the failing tests', choice: { modelProfile: 'model-a' }, mode: 'mock' },
    revision: 1,
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    enabled: true,
    nextAt: '2026-12-10T09:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function occurrence(overrides: Partial<ScheduledOccurrence> = {}): ScheduledOccurrence {
  return {
    id: 'occurrence_one',
    scheduleId: 'schedule_one',
    revision: 1,
    commandId: 'command_one',
    manual: false,
    dueAt: '2026-12-09T09:00:00.000Z',
    firedAt: '2026-12-09T09:00:01.000Z',
    missedThrough: null,
    outcome: 'started',
    reason: null,
    errorCode: null,
    runId: 'run_one',
    sessionId: 'session_one',
    permissionMode: 'auto',
    permissionModeSource: 'project',
    target: 'worktree',
    basis: null,
    ...overrides,
  };
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
}

type Call = { method: string; path: string; body: Record<string, unknown> | null };

async function shown(initial: Schedule[] = [], history: ScheduledOccurrence[] = [], item?: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  fixture.services = {
    mode: 'server',
    live: false,
    models: null,
    repository: {
      listSessions: async () => [{ sessionId: 'session_one', title: 'Login fixes' }],
    },
  };
  const server = {
    schedules: initial,
    history: { schedule_one: history } as Record<string, ScheduledOccurrence[]>,
    calls: [] as Call[],
    refuse: null as { code: string; status: number } | null,
    drop: false,
    loseReceipt: false,
    failList: false,
  };
  const reply = (body: unknown, status = 200) => Response.json(body, { status });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/api\/v1/, '');
    const method = init.method ?? 'GET';
    if (path === '/session') return reply({ csrfToken: 'test' });
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    server.calls.push({ method, path, body });
    if (method !== 'GET' && server.drop) {
      server.drop = false;
      throw new TypeError('fetch failed');
    }
    if (method !== 'GET' && server.refuse) {
      const refused = server.refuse;
      server.refuse = null;
      return reply({ error: { code: refused.code, message: 'server words' } }, refused.status);
    }
    const [, , id, action] = (path.split('?')[0] ?? '').split('/');
    const found = server.schedules.find((item) => item.id === id);
    if (path === '/schedules' && method === 'GET')
      return server.failList
        ? reply({ error: { code: 'STORAGE_UNAVAILABLE' } }, 503)
        : reply({ schedules: server.schedules });
    if (path === '/schedules' && method === 'POST') {
      const created = {
        ...(body as unknown as Schedule),
        id: 'schedule_new',
        revision: 1,
        createdAt: '2026-12-09T08:00:00.000Z',
        updatedAt: '2026-12-09T08:00:00.000Z',
        enabled: true,
        nextAt: '2026-12-10T09:00:00.000Z',
        deletedAt: null,
      };
      server.schedules = [...server.schedules, created];
      if (server.loseReceipt) throw new TypeError('response lost');
      return reply(created);
    }
    if (!found) return reply({ error: { code: 'TARGET_NOT_FOUND', message: 'x' } }, 404);
    const replace = (next: Schedule) => {
      server.schedules = server.schedules.map((item) => (item.id === next.id ? next : item));
      return reply(next);
    };
    if (method === 'PUT')
      return replace({ ...found, ...(body?.draft as object), revision: found.revision + 1 });
    if (action === 'pause')
      return replace({ ...found, enabled: false, nextAt: null, revision: found.revision + 1 });
    if (action === 'resume')
      return replace({
        ...found,
        enabled: true,
        nextAt: '2026-12-10T09:00:00.000Z',
        revision: found.revision + 1,
      });
    if (action === 'run') {
      const made = occurrence({
        id: `occurrence_${server.calls.length}`,
        commandId: String(body?.commandId),
        manual: true,
        dueAt: '2026-12-09T10:30:00.000Z',
        runId: 'run_manual',
      });
      server.history[found.id] = [made, ...(server.history[found.id] ?? [])];
      if (server.loseReceipt) throw new TypeError('response lost');
      return reply(made);
    }
    if (action?.startsWith('occurrences'))
      return reply({ occurrences: server.history[found.id] ?? [], nextCursor: null });
    if (method === 'DELETE') {
      server.schedules = server.schedules.map((item) =>
        item.id === found.id ? { ...item, deletedAt: '2026-12-09T11:00:00.000Z' } : item,
      );
      return new Response(null, { status: 204 });
    }
    return reply({ error: { code: 'SCHEMA_INVALID', message: 'x' } }, 400);
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SettingsNavigationContext.Provider
          value={{
            projects: [],
            returnTo: '/projects',
            search: {},
            item,
            link: (section) => ({ to: `/settings/${section}`, search: {}, resetScroll: false }),
          }}
        >
          <Schedules projectId={PROJECT} />
        </SettingsNavigationContext.Provider>
      </IntlProvider>,
    ),
  );
  const button = (name: string, scope: ParentNode = document) =>
    [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.textContent?.trim() === name || el.getAttribute('aria-label') === name,
    );
  const press = async (name: string, scope?: ParentNode) => {
    const found = await vi.waitFor(() => {
      const el = button(name, scope);
      expect(el).toBeDefined();
      return must(el);
    });
    await act(async () => found.click());
  };
  const toggle = () =>
    [...container.querySelectorAll<HTMLElement>('[role="switch"]')].find(
      (el) =>
        document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ===
        words.follow.replace('{name}', 'Morning check'),
    );
  const row = () => container.querySelector<HTMLButtonElement>('li button[aria-expanded]');
  const records = () => [
    ...container.querySelectorAll<HTMLElement>(`[aria-label="${words.history}"] > li`),
  ];
  const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    await act(async () => {
      setter?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  return { server, container, press, toggle, row, records, type };
}

it('creates a weekday-morning schedule in the window’s time zone for a new worktree', async () => {
  const view = await shown();
  await vi.waitFor(() => expect(view.container.textContent).toContain(words.empty));
  await view.press(words.new);
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(found).not.toBeNull();
    return must(found);
  });
  const [name] = dialog.querySelectorAll('input');
  await view.type(must(name), 'Morning check');
  await view.type(must(dialog.querySelector('textarea')), 'Read the failing tests');
  await view.press(words.create, dialog);
  await vi.waitFor(() =>
    expect(view.server.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      title: 'Morning check',
      projectId: PROJECT,
      destination: { kind: 'new', target: 'worktree' },
      timezone: 'UTC',
      rule: { kind: 'weekly', time: '09:00', weekdays: [1, 2, 3, 4, 5] },
      request: { brief: 'Read the failing tests', mode: 'mock' },
    }),
  );
  await vi.waitFor(() =>
    expect(view.row()?.parentElement?.textContent).toContain('Weekdays 09:00'),
  );
  expect(view.row()?.parentElement?.textContent).toContain('Next Dec 10, 09:00');
  expect(view.toggle()?.getAttribute('aria-checked')).toBe('true');
});

it('recovers the original create command and draft after a lost receipt and remount', async () => {
  const view = await shown();
  await view.press(words.new);
  const dialog = await vi.waitFor(() =>
    must(document.querySelector<HTMLElement>('[role="dialog"]')),
  );
  await view.type(must(dialog.querySelector('input')), 'Morning check');
  await view.type(must(dialog.querySelector('textarea')), 'Read the failing tests');
  view.server.loseReceipt = true;
  await view.press(words.create, dialog);
  const first = view.server.calls.find((call) => call.method === 'POST')?.body;
  expect(first?.commandId).toEqual(expect.any(String));
  await vi.waitFor(() =>
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(messages.WorkResult.lost),
  );
  await cleanups.pop()?.();
  const again = await shown(view.server.schedules);
  await again.press(messages.RunCommands.retrySameCommand);
  const reopened = await vi.waitFor(() =>
    must(document.querySelector<HTMLElement>('[role="dialog"]')),
  );
  expect(reopened.querySelector('input')?.value).toBe('Morning check');
  await again.press(messages.RunCommands.retrySameCommand, reopened);
  expect(again.server.calls.find((call) => call.method === 'POST')?.body).toEqual(first);
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(again.container.textContent).toContain(words.new);
});

it('keeps the saved wall-clock zone when renaming from another time zone', async () => {
  const view = await shown([
    schedule({ timezone: 'Asia/Tokyo', rule: { kind: 'daily', time: '09:00' } }),
  ]);
  await act(async () => view.row()?.click());
  await view.press(words.edit);
  const dialog = await vi.waitFor(() =>
    must(document.querySelector<HTMLElement>('[role="dialog"]')),
  );
  await view.type(must(dialog.querySelector('input')), 'Renamed');
  await view.press(words.save, dialog);
  await vi.waitFor(() =>
    expect(view.server.schedules[0]).toMatchObject({
      title: 'Renamed',
      timezone: 'Asia/Tokyo',
      rule: { kind: 'daily', time: '09:00' },
    }),
  );
});

it.each(['refresh', 'missing'] as const)(
  'evicts a locally changed schedule after peer deletion on %s',
  async (source) => {
    const view = await shown([schedule()]);
    await vi.waitFor(() => expect(view.toggle()).toBeDefined());
    await act(async () => view.toggle()?.click());
    await vi.waitFor(() => expect(view.toggle()?.getAttribute('aria-checked')).toBe('false'));
    view.server.schedules = [];
    if (source === 'refresh') {
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
    } else {
      view.server.failList = true;
      await act(async () => view.toggle()?.click());
    }
    await vi.waitFor(() => expect(view.row()).toBeNull());
  },
);

it('saves a chosen interval in minutes with its condition', async () => {
  const view = await shown();
  await view.press(words.new);
  const dialog = await vi.waitFor(() =>
    must(document.querySelector<HTMLElement>('[role="dialog"]')),
  );
  const [name] = dialog.querySelectorAll('input');
  await view.type(must(name), 'Watch the queue');
  await view.type(must(dialog.querySelector('textarea')), 'Check the queue');
  await act(async () =>
    dialog
      .querySelector<HTMLElement>(`button[role="combobox"][aria-label="${words.fields.when}"]`)
      ?.click(),
  );
  const interval = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === words.presets.interval,
    );
    expect(found).toBeDefined();
    return must(found);
  });
  await act(async () => interval.click());
  const minutes = await vi.waitFor(() => {
    const found = dialog.querySelector<HTMLInputElement>('input[type="number"]');
    expect(found).not.toBeNull();
    return must(found);
  });
  await view.type(minutes, '30');
  await act(async () =>
    dialog
      .querySelector<HTMLElement>(`button[role="combobox"][aria-label="${words.fields.condition}"]`)
      ?.click(),
  );
  const changed = await vi.waitFor(() =>
    must(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent === words.condition.files_changed,
      ),
    ),
  );
  await act(async () => changed.click());
  await view.press(words.create, dialog);
  await vi.waitFor(() =>
    expect(view.server.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      rule: { kind: 'interval', everyMs: 1_800_000 },
      condition: 'files_changed',
    }),
  );
  await vi.waitFor(() =>
    expect(view.container.textContent).toContain(words.condition.files_changed),
  );
});

it('pauses with the switch and still runs now, newest record first with its run link', async () => {
  const view = await shown([schedule()], [occurrence()]);
  await vi.waitFor(() => expect(view.toggle()?.getAttribute('aria-checked')).toBe('true'));
  await act(async () => view.toggle()?.click());
  await vi.waitFor(() =>
    expect(view.server.calls.find((call) => call.path.endsWith('/pause'))?.body).toEqual({
      expectedRevision: 1,
    }),
  );
  await vi.waitFor(() => expect(view.toggle()?.getAttribute('aria-checked')).toBe('false'));
  expect(view.row()?.parentElement?.textContent).not.toContain('Next');
  expect(view.server.calls.some((call) => call.path.includes('/occurrences'))).toBe(false);
  await act(async () => view.row()?.click());
  await vi.waitFor(() => expect(view.records()).toHaveLength(1));
  await view.press(words.runNow);
  await vi.waitFor(() => expect(view.records()).toHaveLength(2));
  const [top] = view.records();
  expect(top?.textContent).toContain(words.manual);
  expect(top?.textContent).toContain(words.outcome.started);
  expect(top?.querySelector('a')?.textContent).toBe(words.openRun);
  expect(top?.querySelector('a')?.getAttribute('data-search')).toContain('run_manual');
  expect(view.server.calls.find((call) => call.path.endsWith('/run'))?.body).toMatchObject({
    expectedRevision: 2,
  });
});

it('opens the schedule a Run came from, and only the list when that schedule is gone', async () => {
  const two = schedule({ id: 'schedule_two', title: 'Evening check' });
  const rows = (view: Awaited<ReturnType<typeof shown>>) =>
    [...view.container.querySelectorAll<HTMLButtonElement>('li button[aria-expanded]')].map((el) =>
      el.getAttribute('aria-expanded'),
    );
  const opened = await shown([schedule(), two], [], 'schedule:schedule_two');
  await vi.waitFor(() => expect(rows(opened)).toEqual(['false', 'true']));
  const gone = await shown([schedule(), two], [], 'schedule:schedule_removed');
  await vi.waitFor(() => expect(rows(gone)).toEqual(['false', 'false']));
});

it('sends the same command again after a lost answer and a new one after an answer', async () => {
  const view = await shown([schedule()]);
  await vi.waitFor(() => expect(view.row()).not.toBeNull());
  await act(async () => view.row()?.click());
  view.server.drop = true;
  await view.press(words.runNow);
  await vi.waitFor(() => expect(view.container.querySelector('[role="alert"]')).not.toBeNull());
  await view.press(messages.RunCommands.retrySameCommand);
  await vi.waitFor(() => expect(view.records()).toHaveLength(1));
  await view.press(words.runNow);
  await vi.waitFor(() => expect(view.records()).toHaveLength(2));
  const sent = view.server.calls
    .filter((call) => call.path.endsWith('/run'))
    .map((call) => call.body?.commandId);
  expect(sent).toHaveLength(3);
  expect(sent[1]).toBe(sent[0]);
  expect(sent[2]).not.toBe(sent[1]);
});

it('recovers the original manual run revision across a lost receipt, peer edit and reload', async () => {
  const view = await shown([schedule()], [], 'schedule:schedule_one');
  view.server.loseReceipt = true;
  await view.press(words.runNow);
  const first = view.server.calls.find((call) => call.path.endsWith('/run'));
  expect(first?.body).toMatchObject({ commandId: expect.any(String), expectedRevision: 1 });
  await cleanups.pop()?.();
  const again = await shown(
    [schedule({ revision: 2 })],
    view.server.history.schedule_one,
    'schedule:schedule_one',
  );
  expect(again.container.querySelector('[role="alert"]')?.textContent).toBe(
    messages.WorkResult.lost,
  );
  expect(again.server.calls.every((call) => call.method === 'GET')).toBe(true);
  await again.press(messages.RunCommands.retrySameCommand);
  expect(again.server.calls.find((call) => call.path.endsWith('/run'))).toEqual(first);
  await again.press(words.runNow);
  expect(
    again.server.calls.filter((call) => call.path.endsWith('/run')).at(-1)?.body,
  ).toMatchObject({
    expectedRevision: 2,
    commandId: expect.not.stringMatching(String(first?.body?.commandId)),
  });
});

it('reads a skipped occurrence as one record with its reason and the permission it held', async () => {
  const view = await shown(
    [schedule()],
    [
      occurrence({
        outcome: 'skipped',
        reason: 'previous_running',
        runId: null,
        sessionId: null,
      }),
    ],
  );
  await vi.waitFor(() => expect(view.row()).not.toBeNull());
  await act(async () => view.row()?.click());
  await vi.waitFor(() => expect(view.records()).toHaveLength(1));
  const [record] = view.records();
  expect(record?.textContent).toContain(words.outcome.skipped);
  expect(record?.textContent).toContain(words.reason.previous_running);
  expect(record?.querySelector('a')).toBeNull();
  const permission = `${messages.Permission.label} ${messages.Composer.permissionMode.auto} · ${messages.Permission.source.project}`;
  expect(record?.textContent?.split(permission)).toHaveLength(2);
});

it('says a change made elsewhere in place and reads the list again', async () => {
  const view = await shown([schedule()]);
  await vi.waitFor(() => expect(view.toggle()).not.toBeNull());
  const reads = () =>
    view.server.calls.filter((call) => call.method === 'GET' && call.path === '/schedules').length;
  const before = reads();
  view.server.refuse = { code: 'REVISION_CONFLICT', status: 409 };
  await act(async () => view.toggle()?.click());
  await vi.waitFor(() =>
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
      words.problem.conflict,
    ),
  );
  await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
  expect(view.container.textContent).not.toContain('server words');
});

it('returns focus without deleting on Escape and preserves a schedule when removal fails', async () => {
  const view = await shown([schedule()]);
  await vi.waitFor(() => expect(view.row()).not.toBeNull());
  await act(async () => view.row()?.click());
  const confirm = () => must(document.querySelector<HTMLElement>('[role="dialog"]'));
  const trigger = () =>
    [...view.container.querySelectorAll('button')].find(
      (button) => button.textContent === words.delete,
    );
  await view.press(words.delete);
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe(words.cancel));
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(view.server.calls.some((call) => call.method === 'DELETE')).toBe(false);
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
  await view.press(words.delete);
  view.server.refuse = { code: 'INTERNAL', status: 503 };
  await view.press(words.delete, confirm());
  await vi.waitFor(() => expect(view.container.querySelector('[role="alert"]')).not.toBeNull());
  expect(view.container.textContent).toContain('Morning check');
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
});

it('deletes only after the confirmation names the schedule', async () => {
  const view = await shown([schedule({ revision: 4 })]);
  await vi.waitFor(() => expect(view.row()).not.toBeNull());
  await act(async () => view.row()?.click());
  await view.press(words.delete);
  const confirm = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');
    expect(found?.textContent).toContain(words.deleteTitle.replace('{name}', 'Morning check'));
    return must(found);
  });
  expect(confirm.textContent).toContain(words.deleteBody);
  expect(view.server.calls.some((call) => call.method === 'DELETE')).toBe(false);
  await view.press(words.delete, confirm);
  await vi.waitFor(() =>
    expect(view.server.calls.find((call) => call.method === 'DELETE')?.body).toEqual({
      expectedRevision: 4,
    }),
  );
  await vi.waitFor(() => expect(view.container.textContent).toContain(words.empty));
});

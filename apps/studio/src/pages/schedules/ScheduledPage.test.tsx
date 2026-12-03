// @vitest-environment jsdom
import type { Schedule, ScheduleDraft, ScheduledOccurrence } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { Button } from '@corral/react/components';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { automationShownRuns } from '../../workbench/scheduledRuns.ts';
import { ScheduledPage } from './ScheduledPage.tsx';

const fixture = vi.hoisted(() => {
  const api = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    history: vi.fn(),
    run: vi.fn(),
  };
  const services = {
    mode: 'server',
    live: false,
    repository: {
      listProjects: vi.fn(async () => [{ projectId: 'project_1', name: 'My project' }]),
      listSessions: vi.fn(async () => [
        { sessionId: 'session_1', projectId: 'project_1', title: 'Daily notes', entries: [] },
      ]),
      getSession: vi.fn(),
    },
    models: { profiles: vi.fn(async () => [{ profileId: 'model-a' }]) },
    transport: { listRuns: vi.fn(), sendCommand: vi.fn() },
    cancelAuto: vi.fn(),
  };
  return { api, services };
});
vi.mock('../../schedules-api.ts', () => ({ schedulesApi: fixture.api }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to: _to,
    params: _params,
    search,
    ...props
  }: {
    children?: ReactNode;
    to?: string;
    params?: unknown;
    search?: unknown;
  }) => (
    <a href="#run" data-search={JSON.stringify(search ?? {})} {...props}>
      {children}
    </a>
  ),
}));

const schedule = (change: Partial<Schedule> = {}): Schedule => ({
  id: 'schedule_1',
  revision: 2,
  title: 'Daily project review',
  hostId: 'local',
  projectId: 'project_1',
  sessionId: 'session_1',
  timezone: 'UTC',
  rule: { kind: 'daily', time: '09:00' },
  enabled: true,
  request: {
    brief: 'Summarize the available information.',
    choice: { modelProfile: 'model-a' },
    mode: 'mock',
    permissionMode: 'ask',
    configRevision: 2,
  },
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  nextAt: '2026-11-11T09:00:00.000Z',
  deletedAt: null,
  ...change,
});
const started = (change: Partial<ScheduledOccurrence> = {}): ScheduledOccurrence => ({
  id: 'occurrence_1',
  scheduleId: 'schedule_1',
  revision: 2,
  dueAt: '2026-11-10T09:00:00.000Z',
  commandId: 'scheduled_1',
  manual: false,
  status: 'started',
  runId: 'run_1',
  detail: null,
  createdAt: '2026-11-10T09:00:00.000Z',
  ...change,
});
const run = (status: RunSummary['status']) =>
  ({
    runId: 'run_1',
    sessionId: 'session_1',
    status,
    startedAt: '2026-11-10T09:00:01.000Z',
  }) as RunSummary;

let container: HTMLElement;
let dispose: () => Promise<void>;
beforeEach(() => {
  for (const mock of Object.values(fixture.api)) mock.mockReset();
  fixture.services.transport.listRuns.mockReset();
  fixture.services.transport.sendCommand.mockReset();
  fixture.services.cancelAuto.mockReset();
  fixture.services.mode = 'server';
  fixture.services.repository.getSession.mockReset();
  fixture.services.repository.getSession.mockImplementation(async (sessionId: string) => ({
    sessionId,
    projectId: 'project_1',
    title: 'Daily notes',
  }));
  fixture.api.list.mockResolvedValue({ schedules: [] });
  fixture.api.history.mockResolvedValue({ occurrences: [] });
  fixture.services.transport.listRuns.mockResolvedValue([]);
});
afterEach(async () => {
  await dispose?.();
  vi.unstubAllGlobals();
});

async function page() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let disposed = false;
  dispose = async () => {
    if (disposed) return;
    disposed = true;
    await act(async () => root.unmount());
    container.remove();
  };
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ScheduledPage />
      </IntlProvider>,
    );
  });
  await settle();
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const button = (name: string | RegExp) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => {
    const label = item.getAttribute('aria-label') ?? item.textContent?.trim() ?? '';
    return typeof name === 'string' ? label === name : name.test(label);
  });
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const click = (element: HTMLElement) => act(async () => element.click());
const field = (label: string) => {
  const found = [...container.querySelectorAll('label')].find((item) =>
    item.textContent?.startsWith(label),
  );
  const control = found?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!control) throw new Error(`no field ${label}`);
  return control;
};
const type = (control: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const prototype =
      control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
const history = () => container.querySelector<HTMLElement>('section[aria-label="Run history"]');
const toggle = (name: string) => {
  const found = [...container.querySelectorAll<HTMLElement>('[role="switch"]')].find(
    (item) =>
      document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  );
  if (!found) throw new Error(`no switch ${name}`);
  return found;
};

it('lists each schedule with its timing, state and last result', async () => {
  fixture.api.list.mockResolvedValue({
    schedules: [
      schedule(),
      schedule({
        id: 'schedule_2',
        title: 'Weekly digest',
        enabled: false,
        rule: { kind: 'weekly', time: '18:30', weekdays: [1, 3] },
      }),
    ],
  });
  fixture.api.history.mockImplementation(async (id: string) => ({
    occurrences: id === 'schedule_1' ? [started()] : [],
  }));
  fixture.services.transport.listRuns.mockResolvedValue([run('succeeded')]);
  await page();
  const rows = [...container.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim()),
  );
  expect(rows).toEqual([
    [
      'Daily project review',
      'Every day at 09:00',
      'Enabled',
      expect.stringContaining('Nov 11'),
      'Completed',
    ],
    ['Weekly digest', 'Mon, Wed at 18:30', 'Disabled', 'No upcoming run', 'Not run yet'],
  ]);
});

it('a refresh tick reads only the shown schedule’s history; opening, focus and actions read all', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const ids = ['schedule_1', 'schedule_2', 'schedule_3', 'schedule_4', 'schedule_5'];
    fixture.api.list.mockResolvedValue({
      schedules: ids.map((id, index) => schedule({ id, title: `Schedule ${index + 1}` })),
    });
    fixture.api.update.mockImplementation(async (current: Schedule, draft: ScheduleDraft) =>
      schedule({ ...current, ...draft, revision: current.revision + 1 }),
    );
    const read = () => fixture.api.history.mock.calls.map(([id]) => id).sort();
    await page();
    expect(read()).toEqual(ids);
    await click(button('Schedule 3'));
    fixture.api.history.mockClear();
    fixture.api.list.mockClear();
    fixture.services.transport.listRuns.mockClear();
    // Runs are read only by the shared run list, at its own 1.5 s step; the schedule's 3 s tick
    // reads the list and the shown history, and adds no run read of its own.
    await act(async () => vi.advanceTimersByTime(1500));
    await settle();
    expect(fixture.services.transport.listRuns).toHaveBeenCalledTimes(1);
    expect(fixture.api.list).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1500));
    await settle();
    expect(fixture.api.list).toHaveBeenCalledTimes(1);
    expect(fixture.services.transport.listRuns).toHaveBeenCalledTimes(2);
    expect(read()).toEqual(['schedule_3']);
    fixture.api.history.mockClear();
    await act(async () => window.dispatchEvent(new Event('focus')));
    await settle();
    expect(read()).toEqual(ids);
    fixture.api.history.mockClear();
    await click(toggle('Enable scheduled runs'));
    await settle();
    expect(fixture.api.update).toHaveBeenCalledTimes(1);
    expect(read()).toEqual(ids);
  } finally {
    vi.useRealTimers();
  }
});

it('saves a new schedule disabled, which its row and its switch then show', async () => {
  fixture.api.create.mockImplementation(async (draft: ScheduleDraft) =>
    schedule({ ...draft, id: 'schedule_new', revision: 1 }),
  );
  await page();
  await click(button('New schedule'));
  expect(toggle('Enable scheduled runs').getAttribute('aria-checked')).toBe('false');
  await type(field('Title'), 'Daily project review');
  await type(field('Request'), 'Summarize the available information.');
  await click(button('Save schedule'));
  await settle();
  expect(fixture.api.create).toHaveBeenCalledTimes(1);
  expect(fixture.api.create.mock.calls[0]?.[0]).toMatchObject({
    title: 'Daily project review',
    enabled: false,
    sessionId: 'session_1',
  });
  // No note says it again: the row's state and the switch are the result.
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.textContent).not.toContain('Saved as disabled');
  expect(toggle('Enable scheduled runs').getAttribute('aria-checked')).toBe('false');
});

it('the chosen schedule’s detail keeps only what its row lacks', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule({ timezone: 'Asia/Seoul' })] });
  await page();
  await click(button(/Daily project review/));
  await settle();
  const detail = container.querySelector<HTMLElement>('section[aria-labelledby]');
  const terms = [...(detail?.querySelectorAll('dt') ?? [])];
  // Timing and next run are on the row; at a narrow width, where the row drops them, the detail
  // shows them instead.
  const wide = terms.filter((term) => !term.parentElement?.className.includes('md:hidden'));
  expect(wide.map((term) => term.textContent)).toEqual(['Time zone', 'Target', 'How it runs']);
  expect(detail?.textContent).toContain('Asia/Seoul');
  // The switch is the one control and the one mark for enabled.
  expect(detail?.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(detail?.querySelector('[role="status"]')).toBeNull();
});

it('keeps a run status unknown when the run cannot be read, never completed', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.history.mockResolvedValue({ occurrences: [started()] });
  fixture.services.transport.listRuns.mockRejectedValue(new Error('offline'));
  await page();
  await click(button(/Daily project review/));
  const records = history();
  expect(records?.textContent).toContain('Started');
  expect(records?.textContent).toContain('Status unknown');
  expect(records?.textContent).not.toMatch(/Succeeded|Completed/);
  // Not known to wait for the person: the link only opens the run.
  expect(records?.querySelector('a')?.textContent).toBe('Open run');
  // A listing without that run is no better: still unknown.
  fixture.services.transport.listRuns.mockResolvedValue([
    { ...run('succeeded'), runId: 'run_other' },
  ]);
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  expect(history()?.textContent).toContain('Status unknown');
  expect(history()?.textContent).not.toContain('Completed');
});

it('a run waiting for the person is a link to respond; any other run is a link to open it', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.history.mockResolvedValue({ occurrences: [started()] });
  fixture.services.transport.listRuns.mockResolvedValue([run('awaiting_user')]);
  await page();
  await click(button(/Daily project review/));
  const link = () => history()?.querySelector('a');
  expect(link()?.textContent).toBe('Respond');
  expect(JSON.parse(link()?.getAttribute('data-search') ?? '{}')).toEqual({
    panel: 'run',
    view: 'run',
    run: 'run_1',
    respond: true,
  });
  // Once it moves on, the same row opens the run.
  fixture.services.transport.listRuns.mockResolvedValue([run('running')]);
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  expect(link()?.textContent).toBe('Open run');
  expect(JSON.parse(link()?.getAttribute('data-search') ?? '{}')).toEqual({
    panel: 'run',
    view: 'run',
    run: 'run_1',
  });
  // The column is named for what its links do.
  expect(history()?.querySelector('thead')?.textContent).toContain('Open run');
});

it('disabling stops future runs without cancelling the one in progress', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.history.mockResolvedValue({ occurrences: [started()] });
  fixture.services.transport.listRuns.mockResolvedValue([run('running')]);
  fixture.api.update.mockImplementation(async (current: Schedule, draft: ScheduleDraft) =>
    schedule({ ...draft, revision: current.revision + 1, nextAt: null }),
  );
  await page();
  await click(button(/Daily project review/));
  await click(toggle('Enable scheduled runs'));
  await settle();
  expect(fixture.api.update).toHaveBeenCalledTimes(1);
  expect(fixture.api.update.mock.calls[0]?.[0]).toMatchObject({ id: 'schedule_1', revision: 2 });
  expect(fixture.api.update.mock.calls[0]?.[1]).toMatchObject({ enabled: false });
  expect(fixture.api.remove).not.toHaveBeenCalled();
  expect(fixture.api.run).not.toHaveBeenCalled();
  expect(fixture.services.transport.sendCommand).not.toHaveBeenCalled();
  expect(fixture.services.cancelAuto).not.toHaveBeenCalled();
  expect(history()?.textContent).toContain('Working');
});

it('Run now asks once for a double click and keeps its command ID for a retry', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  let fail: (error: Error) => void = () => {};
  fixture.api.run.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
  // The server's history holds the firing from then on, as the reads after the action see it.
  fixture.api.run.mockImplementationOnce(async () => {
    fixture.api.history.mockResolvedValue({ occurrences: [started({ manual: true })] });
    return { occurrences: [started({ manual: true })] };
  });
  await page();
  await click(button(/Daily project review/));
  const runNow = button('Run now');
  await act(async () => {
    runNow.click();
    runNow.click();
  });
  expect(fixture.api.run).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error('The response was lost.')));
  await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('The response was lost.');
  await click(button('Run now'));
  await settle();
  expect(fixture.api.run).toHaveBeenCalledTimes(2);
  const [first, second] = fixture.api.run.mock.calls;
  expect(first?.[1]).toMatch(/^manual_/);
  expect(second?.[1]).toBe(first?.[1]);
  expect(history()?.textContent).toContain('Started');
  // The firing is marked as a manual one, not with the name of the action that made it.
  const due = history()?.querySelector('tbody td');
  expect(due?.textContent).toContain(`AM · ${messages.Schedules.manual}`);
  expect(due?.textContent).not.toContain('Run now');
});

it('a run that settles updates its history row with the shared run list, not a later tick', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
    fixture.api.history.mockResolvedValue({ occurrences: [started({ manual: true })] });
    fixture.services.transport.listRuns.mockResolvedValue([run('running')]);
    await page();
    await click(button(/Daily project review/));
    await settle();
    expect(history()?.textContent).toContain('Working');
    // The run settles. The run list the sidebar and its notice read sees it at its next step,
    // before the schedule's own refresh tick comes round.
    fixture.services.transport.listRuns.mockResolvedValue([run('succeeded')]);
    await act(async () => vi.advanceTimersByTime(1500));
    await settle();
    expect(history()?.textContent).toContain('Completed');
    expect(history()?.textContent).not.toContain('Working');
  } finally {
    vi.useRealTimers();
  }
});

/** The detail's Target value. */
const target = () => {
  const term = [...container.querySelectorAll('dt')].find((item) => item.textContent === 'Target');
  return term?.nextElementSibling as HTMLElement | null | undefined;
};

it('names the target session by its current title, as it is after Run now, and links to it', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  // The session was listed as new when the page opened; its first run gives it a title.
  fixture.services.repository.getSession.mockResolvedValue({
    sessionId: 'session_1',
    projectId: 'project_1',
    title: 'New conversation',
  });
  await page();
  await click(button(/Daily project review/));
  await settle();
  expect(target()?.querySelector('a')?.textContent).toBe('New conversation');
  fixture.api.run.mockImplementationOnce(async () => {
    fixture.services.repository.getSession.mockResolvedValue({
      sessionId: 'session_1',
      projectId: 'project_1',
      title: 'Summarize the README',
    });
    fixture.api.history.mockResolvedValue({ occurrences: [started({ manual: true })] });
    return { occurrences: [started({ manual: true })] };
  });
  await click(button('Run now'));
  await settle();
  expect(target()?.textContent).toContain('My project');
  expect(target()?.querySelector('a')?.textContent).toBe('Summarize the README');
  expect(target()?.textContent).not.toContain('New conversation');
});

it('says plainly when the target session cannot be found, without a link', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule({ sessionId: 'session_gone' })] });
  fixture.services.repository.getSession.mockResolvedValue(null);
  await page();
  await click(button(/Daily project review/));
  await settle();
  expect(target()?.textContent).toContain('Conversation not found');
  expect(target()?.querySelector('a')).toBeNull();
});

it('in the browser demo, the empty state gives the reason and there is no disabled New schedule', async () => {
  fixture.services.mode = 'browser';
  await page();
  // One condition, said once: the empty state's title is the reason, as in Library resources.
  const empty = container.querySelector<HTMLElement>('.border-dashed');
  expect(empty?.querySelector('b')?.textContent).toBe(messages.Schedules.localOnly);
  expect(container.textContent).not.toContain('No schedules');
  // The title is the whole of it: no sentence explains the feature.
  expect(empty?.querySelector('p')).toBeNull();
  expect(
    [...container.querySelectorAll('button')].some((item) => item.textContent === 'New schedule'),
  ).toBe(false);
});

// Automation hides the scheduled-run banners; a result is dismissed only once this page has
// shown its final status, in a schedule's Last result or in the shown schedule's history.
const shownRuns = () => [...automationShownRuns.getState().runIds];

it('reports a run as shown once its final status is on screen', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.history.mockResolvedValue({ occurrences: [started()] });
  fixture.services.transport.listRuns.mockResolvedValue([
    run('succeeded'),
    // A scheduled run whose schedule was deleted: no history here carries it.
    { ...run('failed'), runId: 'run_orphan' },
  ]);
  await page();
  expect(container.textContent).toContain('Completed');
  expect(shownRuns()).toEqual(['run_1']);
  // Leaving Automation shows nothing as seen there any more.
  await dispose();
  expect(shownRuns()).toEqual([]);
});

it('does not report a run still in progress, or one whose status cannot be read', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.history.mockResolvedValue({ occurrences: [started()] });
  fixture.services.transport.listRuns.mockResolvedValue([run('running')]);
  await page();
  expect(shownRuns()).toEqual([]);
  fixture.services.transport.listRuns.mockRejectedValue(new Error('offline'));
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  expect(shownRuns()).toEqual([]);
});

it('does not report a result that settles while the schedule read is failing', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
    fixture.api.history.mockResolvedValue({ occurrences: [started()] });
    fixture.services.transport.listRuns.mockResolvedValue([run('running')]);
    await page();
    fixture.api.list.mockRejectedValue(new Error('The server did not answer.'));
    await act(async () => vi.advanceTimersByTime(3000));
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'The server did not answer.',
    );
    // The run settles while the page cannot read its schedules: what it shows may be stale.
    fixture.services.transport.listRuns.mockResolvedValue([run('succeeded')]);
    await act(async () => vi.advanceTimersByTime(1500));
    await settle();
    expect(shownRuns()).toEqual([]);
    // Once the read works again the result is shown, and so reported.
    fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
    await act(async () => vi.advanceTimersByTime(1500));
    await settle();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(shownRuns()).toEqual(['run_1']);
  } finally {
    vi.useRealTimers();
  }
});

it('reports every settled run of the shown schedule’s history, and only the latest of the others', async () => {
  fixture.api.list.mockResolvedValue({
    schedules: [schedule(), schedule({ id: 'schedule_2', title: 'Weekly digest' })],
  });
  fixture.api.history.mockImplementation(async (id: string) => ({
    occurrences:
      id === 'schedule_1'
        ? [started({ id: 'o_2', runId: 'run_2' }), started()]
        : [started({ id: 'o_3', scheduleId: 'schedule_2', runId: 'run_3' })],
  }));
  fixture.services.transport.listRuns.mockResolvedValue([
    run('succeeded'),
    { ...run('failed'), runId: 'run_2' },
    { ...run('succeeded'), runId: 'run_3' },
  ]);
  await page();
  // The list shows each schedule's last result; run_1 is an older firing nobody sees yet.
  expect(shownRuns().sort()).toEqual(['run_2', 'run_3']);
  await click(button(/Daily project review/));
  await settle();
  expect(shownRuns().sort()).toEqual(['run_1', 'run_2', 'run_3']);
});

it('shows no empty state before the first read, and only the error with a retry after it fails', async () => {
  let answer: (value: { schedules: Schedule[] }) => void = () => {};
  fixture.api.list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  await page();
  // Still reading: nothing says there are no schedules.
  expect(container.textContent).not.toContain(messages.Schedules.emptyTitle);
  expect(container.querySelector('.border-dashed')).toBeNull();
  await act(async () => answer({ schedules: [] }));
  await settle();
  expect(container.textContent).toContain(messages.Schedules.emptyTitle);
  await dispose();

  fixture.api.list.mockRejectedValueOnce(new Error('The server did not answer.'));
  await page();
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('The server did not answer.');
  expect(container.textContent).not.toContain(messages.Schedules.emptyTitle);
  // The retry reads again; an empty answer is then the verdict.
  await click(button(messages.Schedules.retry));
  await settle();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain(messages.Schedules.emptyTitle);
});

it('keeps the reason New schedule is disabled after a failed read, and never claims it unread', async () => {
  fixture.services.repository.listSessions.mockResolvedValueOnce([]);
  fixture.api.list.mockRejectedValueOnce(new Error('The server did not answer.'));
  await page();
  expect(button('New schedule').disabled).toBe(true);
  expect(container.textContent).not.toContain(messages.Schedules.emptyTitle);
  // The sessions were read and there are none: that is still why New schedule waits.
  expect(container.textContent).toContain(messages.Schedules.needsSession);
  await dispose();

  // The sessions could not be read: the page says so and does not claim there are none.
  fixture.services.repository.listProjects.mockRejectedValueOnce(new Error('Projects offline'));
  await page();
  expect(button('New schedule').disabled).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Projects offline');
  expect(container.textContent).not.toContain(messages.Schedules.needsSession);
  await click(button(messages.Schedules.retry));
  await settle();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button('New schedule').disabled).toBe(false);
});

it('says one reason once when the schedules and the conversations fail alike, and retries both', async () => {
  fixture.services.repository.listProjects.mockRejectedValueOnce(new Error('Server offline'));
  fixture.api.list.mockRejectedValueOnce(new Error('Server offline'));
  await page();
  const alerts = [...container.querySelectorAll('[role="alert"]')];
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toContain('Server offline');
  await click(button(messages.Schedules.retry));
  await settle();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(button('New schedule').disabled).toBe(false);
});

const form = () => container.querySelector<HTMLFormElement>('form');
const refused = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

it('a refused save shows its reason inside the form, right above Save, and moves focus to it', async () => {
  fixture.api.create.mockRejectedValueOnce(refused('Choose a future occurrence.', 400));
  await page();
  await click(button('New schedule'));
  await type(field('Title'), 'Daily project review');
  await type(field('Request'), 'Summarize the available information.');
  await click(button('Save schedule'));
  await settle();
  const alert = form()?.querySelector<HTMLElement>('[role="alert"]');
  expect(alert?.textContent).toContain('Choose a future occurrence.');
  expect(alert?.compareDocumentPosition(button('Save schedule'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(alert?.contains(document.activeElement)).toBe(true);
  // Nothing says it again above the list.
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
});

it('a refusal with a code is said in Studio’s own words, never the server’s English', async () => {
  fixture.api.create.mockRejectedValueOnce(
    refused('Invalid schedule fields.', 400, 'SCHEMA_INVALID'),
  );
  await page();
  await click(button('New schedule'));
  await type(field('Title'), 'Daily project review');
  await type(field('Request'), 'Summarize the available information.');
  await click(button('Save schedule'));
  await settle();
  const alert = form()?.querySelector<HTMLElement>('[role="alert"]');
  expect(alert?.textContent).toContain(messages.Schedules.fieldsRefused);
  expect(alert?.textContent).not.toContain('Invalid schedule fields.');
});

it('a delete refused because the schedule changed elsewhere says so in Studio’s own words', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.remove.mockRejectedValueOnce(
    refused('Schedule changed. Reload before deleting.', 409, 'REVISION_CONFLICT'),
  );
  await page();
  await click(button(/Daily project review/));
  await click(button(messages.Schedules.delete));
  await click(button(messages.Schedules.confirmDelete));
  await settle();
  const alerts = [...container.querySelectorAll<HTMLElement>('[role="alert"]')];
  expect(alerts.map((alert) => alert.textContent).join(' ')).toContain(
    messages.Schedules.changedElsewhere,
  );
  expect(container.textContent).not.toContain('Reload before deleting');
});

it('an unknown time zone is that field’s own error and nothing is sent', async () => {
  await page();
  await click(button('New schedule'));
  await type(field('Title'), 'Daily project review');
  await type(field('Request'), 'Summarize the available information.');
  await type(field('Time zone'), 'Mars/Olympus');
  await click(button('Save schedule'));
  await settle();
  expect(fixture.api.create).not.toHaveBeenCalled();
  const zone = field('Time zone');
  expect(zone.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(zone.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    messages.Schedules.zoneUnknown,
  );
  expect(document.activeElement).toBe(zone);
  await type(zone, 'UTC');
  await click(button('Save schedule'));
  await settle();
  expect(fixture.api.create).toHaveBeenCalledTimes(1);
});

it('Delete asks first in place; Cancel keeps the schedule and Confirm delete removes it once', async () => {
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.remove.mockResolvedValue(undefined);
  await page();
  await click(button(/Daily project review/));
  await click(button(messages.Schedules.delete));
  expect(fixture.api.remove).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click(button(messages.Schedules.cancel));
  expect(() => button(messages.Schedules.confirmDelete)).toThrow();
  await click(button(messages.Schedules.delete));
  await click(button(messages.Schedules.confirmDelete));
  await settle();
  expect(fixture.api.remove).toHaveBeenCalledTimes(1);
});

it('another row or a new schedule keeps a form’s unsaved typing until its row is chosen again', async () => {
  fixture.api.list.mockResolvedValue({
    schedules: [schedule(), schedule({ id: 'schedule_2', title: 'Weekly digest' })],
  });
  await page();
  await click(button(/Daily project review/));
  await click(button(messages.Schedules.edit));
  await type(field('Title'), 'Mine, half typed');
  await click(button(/Weekly digest/));
  expect(form()).toBeNull();
  const marked = [...container.querySelectorAll('tbody tr')].find((row) =>
    row.textContent?.includes('Daily project review'),
  );
  expect(marked?.textContent).toContain(messages.Schedules.unsaved);
  await click(button(messages.Schedules.new));
  await type(field('Title'), 'A new one');
  await click(button(/Daily project review/));
  expect(field('Title').value).toBe('Mine, half typed');
  await click(button(messages.Schedules.new));
  expect(field('Title').value).toBe('A new one');
  expect(fixture.api.update).not.toHaveBeenCalled();
  expect(fixture.api.create).not.toHaveBeenCalled();
});

const newButtons = () =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (item) => item.textContent?.trim() === messages.Schedules.new,
  );

it('a loaded, empty list holds New schedule once, as the empty state’s primary action', async () => {
  await page();
  const [only, ...more] = newButtons();
  expect(more).toHaveLength(0);
  expect(only?.closest('[data-slot="empty-state"]')).not.toBeNull();
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <Button variant="primary">{messages.Schedules.new}</Button>,
  );
  expect(only?.className).toBe(host.querySelector('button')?.className);
  await click(only as HTMLButtonElement);
  expect(form()).not.toBeNull();
});

it('while the list is read or after it failed, New schedule stays in the toolbar', async () => {
  fixture.api.list.mockReturnValue(new Promise(() => {}));
  await page();
  expect(newButtons()).toHaveLength(1);
  expect(newButtons()[0]?.closest('[data-slot="empty-state"]')).toBeNull();
  await dispose();
  fixture.api.list.mockRejectedValue(new Error('The server did not answer.'));
  await page();
  expect(newButtons()).toHaveLength(1);
  expect(newButtons()[0]?.closest('[data-slot="empty-state"]')).toBeNull();
});

it('a time zone alias the server accepts passes the check and is sent', async () => {
  fixture.api.create.mockImplementation(async (draft: ScheduleDraft) =>
    schedule({ ...draft, id: 'schedule_new', revision: 1 }),
  );
  await page();
  await click(button('New schedule'));
  await type(field('Title'), 'Daily project review');
  await type(field('Request'), 'Summarize the available information.');
  await type(field('Time zone'), 'US/Pacific');
  await click(button('Save schedule'));
  await settle();
  expect(fixture.api.create).toHaveBeenCalledWith(
    expect.objectContaining({ timezone: 'US/Pacific' }),
  );
});

it('a schedule changed elsewhere keeps the typed form until Load the latest or Save mine', async () => {
  const stored = schedule({ revision: 3, title: 'Changed elsewhere' });
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.update.mockRejectedValueOnce(refused('Schedule changed. Reload before saving.', 409));
  await page();
  await click(button(/Daily project review/));
  await click(button(messages.Schedules.edit));
  await type(field('Title'), 'Mine');
  fixture.api.list.mockResolvedValue({ schedules: [stored] });
  await click(button('Save schedule'));
  await settle();
  const alert = form()?.querySelector<HTMLElement>('[role="alert"]');
  expect(alert?.textContent).toContain(messages.Schedules.changedElsewhere);
  expect(alert?.textContent).not.toContain('Reload before saving');
  expect(field('Title').value).toBe('Mine');
  fixture.api.update.mockImplementationOnce(async (current: Schedule, draft: ScheduleDraft) =>
    schedule({ ...current, ...draft, revision: current.revision + 1 }),
  );
  await click(button(messages.Schedules.saveMine));
  await settle();
  expect(fixture.api.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 3 }),
    expect.objectContaining({ title: 'Mine' }),
  );
  expect(form()).toBeNull();
});

it('Load the latest replaces the typed form with the stored schedule', async () => {
  const stored = schedule({ revision: 3, title: 'Changed elsewhere' });
  fixture.api.list.mockResolvedValue({ schedules: [schedule()] });
  fixture.api.update.mockRejectedValueOnce(refused('Schedule changed. Reload before saving.', 409));
  await page();
  await click(button(/Daily project review/));
  await click(button(messages.Schedules.edit));
  await type(field('Title'), 'Mine');
  fixture.api.list.mockResolvedValue({ schedules: [stored] });
  await click(button('Save schedule'));
  await settle();
  await click(button(messages.Schedules.loadLatest));
  await settle();
  expect(field('Title').value).toBe('Changed elsewhere');
  expect(form()?.querySelector('[role="alert"]')).toBeNull();
  expect(fixture.api.update).toHaveBeenCalledTimes(1);
});

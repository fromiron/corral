// @vitest-environment jsdom
import { RunEvent } from '@corral/contracts';
import {
  applyEvent,
  Coordinator,
  emptyProjection,
  InProcessTransport,
  type RuntimeTransport,
  waitForProjection,
} from '@corral/core';
import { createRunSession, historyStops } from '@corral/react';
import { FakeClock, runSnapshot, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { RunDetail, type RunDetailSearch } from './RunPage.tsx';

const fixture = vi.hoisted(() => ({ services: {}, pending: 0 }));
vi.mock('@corral/core', async (original) => {
  const module = await original<typeof import('@corral/core')>();
  return {
    ...module,
    pendingInteractions: () =>
      Array.from({ length: fixture.pending }, (_, i) => ({
        kind: 'approval',
        approval: { approvalId: `approval_${i}` },
      })),
  };
});
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', () => ({ runRoute: {} }));
vi.mock('../../workbench/RunStatusCards.tsx', () => ({
  ExecutionContext: () => <p data-testid="context-card">Context</p>,
  RunStatusCards: () => <p data-testid="status-card">Status</p>,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useNavigate: () => () => {},
}));
vi.mock('@corral/react/components', async (original) => {
  const module = await original<typeof import('@corral/react/components')>();
  return {
    ...module,
    ApprovalPanel: ({ action }: { action?: ReactNode }) => (
      <p data-testid="approval-now">
        {action}
        <button type="button">Approve</button>
      </p>
    ),
  };
});

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  fixture.pending = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

import { parallelInvestigation } from '../../../../../packages/react/src/stories/fixtures.tsx';

async function recorded(plan = false) {
  const transport = new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: true,
        script: async (input, host) => {
          if (plan && input.purpose === 'main') {
            for (const title of ['Inspect totals', 'Check receipts']) {
              const r = await host.invokeTool({
                name: 'update_plan',
                args: { items: [{ title, status: 'in_progress' }] },
              });
              if (!r.ok) throw new Error(JSON.stringify(r.error));
            }
          }
          return null;
        },
      }),
    }),
  );
  const { runId } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_past',
    ...parallelInvestigation(),
  });
  if (!runId) throw new Error('run missing');
  const records: RunEvent[] = [];
  const stop = transport.subscribe(runId, 0, { onEvent: (item) => records.push(item) });
  await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  await Promise.resolve();
  stop();
  const created = (purpose: 'main' | 'inspect') => {
    const event = records.find(
      (item) => item.type === 'execution.created' && item.payload.purpose === purpose,
    );
    if (event?.type !== 'execution.created') throw new Error(`no execution for ${purpose}`);
    return { seq: event.runSeq, id: event.payload.executionId };
  };
  return { runId, records, transport, first: created('main'), second: created('inspect') };
}

const projectionOf = (runId: string, events: readonly RunEvent[]) =>
  events.reduce(applyEvent, emptyProjection(runId));

async function mount(
  runId: string,
  events: readonly RunEvent[],
  search: RunDetailSearch = { view: 'run' },
  trace = false,
  source?: RuntimeTransport,
) {
  const transport = {
    listRuns: async () => [],
    getArtifactText: (runId: string, id: string) =>
      source?.getArtifactText(runId, id) ?? Promise.resolve(null),
    getSnapshot: async () => ({ projection: projectionOf(runId, events), seq: 0 }),
  } as unknown as RuntimeTransport;
  const run = createRunSession(transport);
  const feed = (next: readonly RunEvent[]) =>
    run.setState({ projection: projectionOf(runId, next), events: [...next] });
  run.setState({ runId, snapshot: runSnapshot(), open: async () => {} });
  feed(events);
  fixture.services = {
    runFor: () => run,
    retainRun: () => () => {},
    transport,
    repository: { list: async () => [], get: async () => null },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const navigations: { patch: RunDetailSearch; options: { replace?: boolean } | undefined }[] = [];
  function Screen() {
    const [selection, setSelection] = useState(search);
    return (
      <RunDetail
        runId={runId}
        search={selection}
        trace={trace}
        setSearch={(patch, options) => {
          navigations.push({ patch, options });
          setSelection((current) => ({ ...current, ...patch }));
        }}
      />
    );
  }
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <Screen />
      </IntlProvider>,
    ),
  );
  const tab = (name: string) =>
    [...container.querySelectorAll<HTMLElement>('[data-run-view-row] [role="tab"]')].find((item) =>
      item.textContent?.includes(name),
    );
  return {
    container,
    navigations,
    feed: (next: readonly RunEvent[]) => act(async () => feed(next)),
    tab,
    choose: async (name: string) => {
      if (!tab(name)) {
        const more = container.querySelector<HTMLButtonElement>(
          `[data-run-view-row] button[aria-label="${messages.RunSummary.moreViews}"]`,
        );
        await act(async () => more?.click());
        const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (entry) => entry.textContent?.startsWith(name),
        );
        return act(async () => item?.click());
      }
      return act(async () => tab(name)?.click());
    },
    card: (executionId: string) =>
      container.querySelector(`[data-testid="run-record"] [data-step-entry="${executionId}"]`),
    point: () => container.querySelector('[data-testid="run-time-point"]'),
    press: (name: string) =>
      act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('button')]
          .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)
          ?.click(),
      ),
  };
}

it('a chosen step stays put while the run goes on, and Back to live shows what came after', async () => {
  const { runId, records, first, second } = await recorded();
  const cut = second.seq - 1;
  const screen = await mount(runId, records.slice(0, cut), { view: 'run', atSeq: cut });
  expect(screen.point()?.textContent).toContain(`Event ${cut} of ${cut}`);
  expect(screen.card(first.id)).not.toBeNull();
  expect(screen.card(second.id)).toBeNull();

  await screen.feed(records);
  const total = records.at(-1)?.runSeq ?? 0;
  expect(screen.point()?.textContent).toContain(`Event ${cut} of ${total}`);
  expect(screen.card(second.id)).toBeNull();
  expect(screen.navigations).toEqual([]);
  const header = () => screen.container.querySelector('[data-testid="run-header"]')?.textContent;
  expect(header()).toContain('Current status');
  expect(screen.container.querySelector('[data-testid="run-status"]')?.textContent).toBe(
    'Completed',
  );
  // Nothing drawn from the step claims to be the present state of its execution.
  expect(
    screen.container.querySelectorAll('[data-testid="run-record"] [data-presence-label]'),
  ).toHaveLength(0);

  await screen.press('Back to live');
  expect(screen.navigations.at(-1)?.patch).toEqual({ atSeq: undefined });
  expect(screen.point()).toBeNull();
  expect(header()).not.toContain('Current status');
  expect(screen.card(second.id)).not.toBeNull();
  expect(
    screen.container.querySelectorAll(
      `[data-testid="run-record"] [data-presence-label="execution:${second.id}"]`,
    ),
  ).toHaveLength(1);
});

it('viewing the run at an event is the event’s own action and opens the overview there', async () => {
  const { runId, records, second } = await recorded();
  const screen = await mount(runId, records);
  expect(screen.point()).toBeNull();
  await screen.choose('Events');
  const row = (seq: number) =>
    screen.container.querySelector<HTMLElement>(`[data-testid="timeline-row"][data-seq="${seq}"]`);
  // An early record, so the rows after it are inside the list's drawn window.
  const cut = Math.min(10, second.seq - 1);
  await act(async () => row(cut)?.querySelector('button')?.click());
  // Choosing a record opens its details and moves nothing.
  expect(screen.navigations).toEqual([]);
  expect(screen.point()).toBeNull();

  await screen.press('View the run at this step');
  expect(screen.navigations).toEqual([{ patch: { atSeq: cut }, options: undefined }]);
  expect(screen.tab('Overview')?.getAttribute('aria-selected')).toBe('true');
  expect(screen.point()?.textContent).toContain(`Event ${cut} of`);
  await vi.waitFor(() => expect(screen.card(second.id)).toBeNull(), { timeout: 10_000 });

  // The record itself stays whole: later events are listed, set apart, and can be chosen.
  await screen.choose('Events');
  expect(row(cut)?.getAttribute('aria-current')).toBe('step');
  expect(row(cut + 1)?.hasAttribute('data-after-cursor')).toBe(true);
  expect(row(1)?.hasAttribute('data-after-cursor')).toBe(false);

  // Moving within the past replaces the entry instead of stacking one per step.
  await screen.press('Next step');
  expect(screen.navigations.at(-1)).toEqual({
    patch: { atSeq: historyStops(records, cut).next },
    options: { replace: true },
  });
});

it('opens the Trace replay at the beginning and advances only while playing', async () => {
  const { runId, records } = await recorded();
  const started = records.find((event) => event.type === 'run.started');
  if (!started) throw new Error('missing run start');
  const screen = await mount(runId, records, {}, true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await screen.press('Replay run');
    expect(screen.navigations).toEqual([
      { patch: { atSeq: 0, event: undefined }, options: undefined },
    ]);
    expect(screen.tab('Overview')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(screen.navigations).toHaveLength(1);

    await screen.press('Play replay');
    expect(screen.point()?.querySelector('[aria-label="Pause replay"]')).not.toBeNull();
    const summary = screen.tab('Overview');
    summary?.focus();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(document.activeElement).toBe(summary);
    expect(screen.navigations.at(-1)).toEqual({
      patch: { atSeq: started.runSeq },
      options: { replace: true },
    });

    await screen.press('Pause replay');
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.navigations).toHaveLength(2);

    await screen.press('Play replay');
    await screen.press('Next step');
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.navigations).toHaveLength(3);
    expect(screen.point()?.querySelector('[aria-label="Play replay"]')).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('opening a replay link and receiving new records leave focus where the person put it', async () => {
  const { runId, records, second } = await recorded();
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    outside.focus();
    const screen = await mount(runId, records.slice(0, second.seq), { atSeq: 0 }, true);
    expect(screen.point()?.querySelector('[aria-label="Play replay"]')).not.toBeNull();
    expect(document.activeElement).toBe(outside);
    await screen.feed(records);
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

it('finishes at the prefix captured when playback started even when more events arrive', async () => {
  const { runId, records, second } = await recorded();
  const recordedEnd = second.seq - 1;
  const screen = await mount(runId, records.slice(0, recordedEnd), { atSeq: recordedEnd - 1 });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await screen.press('Play replay');
    await screen.feed(records);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(screen.navigations).toEqual([
      { patch: { atSeq: recordedEnd }, options: { replace: true } },
    ]);
    expect(screen.point()?.querySelector('[aria-label="Play replay"]')).not.toBeNull();
    expect(screen.card(second.id)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.navigations).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('a past step cannot intervene in the running conversation or answer live approvals', async () => {
  const { runId, records, first, second } = await recorded();
  fixture.pending = 1;
  const cut = second.seq - 1;
  const screen = await mount(runId, records, { view: 'run', atSeq: cut, execution: first.id });
  const side = screen.container.querySelector('[data-testid="run-side"]');
  // The step's own detail: no instruction to send, no present-day cards.
  expect(side?.textContent).not.toContain('Give instruction');
  expect(screen.container.querySelector('[data-testid="context-card"]')).toBeNull();
  await screen.press('Run info');
  expect(screen.container.querySelector('[data-testid="status-card"]')).toBeNull();
  expect(side?.textContent).not.toContain('Run again from here');
  expect(side?.textContent).not.toContain('Settings');
  expect(screen.container.querySelector('[data-testid="run-respond"]')).toBeNull();
  expect(screen.container.querySelector('[data-testid="approval-now"]')).toBeNull();
  expect(screen.point()).not.toBeNull();
});

it('an execution that had not started at the step is said to come later, not to be missing', async () => {
  const { runId, records, second } = await recorded();
  const screen = await mount(runId, records, {
    view: 'run',
    atSeq: second.seq - 1,
    execution: second.id,
  });
  const side = screen.container.querySelector('[data-testid="run-side"]');
  expect(side?.textContent).toContain('This execution had not started at this step.');
  expect(side?.textContent).not.toContain('is not part of this run');
});

it('a step past the record so far, and the step before anything happened', async () => {
  const { runId, records, first } = await recorded();
  const screen = await mount(runId, records.slice(0, 3), { view: 'run', atSeq: 40 });
  expect(screen.point()?.querySelector('[role="status"]')?.textContent).toContain('event 3');
  await screen.feed(records);
  expect(screen.point()?.querySelector('[role="status"]')).toBeNull();

  const empty = await mount(runId, records, { view: 'run', atSeq: 0 });
  expect(empty.point()?.textContent).toContain('Event 0 of');
  expect(empty.card(first.id)).toBeNull();
  const previous = [...empty.container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.getAttribute('aria-label') === 'Previous step',
  );
  expect(previous?.disabled).toBe(true);
});

it('an event address opens its record and choosing a different row clears the address', async () => {
  const { runId, records, second } = await recorded();
  const selected = records.find((entry) => entry.runSeq === second.seq);
  if (!selected) throw new Error('Missing addressed execution');
  const screen = await mount(runId, records, { event: selected.eventId });
  const detail = () =>
    screen.container.querySelector<HTMLElement>('[data-testid="timeline-selected"]');
  expect(screen.tab('Events')?.getAttribute('aria-selected')).toBe('true');
  const before = detail()?.textContent;
  expect(before).toBeTruthy();
  const other = Math.min(10, second.seq - 1);
  await act(async () =>
    screen.container
      .querySelector<HTMLElement>(`[data-testid="timeline-row"][data-seq="${other}"] button`)
      ?.click(),
  );
  expect(screen.navigations.at(-1)).toEqual({
    patch: { event: undefined },
    options: { replace: true },
  });
  expect('event' in (screen.navigations.at(-1)?.patch ?? {})).toBe(true);
  expect(detail()?.textContent).not.toBe(before);
});

it('shows a recovery decision only at or after its event in the historical record', async () => {
  const { runId, records, first } = await recorded();
  const head = records.slice(0, first.seq);
  const last = head.at(-1)!;
  const recovery = RunEvent.parse({
    ...last,
    eventId: 'evt_recovered',
    runSeq: last.runSeq + 1,
    type: 'run.recovery_decided',
    executionId: undefined,
    causedByEventIds: [],
    payload: {
      sourceRunId: runId,
      trigger: 'adapter_worker_lost',
      status: 'refused',
      reason: 'recovery_limit',
    },
  });
  const screen = await mount(runId, [...head, recovery], { atSeq: last.runSeq });
  expect(screen.container.textContent).not.toContain('Resumed three times in five minutes');
  await screen.press('Back to live');
  expect(screen.container.querySelector('[data-testid="run-header"]')?.textContent).toContain(
    'Resumed three times in five minutes',
  );
});

it('reads the plan at the inspected point, even after a later revision and completion', async () => {
  const { runId, records, transport } = await recorded(true);
  const updates = records.filter((e) => e.type === 'work_plan.updated');
  expect(updates).toHaveLength(2);
  const screen = await mount(
    runId,
    records,
    { atSeq: updates[0]!.runSeq, view: 'run' },
    false,
    transport,
  );
  const plan = () =>
    screen.container.querySelector('[data-testid="run-plan-strip"]')?.textContent ?? '';
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(plan()).toContain('Inspect totals');
  });
  expect(plan()).not.toContain('Check receipts');
  await screen.press('Back to live');
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(plan()).toContain('Check receipts');
  });
});

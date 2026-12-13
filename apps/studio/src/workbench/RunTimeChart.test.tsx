// @vitest-environment jsdom
import { type EventOf, RunEvent } from '@corral/contracts';
import { applyEvent, emptyProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import {
  advisorDefinition,
  advisorRunEvents,
  advisorRunProjection,
} from '../../../../packages/react/src/stories/advisorRunFixture.ts';
import { RunTimeChart } from './RunTimeChart.tsx';

const RUN = 'run_time';
const START = Date.parse('2026-10-15T00:00:00.000Z');

function event<K extends RunEvent['type']>(
  seq: number,
  type: K,
  payload: EventOf<K>['payload'],
  ms: number,
): EventOf<K> {
  return RunEvent.parse({
    schemaVersion: '0.1',
    eventId: `evt_${seq}`,
    runId: RUN,
    runSeq: seq,
    recordedAt: new Date(START + ms).toISOString(),
    actor: { kind: 'runtime', id: 'runtime' },
    causedByEventIds: [],
    type,
    payload,
  }) as EventOf<K>;
}

const created = (
  seq: number,
  executionId: string,
  nodeId: string,
  ms: number,
  extra: { parent?: string; attempt?: number; previous?: string; taskId?: string } = {},
) =>
  event(
    seq,
    'execution.created',
    {
      executionId,
      nodeId,
      taskId: extra.taskId ?? `task_${nodeId}`,
      attemptNo: extra.attempt ?? 1,
      previousExecutionId: extra.previous,
      parentExecutionId: extra.parent ?? null,
      depth: extra.parent ? 1 : 0,
      iterationId: null,
      modelProfile: 'model-a',
    },
    ms,
  );

const settled = (seq: number, executionId: string, outcome: 'succeeded' | 'failed', ms: number) =>
  event(seq, 'execution.settled', { executionId, outcome, terminationMode: 'normal' }, ms);

/** A lead delegates to a writer that fails once and is retried; the lead is still open. */
function fixture() {
  const events = [
    created(1, 'exec_lead', 'lead', 0),
    created(2, 'exec_w1', 'writer', 1000, { parent: 'exec_lead' }),
    settled(3, 'exec_w1', 'failed', 4000),
    created(4, 'exec_w2', 'writer', 5000, { parent: 'exec_lead', attempt: 2, previous: 'exec_w1' }),
    settled(5, 'exec_w2', 'succeeded', 9000),
    event(
      6,
      'artifact.version_created',
      {
        artifactId: 'artifact_draft',
        artifactVersionId: 'draft_v1',
        name: 'draft',
        version: 1,
        parentVersionId: null,
        authorExecutionId: 'exec_w2',
        contract: 'text',
        contentHash: 'a'.repeat(64),
        byteLength: 10,
        modelCallId: null,
        contextSnapshotId: null,
      },
      9000,
    ),
    // The lead reads the writer's draft: work handed back along the lanes.
    event(
      7,
      'artifact.read',
      { requestedRef: 'draft', resolvedVersionId: 'draft_v1', consumerExecutionId: 'exec_lead' },
      9000,
    ),
    // The lead is still working: it waits on its writer's result.
    event(
      8,
      'execution.state_changed',
      {
        executionId: 'exec_lead',
        from: 'queued',
        to: 'waiting_children',
        activity: null,
        waitingOn: null,
      },
      9000,
    ),
  ] as RunEvent[];
  const projection = events.reduce(applyEvent, emptyProjection(RUN));
  return { events, projection, definition: linearCorral(['lead', 'writer']) };
}

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(unmount);
});

function show(
  selected?: string,
  ended = false,
  status?: 'running' | 'awaiting_user' | 'paused',
  extra: RunEvent[] = [],
  replayAt?: number,
) {
  const { events, projection: observed, definition } = fixture();
  events.push(...extra);
  const withObservations = extra.reduce(applyEvent, observed);
  const projection = ended
    ? { ...withObservations, status: 'succeeded' as const }
    : status
      ? { ...withObservations, status }
      : withObservations;
  const onSelect = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunTimeChart
          events={events}
          projection={projection}
          definition={definition}
          selected={selected}
          onSelect={onSelect}
          {...(replayAt === undefined ? {} : { replayAt })}
        />
      </IntlProvider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  return { container, onSelect };
}

it('renders the observed human preview-control interval and its snapshot cue as a static span', () => {
  const { container } = show(undefined, true, undefined, [
    event(
      9,
      'preview.control_taken',
      {
        leaseId: 'preview_shared',
        epoch: 1,
        at: new Date(START + 9500).toISOString(),
      },
      9500,
    ),
    event(
      10,
      'preview.control_released',
      {
        leaseId: 'preview_shared',
        epoch: 2,
        at: new Date(START + 13500).toISOString(),
        reason: 'returned',
        snapshotRef: 'snapshot_returned',
      },
      13500,
    ),
  ]);
  const interval = container.querySelector<HTMLElement>('[data-observed-interval]');
  // The segment says its state; the lane names it once, by its name and a screen icon.
  expect(interval?.textContent).toBe('Snapshot ready');
  expect(interval?.getAttribute('aria-label')).toMatch(/^Preview control\. Snapshot ready\./);
  const lane = interval?.closest('ul')?.getAttribute('aria-label') ?? '';
  expect(lane).toContain('Preview control');
  expect(interval?.style.animation).toBe('');
  expect(interval?.style.transition).toBe('');
  expect(interval?.closest('[data-slot="agent-lanes"]')).not.toBeNull();
});

it('freezes ongoing human control at the recorded replay cursor', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(START + 120_000);
    const taken = 9500;
    const cursor = 13_500;
    const { container } = show(
      undefined,
      false,
      'running',
      [
        event(
          9,
          'preview.control_taken',
          {
            leaseId: 'preview_shared',
            epoch: 1,
            at: new Date(START + taken).toISOString(),
          },
          taken,
        ),
      ],
      START + cursor,
    );
    const interval = container.querySelector('[data-observed-interval]');
    expect(interval?.getAttribute('aria-label')).toMatch(/Control active.*0:04/);
    act(() => vi.advanceTimersByTime(60_000));
    expect(interval?.getAttribute('aria-label')).toMatch(/Control active.*0:04/);
  } finally {
    vi.useRealTimers();
  }
});

it('draws one lane per agent node with each attempt as its own span', () => {
  const { container } = show();
  const lanes = [...container.querySelectorAll('ul[aria-label]')].map((lane) =>
    lane.getAttribute('aria-label'),
  );
  expect(lanes).toEqual(['lead', 'writer']);
  const writer = container.querySelector('ul[aria-label="writer"]');
  expect(writer?.querySelectorAll('[data-execution-id]')).toHaveLength(2);
});

it('selects an execution from its span and marks only that span', () => {
  const { container, onSelect } = show('exec_w2');
  const pressed = container.querySelectorAll('[data-execution-id][aria-pressed="true"]');
  expect([...pressed].map((span) => span.getAttribute('data-execution-id'))).toEqual(['exec_w2']);
  const first = container.querySelector<HTMLButtonElement>('[data-execution-id="exec_w1"]');
  act(() => first?.click());
  expect(onSelect).toHaveBeenCalledWith('exec_w1');
});

it('in an ended run, ends an open span at the last record and links observed delegation', () => {
  const { container } = show(undefined, true);
  const lead = container.querySelector('[data-execution-id="exec_lead"]');
  // The lead never settled: its span runs to the last record (9 s), the full window.
  expect(lead?.closest('li')?.getAttribute('style')).toMatch(/left: 0%; width: 100%/);
  const links = [...container.querySelectorAll('[data-handoff]')].map((path) =>
    path.getAttribute('data-handoff'),
  );
  // Delegations leave the lead as each writer starts; the draft returns to the lead when read.
  expect(links).toEqual(['exec_lead>exec_w1', 'exec_lead>exec_w2', 'exec_w2>exec_lead']);
});

it('stacks concurrent executions of one node on their own tracks instead of covering each other', () => {
  const events = [
    created(1, 'exec_lead', 'lead', 0),
    created(2, 'exec_a', 'writer', 1000, { parent: 'exec_lead' }),
    created(3, 'exec_b', 'writer', 1000, { parent: 'exec_lead' }),
    settled(4, 'exec_a', 'succeeded', 5000),
    settled(5, 'exec_b', 'succeeded', 5000),
  ] as RunEvent[];
  const projection = events.reduce(applyEvent, emptyProjection(RUN));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunTimeChart
          events={events}
          projection={projection}
          definition={linearCorral(['lead', 'writer'])}
          selected={undefined}
          onSelect={() => {}}
        />
      </IntlProvider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  const tops = ['exec_a', 'exec_b'].map(
    (id) => container.querySelector(`[data-execution-id="${id}"]`)?.closest('li')?.style.top ?? '',
  );
  expect(tops[0]).not.toBe('');
  expect(tops[0]).not.toBe(tops[1]);
});

it('names each span by what its execution created and numbers only later attempts', () => {
  const { container } = show();
  const span = (id: string) => container.querySelector(`[data-execution-id="${id}"]`)?.textContent;
  expect(span('exec_w2')).toContain('draft');
  expect(span('exec_w2')).toContain('Attempt 2');
  expect(span('exec_w1')).toContain('writer');
  expect(span('exec_w1')).not.toContain('Attempt');
});

/** The retried writer ran from 5 s to 9 s; the left edge of its span on the board, in %. */
const writerLeft = (container: HTMLElement) =>
  Number.parseFloat(
    container.querySelector<HTMLElement>('[data-execution-id="exec_w2"]')?.closest('li')?.style
      .left ?? 'NaN',
  );

it.each(['awaiting_user', 'paused'] as const)(
  'while the run is %s the axis stops at the last record instead of stretching with the clock',
  (status) => {
    vi.useFakeTimers({ now: START + 60_000 });
    try {
      const { container } = show(undefined, false, status);
      // The record ends at 9 s: the writer's span starts five ninths along it.
      expect(writerLeft(container)).toBeCloseTo((5 / 9) * 100, 1);
      act(() => vi.advanceTimersByTime(30_000));
      expect(writerLeft(container)).toBeCloseTo((5 / 9) * 100, 1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('a working run keeps growing to the present', () => {
  vi.useFakeTimers({ now: START + 60_000 });
  try {
    const { container } = show(undefined, false, 'running');
    expect(writerLeft(container)).toBeCloseTo((5 / 60) * 100, 1);
  } finally {
    vi.useRealTimers();
  }
});

it('repeats nothing the tab and the run header say: the lanes carry no title, counts or elapsed chip', () => {
  const { container } = show();
  const section = container.querySelector('section');
  expect(section?.getAttribute('aria-label')).toBe('Timeline');
  // The kit lanes always draw a header (title, live counts, window chip); here it stays hidden.
  const header = section?.querySelector('header');
  expect(header?.parentElement?.className).toContain('[&>header]:hidden');
  expect(header?.textContent).not.toContain('Timeline');
});

it('a live run marks now and an ended run offers no replay', () => {
  const live = show();
  expect(live.container.textContent).toContain('Now');
  const ended = show(undefined, true);
  expect(ended.container.querySelector('button[data-replay]')).toBeNull();
  expect(ended.container.textContent).not.toContain('Replay');
});

const state = (seq: number, executionId: string, from: string, to: string, ms: number) =>
  event(
    seq,
    'execution.state_changed',
    // biome-ignore lint/suspicious/noExplicitAny: the test walks raw status strings.
    { executionId, from: from as any, to: to as any, activity: null, waitingOn: null },
    ms,
  );

/** The lead works, waits 1 s–6 s on its writer, then works on the writer's draft until 8 s. */
function waitingFixture() {
  const events = [
    created(1, 'exec_lead', 'lead', 0),
    state(2, 'exec_lead', 'queued', 'active', 0),
    state(3, 'exec_lead', 'active', 'waiting_children', 1000),
    created(4, 'exec_w', 'writer', 1500, { parent: 'exec_lead' }),
    event(
      5,
      'artifact.version_created',
      {
        artifactId: 'artifact_draft',
        artifactVersionId: 'draft_v1',
        name: 'draft',
        version: 1,
        parentVersionId: null,
        authorExecutionId: 'exec_w',
        contract: 'text',
        contentHash: 'a'.repeat(64),
        byteLength: 10,
        modelCallId: null,
        contextSnapshotId: null,
      },
      5000,
    ),
    settled(6, 'exec_w', 'succeeded', 5000),
    state(7, 'exec_lead', 'waiting_children', 'active', 6000),
    event(
      8,
      'artifact.read',
      { requestedRef: 'draft', resolvedVersionId: 'draft_v1', consumerExecutionId: 'exec_lead' },
      6000,
    ),
    settled(9, 'exec_lead', 'succeeded', 8000),
  ] as RunEvent[];
  const projection = {
    ...events.reduce(applyEvent, emptyProjection(RUN)),
    status: 'succeeded' as const,
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunTimeChart
          events={events}
          projection={projection}
          definition={linearCorral(['lead', 'writer'])}
          selected="exec_lead"
          onSelect={() => {}}
        />
      </IntlProvider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  return container;
}

it('breaks a span where its execution waited on another agent, keeping one selectable span', () => {
  const container = waitingFixture();
  const lead = container.querySelector('[data-execution-id="exec_lead"]');
  const pieces = [...(lead?.querySelectorAll('[data-lane-piece]') ?? [])] as HTMLElement[];
  // A block near the right edge is placed from the right so it can open leftward.
  const place = (piece: HTMLElement) => {
    const width = Number.parseFloat(piece.style.width);
    const left = piece.style.left
      ? Number.parseFloat(piece.style.left)
      : 100 - Number.parseFloat(piece.style.right) - width;
    return [left, width];
  };
  // 0–1 s and 6–8 s of an 8 s window: two blocks with the wait left empty between them.
  expect(pieces.map(place)).toEqual([
    [0, 12.5],
    [75, 25],
  ]);
  // The name sits in the widest block, which opens to fit it on hover or focus.
  const named = lead?.querySelector('[data-lane-label]')?.closest('[data-lane-piece]');
  expect(named).toBe(pieces[1]);
  expect(named?.className).toContain('group-hover:min-w-[var(--lane-open)]');
  // It opens with the kit's moderate transition rather than jumping.
  expect(named?.className).toContain('duration-160');
  // Every block has an opaque base, so hand-off lines never show through it.
  for (const piece of pieces) expect(piece.className).toMatch(/\bbg-(surface-\d|background)\b/);
  expect(container.querySelectorAll('[data-execution-id="exec_lead"]')).toHaveLength(1);
  expect(lead?.getAttribute('aria-pressed')).toBe('true');
  // The selection outline follows each block's own rounded edge.
  for (const piece of pieces) {
    const fill = piece.firstElementChild as HTMLElement;
    expect(fill.style.boxShadow).toContain('var(--emphasis)');
    expect(fill.className).toContain('rounded-[inherit]');
  }
});

it('leaves a delegation from the block that ends where the wait begins', () => {
  const container = waitingFixture();
  const path = (key: string) =>
    container.querySelector(`[data-handoff="${key}"]`)?.getAttribute('d') ?? '';
  // The board is 1000 units over 8 s: the wait begins at 125, the writer starts at 187.5.
  expect(path('exec_lead>exec_w')).toMatch(/^M 125 /);
  // The draft returns to where the lead resumes, the start of its second block.
  expect(path('exec_w>exec_lead')).toMatch(/ 750 \S+$/);
});

const task = (seq: number, taskId: string, nodeId: string, ms: number) =>
  event(
    seq,
    'task.created',
    { taskId, nodeId, roleId: 'role', contract: 'text', dependsOnTaskIds: [] },
    ms,
  );
const assigned = (
  seq: number,
  taskId: string,
  executionId: string,
  attemptNo: number,
  ms: number,
) => event(seq, 'task.attempt_assigned', { taskId, executionId, attemptNo }, ms);

it.each([
  ['Sources for part 1', 'Sources for part 2', 'Sources for part 1', 'Sources for part 2'],
  ['Review sources', 'Review sources', '1. Review sources', '2. Review sources'],
  [undefined, undefined, '1. helper', '2. helper'],
] as const)(
  'identifies sibling tasks (%s, %s) across both timeline views and retries',
  (a, b, first, second) => {
    const extra: RunEvent[] = [];
    const record = (id: string, label: string | undefined, exec: string, start: number) => {
      extra.push(
        event(
          extra.length + 9,
          'task.created',
          {
            taskId: id,
            nodeId: 'helper',
            roleId: 'role',
            contract: 'text',
            dependsOnTaskIds: [],
            ...(label ? { label } : {}),
          },
          start,
        ),
        created(extra.length + 10, exec, 'helper', start, { taskId: id, parent: 'exec_lead' }),
        assigned(extra.length + 11, id, exec, 1, start),
        settled(extra.length + 12, exec, 'failed', start + 50),
      );
    };
    record('secret_z', a, 'exec_one', 10_000);
    record('secret_a', b, 'exec_two', 11_000);
    extra.push(
      created(17, 'exec_retry', 'helper', 12_000, {
        taskId: 'secret_z',
        parent: 'exec_lead',
        attempt: 2,
        previous: 'exec_one',
      }),
      assigned(18, 'secret_z', 'exec_retry', 2, 12_000),
    );
    const { container, onSelect } = show(undefined, true, undefined, extra);
    for (const [id, label] of [
      ['exec_one', first],
      ['exec_two', second],
      ['exec_retry', first],
    ]) {
      const button = container.querySelector<HTMLButtonElement>(`[data-execution-id="${id}"]`);
      expect(button?.querySelector('[data-lane-label]')?.textContent).toContain(label);
      expect(button?.getAttribute('aria-label')).toContain(label);
      expect(button?.getAttribute('aria-label')).not.toContain('secret_');
    }
    expect(
      container.querySelector('[data-execution-id="exec_retry"]')?.getAttribute('aria-label'),
    ).toContain('Attempt 2');
    act(() =>
      [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((el) => el.textContent?.includes('By task'))
        ?.click(),
    );
    for (const [id, label, execution] of [
      ['secret_z', first, 'exec_retry'],
      ['secret_a', second, 'exec_two'],
    ]) {
      const row = container.querySelector(`[data-task-id="${id}"]`);
      expect(row?.textContent).toContain(label);
      const button = row?.querySelector('button');
      expect(button?.getAttribute('aria-label')).toContain(label);
      act(() => button?.click());
      expect(onSelect).toHaveBeenLastCalledWith(execution);
    }
  },
);

/** Three tasks: the writer's finished after a retry, the lead's is open, a review never started. */
function taskFixture(
  ended: boolean,
  selected?: string,
  onSelect: (id: string) => void = () => {},
  held?: 'awaiting_user' | 'paused',
) {
  const events = [
    task(1, 'task_lead', 'lead', 0),
    task(2, 'task_writer', 'writer', 0),
    task(3, 'task_review', 'review', 0),
    created(4, 'exec_lead', 'lead', 0),
    assigned(5, 'task_lead', 'exec_lead', 1, 0),
    created(6, 'exec_w1', 'writer', 1000, { parent: 'exec_lead' }),
    assigned(7, 'task_writer', 'exec_w1', 1, 1000),
    settled(8, 'exec_w1', 'failed', 4000),
    created(9, 'exec_w2', 'writer', 5000, { parent: 'exec_lead', attempt: 2, previous: 'exec_w1' }),
    assigned(10, 'task_writer', 'exec_w2', 2, 5000),
    event(11, 'task.submitted', { taskId: 'task_writer', artifactVersionIds: ['draft_v1'] }, 8000),
    event(12, 'task.completed', { taskId: 'task_writer', completionEvidence: 'accepted' }, 9000),
    settled(13, 'exec_w2', 'succeeded', 9000),
  ] as RunEvent[];
  const observed = events.reduce(applyEvent, emptyProjection(RUN));
  const projection = {
    ...observed,
    status: ended ? ('succeeded' as const) : (held ?? observed.status),
    artifacts: {
      ...observed.artifacts,
      draft_v1: { name: 'draft' } as (typeof observed.artifacts)[string],
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunTimeChart
          events={events}
          projection={projection}
          definition={linearCorral(['lead', 'writer', 'review'])}
          selected={selected}
          onSelect={onSelect}
        />
      </IntlProvider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  const byTask = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
    tab.textContent?.includes('By task'),
  );
  act(() => byTask?.click());
  return container;
}

it('switches to a timeline per task drawn from its actual record, with no plan marks', () => {
  const container = taskFixture(true);
  const rows = [...container.querySelectorAll<HTMLElement>('[data-task-id]')];
  expect(rows.map((row) => row.dataset.taskId)).toEqual([
    'task_lead',
    'task_writer',
    'task_review',
  ]);
  // A started task is named on its button; a waiting one on its row.
  const name = (row: HTMLElement | undefined) =>
    row?.querySelector('button')?.getAttribute('aria-label') ?? row?.getAttribute('aria-label');
  const writer = name(rows[1]) ?? '';
  // Named by its node and what it submitted; it ran from its first attempt to its completion.
  expect(writer).toContain('writer · draft');
  expect(writer).toContain('0:08');
  expect(rows[1]?.dataset.status).toBe('done');
  // Never assigned: waiting, with no interval.
  expect(rows[2]?.dataset.status).toBe('queued');
  expect(name(rows[2])).not.toMatch(/\d:\d\d/);
  // Nothing was planned, so nothing claims a plan, an ETA or a verdict.
  const board = container.querySelector('[data-task-id]')?.closest('[role="list"]');
  expect(board?.textContent).not.toMatch(/ETA|On plan|Over plan|ahead/);
  expect(board?.querySelector('.border-dashed')).toBeNull();
});

it('the task board repeats no title the By task tab already says, and keeps its name', () => {
  const container = taskFixture(true);
  const board = container.querySelector<HTMLElement>('[data-task-id]')?.closest('[role="list"]');
  // The kit board always draws a header (title and elapsed time); here it stays hidden.
  const header = board?.parentElement?.querySelector(':scope > header');
  expect(header?.parentElement?.className).toContain('[&>header]:hidden');
  // Its list is still named, by the hidden title.
  const name = board?.getAttribute('aria-labelledby');
  expect(name ? document.getElementById(name)?.textContent : null).toBe(
    messages.RunMonitor.taskTimeline.title,
  );
});

it('opens the latest attempt of a chosen task and marks the task of the selected execution', () => {
  const onSelect = vi.fn();
  const container = taskFixture(true, 'exec_w1', onSelect);
  // No caption over the board.
  expect(container.textContent).not.toContain('first assigned attempt');
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-task-id="${id}"]`);
  // exec_w1 is the writer's first attempt: its task is the one marked.
  expect(row('task_writer')?.querySelector('button')?.getAttribute('aria-pressed')).toBe('true');
  expect(row('task_lead')?.querySelector('button')?.getAttribute('aria-pressed')).toBe('false');
  act(() => row('task_writer')?.querySelector('button')?.click());
  // The task's result came from its last attempt.
  expect(onSelect).toHaveBeenCalledWith('exec_w2');
  // A task that never started has nothing to open.
  expect(row('task_review')?.querySelector('button')).toBeNull();
});

it('a run waiting for the person stops its open task at the last record', () => {
  vi.useFakeTimers({ now: START + 60_000 });
  try {
    const container = taskFixture(false, undefined, () => {}, 'awaiting_user');
    const lead = container.querySelector<HTMLElement>('[data-task-id="task_lead"] button');
    // The lead's task is open; the record ends at 9 s, a minute before the clock.
    expect(lead?.getAttribute('aria-label')).toContain('0:09');
    act(() => vi.advanceTimersByTime(30_000));
    expect(lead?.getAttribute('aria-label')).toContain('0:09');
  } finally {
    vi.useRealTimers();
  }
});

it('a live run keeps an unfinished task open', () => {
  const container = taskFixture(false);
  const lead = container.querySelector<HTMLElement>('[data-task-id="task_lead"]');
  expect(lead?.dataset.status).toBe('running');
});

it('names the selected execution’s timed calls with a bar each, never by identifier or caption', () => {
  const base = fixture();
  const events = [
    ...base.events,
    event(
      9,
      'tool.requested',
      {
        executionId: 'exec_w2',
        toolCallId: 'tool_secret_id',
        name: 'write_artifact',
        validatedArgs: {},
      },
      6000,
    ),
    event(
      10,
      'tool.started',
      { executionId: 'exec_w2', toolCallId: 'tool_secret_id', effectId: 'effect_1' },
      6000,
    ),
    event(
      11,
      'tool.finished',
      { executionId: 'exec_w2', toolCallId: 'tool_secret_id', resultRef: null, error: null },
      6500,
    ),
  ] as RunEvent[];
  const projection = events.reduce(applyEvent, emptyProjection(RUN));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunTimeChart
          events={events}
          projection={projection}
          definition={base.definition}
          selected="exec_w2"
          onSelect={() => {}}
        />
      </IntlProvider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    container.remove();
  });
  const items = [...container.querySelectorAll('[data-call-breakdown] li')];
  expect(items).toHaveLength(1);
  expect(items[0]?.textContent).toContain('write_artifact');
  expect(items[0]?.textContent).toContain('500');
  expect(items[0]?.querySelector('[data-call-bar]')).not.toBeNull();
  expect(container.textContent).not.toContain('tool_secret_id');
  expect(container.textContent).not.toContain('Observed lifetimes include waiting');
});

// A conversation's own Advisor has no name of its own: its lane is called by the one word,
// never by the name stored for the model (features/advisor.md, 보이는 곳).
it.each(['en', 'ko'] as const)(
  'names the conversation’s Advisor lane by the one word (%s)',
  (locale) => {
    const events = advisorRunEvents({ session: true });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(() => {
      root.unmount();
      container.remove();
    });
    act(() =>
      root.render(
        <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
          <RunTimeChart
            events={events}
            projection={advisorRunProjection(events)}
            definition={advisorDefinition({ session: true })}
            selected={undefined}
            onSelect={() => {}}
          />
        </IntlProvider>,
      ),
    );
    expect(container.textContent).toContain(locale === 'ko' ? '어드바이저' : 'Advisor');
    expect(container.textContent).not.toContain('Stored observer');
  },
);

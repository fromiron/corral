// @vitest-environment jsdom
import type { RunEvidence } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import type { RunSessionStore } from '@corral/react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith } from '../../../../packages/react/src/stories/fixtures.tsx';
import { RunCounts } from './RunCounts.tsx';
import { RunViews } from './RunViews.tsx';
import { shownRunView } from './shownRunView.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  fixture.services = {};
});

it('raises the run’s counts as it goes on, and stops reading its evidence once it ended', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    },
  );
  const observed = { level: 'observed' } as const;
  const evidence = (readsAtLeast: number, failed: number): RunEvidence => ({
    runId: 'run_story',
    levels: {
      modelRequests: observed,
      context: observed,
      reasoning: observed,
      tools: observed,
      toolArgs: observed,
      commands: observed,
      fileWrites: observed,
      fileReads: observed,
    },
    counts: { readsAtLeast, commands: failed, failed },
    reads: [],
    commands: [],
    retention: { tierB: 'kept', releasedAt: null },
  });
  const answers = [evidence(1, 0), evidence(2, 1), evidence(2, 1)];
  const runEvidence = vi.fn(async (runId: string) => {
    expect(runId).toBe('run_story');
    return answers.shift() ?? evidence(9, 9);
  });
  fixture.services = { workspaces: { runEvidence } };
  const call = (modelCallId: string) => ({ modelCallId }) as never;
  const tool = (toolCallId: string) =>
    ({
      toolCallId,
      executionId: 'exec_1',
      name: 'read_file',
      status: 'requested',
      phase: 'finished',
      reason: null,
    }) as never;
  const session = createStore(() => ({
    runId: 'run_story',
    projection: projectionWith({ modelCalls: { call_1: call('call_1') } }),
    events: [],
  })) as unknown as RunSessionStore;
  const advance = (change: Partial<RunProjection>) =>
    act(async () =>
      session.setState({
        projection: { ...(session.getState().projection as RunProjection), ...change },
      }),
    );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunViews
          visible
          views={[{ id: 'flow', label: 'Workflow', render: () => null }]}
          trailing={<RunCounts session={session} runId="run_story" onOpen={() => undefined} />}
        />
      </IntlProvider>,
    ),
  );
  const group = () =>
    container.querySelector('[role="group"][aria-label="What this run did"]')?.textContent;
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(group()).toBe('Read 1 · Commands none · Model requests 1');
  await advance({
    modelCalls: { call_1: call('call_1'), call_2: call('call_2') },
    toolCalls: { tool_1: tool('tool_1') },
  });
  expect(group()).toBe('Read 1 · Commands none · Model requests 2');
  expect(runEvidence).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(runEvidence).toHaveBeenCalledTimes(2);
  expect(group()).toBe('Read 2 · Commands 1 · Failed 1 · Model requests 2');
  await advance({ status: 'succeeded' });
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(runEvidence).toHaveBeenCalledTimes(3);
  await advance({ toolCalls: { tool_1: tool('tool_1'), tool_2: tool('tool_2') } });
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(runEvidence).toHaveBeenCalledTimes(3);
});

it('waits for a hidden workspace to have size, then preserves the initialized view on return', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let width = 0;
  let height = 0;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      update: () => void;
      constructor(update: () => void) {
        this.update = update;
      }
      observe() {
        observers.add(this.update);
      }
      unobserve() {
        observers.delete(this.update);
      }
      disconnect() {
        observers.delete(this.update);
      }
    },
  );
  let mounts = 0;
  function Graph() {
    const [zoom, setZoom] = useState(() => {
      mounts++;
      return 1;
    });
    return (
      <button type="button" onClick={() => setZoom(zoom + 1)}>
        Zoom {zoom}
      </button>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = async (visible: boolean) => {
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunViews
            visible={visible}
            views={[{ id: 'graph', label: 'Graph', render: () => <Graph /> }]}
          />
        </IntlProvider>,
      ),
    );
  };
  await render(true);
  expect(mounts).toBe(0);
  width = 1200;
  height = 600;
  await act(async () => {
    for (const notify of observers) notify();
  });
  expect(mounts).toBe(1);
  const graph = [...container.querySelectorAll('button')].find((el) => el.textContent === 'Zoom 1');
  expect(graph).toBeDefined();
  await act(async () => graph?.click());
  width = 0;
  height = 0;
  await render(false);
  expect(graph?.isConnected).toBe(true);
  width = 1200;
  height = 600;
  await render(true);
  expect(mounts).toBe(1);
  expect(graph?.textContent).toBe('Zoom 2');
});

it('scrolls the view tabs in the list itself when they do not fit, under a fade short enough to read the cut tab and with room for a chosen tab to come clear of it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunViews
          visible
          views={['Graph', 'Workflow', 'Timeline', 'Events', 'Results'].map((label) => ({
            id: label.toLowerCase(),
            label,
            render: () => null,
          }))}
        />
      </IntlProvider>,
    ),
  );
  // The fade follows the scroll position of the element that carries it, so the list must be
  // the scroller: a wrapper that scrolls instead leaves the cut edge plain.
  const list = container.querySelector('[role="tablist"]');
  expect(list?.classList.contains('overflow-x-auto')).toBe(true);
  expect(list?.classList.contains('scroll-fade-x')).toBe(true);
  expect(list?.parentElement?.classList.contains('overflow-x-auto')).toBe(false);
  expect(list?.classList.contains('[--scroll-fade-size:1rem]!')).toBe(true);
  const tabs = [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  expect(tabs.every((tab) => tab.classList.contains('@max-[30rem]:px-2'))).toBe(true);
  expect(list?.classList.contains('scroll-px-4')).toBe(true);
});

it('opens on its first view, and shows the view of a document read from an address instead', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const views = ['Workflow', 'Graph', 'Results'].map((label) => ({
    id: label.toLowerCase(),
    label,
    render: () => null,
  }));
  const chosen = () => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  const draw = (reading?: { view: string | null; pane: null; onLeave: () => void }) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunViews visible views={views} {...(reading ? { reading } : {})} />
        </IntlProvider>,
      ),
    );
  await draw();
  expect(chosen()).toMatch(/^Workflow/);
  await draw({ view: 'results', pane: null, onLeave: () => {} });
  expect(chosen()).toMatch(/^Results/);
});

it('says which view of a run is really on screen, and nothing once it is covered or gone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let size = 600;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size);
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      update: () => void;
      constructor(update: () => void) {
        this.update = update;
      }
      observe() {
        observers.add(this.update);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.update);
      }
    },
  );
  const views = [
    { id: 'flow', label: 'Workflow', render: () => <p>flow</p> },
    { id: 'graph', label: 'Graph', render: () => <p>graph</p> },
  ];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  const dispose = async () => {
    if (!mounted) return;
    mounted = false;
    await act(async () => root.unmount());
    container.remove();
  };
  cleanup.push(dispose);
  const render = (visible: boolean, reading = false) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunViews
            runId="run_shown"
            visible={visible}
            views={views}
            {...(reading
              ? { reading: { view: 'results', pane: <p>result</p>, onLeave: () => {} } }
              : {})}
          />
        </IntlProvider>,
      ),
    );
  const tab = (name: string) =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
      item.textContent?.includes(name),
    );
  await render(true);
  expect(shownRunView('run_shown')).toBe('flow');
  await act(async () => tab('Graph')?.click());
  expect(shownRunView('run_shown')).toBe('graph');
  await act(async () => tab('Workflow')?.click());
  expect(shownRunView('run_shown')).toBe('flow');
  // A detail or an instruction covers the views.
  await render(false);
  expect(shownRunView('run_shown')).toBeNull();
  await render(true);
  expect(shownRunView('run_shown')).toBe('flow');
  // A result is read in the views' place.
  await render(true, true);
  expect(shownRunView('run_shown')).toBeNull();
  await render(true);
  // The session keeps the workspace mounted under a hidden tab.
  size = 0;
  await act(async () => {
    for (const update of observers) update();
  });
  expect(shownRunView('run_shown')).toBeNull();
  size = 600;
  await act(async () => {
    for (const update of observers) update();
  });
  expect(shownRunView('run_shown')).toBe('flow');
  await dispose();
  expect(shownRunView('run_shown')).toBeNull();
});

// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { RunViews } from './RunViews.tsx';
import { shownRunView } from './shownRunView.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

it('a chosen view is the one the conversation reads for that run, until its tab is gone', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const views = [
    { id: 'flow', label: 'Workflow', render: () => <p>flow</p> },
    { id: 'graph', label: 'Graph', render: () => <p>graph</p> },
  ];
  const mount = async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const dispose = async () => {
      await act(async () => root.unmount());
      container.remove();
    };
    cleanup.push(dispose);
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunViews runId="run_kept" visible views={views} />
        </IntlProvider>,
      ),
    );
    return { container, dispose };
  };
  const tab = (container: HTMLElement, name: string) =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
      item.textContent?.includes(name),
    );
  const chosen = (container: HTMLElement, name: string) =>
    tab(container, name)?.getAttribute('aria-selected');
  const first = await mount();
  expect(shownRunView('run_kept')).toBeNull();
  expect(chosen(first.container, 'Workflow')).toBe('true');
  await act(async () => tab(first.container, 'Graph')?.click());
  expect(chosen(first.container, 'Graph')).toBe('true');
  expect(shownRunView('run_kept')).toBe('graph');
  await first.dispose();
  expect(shownRunView('run_kept')).toBeNull();
  const again = await mount();
  expect(chosen(again.container, 'Workflow')).toBe('true');
});

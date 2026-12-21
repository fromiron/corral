import type { RunProjection } from '@corral/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fitBounds, ZOOM } from '../src/components/GraphViewport.tsx';
import { quickViewSide, RUN_GRAPH_FIT, RunCanvas } from '../src/components/RunCanvas.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import type { RunAgentGraph } from '../src/run/agent-graph.ts';
import { layoutRunAgents } from '../src/run/agent-graph-layout.ts';
import { TILE } from '../src/run/agent-graph-routes.ts';
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

const pane = { width: 1100, height: 620 };
const observers = new Set<() => void>();

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => pane.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => pane.height);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe() {
        observers.add(this.callback);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function graphOf(count: number): RunAgentGraph {
  const ids = ['lead', ...Array.from({ length: count - 1 }, (_, i) => `w${i}`)];
  return {
    nodes: ids.map((id) => ({
      id,
      label: id,
      executionIds: [id],
      summary: { status: 'done', previousFailures: 0 },
      lead: id === 'lead',
    })),
    relations: ids.slice(1).map((id) => ({
      id: `lead-${id}`,
      source: 'lead',
      target: id,
      kind: 'delegate',
      count: 1,
      activeCount: 0,
      failedCount: 0,
      executionIds: [],
      artifactVersionIds: [],
    })),
  };
}

function boundsOf(graph: RunAgentGraph) {
  const points = [...layoutRunAgents(graph).values()];
  return {
    minX: Math.min(...points.map((p) => p.x)) - TILE.halfWidth,
    maxX: Math.max(...points.map((p) => p.x)) + TILE.halfWidth,
    minY: Math.min(...points.map((p) => p.y)) - TILE.halfHeight,
    maxY: Math.max(...points.map((p) => p.y)) + TILE.halfHeight,
  };
}

describe('run graph fit', () => {
  it('draws a small run large, but never past the fit zoom', () => {
    for (const count of [1, 4]) {
      const view = fitBounds(boundsOf(graphOf(count)), pane.width, pane.height, RUN_GRAPH_FIT);
      expect(view.k).toBeGreaterThan(1);
      expect(view.k).toBeLessThanOrEqual(RUN_GRAPH_FIT.maxZoom);
    }
  });

  it('still shows a twenty-agent run whole, inside the margin, above the smallest zoom', () => {
    const bounds = boundsOf(graphOf(20));
    const view = fitBounds(bounds, pane.width, pane.height, RUN_GRAPH_FIT);
    expect(view.k).toBeLessThan(1);
    expect(view.k).toBeGreaterThanOrEqual(ZOOM.min);
    const left = bounds.minX * view.k + view.x;
    const right = bounds.maxX * view.k + view.x;
    const top = bounds.minY * view.k + view.y;
    const bottom = bounds.maxY * view.k + view.y;
    expect(left).toBeGreaterThanOrEqual(RUN_GRAPH_FIT.padding - 0.5);
    expect(right).toBeLessThanOrEqual(pane.width - RUN_GRAPH_FIT.padding + 0.5);
    expect(top).toBeGreaterThanOrEqual(RUN_GRAPH_FIT.padding - 0.5);
    expect(bottom).toBeLessThanOrEqual(pane.height - RUN_GRAPH_FIT.padding + 0.5);
  });

  it('keeps late agents visible after selection, respects a manual view and resumes fitting on request', async () => {
    const execution = (
      executionId: string,
      nodeId: string,
      parentExecutionId: string | null = null,
    ): RunProjection['executions'][string] => ({
      executionId,
      name: nodeId,
      taskId: nodeId,
      purpose: parentExecutionId ? 'inspect' : 'main',
      attemptNo: 1,
      parentExecutionId,
      previousExecutionId: null,
      depth: parentExecutionId ? 1 : 0,
      modelProfile: 'model-a',
      configRevision: 0,
      criteriaVersionId: null,
      status: 'active',
      activity: null,
      waitingOn: null,
      modelCallIds: [],
      error: null,
    });
    const session = sessionStore({
      runId: 'run_fit',
      projection: projectionWith({
        executions: { root: execution('root', 'research') },
        executionOrder: ['root'],
      }),
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas session={session} selectedNodeId={null} onSelectNode={() => {}} />
      </IntlProvider>,
    );
    await act(async () => {});
    const stage = () => document.querySelector<HTMLElement>('[data-graph-stage]')?.style.transform;
    const scale = () => Number(/scale\(([\d.]+)\)/.exec(stage() ?? '')?.[1]);
    const resize = async (width: number, height: number) => {
      pane.width = width;
      pane.height = height;
      await act(async () => {
        for (const callback of observers) callback();
      });
    };
    // While the page settles and nobody has touched the graph, the first display follows it.
    await resize(1100, 200);
    const squeezed = scale();
    expect(squeezed).toBeLessThan(RUN_GRAPH_FIT.maxZoom);
    await resize(1100, 720);
    const first = stage();
    expect(scale()).toBe(RUN_GRAPH_FIT.maxZoom);
    const stagePane = document.querySelector<HTMLElement>('[data-graph-pane]')!;
    const root = document.querySelector<HTMLElement>('[data-agent-id="research"] button')!;
    await act(async () => {
      fireEvent.keyDown(root, { key: 'Tab' });
      fireEvent.pointerDown(root, { button: 0 });
      fireEvent.click(root);
    });
    const addWorkers = async (count: number) => {
      const agents = [
        execution('root', 'research'),
        ...Array.from({ length: count }, (_, i) => execution('w' + i, 'helper' + i, 'root')),
      ];
      await act(async () =>
        session.setState({
          projection: projectionWith({
            executions: Object.fromEntries(agents.map((e) => [e.executionId, e])),
            executionOrder: agents.map((e) => e.executionId),
          }),
        }),
      );
    };
    await addWorkers(1);
    expect(document.querySelector('[data-agent-id="helper0"]')).not.toBeNull();
    expect(stage()).toEqual(first);
    await resize(402, 338);
    expect(scale()).toBeLessThan(RUN_GRAPH_FIT.maxZoom);
    const before = stage();
    await addWorkers(5);
    expect(stage()).not.toEqual(before);
    const outside = () => screen.queryByRole('button', { name: /off screen/ });
    expect(outside()).toBeNull();
    await act(async () => fireEvent.wheel(stagePane, { deltaY: -650, clientX: 25, clientY: 25 }));
    const kept = stage();
    await resize(423, 361);
    await addWorkers(7);
    expect(stage()).toEqual(kept);
    expect(outside()?.textContent).toMatch(/[1-8] agents? off screen/);
    await act(async () => fireEvent.click(outside()!));
    expect(outside()).toBeNull();
    expect(stage()).not.toEqual(kept);
    const refitted = stage();
    await addWorkers(16);
    expect(stage()).not.toEqual(refitted);
    expect(outside()).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Fit view' })));
    expect(scale()).toBeLessThanOrEqual(RUN_GRAPH_FIT.maxZoom);
    expect(stage()).not.toEqual(first);
    await resize(1100, 620);
  });
});

describe('the fit it reports', () => {
  it('reports the zoom that fits the graph’s width for each fit it makes on its own, never for one the person asks for', async () => {
    const session = sessionStore({
      runId: 'run_fit_report',
      projection: projectionWith({
        executions: {
          root: {
            executionId: 'root',
            name: 'research',
            purpose: 'main',
            taskId: 'task_root',
            attemptNo: 1,
            parentExecutionId: null,
            previousExecutionId: null,
            depth: 0,
            modelProfile: 'model-a',
            configRevision: 0,
            criteriaVersionId: null,
            status: 'active',
            activity: null,
            waitingOn: null,
            modelCallIds: [],
            error: null,
          },
        },
        executionOrder: ['root'],
      }),
    });
    pane.width = 1100;
    pane.height = 620;
    const reported: number[] = [];
    const view = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas
          session={session}
          selectedNodeId={null}
          onSelectNode={() => {}}
          onFitWidthZoom={(zoom) => reported.push(zoom)}
        />
      </IntlProvider>,
    );
    await act(async () => {});
    const scale = () =>
      Number(
        /scale\(([\d.]+)\)/.exec(
          document.querySelector<HTMLElement>('[data-graph-stage]')?.style.transform ?? '',
        )?.[1],
      );
    const resize = async (width: number, height: number) => {
      pane.width = width;
      pane.height = height;
      await act(async () => {
        for (const callback of observers) callback();
      });
    };
    expect(reported.at(-1)).toBe(scale());
    // A short but wide pane shrinks the map to fit its height; across, the names still read.
    await resize(1100, 90);
    expect(scale()).toBeLessThan(1);
    expect(reported.at(-1)).toBe(RUN_GRAPH_FIT.maxZoom);
    // A narrow pane while the page settles: the automatic fit shrinks the map and says so.
    await resize(RUN_GRAPH_FIT.padding * 2 + TILE.halfWidth, 620);
    expect(reported.at(-1)).toBe(scale());
    expect(reported.at(-1)).toBe(0.5);
    const count = reported.length;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Fit view' })));
    expect(reported).toHaveLength(count);
    view.unmount();
  });
});

describe('the quick view', () => {
  it('opens on a side that leaves the neighbouring agents clickable', () => {
    const row = new Map([
      ['research', { x: 0, y: 0 }],
      ['writer', { x: 200, y: 0 }],
    ]);
    expect(quickViewSide('research', row, 1.25)).toBe('left');
    expect(quickViewSide('writer', row, 1.25)).toBe('right');
    const alone = new Map([['lead', { x: 0, y: 0 }]]);
    expect(quickViewSide('lead', alone, 1)).toBe('right');
    const boxed = new Map([
      ['middle', { x: 0, y: 0 }],
      ['east', { x: 200, y: 0 }],
      ['west', { x: -200, y: 0 }],
      ['south', { x: 0, y: 180 }],
      ['north', { x: 0, y: -180 }],
    ]);
    expect(quickViewSide('middle', boxed, 1)).toBe('right');
  });
});

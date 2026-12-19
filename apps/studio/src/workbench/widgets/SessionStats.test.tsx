// @vitest-environment jsdom
import type { RunProjection } from '@corral/core';
import { emptyProjection } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SessionStats } from './SessionStats.tsx';

const { snapshots, services } = vi.hoisted(() => {
  const snapshots = new Map<string, unknown>();
  // One transport for every render, as the app's services are.
  const services = {
    transport: {
      getSnapshot: async (runId: string) => {
        if (!snapshots.has(runId)) throw new Error('Not found');
        return { projection: snapshots.get(runId) };
      },
    },
  };
  return { snapshots, services };
});
vi.mock('../../services.tsx', () => ({ useServices: () => services }));

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  snapshots.clear();
  vi.unstubAllGlobals();
});

function run(runId: string, input: number, output: number): string {
  const projection: RunProjection = { ...emptyProjection(runId), status: 'succeeded' };
  projection.modelCalls.call = {
    modelCallId: 'call',
    executionId: 'exec',
    finished: true,
    usage: { inputTokens: input, outputTokens: output, cachedInputTokens: null },
  } as never;
  snapshots.set(runId, projection);
  return runId;
}

it('never calls a partial read the conversation total', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionStats runIds={[run('one', 1_000, 200), 'missing']} />
      </IntlProvider>,
    ),
  );
  expect(container.textContent).not.toContain('Conversation total');
  expect(container.textContent).toContain('Could not load usage for every request');
});
it('names each figure so it needs no definition, and opens nothing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionStats runIds={[run('one', 1_000, 200), run('two', 1_000, 300)]} />
      </IntlProvider>,
    ),
  );
  const stats = container.querySelector('[data-testid="session-stats"]');
  expect(stats?.textContent).toBe(
    'Conversation total · 2 runs · 0 tool and agent steps · 2.5K reported in/out tokens · cache not reported',
  );
  // A line of figures, not a disclosure with a paragraph of definitions behind it.
  expect(container.querySelector('details, summary')).toBeNull();
  expect(container.textContent).not.toMatch(/Turns are runs|not model calls/);
});

// Like the cache figure: while no call has reported tokens the line says so, never 0.
it('says tokens are not reported while no finished call has reported any', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const projection: RunProjection = { ...emptyProjection('live'), status: 'running' };
  projection.modelCalls.call = {
    modelCallId: 'call',
    executionId: 'exec',
    finished: false,
    usage: null,
  } as never;
  snapshots.set('live', projection);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionStats runIds={['live']} />
      </IntlProvider>,
    ),
  );
  expect(container.querySelector('[data-testid="session-stats"]')?.textContent).toBe(
    'Conversation total · 1 run · 0 tool and agent steps · tokens not reported · cache not reported',
  );
});

it('breaks a narrow line between figures, never inside one, and keeps every figure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <SessionStats runIds={[run('one', 2_000, 454)]} />
      </IntlProvider>,
    ),
  );
  const stats = container.querySelector<HTMLElement>('[data-testid="session-stats"]');
  // The line is not cut with an ellipsis as a whole; each figure is one unbreakable unit.
  expect(stats?.className).not.toMatch(/\btruncate\b/);
  const figures = [...(stats?.querySelectorAll<HTMLElement>('[data-stat]') ?? [])];
  expect(figures.map((figure) => figure.textContent?.replace(/^ · /, ''))).toEqual([
    'Conversation total',
    '1 run',
    '0 tool and agent steps',
    '2.5K reported in/out tokens',
    'cache not reported',
  ]);
  for (const figure of figures) {
    expect(figure.className).toMatch(/\bwhitespace-nowrap\b/);
    // No figure is dropped at any width.
    expect(figure.className).not.toMatch(/hidden/);
  }
});

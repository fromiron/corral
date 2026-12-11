// @vitest-environment jsdom
import type { RunEvent } from '@corral/contracts';
import type { TransportHandlers } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith } from '../../../../../packages/react/src/stories/fixtures.tsx';
import { CHECK_TURN_MS } from '../../workbench/backgroundChecks.ts';
import { bundleCheck, resultBundle } from '../../workbench/runResult.fixture.ts';
import { ComparePage } from './ComparePage.tsx';

const fixture = vi.hoisted(() => ({ services: {}, search: { runs: 'first,second' } }));
vi.mock('../../router.tsx', () => ({
  compareRoute: {
    useSearch: () => fixture.search,
    useLoaderData: () => ({ group: null, projectId: 'p' }),
  },
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../projects.ts', () => ({ currentProject: () => 'p' }));
vi.mock('../../prices.ts', () => ({ useModelPrices: () => undefined }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
const roots: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of roots.splice(0)) await dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render() {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  roots.push(async () => {
    await act(async () => root.unmount());
    element.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ComparePage />
      </IntlProvider>,
    ),
  );
  return element;
}
type Phase = 'live' | 'waiting' | 'failed' | 'checked' | 'no-result';

function service() {
  let phase: Phase = 'live';
  const summary = (id: string) => ({
    runId: id,
    sessionId: `s-${id}`,
    projectId: 'p',
    corralId: 'team',
    startedAt: '2026-10-30T01:00:00Z',
    status: id === 'second' && phase === 'live' ? ('running' as const) : ('succeeded' as const),
  });
  const getSnapshot = vi.fn(async (id: string) => ({
    seq: 23,
    projection: projectionWith({
      ...summary(id),
      output:
        id === 'first' || (phase !== 'live' && phase !== 'no-result')
          ? { nodeId: 'text', artifactVersionIds: [id] }
          : null,
    }),
  }));
  let handlers: TransportHandlers | undefined;
  const close = vi.fn();
  const subscribe = vi.fn((_id: string, _cursor: number, listener: TransportHandlers) => {
    handlers = listener;
    return close;
  });
  const bundle = vi.fn(async (sessionId: string, id: string) => {
    if (id === 'second' && phase === 'failed') throw new Error('Offline');
    if (id === 'second' && phase === 'live') throw new Error('RUN_ALREADY_ACTIVE');
    return resultBundle({
      sessionId,
      runId: id,
      checkQueue:
        id === 'second' && phase === 'waiting'
          ? [
              {
                commandId: 'command_unit',
                name: 'unit',
                state: 'running',
                reason: null,
                attempts: 0,
              },
            ]
          : [],
      checks: id === 'second' && phase === 'checked' ? [bundleCheck('unit', 'pass')] : [],
    });
  });
  fixture.services = {
    transport: {
      getSnapshot,
      subscribe,
      listRuns: async () => ['first', 'second'].map(summary),
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText: async (id: string) => (id === 'first' ? 'Earlier answer' : 'New answer'),
    },
    repository: { getSession: async () => null },
    workspaces: {
      runResultBundle: bundle,
      binding: async () => ({ verifyCommands: [{ id: 'command_unit', name: 'unit' }] }),
    },
  };
  return {
    bundle,
    getSnapshot,
    subscribe,
    close,
    set(value: Phase) {
      phase = value;
    },
    async finish() {
      await act(async () => handlers?.onEvent({ type: 'run.state_changed' } as RunEvent));
    },
  };
}
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
it('follows a live run from its snapshot cursor, then only reads its pending check until a verdict', async () => {
  const s = service();
  const page = await render();
  expect(s.subscribe).toHaveBeenCalledWith('second', 23, expect.any(Object));
  expect(page.querySelector('[data-attempt="second"]')?.textContent).toContain(
    messages.Attempts.running,
  );
  expect(page.querySelector('[data-part="changes"][data-run="second"]')?.textContent).toContain(
    messages.Compare.pendingResult,
  );
  expect(page.textContent).not.toContain(messages.Compare.noOutput);
  expect(s.bundle.mock.calls.map(([, id]) => id)).toEqual(['first']);
  s.set('waiting');
  await s.finish();
  expect(page.textContent).toContain('New answer');
  expect(page.querySelector('[data-part="changes"][data-run="second"]')?.textContent).toContain(
    'summary.md',
  );
  expect(page.querySelector('[data-part="check"][data-run="second"]')?.textContent).toContain(
    messages.CheckQueue.waiting,
  );
  expect(s.close).toHaveBeenCalledTimes(1);
  const difference = [...page.querySelectorAll('button')].find(
    (b) => b.textContent === messages.Compare.showDiff,
  );
  await act(async () => difference?.click());
  expect(page.querySelector('[data-diff="added"]')?.textContent).toContain('New answer');
  s.set('checked');
  await advance(CHECK_TURN_MS);
  expect(page.querySelector('[data-part="check"][data-run="second"]')?.textContent).toContain(
    messages.Compare.verdict.pass,
  );
  // Background updates don't unmount the pair or drop the reader's diff choice.
  expect(page.querySelector('[data-diff="added"]')?.textContent).toContain('New answer');
  await advance(90_000);
  expect(s.bundle.mock.calls.map(([, id]) => id)).toEqual(['first', 'second', 'second']);
  expect(s.getSnapshot.mock.calls.map(([id]) => id)).toEqual(['first', 'second', 'second']);
});
it('distinguishes a failed evidence read from a completed empty answer and offers retry', async () => {
  const s = service();
  const page = await render();
  s.set('failed');
  await s.finish();
  expect(page.querySelector('[role="alert"]')?.textContent).toContain(
    messages.Compare.evidenceReadFailed,
  );
  expect(page.querySelector('[data-part="changes"][data-run="second"]')?.textContent).not.toContain(
    messages.Compare.noRecord,
  );
  expect(page.textContent).toContain('Earlier answer');
  await advance(90_000);
  expect(s.bundle.mock.calls.filter(([, id]) => id === 'second')).toHaveLength(4);
  s.set('no-result');
  await act(async () =>
    [...page.querySelectorAll('button')]
      .find((b) => b.textContent === messages.Compare.retry)
      ?.click(),
  );
  expect(page.querySelector('[role="alert"]')).toBeNull();
  expect(page.textContent).toContain(messages.Compare.noOutput);
});

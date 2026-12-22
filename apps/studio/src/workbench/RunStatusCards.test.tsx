// @vitest-environment jsdom
import type { ModelCallView } from '@corral/core';
import { emptyProjection } from '@corral/core';
import { createRunSession, type RunSessionStore } from '@corral/react';
import { Accordion } from '@corral/react/components';
import { runSnapshot } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { advisorRunSession } from '../../../../packages/react/src/stories/advisorRunFixture.ts';
import { ExecutionContext, RunStatusCards } from './RunStatusCards.tsx';

const fixture = vi.hoisted(() => ({ workspaces: null as Record<string, unknown> | null }));
vi.mock('../services.tsx', () => ({
  useServices: () => ({ mode: 'server', workspaces: fixture.workspaces }),
}));
vi.mock('./navigation.ts', () => ({ useSettingsNavigation: () => ({ link: () => ({}) }) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to: _to,
    params: _params,
    search: _search,
    ...rest
  }: {
    children: React.ReactNode;
    to?: unknown;
    params?: unknown;
    search?: unknown;
  }) => <span {...rest}>{children}</span>,
}));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
  fixture.workspaces = null;
});

/** The cards as Run info shows them: rows of its one accordion, every row opened. */
async function showOpen(session: RunSessionStore, sessionId: string | null = null) {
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
        <Accordion type="multiple">
          <RunStatusCards session={session} sessionId={sessionId} executionId={null} />
        </Accordion>
      </IntlProvider>,
    ),
  );
  for (const trigger of container.querySelectorAll<HTMLButtonElement>('[aria-expanded="false"]'))
    await act(async () => trigger.click());
  return container;
}

it('shows each part as a row of Run info’s one kit accordion, not a second kind of disclosure', async () => {
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_cards',
    projection: emptyProjection('run_cards'),
    snapshot: runSnapshot(),
  });
  const container = await showOpen(session);
  expect(container.querySelector('details')).toBeNull();
  const context = container.querySelector('[data-testid="status-context"]');
  expect(context?.querySelector('button[aria-expanded="true"]')).not.toBeNull();
});

it('reads what was not reported as No information, with no unit after it', async () => {
  const projection = emptyProjection('run_cards');
  projection.executions.exec_worker = {
    name: 'worker',
    purpose: 'main',
    status: 'succeeded',
  } as never;
  projection.executionOrder = ['exec_worker'];
  const session = createRunSession({} as never);
  session.setState({ runId: 'run_cards', projection, snapshot: runSnapshot() });
  const container = await showOpen(session);
  const context = container.querySelector('[data-testid="status-context"]');
  expect(context?.textContent).toContain('Context and cost · No information');
  expect(context?.textContent).toContain('Model context limit: No information');
  expect(context?.textContent).not.toMatch(/No information tokens|Unknown/);
});

// Run usage is read in Run info › Usage only (docs/specs/features/execution-monitor.md); the
// overview's context card does not repeat it.
it('keeps run usage out of the overview cards', async () => {
  const projection = emptyProjection('run_cards');
  projection.executions.exec_worker = {
    name: 'worker',
    purpose: 'main',
    status: 'succeeded',
  } as never;
  projection.executionOrder = ['exec_worker'];
  projection.modelCalls.call_a = {
    modelCallId: 'call_a',
    executionId: 'exec_worker',
    finished: true,
    usage: { inputTokens: 10, outputTokens: 4321, cachedInputTokens: null },
  } as ModelCallView;
  const session = createRunSession({} as never);
  session.setState({ runId: 'run_cards', projection, snapshot: runSnapshot() });
  const container = await showOpen(session);
  expect(container.querySelector('[data-testid="status-context"]')).not.toBeNull();
  expect(container.textContent).not.toMatch(/4,?321/);
  expect(container.querySelector('[data-testid^="usage-call-"]')).toBeNull();
});

it('names the pinned simulated model once in run info', async () => {
  const projection = liveExecution('succeeded', 'mock');
  projection.modelProfiles['model-b'] = {
    profile: 'model-b',
    provider: null,
    modelId: null,
    auth: 'mock',
  };
  const session = createRunSession({} as never);
  session.setState({ runId: 'run_cards', projection, snapshot: runSnapshot() });
  const container = await showOpen(session);
  expect(container.querySelector('[data-testid="status-connections"] li')?.textContent).toBe(
    'Simulation B',
  );
});

it('keeps an external profile without a reported model distinct from a simulated model', async () => {
  const projection = liveExecution('succeeded');
  projection.modelProfiles['model-a'] = {
    profile: 'model-a',
    provider: null,
    modelId: null,
    auth: 'external_acp',
  };
  const session = createRunSession({} as never);
  session.setState({ runId: 'run_cards', projection, snapshot: runSnapshot() });
  const container = await showOpen(session);
  expect(container.querySelector('[data-testid="status-connections"] li')?.textContent).toBe(
    'model-a · ACP',
  );
});

function liveExecution(status: 'active' | 'succeeded', mode: 'live' | 'mock' = 'live') {
  const projection = emptyProjection('run_cards');
  projection.mode = mode;
  projection.status = status === 'active' ? 'running' : 'succeeded';
  projection.controlRevision = 4;
  projection.executionOrder = ['exec_writer'];
  projection.executions.exec_writer = {
    executionId: 'exec_writer',
    name: 'writer',
    purpose: 'inspect',
    attemptNo: 2,
    status,
  } as never;
  return projection;
}

// Compaction is sent from /compact and the activity bar's context detail only
// (docs/specs/workbench.md); Run info and the execution's context line show none.
it('offers no compaction in Run info for a live execution that is still running', async () => {
  const sendCommand = vi.fn(async () => ({ status: 'accepted', error: null }));
  const session = createRunSession({ sendCommand } as never);
  session.setState({
    runId: 'run_cards',
    projection: liveExecution('active'),
    snapshot: runSnapshot(),
  });
  const container = await showOpen(session);
  expect(container.querySelector('[data-testid="status-context"]')).not.toBeNull();
  expect(
    [...container.querySelectorAll('button')].some((node) =>
      node.textContent?.includes(messages.RunStatus.compactRequest),
    ),
  ).toBe(false);
  expect(container.textContent).not.toContain(messages.RunStatus.compactHint);
  expect(sendCommand).not.toHaveBeenCalled();
});

async function showContextLine(session: RunSessionStore) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
        <ExecutionContext session={session} executionId="exec_writer" />
      </IntlProvider>,
    ),
  );
  return container;
}

it('shows a running execution’s context estimate with no compaction beside it', async () => {
  const projection = liveExecution('active');
  projection.modelCalls.call_a = { modelCallId: 'call_a', executionId: 'exec_writer' } as never;
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_cards',
    projection,
    snapshot: runSnapshot(),
    events: [
      {
        type: 'model.request_recorded',
        payload: { modelCallId: 'call_a', contextEstimate: { tokens: 1200 } },
      } as never,
    ],
  });
  const container = await showContextLine(session);
  const line = container.querySelector('[data-testid="execution-context"]');
  expect(line?.textContent).toMatch(/1,?200/);
  expect(line?.querySelector('button')).toBeNull();
  expect(line?.textContent).not.toContain(messages.RunStatus.compactHint);
});

it('shows no context line for a running execution with no recorded request', async () => {
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_cards',
    projection: liveExecution('active'),
    snapshot: runSnapshot(),
  });
  const container = await showContextLine(session);
  expect(container.querySelector('[data-testid="execution-context"]')).toBeNull();
});

it('keeps compaction out of a finished execution’s context line', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const projection = liveExecution('succeeded');
  projection.modelCalls.call_a = { modelCallId: 'call_a', executionId: 'exec_writer' } as never;
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_cards',
    projection,
    snapshot: runSnapshot(),
    events: [
      {
        type: 'model.request_recorded',
        payload: { modelCallId: 'call_a', contextEstimate: { tokens: 1200 } },
      } as never,
    ],
  });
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
        <ExecutionContext session={session} executionId="exec_writer" />
      </IntlProvider>,
    ),
  );
  const line = container.querySelector('[data-testid="execution-context"]');
  expect(line?.textContent).toMatch(/1,?200/);
  expect(line?.textContent).not.toContain(messages.RunStatus.compactNoExecution);
});

// A conversation's own Advisor is named by the one word, never by its stored name.
it('names the conversation’s Advisor by the one word in its context line', async () => {
  const session = advisorRunSession();
  const last = session.getState().projection?.executionOrder.at(-1);
  expect(session.getState().projection?.executions[last ?? '']?.purpose).toBe('advisor');
  const container = await showOpen(session);
  expect(container.textContent).toContain('Advisor');
  expect(container.textContent).not.toContain('Stored observer');
});

it('counts a direct conversation’s changes although it has no worktree', async () => {
  const worktree = vi.fn(async () => null);
  const changes = vi.fn(async () => ({
    from: 'a',
    to: 'b',
    unavailable: null,
    files: [
      {
        path: 'src/direct.ts',
        status: 'modified',
        additions: 2,
        deletions: 1,
        binary: false,
        provenance: 'external_observed',
      },
    ],
  }));
  fixture.workspaces = { worktree, changes };
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_direct',
    projection: { ...emptyProjection('run_direct'), status: 'succeeded' },
    snapshot: runSnapshot(),
  });
  const container = await showOpen(session, 'session_direct');
  for (let i = 0; i < 3; i++) await act(async () => {});
  const tile = container.querySelector('[data-testid="status-changes"]');
  expect(changes).toHaveBeenCalledWith('session_direct', { kind: 'run', runId: 'run_direct' });
  expect(tile?.querySelector('[data-testid="run-change-summary"]')?.textContent).toBe(
    '1 changed file · +2 −1',
  );
  expect(tile?.querySelector('[data-review-file="src/direct.ts"]')).not.toBeNull();
  expect(tile?.textContent).not.toContain('No worktree');
});

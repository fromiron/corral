// @vitest-environment jsdom
import { RunEvent } from '@corral/contracts';
import type {
  ArtifactVersionView,
  ExecutionView,
  RunProjection,
  RunSnapshot,
  RuntimeTransport,
} from '@corral/core';
import { emptyProjection } from '@corral/core';
import { createRunSession, type RunSessionStore } from '@corral/react';
import { agentConfig, runSnapshot } from '@corral/testkit';
import { act, type ReactNode, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from 'zustand';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import {
  advisorRunEvents,
  advisorRunProjection,
  advisorSnapshot,
} from '../../../../../packages/react/src/stories/advisorRunFixture.ts';
import { RunResponseArea } from '../../workbench/RunResponseArea.tsx';
import {
  createPendingTrayStore,
  PendingTrayContext,
} from '../../workbench/session/PendingTray.tsx';
import { ChatWidgetProvider, useChatWidget } from '../../workbench/widgets/useChatWidgets.tsx';
import { RunDetail, type RunDetailSearch } from './RunPage.tsx';

const fixture = vi.hoisted(() => ({
  services: {},
  pending: 0,
  batch: 'a',
  // The zoom the canvas's automatic fit reports while its map shows; null reports none.
  fitZoom: null as number | null,
}));
vi.mock('@corral/core', async (original) => {
  const module = await original<typeof import('@corral/core')>();
  return {
    ...module,
    // How many questions or approvals wait for the person; the record itself is not needed here.
    // `batch` names the waiting items, so a test can tell a new one from the same one.
    pendingInteractions: () =>
      Array.from({ length: fixture.pending }, (_, i) => ({
        kind: 'approval',
        approval: { approvalId: `${fixture.batch}_${i}` },
      })),
  };
});
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', () => ({ runRoute: {} }));
// The real response area, observed: Needs you renders the same component.
vi.mock('../../workbench/RunResponseArea.tsx', async (original) => {
  const module = await original<typeof import('../../workbench/RunResponseArea.tsx')>();
  return { ...module, RunResponseArea: vi.fn(module.RunResponseArea) };
});
vi.mock('../../workbench/RunStatusCards.tsx', () => ({
  ExecutionContext: () => null,
  RunStatusCards: () => (
    <details data-testid="status-card">
      <summary>Context</summary>Scope detail
    </details>
  ),
}));
const routed = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children: React.ReactNode;
    to?: string;
    search?: unknown;
  }) => (
    <span data-to={to} data-search={search ? JSON.stringify(search) : undefined}>
      {children}
    </span>
  ),
  useNavigate: () => routed,
  useRouter: () => ({ invalidate: async () => {} }),
}));
vi.mock('@corral/react/components', async (original) => {
  const module = await original<typeof import('@corral/react/components')>();
  return {
    ...module,
    RunResults: () => <output data-testid="results">Results</output>,
    // Like the real reader, it carries its own close.
    ArtifactViewer: ({ versionId, onClose }: { versionId: string; onClose?: () => void }) => (
      <>
        <output data-testid="artifact">{versionId}</output>
        {onClose ? (
          <button type="button" data-testid="artifact-close" onClick={onClose}>
            Close artifact
          </button>
        ) : null}
      </>
    ),
    ReinsPanel: ({ target }: { target: { executionId: string } | null }) => (
      <section data-testid="reins-probe">
        <span>{target?.executionId ?? 'Missing target'}</span>
        <textarea aria-label="Instruction" />
      </section>
    ),
    // Like the real panel, it sets the host's control on its first row.
    ApprovalPanel: ({
      onOpenArtifact,
      action,
    }: {
      onOpenArtifact: (id: string) => void;
      action?: ReactNode;
    }) => (
      <p data-testid="approval-first-row">
        {action}
        <button type="button" onClick={() => onOpenArtifact('artv_evidence')}>
          Approval evidence
        </button>
      </p>
    ),
    RunCanvas: ({
      session,
      display,
      onDisplayChange,
      onSelectNode,
      selectedNodeId,
      renderNodePreview,
      onFitWidthZoom,
    }: {
      session: RunSessionStore;
      display?: 'map' | 'list';
      onDisplayChange?: (display: 'map' | 'list') => void;
      onSelectNode: (nodeId: string, trigger?: HTMLElement | null) => void;
      selectedNodeId: string | null;
      renderNodePreview?: (
        nodeId: string,
        controls: { close: () => void; trigger: HTMLElement | null },
      ) => ReactNode;
      onFitWidthZoom?: (zoom: number) => void;
    }) => {
      const [preview, setPreview] = useState<{ id: string; trigger: HTMLElement } | null>(null);
      // Like the real stage, the map fits itself only while it shows, again as the page settles.
      const observed = useStore(session, (state) => state.projection);
      useLayoutEffect(() => {
        void observed;
        if (display !== 'list' && fixture.fitZoom !== null) onFitWidthZoom?.(fixture.fitZoom);
      }, [display, observed, onFitWidthZoom]);
      return (
        <div data-testid="run-canvas">
          <output data-testid="layout">
            {JSON.stringify({
              snapshot: session.getState().snapshot,
              runId: session.getState().runId,
            })}
          </output>
          {onDisplayChange ? (
            <fieldset aria-label="Graph display">
              {(['map', 'list'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={(display ?? 'map') === option}
                  onClick={() => onDisplayChange(option)}
                >
                  {option === 'map' ? 'Map' : 'List'}
                </button>
              ))}
            </fieldset>
          ) : null}
          {/* The real canvas draws the list rows with the same trigger as the map's nodes. */}
          <output data-testid="graph-display">{display ?? 'map'}</output>
          {[
            'worker',
            'reviewer',
            ...new Set(
              Object.values(observed?.executions ?? {})
                .filter((entry) => entry.purpose === 'advisor')
                .map((entry) => entry.taskId),
            ),
          ].map((id) => (
            <button
              key={id}
              type="button"
              data-testid={`select-${id}`}
              aria-pressed={selectedNodeId === id}
              onClick={(event) => {
                setPreview({ id, trigger: event.currentTarget });
                onSelectNode(id, event.currentTarget);
              }}
            >
              Select {id}
            </button>
          ))}
          {preview && renderNodePreview ? (
            <div data-testid="node-preview">
              <h3>{observed?.tasks[preview.id]?.label ?? preview.id}</h3>
              {renderNodePreview(preview.id, {
                close: () => setPreview(null),
                trigger: preview.trigger,
              })}
            </div>
          ) : null}
        </div>
      );
    },
  };
});

// jsdom does not scroll; focusing a waiting decision asks it to.
Element.prototype.scrollIntoView ??= () => {};
const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  // Browser cases cover measured layout; jsdom needs a visible viewport for lazy views.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fixture.pending = 0;
  fixture.batch = 'a';
  fixture.fitZoom = null;
});

/** The run screen opens on its execution list; these cases are about the graph. */
async function mountGraph(...args: Parameters<typeof mount>) {
  const mounted = await mount(...args);
  const copy = (args[5]?.locale === 'ko' ? ko : messages).RunMonitor;
  await chooseRunView(mounted.container, copy.graph, copy.structureView);
  return mounted;
}

async function mount(
  search: RunDetailSearch = { view: 'run' },
  request?: string,
  holdNavigation = false,
  snapshot: RunSnapshot = runSnapshot({ main: agentConfig({ name: 'worker' }) }),
  /**
   * Beside a session's conversation, which answers what the run waits on; `operable` says
   * whether that conversation can be operated (beside) or is covered (maximized, drawer).
   */
  host?: {
    sessionId: string;
    respond: () => void;
    operable?: boolean;
    /** The tab is over the conversation as its trace (the session's maximized run tab). */
    trace?: boolean;
    onOpenTrace?: () => void;
  },
  /** A run that already recorded executions, read in a screen language. */
  recorded?: { projection: RunProjection; locale: 'en' | 'ko'; server?: boolean },
  /** The line a session puts above the header's own. */
  lead?: ReactNode,
) {
  // jsdom has no layout; pointer and resize behavior is checked in the browser.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const projection = recorded?.projection ?? {
    ...emptyProjection('run_layout'),
    status: 'succeeded' as const,
    startedAt: '2026-10-26T09:05:00.000Z',
    endedAt: '2026-10-26T09:06:30.000Z',
  };
  const transport = {
    listRuns: async () => [],
    getSnapshot: async () => ({ projection, seq: 0 }),
  } as unknown as RuntimeTransport;
  const run = createRunSession(transport);
  run.setState({ runId: projection.runId, snapshot, projection, open: async () => {} });
  fixture.services = {
    runFor: () => run,
    retainRun: () => () => {},
    repository: {},
    transport,
    ...(recorded?.server ? { mode: 'server' } : {}),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const navigations: { patch: RunDetailSearch; options: { replace?: boolean } | undefined }[] = [];
  let changeSearch: (patch: RunDetailSearch) => void = () => {};
  let changeOperable: (operable: boolean) => void = () => {};
  let changeTrace: (trace: boolean) => void = () => {};
  function Screen() {
    const [selection, setSelection] = useState(search);
    const [operable, setOperable] = useState(host?.operable);
    const [trace, setTrace] = useState(host?.trace ?? false);
    changeSearch = (patch) => setSelection((current) => ({ ...current, ...patch }));
    changeOperable = setOperable;
    changeTrace = setTrace;
    return (
      <RunDetail
        runId={projection.runId}
        {...(request ? { request } : {})}
        {...(host
          ? { embedded: true, sessionId: host.sessionId, trace, onOpenTrace: host.onOpenTrace }
          : {})}
        {...(operable !== undefined ? { conversationOperable: operable } : {})}
        {...(lead ? { lead } : {})}
        search={selection}
        setSearch={(patch, options) => {
          navigations.push({ patch, options });
          if (!holdNavigation) setSelection((current) => ({ ...current, ...patch }));
        }}
      />
    );
  }
  const tray = createPendingTrayStore();
  await act(async () =>
    root.render(
      <IntlProvider
        locale={recorded?.locale ?? 'en'}
        messages={recorded?.locale === 'ko' ? ko : messages}
        timeZone="UTC"
      >
        {host ? (
          <PendingTrayContext.Provider value={{ store: tray, respond: host.respond }}>
            <Screen />
          </PendingTrayContext.Provider>
        ) : (
          <Screen />
        )}
      </IntlProvider>,
    ),
  );
  return {
    container,
    run,
    navigations,
    navigate: (patch: RunDetailSearch) => act(async () => changeSearch(patch)),
    /** The session frame changes whether the conversation can be operated. */
    setOperable: (operable: boolean) => act(async () => changeOperable(operable)),
    /** The session frame maximizes the run tab (the trace) or releases it. */
    setTrace: (trace: boolean) => act(async () => changeTrace(trace)),
  };
}

const graphExecution = (executionId: string, nodeId: string): ExecutionView => ({
  executionId,
  purpose: nodeId === 'worker' ? 'main' : 'inspect',
  name: nodeId,
  taskId: nodeId,
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,
  modelProfile: 'model-a',
  configRevision: 0,
  criteriaVersionId: null,
  status: 'active',
  activity: 'model',
  waitingOn: null,
  modelCallIds: [],
  error: null,
});

async function populateGraph(run: RunSessionStore, executions: ExecutionView[]) {
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        status: 'running',
        executionOrder: executions.map((execution) => execution.executionId),
        executions: Object.fromEntries(
          executions.map((execution) => [execution.executionId, execution]),
        ),
      },
    }),
  );
}

it("puts the session's line above the header's own title row, inside the run header", async () => {
  const lead = <p data-testid="lead-line">Run #2</p>;
  // The line stands only over the conversation (maximized, drawer).
  const host = { sessionId: 'session_layout', respond: () => {}, operable: false };
  const { container } = await mount(
    { view: 'run' },
    'Past request',
    false,
    undefined,
    host,
    undefined,
    lead,
  );
  const header = container.querySelector('[data-testid="run-header"]');
  const line = header?.querySelector('[data-testid="lead-line"]');
  expect(line).not.toBeNull();
  // First in the header, before the title and the controls.
  expect(header?.firstElementChild).toBe(line);
  const title = header?.querySelector('[data-run-title]') as Node;
  expect(
    (line?.compareDocumentPosition(title) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it('workspace opens the execution list first and keeps the empty inspector closed even on wide screens', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container } = await mount({});
  const selected = viewTab(container, 'Executions');
  expect(selected?.getAttribute('aria-selected')).toBe('true');
  expect(selected?.textContent).toContain('Executions');
  expect(container.querySelector('[data-testid="run-work-flow"]')?.closest('[hidden]')).toBeNull();
  expect(container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(true);
  expect(container.querySelector('[data-testid="run-dock"]')).toBeNull();
});

it('opens a node quick view without opening the inspector or changing execution navigation', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph({});
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(true);
  const before = navigations.length;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  expect(side?.hidden).toBe(true);
  expect(navigations).toHaveLength(before);
  expect(container.querySelector('[data-testid="node-preview"]')?.textContent).toContain('worker');
});

it('keeps Run info open while quickly checking an agent', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph({});
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  const info = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Run info',
  );
  await act(async () => info?.click());
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('[data-testid="run-facts"]')).not.toBeNull();
  const before = navigations.length;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('[data-testid="run-facts"]')).not.toBeNull();
  expect(navigations).toHaveLength(before);
  expect(container.querySelector('[data-testid="node-preview"]')).not.toBeNull();
});

it.each(['Run info', 'Waiting for you'] as const)(
  'keeps %s open when a deep-linked execution arrives during history replay',
  async (label) => {
    if (label === 'Waiting for you') fixture.pending = 1;
    const { container, run } = await mount({ execution: 'exec_worker' });
    const control =
      label === 'Run info'
        ? [...container.querySelectorAll('button')].find((button) =>
            button.textContent?.startsWith(label),
          )
        : container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
    expect(control).toBeDefined();
    await act(async () => control?.click());
    const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
    expect(side?.hidden).toBe(false);
    expect(side?.querySelector('h2')?.textContent).toBe(label);
    await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
    expect(side?.hidden).toBe(false);
    expect(side?.querySelector('h2')?.textContent).toBe(label);
  },
);

it('does not replace an inspected execution when another agent is quickly checked', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph(
    { execution: 'exec_worker' },
    undefined,
    false,
  );
  await populateGraph(run, [
    graphExecution('exec_worker', 'worker'),
    graphExecution('exec_reviewer', 'reviewer'),
  ]);
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('h2')?.textContent).toBe('worker');
  const before = navigations.length;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-reviewer"]')?.click(),
  );
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('h2')?.textContent).toBe('worker');
  expect(navigations).toHaveLength(before);
  expect(container.querySelector('[data-testid="node-preview"]')?.textContent).toContain(
    'reviewer',
  );
});

it('opens an exact execution detail only after the quick view action and returns focus to its node', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph({});
  await populateGraph(run, [{ ...graphExecution('exec_worker', 'worker'), attemptNo: 2 }]);
  const node = container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]');
  node?.focus();
  await act(async () => node?.click());
  const preview = container.querySelector('[data-testid="node-preview"]');
  expect(preview?.textContent).toContain('Agent execution 1');
  expect(preview?.textContent).toContain('Attempt 2');
  expect(preview?.textContent).not.toContain('All executions');
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(true);
  const details = [...(preview?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent?.trim() === 'Details',
  );
  expect(details).toBeDefined();
  details?.focus();
  await act(async () => {
    details?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(container.querySelector('[data-testid="node-preview"]')).toBeNull();
  expect(navigations.at(-1)?.patch.execution).toBe('exec_worker');
  expect(side?.hidden).toBe(false);
  expect(side?.contains(document.activeElement)).toBe(true);
  const heading = side?.querySelector('h2')?.parentElement?.textContent ?? '';
  expect(heading).toContain('worker');
  expect(heading).toContain('Agent execution 1');
  expect(heading).toContain('Attempt 2');
  const close = side?.querySelector<HTMLButtonElement>('button[aria-label="Close details"]');
  await act(async () => {
    close?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(document.activeElement).toBe(node);
});

it('limits quick executions to three, prioritizing active work and the latest other execution', async () => {
  const { container, run } = await mountGraph({});
  await populateGraph(run, [
    { ...graphExecution('old', 'worker'), status: 'succeeded', activity: null },
    graphExecution('active', 'worker'),
    { ...graphExecution('cancelled', 'worker'), status: 'cancelled', activity: null },
    { ...graphExecution('waiting', 'worker'), status: 'waiting_message', activity: null },
    { ...graphExecution('latest', 'worker'), status: 'succeeded', activity: null },
  ]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const preview = container.querySelector('[data-testid="node-preview"]');
  const rows = [...(preview?.querySelectorAll('li') ?? [])];
  expect(rows).toHaveLength(3);
  const firstTwo = rows
    .slice(0, 2)
    .map((row) => row.textContent ?? '')
    .join(' ');
  expect(firstTwo).toContain('Agent execution 2');
  expect(firstTwo).toContain('Agent execution 4');
  expect(rows[2]?.textContent).toContain('Agent execution 5');
  expect(preview?.textContent).not.toContain('Agent execution 1');
  expect(preview?.textContent).not.toContain('Agent execution 3');
  expect(
    [...(preview?.querySelectorAll('button') ?? [])].some((button) =>
      button.textContent?.trim().startsWith('All executions'),
    ),
  ).toBe(true);
});

it('describes each repeated quick action with its own execution identity', async () => {
  const { container, run } = await mountGraph({});
  await populateGraph(run, [graphExecution('first', 'worker'), graphExecution('second', 'worker')]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const preview = container.querySelector('[data-testid="node-preview"]');
  for (const [id, number] of [
    ['first', 1],
    ['second', 2],
  ] as const) {
    const row = preview?.querySelector(`[data-execution-id="${id}"]`);
    for (const label of ['Details', 'Give instruction']) {
      const button = [...(row?.querySelectorAll('button') ?? [])].find(
        (item) => item.textContent?.trim() === label,
      );
      expect(button).toBeDefined();
      const description = (button?.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .map((reference) => document.getElementById(reference)?.textContent ?? '')
        .join(' ');
      expect(description).toContain(`Agent execution ${number}`);
    }
  }
});

it.each(['run', 'execution'] as const)(
  'keeps details available but hides the quick instruction action when the %s is cancelling',
  async (scope) => {
    const { container, run } = await mountGraph({});
    await populateGraph(run, [
      {
        ...graphExecution('exec_worker', 'worker'),
        status: scope === 'execution' ? 'cancelling' : 'active',
      },
      graphExecution('exec_other', 'worker'),
      { ...graphExecution('exec_done', 'worker'), status: 'succeeded', activity: null },
    ]);
    if (scope === 'run') {
      const projection = run.getState().projection;
      if (!projection) throw new Error('Missing projection');
      await act(async () => run.setState({ projection: { ...projection, status: 'cancelling' } }));
    }
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
    );
    const preview = container.querySelector('[data-testid="node-preview"]');
    const row = (id: string) => preview?.querySelector(`[data-execution-id="${id}"]`);
    const buttonNames = (id: string) =>
      [...(row(id)?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim());
    const buttons = buttonNames('exec_worker');
    expect(buttons).toContain('Details');
    expect(buttons).not.toContain('Give instruction');
    expect(buttonNames('exec_other').includes('Give instruction')).toBe(scope === 'execution');
    expect(
      [...(preview?.querySelectorAll('li') ?? [])].map((item) =>
        item.getAttribute('data-execution-id'),
      ),
    ).toEqual(['exec_other', 'exec_worker', 'exec_done']);
  },
);

it('opens the exact readable result in the centre and returns to the previously inspected execution', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph(
    { execution: 'exec_reviewer' },
    undefined,
    false,
  );
  await populateGraph(run, [
    graphExecution('exec_worker', 'worker'),
    graphExecution('exec_reviewer', 'reviewer'),
  ]);
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  const draft: ArtifactVersionView = {
    artifactVersionId: 'artv_draft_2',
    artifactId: 'draft',
    version: 2,
    parentVersionId: null,
    name: 'Draft',
    contract: 'draft',
    contentHash: 'hash',
    byteLength: 10,
    authorExecutionId: 'exec_worker',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
  };
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        artifacts: {
          artv_draft_2: draft,
          artv_retired: {
            ...draft,
            artifactVersionId: 'artv_retired',
            version: 1,
            bodyAvailable: false,
          },
        },
        tasks: {
          worker: {
            taskId: 'worker',
            name: 'worker',
            purpose: 'main',
            contract: 'draft',
            status: 'in_progress',
            activeExecutionId: 'exec_worker',
            attemptCount: 1,
            submittedArtifactVersionIds: ['artv_retired', 'artv_draft_2'],
          },
        },
      },
    }),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.querySelector('h2')?.textContent).toBe('reviewer');
  const preview = container.querySelector('[data-testid="node-preview"]');
  const buttons = [...(preview?.querySelectorAll('button') ?? [])];
  expect(buttons.some((button) => /Draft\s*.*v1/i.test(button.textContent ?? ''))).toBe(false);
  const result = buttons.find((button) => /Draft\s*.*v2/i.test(button.textContent ?? ''));
  expect(result).toBeDefined();
  await act(async () => result?.click());
  expect(container.querySelector('[data-testid="node-preview"]')).toBeNull();
  expect(
    ['artifact', 'result'].some(
      (key) => navigations.at(-1)?.patch[key as 'artifact' | 'result'] === 'artv_draft_2',
    ),
  ).toBe(true);
  expect(
    container.querySelector('[data-testid="run-document"] [data-testid="artifact"]')?.textContent,
  ).toBe('artv_draft_2');
  expect(side?.hidden).toBe(true);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[data-testid="run-document"] [data-testid="artifact-close"]',
      )
      ?.click(),
  );
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('h2')?.textContent).toBe('reviewer');
});

it('opens the requested execution instruction directly and preserves another execution’s draft', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mountGraph({ execution: 'exec_worker' }, undefined, false);
  await populateGraph(run, [
    graphExecution('exec_worker', 'worker'),
    graphExecution('exec_reviewer', 'reviewer'),
  ]);
  const instruction = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Give instruction',
  );
  await act(async () => instruction?.click());
  const original = container.querySelector<HTMLTextAreaElement>(
    '[data-testid="reins-probe"] textarea',
  );
  expect(original).not.toBeNull();
  if (original) original.value = 'Keep worker draft';
  const back = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-testid="run-instructions"] button'),
  ].find((button) => button.textContent?.includes('Back to work'));
  await act(async () => back?.click());
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-reviewer"]')?.click(),
  );
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.querySelector('h2')?.textContent).toBe('worker');
  expect(container.querySelector('[data-testid="reins-probe"]')?.textContent).toBe('exec_worker');
  const preview = container.querySelector('[data-testid="node-preview"]');
  const steer = [...(preview?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent?.trim() === 'Give instruction',
  );
  expect(steer).toBeDefined();
  await act(async () => steer?.click());
  expect(container.querySelector('[data-testid="node-preview"]')).toBeNull();
  expect(container.querySelector<HTMLElement>('[data-testid="run-instructions"]')?.hidden).toBe(
    false,
  );
  const probes = [...container.querySelectorAll<HTMLElement>('[data-testid="reins-probe"]')];
  expect(probes.find((probe) => !probe.closest('[hidden]'))?.textContent).toBe('exec_reviewer');
  expect(
    probes.find((probe) => probe.textContent === 'exec_worker')?.querySelector('textarea'),
  ).toBe(original);
  expect(original?.value).toBe('Keep worker draft');
});

it('closes an empty selection inspector when Back removes the execution from the URL', async () => {
  const { container, navigate } = await mount({ execution: 'exec_past' });
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(false);
  await navigate({ execution: undefined });
  expect(side?.hidden).toBe(true);
});

it('closes a quick-view execution on Back while keeping its agent selected', async () => {
  const { container, run, navigate } = await mountGraph({});
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  const node = container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]');
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  await act(async () => node?.click());
  const preview = container.querySelector('[data-testid="node-preview"]');
  const details = [...(preview?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent?.trim() === 'Details',
  );
  expect(details).toBeDefined();
  await act(async () => details?.click());
  expect(side?.hidden).toBe(false);
  await navigate({ execution: undefined });
  expect(side?.hidden).toBe(true);
  expect(node?.getAttribute('aria-pressed')).toBe('true');
});

it('returns to the selected agent executions when Back leaves an execution', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigate } = await mountGraph({});
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        executionOrder: ['first', 'retry', 'third', 'fourth'],
        executions: Object.fromEntries(
          ['first', 'retry', 'third', 'fourth'].map((id, index) => [
            id,
            {
              ...graphExecution(id, 'worker'),
              status: 'succeeded',
              attemptNo: index + 1,
              modelProfile: 'default',
            },
          ]),
        ),
      },
    }),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(true);
  const preview = container.querySelector('[data-testid="node-preview"]');
  const all = [...(preview?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.trim().startsWith('All executions'),
  );
  expect(all).toBeDefined();
  await act(async () => all?.click());
  const list = () => side?.querySelector('[aria-label="worker executions"]');
  expect(list()?.querySelector('[data-execution-id="first"]')).not.toBeNull();
  expect(list()?.querySelector('[data-execution-id="retry"]')).not.toBeNull();
  await act(async () =>
    list()?.querySelector<HTMLButtonElement>('[data-execution-id="retry"] button')?.click(),
  );
  expect(list()).toBeNull();
  expect(side?.hidden).toBe(false);
  await navigate({ execution: undefined });
  expect(side?.hidden).toBe(false);
  expect(list()?.querySelector('[data-execution-id="first"]')).not.toBeNull();
  expect(list()?.querySelector('[data-execution-id="retry"]')).not.toBeNull();
});

it('closes a listed execution and returns focus while URL navigation is pending', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigate } = await mountGraph({}, undefined, true);
  await populateGraph(
    run,
    ['first', 'second', 'third', 'fourth'].map((id) => graphExecution(id, 'worker')),
  );
  const node = container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]');
  node?.focus();
  await act(async () => node?.click());
  const preview = container.querySelector('[data-testid="node-preview"]');
  const all = [...(preview?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.trim().startsWith('All executions'),
  );
  expect(all).toBeDefined();
  await act(async () => all?.click());
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  const details = side?.querySelector<HTMLButtonElement>('[data-execution-id="first"] button');
  expect(details).not.toBeNull();
  await act(async () => details?.click());
  await navigate({ execution: 'first' });
  expect(side?.hidden).toBe(false);
  const close = side?.querySelector<HTMLButtonElement>('button[aria-label="Close details"]');
  await act(async () => {
    close?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(side?.hidden).toBe(true);
  expect(document.activeElement).toBe(node);
});

it('does not reopen a completed approval panel when a later decision appears', async () => {
  fixture.pending = 1;
  const { container, run } = await mount({});
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
  );
  expect(side?.hidden).toBe(false);
  const updatePending = async (pending: number) => {
    fixture.pending = pending;
    const projection = run.getState().projection;
    if (!projection) throw new Error('Missing projection');
    await act(async () =>
      run.setState({ projection: { ...projection, lastSeq: projection.lastSeq + 1 } }),
    );
  };
  await updatePending(0);
  expect(side?.hidden).toBe(true);
  await updatePending(1);
  expect(side?.hidden).toBe(true);
});

it('sets the response area close on the area first row, never on a row of its own', async () => {
  fixture.pending = 1;
  const { container } = await mount({});
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  const respond = container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
  respond?.focus();
  await act(async () => respond?.click());
  const closes = side?.querySelectorAll<HTMLButtonElement>('button[aria-label="Close details"]');
  expect(closes).toHaveLength(1);
  const close = closes?.[0];
  // The response area's first row carries it; its heading stays for screen readers only.
  expect(close?.closest('[data-run-response]')).not.toBeNull();
  expect(close?.closest('[data-testid="approval-first-row"]')?.textContent).toContain(
    'Approval evidence',
  );
  expect(side?.querySelector('h2')?.className).toContain('sr-only');
  await act(async () => {
    close?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(side?.hidden).toBe(true);
});

it('forgets a typed secret and its reveal when the response area is left for Run info', async () => {
  fixture.pending = 1;
  const projection: RunProjection = {
    ...emptyProjection('run_layout'),
    status: 'awaiting_user',
    startedAt: '2026-10-26T09:05:00.000Z',
    approvals: {
      approval_secret: {
        approvalId: 'approval_secret',
        kind: 'user_action',
        subjectVersionIds: ['secret_body'],
        criteriaVersionId: null,
        status: 'pending',
        tool: {
          purpose: 'secret',
          executionId: 'exec_1',
          attemptNo: 1,
          effectId: 'effect_1',
          toolCallId: 'tool_1',
          bodyRef: 'secret_body',
          fingerprint: 'a'.repeat(64),
          deadline: '2099-10-18T00:00:00.000Z',
        },
        secretRequest: {
          requestId: 'approval_secret',
          hostId: 'host',
          runId: 'run_layout',
          executionId: 'exec_1',
          attemptNo: 1,
          effectId: 'effect_1',
          operationId: 'op_1',
          workspaceRef: { kind: 'session', sessionId: 'session_1' },
          copyGeneration: 1,
          planFingerprint: 'c'.repeat(64),
          commandPreview: 'npm publish',
          shell: 'bash',
          cwd: '.',
          envSlots: ['NPM_TOKEN'],
          reason: 'Publishing needs your npm token.',
          revision: 3,
        },
      } as unknown as RunProjection['approvals'][string],
    },
  };
  const { container } = await mount({}, undefined, false, undefined, undefined, {
    projection,
    locale: 'en',
  });
  const respond = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
    );
  const field = () =>
    container.querySelector<HTMLInputElement>('[data-testid="run-side"] input[autocomplete="off"]');
  await respond();
  const input = field();
  expect(input).not.toBeNull();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    set?.call(input, 'npm_s3cret');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `[data-testid="run-side"] button[aria-label="${messages.SecretRequest.show}"]`,
      )
      ?.click(),
  );
  expect(field()?.value).toBe('npm_s3cret');
  expect(field()?.type).toBe('text');

  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Run info')
      ?.click(),
  );
  expect(container.innerHTML).not.toContain('npm_s3cret');
  await respond();
  expect(field()?.value).toBe('');
  expect(field()?.type).toBe('password');
});

it('returns focus to Run info after closing it even if a node was selected earlier', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container } = await mount({});
  const node = container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]');
  node?.focus();
  await act(async () => node?.click());
  const info = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Run info',
  );
  info?.focus();
  await act(async () => info?.click());
  const close = container.querySelector<HTMLButtonElement>(
    '[data-testid="run-side"] button[aria-label="Close details"]',
  );
  close?.focus();
  await act(async () => {
    close?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(document.activeElement).toBe(info);
});

it.each([
  { result: 'artv_result' },
  { artifact: 'artv_evidence' },
  { view: 'results' },
] as RunDetailSearch[])(
  'workspace reads an explicit document in the centre without stacking it in the inspector: %j',
  async (search) => {
    const { container } = await mount(search);
    const document = container.querySelector('[data-testid="results"], [data-testid="artifact"]');
    expect(document?.closest('[data-testid="run-column"]')).not.toBeNull();
    expect(document?.closest('[data-testid="run-side"]')).toBeNull();
    expect(document?.closest('[hidden]')).toBeNull();
    expect(container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(true);
  },
);

it('workspace preserves the mounted graph and the selected view while opening and closing a result', async () => {
  const { container, navigate } = await mountGraph({});
  const graph = container.querySelector('[data-testid="layout"]');
  expect(graph).not.toBeNull();
  await navigate({ result: 'artv_result' });
  expect(graph?.closest('[hidden]')).not.toBeNull();
  // Closing the reading is choosing a view in the view row; there is no Back to work.
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(container.querySelector('[data-testid="layout"]')).toBe(graph);
  expect(graph?.closest('[hidden]')).toBeNull();
  expect(viewTab(container, 'Graph')?.getAttribute('aria-selected')).toBe('true');
});

it('reading a result keeps the view row with Results chosen and the reader beneath it', async () => {
  const { container } = await mount({ result: 'artv_result' });
  const row = container.querySelector<HTMLElement>('[aria-label="Run views"]');
  expect(row).not.toBeNull();
  expect(row?.closest('[hidden]')).toBeNull();
  expect(row?.querySelector('[aria-selected="true"]')?.textContent).toContain('Results');
  const reader = container.querySelector<HTMLElement>('[data-testid="run-document"]');
  expect(reader?.querySelector('[data-testid="results"]')).not.toBeNull();
  expect(reader?.closest('[hidden]')).toBeNull();
  // The reader takes the place of the view's content, under the row.
  expect(
    row && reader ? row.compareDocumentPosition(reader) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
  ).toBeTruthy();
  expect(
    container.querySelector('[data-run-workspace-view="results"]')?.closest('[hidden]'),
  ).not.toBeNull();
  // No separate way back: the view row is it.
  expect(
    [...container.querySelectorAll<HTMLElement>('button')].filter(
      (button) => button.textContent?.includes('Back to work') && !button.closest('[hidden]'),
    ),
  ).toEqual([]);
  expect(reader?.textContent).not.toContain('Back to work');
});

it('choosing another view while reading closes the reading and shows that view', async () => {
  const { container, navigate, navigations } = await mountGraph({});
  const graph = container.querySelector('[data-testid="layout"]');
  await navigate({ result: 'artv_result' });
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(navigations.at(-1)?.patch).toMatchObject({
    result: undefined,
    artifact: undefined,
    view: undefined,
  });
  expect(container.querySelector<HTMLElement>('[data-testid="run-document"]')?.hidden).toBe(true);
  expect(viewTab(container, 'Graph')?.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector('[data-testid="layout"]')).toBe(graph);
  expect(graph?.closest('[hidden]')).toBeNull();
});

it('choosing Results while reading goes to the results list', async () => {
  const { container, navigations } = await mount({ result: 'artv_result' });
  await act(async () => viewTab(container, 'Results')?.click());
  expect(navigations.at(-1)?.patch).toMatchObject({
    result: undefined,
    artifact: undefined,
    view: undefined,
  });
  expect(container.querySelector<HTMLElement>('[data-testid="run-document"]')?.hidden).toBe(true);
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  expect(
    container.querySelector('[data-run-workspace-view="results"]')?.closest('[hidden]'),
  ).toBeNull();
});

it('a step result a link opens over another view closes back to that view', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, navigate } = await mount({});
  await chooseRunView(container, 'Executions', 'Tasks and relationships');
  // A link opens the version: the row shows Results while it is read.
  await navigate({ artifact: 'artv_evidence' });
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  expect(
    container.querySelector('[data-testid="run-document"] [data-testid="artifact"]')?.textContent,
  ).toBe('artv_evidence');
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="artifact-close"]')?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(container.querySelector<HTMLElement>('[data-testid="run-document"]')?.hidden).toBe(true);
  expect(viewTab(container, 'Executions')?.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector('[data-testid="run-work-flow"]')?.closest('[hidden]')).toBeNull();
});

it('the reader’s own close returns to the graph and to the node that opened it', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mountGraph({}, undefined, false);
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        artifacts: {
          artv_draft: {
            artifactVersionId: 'artv_draft',
            artifactId: 'draft',
            version: 1,
            parentVersionId: null,
            name: 'Draft',
            contract: 'draft',
            contentHash: 'hash',
            byteLength: 10,
            authorExecutionId: 'exec_worker',
            modelCallId: null,
            contextSnapshotId: null,
            submitted: true,
            configRevision: 0,
            criteriaVersionId: null,
            inputArtifactVersionIds: [],
          },
        },
        tasks: {
          worker: {
            taskId: 'worker',
            name: 'worker',
            purpose: 'main',
            contract: 'draft',
            status: 'in_progress',
            activeExecutionId: 'exec_worker',
            attemptCount: 1,
            submittedArtifactVersionIds: ['artv_draft'],
          },
        },
      },
    }),
  );
  const node = container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]');
  await act(async () => node?.click());
  const open = [
    ...(container.querySelector('[data-testid="node-preview"]')?.querySelectorAll('button') ?? []),
  ].find((button) => /Draft/.test(button.textContent ?? ''));
  expect(open).toBeDefined();
  await act(async () => {
    open?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  // Opening moves focus into the reading under the row.
  expect(document.activeElement).toBe(container.querySelector('[data-testid="run-document"]'));
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="artifact-close"]')?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(viewTab(container, 'Graph')?.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector('[data-testid="layout"]')?.closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(node);
});

it('on a narrow page, a view chosen while reading is shown, not the panel the reading covered', async () => {
  fixture.pending = 1;
  const { container } = await mount();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
  );
  const column = container.querySelector<HTMLElement>('[data-testid="run-column"]');
  expect(column?.hidden).toBe(true);
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((el) => el.textContent?.includes('Approval evidence'))
      ?.click(),
  );
  expect(column?.hidden).toBe(false);
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(column?.hidden).toBe(false);
  expect(container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(true);
  expect(container.querySelector('[data-testid="layout"]')?.closest('[hidden]')).toBeNull();
});

it('beside a session’s conversation, a result is read under the run’s view row', async () => {
  const { container, navigations } = await mount(
    { view: 'results', result: 'artv_result' },
    undefined,
    false,
    undefined,
    { sessionId: 'session_layout', respond: () => {} },
  );
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  const reader = container.querySelector<HTMLElement>('[data-testid="run-document"]');
  expect(reader?.closest('[hidden]')).toBeNull();
  expect(reader?.textContent).not.toContain('Back to work');
  await chooseRunView(container, 'By agent', 'Timeline');
  expect(navigations.at(-1)?.patch).toMatchObject({
    result: undefined,
    artifact: undefined,
    view: undefined,
  });
  expect(reader?.hidden).toBe(true);
  expect(viewTab(container, 'By agent')?.getAttribute('aria-selected')).toBe('true');
});

it('the instruction screen keeps its own Back to work', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({ execution: 'exec_worker' });
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Give instruction')
      ?.click(),
  );
  const pane = container.querySelector<HTMLElement>('[data-testid="run-instructions"]');
  expect(pane?.hidden).toBe(false);
  const back = [...(pane?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.includes('Back to work'),
  );
  expect(back).toBeDefined();
  // The run's views stay out of the way while the instruction is written.
  expect(container.querySelector<HTMLElement>('[data-testid="run-column-scroll"]')?.hidden).toBe(
    true,
  );
  await act(async () => back?.click());
  expect(pane?.hidden).toBe(true);
});

it('workspace preserves expanded run info details across documents and its tabs', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, navigate } = await mount();
  const info = [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Run info',
  );
  await act(async () => info?.click());
  const details = container.querySelector<HTMLDetailsElement>('[data-testid="status-card"]');
  expect(details).not.toBeNull();
  if (details) details.open = true;
  await navigate({ result: 'artv_result' });
  expect(details?.isConnected).toBe(true);
  await navigate({ result: undefined });
  expect(container.querySelector('[data-testid="status-card"]')).toBe(details);
  expect(details?.open).toBe(true);
  const tab = async (name: string) => {
    const button = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes(name),
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
    expect(button?.getAttribute('aria-selected')).toBe('true');
  };
  await tab('Usage');
  expect(details?.isConnected).toBe(true);
  await tab('Overview');
  expect(container.querySelector('[data-testid="status-card"]')).toBe(details);
  expect(details?.open).toBe(true);
});

it('an execution detail shows only that execution, in one view without tabs', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({ execution: 'exec_worker' });
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('h2')?.textContent).toBe('worker');
  // Environment, connections, changes and run usage belong to Run info only.
  expect(side?.querySelector('[data-testid="status-card"]')).toBeNull();
  expect(side?.querySelector('[role="tablist"]')).toBeNull();
  // The running execution can still be given an instruction.
  expect(
    [...(side?.querySelectorAll('button') ?? [])].some(
      (button) => button.textContent?.trim() === 'Give instruction',
    ),
  ).toBe(true);
});

it('a finished execution offers no instruction screen', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({ execution: 'exec_worker' });
  await populateGraph(run, [{ ...graphExecution('exec_worker', 'worker'), status: 'succeeded' }]);
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.querySelector('h2')?.textContent).toBe('worker');
  const labels = [...(side?.querySelectorAll('button') ?? [])].map((b) => b.textContent?.trim());
  expect(labels).not.toContain('Run controls');
  expect(labels).not.toContain('Give instruction');
});

/** The run failed: worker's execution ended with the recorded error, the run with `reason`. */
async function failRun(
  run: RunSessionStore,
  {
    reason,
    error,
    executions = true,
  }: { reason: string | null; error?: string; executions?: boolean },
) {
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  const failed: ExecutionView = {
    ...graphExecution('exec_worker', 'worker'),
    status: 'failed',
    activity: null,
    error: error ?? null,
  };
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        status: 'failed',
        statusReason: reason,
        ...(executions
          ? {
              executionOrder: [...projection.executionOrder, 'exec_worker'],
              executions: { ...projection.executions, exec_worker: failed },
            }
          : {}),
      },
    }),
  );
}

const header = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="run-header"]');
const endReason = (container: HTMLElement) =>
  header(container)?.querySelector<HTMLElement>('[data-testid="run-end-reason"]') ?? null;
const failureEntry = (container: HTMLElement) =>
  [...(header(container)?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (button) => button.textContent === 'Open the failed execution',
  );

it('a failed run with a parallel investigation names which agent failed beside its state and opens the failed execution', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mount({}, undefined, false);
  await populateGraph(run, [
    { ...graphExecution('exec_inspect', 'investigation'), status: 'succeeded' },
  ]);
  await failRun(run, {
    reason: 'execution_failed: main',
    error: 'the model request failed: HTTP 500 (SERVER)',
  });
  // The same words as Run info's reason, once, in the header beside the state.
  expect(endReason(container)?.textContent).toBe('worker failed');
  const entry = failureEntry(container);
  expect(entry).toBeDefined();
  await act(async () => entry?.click());
  expect(navigations.at(-1)?.patch).toMatchObject({ execution: 'exec_worker' });
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.hidden).toBe(false);
  // The detail leads its failure with the recorded reason, open, not behind a closed disclosure.
  const failure = side?.querySelector<HTMLElement>('[data-testid="execution-failure"]');
  expect(failure).not.toBeNull();
  expect(failure?.querySelector('p')?.textContent).toBe(
    'The model provider is temporarily unavailable.',
  );
  expect(failure?.querySelector('details')?.open).toBe(true);
  expect(failure?.textContent).toContain('the model request failed: HTTP 500 (SERVER)');
});

it('a failed one-agent run does not restate its state as that agent failing', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount();
  await failRun(run, {
    reason: 'execution_failed: main',
    error: 'the model request failed: HTTP 500 (SERVER)',
  });
  // The state chip says Failed and the entry opens what failed; worker failed adds nothing.
  expect(endReason(container)).toBeNull();
  expect(header(container)?.textContent).not.toContain('worker failed');
  expect(failureEntry(container)).toBeDefined();
});

it('a failed one-agent run with an advisor still has one agent: the advisor is outside the flow', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({}, undefined, false, advisorSnapshot());
  await populateGraph(run, [{ ...graphExecution('exec_watch', 'watch'), purpose: 'advisor' }]);
  await failRun(run, {
    reason: 'execution_failed: main',
    error: 'the model request failed: HTTP 500 (SERVER)',
  });
  expect(endReason(container)).toBeNull();
  expect(header(container)?.textContent).not.toContain('worker failed');
});

it('a failed execution of unknown cause keeps the recorded text verbatim under a localized label', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({ execution: 'exec_worker' });
  await failRun(run, {
    reason: 'execution_failed: main',
    error: 'the model worker reported a request failure',
  });
  const failure = container.querySelector<HTMLElement>(
    '[data-testid="run-side"] [data-testid="execution-failure"]',
  );
  // No code the catalogs can name: the server's sentence is the detail, never the headline.
  const lines = [...(failure?.querySelectorAll('p') ?? [])].map((p) => p.textContent);
  expect(lines).toEqual([messages.Failure.recorded, 'the model worker reported a request failure']);
  // Nothing is left folded away, and the recorded text is not repeated below it.
  expect(failure?.querySelector('details:not([open])')).toBeNull();
  expect(failure?.textContent?.split('the model worker reported a request failure')).toHaveLength(
    2,
  );
});

it('a failed run without a recorded reason still opens its failed execution', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  await failRun(run, { reason: null });
  expect(endReason(container)).toBeNull();
  expect(failureEntry(container)).toBeDefined();
});

it('a failed run with no failed execution names its reason and offers no entry', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  await failRun(run, { reason: 'internal_error: Error: secret detail', executions: false });
  expect(endReason(container)?.textContent).toBe('An internal error stopped the run');
  expect(header(container)?.textContent).not.toContain('secret detail');
  expect(failureEntry(container)).toBeUndefined();
});

it('workspace changes inspected executions without silently retargeting an instruction draft', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigate } = await mountGraph({
    execution: 'exec_writer',
  });
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        status: 'running',
        executionOrder: ['exec_writer', 'exec_reviewer'],
        executions: Object.fromEntries(
          ['exec_writer', 'exec_reviewer'].map((id) => [
            id,
            {
              ...graphExecution(id, 'worker'),
              status: 'active',
              attemptNo: 1,
              modelProfile: 'default',
            },
          ]),
        ),
      },
    }),
  );
  expect(container.querySelector('[data-testid="reins-probe"]')).toBeNull();
  const instruction = [...container.querySelectorAll('button')].find(
    (el) => el.textContent === 'Give instruction',
  );
  expect(instruction).toBeDefined();
  instruction?.focus();
  expect(document.activeElement).toBe(instruction);
  await act(async () => instruction?.click());
  const draft = container.querySelector<HTMLTextAreaElement>(
    '[data-testid="reins-probe"] textarea',
  );
  expect(draft).not.toBeNull();
  if (draft) draft.value = 'Writer only';
  const back = [
    ...container.querySelectorAll<HTMLButtonElement>('[data-testid="run-instructions"] button'),
  ].find((button) => button.textContent?.includes('Back to work'));
  expect(back).toBeDefined();
  back?.focus();
  expect(document.activeElement).toBe(back);
  await act(async () => {
    back?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(document.activeElement).toBe(instruction);
  expect(container.querySelector('[data-testid="select-worker"]')).not.toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const preview = container.querySelector('[data-testid="node-preview"]');
  expect(preview?.querySelector('[data-execution-id="exec_writer"]')).not.toBeNull();
  expect(preview?.querySelector('[data-execution-id="exec_reviewer"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="reins-probe"]')?.textContent).toBe('exec_writer');
  const reviewerDetails = preview?.querySelector<HTMLButtonElement>(
    '[data-execution-id="exec_reviewer"] button',
  );
  expect(reviewerDetails).not.toBeNull();
  await act(async () => reviewerDetails?.click());
  expect(container.querySelector('[data-testid="reins-probe"]')?.textContent).toBe('exec_writer');
  expect(container.querySelector('[data-testid="reins-probe"] textarea')).toBe(draft);
  await navigate({ execution: 'exec_writer' });
  expect(container.querySelector('[data-testid="reins-probe"]')?.textContent).toBe('exec_writer');
  await navigate({ result: 'artv_result' });
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((el) => el.textContent?.includes('Back to work'))
      ?.click(),
  );
  expect(container.querySelector('[data-testid="reins-probe"] textarea')).toBe(draft);
  expect(draft?.value).toBe('Writer only');
});

it('a request run again says so where a fork would, and offers the comparison with the original', async () => {
  const { container } = await mount({}, undefined, false, undefined, undefined, {
    locale: 'en',
    projection: {
      ...emptyProjection('run_layout'),
      status: 'succeeded',
      startedAt: '2026-10-26T09:05:00.000Z',
      endedAt: '2026-10-26T09:06:30.000Z',
      branchedFrom: {
        runId: 'run_origin',
        artifactVersionId: null,
        sourceSeq: 1,
        kind: 'checkpoint',
        checkpointId: 'before_run_1',
        manifestHash: 'm'.repeat(64),
        tree: 'c'.repeat(40),
        contextRef: null,
        contextHash: null,
      },
    },
  });
  const line = container.querySelector<HTMLElement>('[data-testid="run-fork-origin"]');
  expect(line?.textContent).toContain(messages.RunPage.againLineThen);
  const links = [...container.querySelectorAll<HTMLElement>('[data-to="/runs/$runId"]')];
  expect(links.map((link) => link.textContent)).toEqual([messages.RunPage.forkOrigin]);
  expect(
    [...container.querySelectorAll<HTMLElement>('[data-to="/compare"]')].map(
      (link) => link.dataset.search,
    ),
  ).toEqual([JSON.stringify({ runs: 'run_origin,run_layout' })]);
});

it('heads the run with its playbook, start and id over the request, then numbers without cost', async () => {
  const { container } = await mount({}, 'Summarise the release');
  const header = container.querySelector('[data-testid="run-header"]');
  expect(header?.querySelector('h2')?.textContent).toBe('Summarise the release');
  expect(header?.querySelector('[data-run-meta]')).toBeNull();
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  const info = container.querySelector('[data-testid="run-facts"]');
  const meta = info?.querySelector('[data-run-meta]');
  expect(meta?.textContent).toContain('Conversation');
  expect(meta?.textContent).toContain('9:05');
  expect(meta?.textContent).toContain('run_layout');
  expect(meta?.querySelector('button[aria-label="Copy run ID"]')).not.toBeNull();
  const stats = info?.querySelector('[data-run-stats]');
  expect(stats?.textContent).toContain('0/0 tasks');
  expect(stats?.textContent).toContain('0 tool calls');
  expect(stats?.textContent).toContain('0 model requests');
  expect(header?.textContent).toContain('1:30');
  expect(meta?.closest('[hidden]')).toBeNull();
  expect(header?.textContent).not.toMatch(/\$|cost/i);
  // One explicit information entry opens the inspector; diagnostics do not expand the header.
  expect(header?.querySelector('button[aria-expanded]')).toBeNull();
  // No per-agent summary card: the activity heads carry each execution's state.
  expect(container.querySelector('[data-testid="run-summary-card"]')).toBeNull();
  const unnamed = await mount({});
  expect(unnamed.container.querySelector('[data-testid="run-header"] h2')?.textContent).toBe(
    runSnapshot().input.brief,
  );
});

it('a completed run opens its central execution list with the header outside the scrollable workspace', async () => {
  const { container } = await mount({});
  const column = container.querySelector('[data-testid="run-column"]');
  expect(column?.querySelector('[data-testid="run-work-flow"]')).not.toBeNull();
  expect(column?.querySelector('[data-testid="run-header"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-header"]')).not.toBeNull();
  expect(viewTab(container, 'Executions')?.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector('[role="tree"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-side"]')?.hasAttribute('hidden')).toBe(true);
});

it('a results address opens the result in the central document workspace', async () => {
  for (const search of [{ view: 'results' }, { result: 'artv_result' }] as RunDetailSearch[]) {
    const { container } = await mount(search);
    expect(container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(true);
    const document = container.querySelector('[data-testid="run-document"]');
    expect(document?.querySelector('[data-testid="results"]')).not.toBeNull();
    expect(document?.closest('[hidden]')).toBeNull();
  }
});

it('shows the selected inspector beside the workspace only when the container fits both', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  const wide = await mount({ execution: 'worker' });
  expect(wide.container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(false);
  expect(wide.container.querySelector<HTMLElement>('[data-testid="run-column"]')?.hidden).toBe(
    false,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(999);
  const narrow = await mount({ execution: 'worker' });
  expect(narrow.container.querySelector<HTMLElement>('[data-testid="run-side"]')?.hidden).toBe(
    false,
  );
  expect(narrow.container.querySelector<HTMLElement>('[data-testid="run-column"]')?.hidden).toBe(
    true,
  );
});

it('primary views retain the graph when switching and keep the active view on a repeat press', async () => {
  const { container } = await mount();
  const tabs = () => [
    ...container.querySelectorAll<HTMLElement>('[aria-label="Run views"] [role="tab"]'),
  ];
  expect(tabs().map((el) => el.textContent)).toEqual([
    expect.stringContaining('Overview'),
    expect.stringContaining('Timeline'),
    expect.stringContaining('Tasks and relationships'),
    expect.stringContaining('Events 0'),
    expect.stringContaining('Results'),
  ]);
  expect(viewTab(container, 'Executions')?.getAttribute('aria-selected')).toBe('true');
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  const graph = container.querySelector('[data-testid="layout"]');
  expect(graph).not.toBeNull();
  await chooseRunView(container, 'Executions', 'Tasks and relationships');
  expect(container.querySelector('[data-testid="run-work-flow"]')?.closest('[hidden]')).toBeNull();
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(container.querySelector('[data-testid="layout"]')).toBe(graph);
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(graph?.closest('[hidden]')).toBeNull();
  expect(viewTab(container, 'Graph')?.getAttribute('aria-selected')).toBe('true');
});

it('keeps the timeline view selection across primary workspace switches', async () => {
  const { container } = await mount();
  await chooseRunView(container, 'By task', 'Timeline');
  const taskTab = viewTab(container, 'By task');
  expect(taskTab?.getAttribute('aria-selected')).toBe('true');
  await chooseRunView(container, 'Tasks and relationships');
  await chooseRunView(container, 'Timeline');
  expect(taskTab?.isConnected).toBe(true);
  expect(taskTab?.getAttribute('aria-selected')).toBe('true');
  await chooseRunView(container, 'Timeline');
  await chooseRunView(container, 'Timeline');
  expect(taskTab?.isConnected).toBe(true);
  expect(taskTab?.getAttribute('aria-selected')).toBe('true');
});

it('event count updates keep the current tab and mounted filter controls', async () => {
  const { container, run } = await mount();
  const tab = [
    ...container.querySelectorAll<HTMLElement>('[aria-label="Run views"] [role="tab"]'),
  ].find((el) => el.textContent?.startsWith('Events'));
  await act(async () => tab?.click());
  const panel = container.querySelector('[data-run-workspace-view="events"]');
  const filter = panel?.querySelector('[role="combobox"]');
  expect(filter).not.toBeNull();
  const event = RunEvent.parse({
    schemaVersion: '0.1',
    eventId: 'evt_new',
    runId: 'run_layout',
    runSeq: 1,
    recordedAt: '2026-10-26T00:00:00.000Z',
    actor: { kind: 'runtime', id: 'runtime' },
    causedByEventIds: [],
    type: 'run.state_changed',
    payload: { from: 'created', to: 'running', reasonCode: 'started' },
  });
  await act(async () => run.setState({ events: [event] }));
  expect(tab?.textContent).toContain('Events 1');
  expect(tab?.getAttribute('aria-selected')).toBe('true');
  expect(panel?.querySelector('[role="combobox"]')).toBe(filter);
});

it('the right panel shows what needs the person only while something waits', async () => {
  const idle = await mount({ execution: 'worker' });
  const idlePanel = idle.container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(idlePanel?.hidden).toBe(false);
  expect(idlePanel?.querySelector('[data-testid="run-needs-you"]')).toBeNull();
  expect(idlePanel?.textContent).not.toContain('All quiet in the Corral');
});

it('answers through the shared run response area, leaving receipts to the run header', async () => {
  fixture.pending = 1;
  const area = vi.mocked(RunResponseArea);
  area.mockClear();
  const { container, run } = await mount();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
  );
  expect(area.mock.calls.some(([props]) => props.session === run)).toBe(true);
  expect(area.mock.calls.every(([props]) => !props.receipts)).toBe(true);
  expect(
    container.querySelector('[data-testid="run-side"] [data-testid="run-needs-you"]'),
  ).not.toBeNull();
});

it('pending decisions stay reachable and replace the inspector rather than stacking with details', async () => {
  fixture.pending = 1;
  const { container } = await mount();
  const panel = () => container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(panel()?.hidden).toBe(true);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
  );
  expect(panel()?.hidden).toBe(false);
  expect(panel()?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
  expect(panel()?.querySelector('[role="tablist"]')?.closest('[hidden]')).not.toBeNull();
  expect(container.querySelector<HTMLElement>('[data-testid="run-column"]')?.hidden).toBe(true);
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((el) => el.textContent?.includes('Approval evidence'))
      ?.click(),
  );
  expect(panel()?.hidden).toBe(true);
  expect(
    container.querySelector('[data-testid="run-document"] [data-testid="artifact"]')?.textContent,
  ).toBe('artv_evidence');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="artifact-close"]')?.click(),
  );
  expect(panel()?.hidden).toBe(false);
  expect(panel()?.querySelector('[data-testid="run-needs-you"]')?.closest('[hidden]')).toBeNull();
});

it('ended requests are not shown in flight', async () => {
  const live = await mount();
  const projection = live.run.getState().projection;
  if (!projection) throw new Error('missing fixture');
  await act(async () =>
    live.run.setState({
      projection: {
        ...projection,
        status: 'cancelled',
        modelCalls: { pending: { finished: false } as never },
      },
    }),
  );
  await act(async () =>
    [...live.container.querySelectorAll('button')]
      .find((el) => el.textContent === 'Run info')
      ?.click(),
  );
  expect(live.container.textContent).not.toContain('in flight');
  expect(live.container.textContent).toContain('termination unconfirmed');
});

it('does not list a cancelled tool as a failed step or choose it as the failure destination', async () => {
  const { container, run } = await mount({ execution: 'worker' });
  const projection = emptyProjection('run_layout');
  projection.status = 'cancelled';
  for (const id of ['stopped', 'failed']) {
    projection.toolCalls[id] = {
      toolCallId: id,
      executionId: 'worker',
      name: 'await_tasks',
      status: 'requested',
      phase: 'failed',
      effectId: id,
      reason: id === 'stopped' ? 'scope cancelled' : 'tool failed',
    };
    projection.effects[id] = {
      effectId: id,
      kind: 'tool',
      scope: 'worker',
      epoch: 1,
      dispatched: true,
      modelCallId: null,
      status: 'settled',
      outcome: id === 'stopped' ? 'cancelled' : 'failed',
    };
  }
  await act(async () => run.setState({ projection }));
  expect.soft(container.querySelector('[data-testid="failed-step-stopped"]')).toBeNull();
  expect(container.querySelector('[data-testid="failed-step-failed"]')).not.toBeNull();

  const stopped = projection.toolCalls.stopped;
  if (!stopped) throw new Error('The cancelled tool fixture is missing');
  stopped.executionId = 'cancelled-execution';
  const widgetRoot = createRoot(document.createElement('div'));
  let destination: string | null | undefined;
  function Probe() {
    destination = useChatWidget()?.failedExecutionId;
    return null;
  }
  cleanup.push(async () => {
    await act(async () => widgetRoot.unmount());
  });
  await act(async () =>
    widgetRoot.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ChatWidgetProvider
          sessionId="session"
          presentationRunId="run_layout"
          runIds={['run_layout']}
          live={false}
        >
          <Probe />
        </ChatWidgetProvider>
      </IntlProvider>,
    ),
  );
  expect(destination).toBe('worker');
});

/** The worker step's submitted result as a finished run records it: what a later step's fork copies. */
async function waitFor(run: RunSessionStore, pending: number, batch = 'a') {
  fixture.pending = pending;
  fixture.batch = batch;
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        status: pending ? 'awaiting_user' : 'running',
        endedAt: null,
        lastSeq: projection.lastSeq + 1,
      },
    }),
  );
}
const side = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="run-side"]');

it('turns the waiting status into the one way to respond', async () => {
  const { container, run } = await mount({});
  await waitFor(run, 2);
  const status = container.querySelector('[data-testid="run-status"]');
  const respond = status?.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
  expect(respond?.textContent).toContain('2');
  const header = container.querySelector('[data-testid="run-header"]');
  expect(
    [...(header?.querySelectorAll('button') ?? [])].filter((b) =>
      b.textContent?.includes('Needs your input'),
    ),
  ).toEqual([]);
  expect(side(container)?.hidden).toBe(true);
  await act(async () => respond?.click());
  expect(side(container)?.hidden).toBe(false);
  expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
  // With the response area on screen, the header's state names the wait and no longer responds.
  expect(container.querySelector('[data-testid="run-respond"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-status"]')?.textContent).toContain(
    messages.Presence.state.awaiting_user,
  );
  await waitFor(run, 0);
  expect(container.querySelector('[data-testid="run-respond"]')).toBeNull();
});

it('beside its session’s conversation, reads what waits and sends Respond to the conversation', async () => {
  const respond = vi.fn();
  const { container, run } = await mount({}, undefined, false, undefined, {
    sessionId: 'session_layout',
    respond,
    operable: true,
  });
  await waitFor(run, 2);
  // The head carries Respond alone, with the count: the state is the conversation's to say.
  expect(container.querySelector('[data-testid="run-status"]')).toBeNull();
  const header = container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
  expect(header?.textContent).toContain('2');
  // The header's Respond goes to the conversation's tray; no response area opens here.
  await act(async () => header?.click());
  expect(respond).toHaveBeenCalledTimes(1);
  expect(side(container)?.hidden).not.toBe(false);
  // Wherever the record draws the waiting requests, it draws them to read, with the way there.
  const areas = vi.mocked(RunResponseArea).mock.calls.map(([props]) => props);
  expect(areas.length).toBeGreaterThan(0);
  expect(areas.every((props) => props.onRespond === respond)).toBe(true);
});

it('offers Respond once when the record opens with its response area over the conversation', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const respond = vi.fn();
  const { container, run } = await mount({}, undefined, false, undefined, {
    sessionId: 'session_layout',
    respond,
    operable: false,
  });
  await waitFor(run, 2);
  // Maximized: the response area opens beside the run, with its own Respond to the conversation.
  expect(side(container)?.hidden).toBe(false);
  const areas = vi.mocked(RunResponseArea).mock.calls.map(([props]) => props);
  expect(areas.at(-1)?.onRespond).toBe(respond);
  // The header says the run waits, once, without a second Respond.
  expect(container.querySelector('[data-testid="run-respond"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-status"]')?.textContent).toContain(
    messages.Presence.state.awaiting_user,
  );
});

it('keeps the response area for what an extension says after its prompt is answered', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const target = { requestId: 'request_1', executionId: 'exec_worker', attemptNo: 1 };
  const hash = 'b'.repeat(64);
  const event = (runSeq: number, type: string, payload: Record<string, unknown>) =>
    RunEvent.parse({
      schemaVersion: '0.1',
      eventId: `evt_${runSeq}`,
      runId: 'run_layout',
      runSeq,
      recordedAt: '2026-10-26T09:06:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    });
  const asked = event(1, 'extension.ui_requested', {
    ...target,
    kind: 'confirm',
    bodyRef: 'prompt_1',
    bodyHash: hash,
    deadline: '2026-10-26T09:16:00.000Z',
  });
  const answered = event(2, 'extension.ui_answered', {
    ...target,
    answerRef: 'answer_1',
    answerHash: hash,
  });
  const said = event(3, 'extension.ui_notified', {
    executionId: 'exec_worker',
    kind: 'notify',
    key: 'notice',
    level: 'info',
    bodyRef: 'notice_1',
    bodyHash: hash,
  });
  const { container, run } = await mount({});
  await act(async () => run.setState({ events: [asked] }));
  await waitFor(run, 1);
  expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
  // Answered while the run goes on: the extension may still reply where it asked.
  await act(async () => run.setState({ events: [asked, answered] }));
  await waitFor(run, 0);
  expect(side(container)?.hidden).toBe(false);
  expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
  // Its reply holds the area while its text is kept; the area is named for it, not as waiting.
  await act(async () => run.setState({ events: [asked, answered, said] }));
  expect(side(container)?.hidden).toBe(false);
  expect(side(container)?.querySelector('h2')?.textContent).toBe(messages.Harness.extensionNotice);
  // The run ended and released the notice's text: nothing is left to show, so the area closes.
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () => run.setState({ projection: { ...projection, status: 'succeeded' } }));
  expect(side(container)?.hidden).toBe(true);

  // A decision with no extension behind it still closes the area once it is answered.
  for (const done of cleanup.splice(0)) await done();
  const plain = await mount({});
  await waitFor(plain.run, 1);
  expect(side(plain.container)?.hidden).toBe(false);
  await waitFor(plain.run, 0);
  expect(side(plain.container)?.hidden).toBe(true);
});

it('opens the response area once when a new decision arrives and the side is free', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  const focused = document.activeElement;
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(false);
  // The header's status already says it: the panel's heading keeps the state's name for the
  // outline but shows no title of its own.
  const heading = side(container)?.querySelector('h2');
  expect(heading?.textContent).toBe(messages.Presence.state.awaiting_user);
  expect(heading?.classList.contains('sr-only')).toBe(true);
  expect(
    side(container)?.querySelector('[data-testid="run-needs-you"]')?.getAttribute('aria-label'),
  ).toBe(messages.Presence.state.awaiting_user);
  expect(document.activeElement).toBe(focused);
  // Closed by the person: the same decision does not bring it back.
  await act(async () =>
    side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
  );
  expect(side(container)?.hidden).toBe(true);
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(true);
  // Another decision does.
  await waitFor(run, 1, 'b');
  expect(side(container)?.hidden).toBe(false);
});

it('does not take over Run info or a narrow page for a new decision', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const wide = await mount({});
  await act(async () =>
    [...wide.container.querySelectorAll('button')]
      .find((el) => el.textContent === 'Run info')
      ?.click(),
  );
  await waitFor(wide.run, 1);
  expect(side(wide.container)?.querySelector('h2')?.textContent).toBe('Run info');

  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  const narrow = await mount({});
  await waitFor(narrow.run, 1);
  expect(side(narrow.container)?.hidden).toBe(true);
});

it('says the run’s counts and states once while Run info is open beside the views', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  const unobserved = { level: 'unobserved' } as const;
  const observed = { level: 'observed' } as const;
  Object.assign(fixture.services, {
    workspaces: {
      runEvidence: async (runId: string) => ({
        runId,
        levels: {
          modelRequests: unobserved,
          context: unobserved,
          reasoning: unobserved,
          tools: observed,
          toolArgs: observed,
          commands: unobserved,
          fileWrites: observed,
          fileReads: unobserved,
        },
        counts: { readsAtLeast: 0, commands: 0, failed: 0 },
        reads: [],
        commands: [],
        retention: { tierB: 'kept', releasedAt: null },
      }),
    },
  });
  await act(async () => run.setState({ events: [] }));
  const counts = () =>
    container.querySelector('[data-run-view-row] [role="group"][aria-label="What this run did"]');
  await vi.waitFor(() => expect(counts()?.textContent).toBe('Not observed'), { timeout: 10_000 });
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  for (const name of ['Files read', 'Commands'])
    await act(async () =>
      [...(side(container)?.querySelectorAll('button') ?? [])]
        .find((el) => el.textContent === name)
        ?.click(),
    );
  expect(counts()).toBeNull();
  expect(container.textContent?.split('Not observed')).toHaveLength(2);
  const stats = side(container)?.querySelector('[data-run-stats]');
  expect(stats?.textContent).toContain('Model requests not observed');
  expect(stats?.textContent).not.toContain('0 model requests');
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  expect(counts()?.textContent).toBe('Not observed');
});

it('keeps the failure count on the view row while Run info is open beside the views', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  const observed = { level: 'observed' } as const;
  Object.assign(fixture.services, {
    workspaces: {
      runEvidence: async (runId: string) => ({
        runId,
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
        counts: { readsAtLeast: 2, commands: 1, failed: 1 },
        reads: [],
        commands: [
          {
            operationId: 'op_1',
            program: 'pnpm',
            exitCode: 1,
            durationMs: 1200,
            changedFiles: 0,
            executionId: 'exec_1',
            effectId: null,
          },
        ],
        retention: { tierB: 'kept', releasedAt: null },
      }),
    },
  });
  await act(async () => run.setState({ events: [] }));
  const counts = () =>
    container.querySelector('[data-run-view-row] [role="group"][aria-label="What this run did"]');
  const whole = /^Read 2 · Commands 1 · Failed 1 · Model requests /;
  await vi.waitFor(() => expect(counts()?.textContent).toMatch(whole), { timeout: 10_000 });
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  await act(async () =>
    [...(side(container)?.querySelectorAll('button') ?? [])]
      .find((el) => el.textContent === 'Commands')
      ?.click(),
  );
  expect(side(container)?.textContent).toContain('pnpm · exit 1');
  expect(counts()?.textContent).toBe('Failed 1');
  expect(container.textContent?.split('Failed 1')).toHaveLength(2);
  expect(container.querySelector('[data-run-view-row]')?.textContent).not.toContain(
    'Model requests',
  );
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  expect(counts()?.textContent).toMatch(whole);
});

const frames = (count = 2) =>
  act(async () => {
    for (let i = 0; i < count; i++)
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
const responseArea = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-testid="run-side"] [data-run-response]');

it('a request to respond opens the response area on a narrow page and focuses it, once', async () => {
  // Narrow: a decision alone never takes the page over, but an explicit request does.
  fixture.pending = 1;
  const area = vi.mocked(RunResponseArea);
  area.mockClear();
  const arriving = await mount({ view: 'run', respond: true });
  await frames();
  expect(side(arriving.container)?.hidden).toBe(false);
  expect(arriving.container.querySelector<HTMLElement>('[data-testid="run-column"]')?.hidden).toBe(
    true,
  );
  expect(document.activeElement).toBe(responseArea(arriving.container));
  // Answering stays on the shared response area and its run store.
  expect(area.mock.calls.some(([props]) => props.session === arriving.run)).toBe(true);
  // The request is consumed in place, once, without a history entry of its own.
  expect(arriving.navigations.filter(({ patch }) => 'respond' in patch)).toStrictEqual([
    { patch: { respond: undefined }, options: { replace: true } },
  ]);
  // Closed by hand, the same decision does not bring it back.
  await act(async () =>
    side(arriving.container)
      ?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')
      ?.click(),
  );
  expect(side(arriving.container)?.hidden).toBe(true);
  await waitFor(arriving.run, 1);
  expect(side(arriving.container)?.hidden).toBe(true);
});

it('a request to respond reaches a run page that is already open, closing what is in the way', async () => {
  fixture.pending = 1;
  const { container, navigate, navigations } = await mount({
    artifact: 'artv_evidence',
  });
  expect(side(container)?.hidden).toBe(true);
  await navigate({ respond: true });
  await frames();
  expect(side(container)?.hidden).toBe(false);
  expect(container.querySelector<HTMLElement>('[data-testid="run-document"]')?.hidden).toBe(true);
  expect(document.activeElement).toBe(responseArea(container));
  expect(navigations.filter(({ patch }) => 'respond' in patch)).toStrictEqual([
    {
      patch: { respond: undefined, artifact: undefined, result: undefined, view: undefined },
      options: { replace: true },
    },
  ]);
});

it('a request to respond that finds nothing waiting leaves the page as it was', async () => {
  const { container, run, navigate, navigations } = await mount({});
  // Until the history is read, the request waits for what it may find.
  await act(async () => run.setState({ initialLoadSeq: null }));
  await navigate({ respond: true });
  await frames();
  expect(navigations).toEqual([]);
  await act(async () => run.setState({ initialLoadSeq: undefined }));
  await frames();
  expect(side(container)?.hidden).toBe(true);
  expect(navigations).toStrictEqual([
    { patch: { respond: undefined }, options: { replace: true } },
  ]);
  // A decision arriving later on a narrow page follows the ordinary rule.
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(true);
});

it('a decision first seen behind a document opens the response area when the document closes', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigate } = await mount({ result: 'artv_result' });
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(true);
  await navigate({ result: undefined, view: undefined });
  expect(side(container)?.hidden).toBe(false);
  expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
  // Once opened for it, closing it by hand is final for that decision.
  await act(async () =>
    side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
  );
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(true);
});

it('a response area opened by hand stays closed once closed, even after Run info was in the way', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  await act(async () =>
    [...container.querySelectorAll('button')].find((el) => el.textContent === 'Run info')?.click(),
  );
  await waitFor(run, 1);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]')?.click(),
  );
  expect(side(container)?.querySelector('[data-testid="run-needs-you"]')?.closest('[hidden]')).toBe(
    null,
  );
  await act(async () =>
    side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
  );
  await waitFor(run, 1);
  expect(side(container)?.hidden).toBe(true);
});

const viewTab = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (el) => el.textContent === `${name}${name}` || el.textContent === name,
  );

async function chooseRunView(container: HTMLElement, name: string, group?: string) {
  const parent = group ? viewTab(container, group) : undefined;
  if (parent && parent.getAttribute('aria-selected') !== 'true')
    await act(async () => parent.click());
  const target = viewTab(container, name);
  expect(target).toBeDefined();
  await act(async () => target?.click());
}

const chooseDisplay = async (container: HTMLElement, name: string) => {
  const toggle = container.querySelector<HTMLElement>('[aria-label="Graph display"]');
  expect(toggle).not.toBeNull();
  const option = [...(toggle?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (button) => button.textContent === name,
  );
  expect(option).toBeDefined();
  await act(async () => option?.click());
  return option;
};

it('opens the same read-only replay from Graph and its direct address even with zero events', async () => {
  const graph = await mountGraph();
  const launcher = [...graph.container.querySelectorAll('button')].find(
    (button) =>
      button.textContent?.trim() === messages.RunMonitor.timePoint.replay ||
      button.getAttribute('aria-label') === messages.RunMonitor.timePoint.replay,
  );
  expect(launcher).toBeDefined();
  await act(async () => launcher?.click());
  const direct = await mount({ atSeq: 0 });
  for (const container of [graph.container, direct.container]) {
    const playback = container.querySelector('[data-testid="run-time-point"]');
    expect(playback?.textContent).toContain('Read-only');
    expect(playback?.textContent).toContain('No events were recorded');
    expect(
      playback?.querySelector(`button[aria-label="${messages.RunMonitor.timePoint.play}"]`),
    ).toHaveProperty('disabled', true);
  }
});

it('leaves the choice between the map and the list to the graph, with no row of its own above it', async () => {
  const { container } = await mountGraph({});
  const toggles = container.querySelectorAll('[aria-label="Graph display"]');
  expect(toggles).toHaveLength(1);
  const canvas = container.querySelector('[data-testid="run-canvas"]');
  expect(canvas?.contains(toggles[0] as Element)).toBe(true);
  const view = container.querySelector('[data-run-workspace-view="graph"]');
  expect(view?.children).toHaveLength(1);
  expect(view?.firstElementChild).toBe(canvas);
});

it('switches the graph between its map and list, keeping the choice across views and new events', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mountGraph({});
  const display = () => container.querySelector('[data-testid="graph-display"]')?.textContent;
  expect(display()).toBe('map');
  const list = await chooseDisplay(container, 'List');
  expect(display()).toBe('list');
  expect(list?.getAttribute('aria-pressed')).toBe('true');
  await chooseRunView(container, 'Executions', 'Tasks and relationships');
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(display()).toBe('list');
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  expect(display()).toBe('list');
  const map = await chooseDisplay(container, 'Map');
  expect(display()).toBe('map');
  expect(map?.getAttribute('aria-pressed')).toBe('true');
});

it('starts the graph as its list when fitting the map across a narrow stage would make the names unreadable', async () => {
  fixture.fitZoom = 0.43;
  const { container } = await mountGraph({});
  expect(container.querySelector('[data-testid="graph-display"]')?.textContent).toBe('list');
  const toggle = container.querySelector('[aria-label="Graph display"]');
  const pressed = toggle?.querySelector('[aria-pressed="true"]');
  expect(pressed?.textContent).toBe('List');
});

it('keeps the map once the person picks it on a narrow stage, across new events and views', async () => {
  fixture.fitZoom = 0.43;
  const { container, run } = await mountGraph({});
  const display = () => container.querySelector('[data-testid="graph-display"]')?.textContent;
  expect(display()).toBe('list');
  await chooseDisplay(container, 'Map');
  expect(display()).toBe('map');
  // The map fits itself again as the page settles; the person's choice stands.
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  expect(display()).toBe('map');
  await chooseRunView(container, 'Executions', 'Tasks and relationships');
  await chooseRunView(container, 'Graph', 'Tasks and relationships');
  expect(display()).toBe('map');
});

it('starts with the map when fitting it across the stage keeps the names readable', async () => {
  fixture.fitZoom = 1;
  const { container, run } = await mountGraph({});
  const display = () => container.querySelector('[data-testid="graph-display"]')?.textContent;
  expect(display()).toBe('map');
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  expect(display()).toBe('map');
});

it('choosing a list row is choosing its node and keeps the open right panel', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mountGraph({});
  await populateGraph(run, [graphExecution('exec_worker', 'worker')]);
  await chooseDisplay(container, 'List');
  const info = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Run info',
  );
  await act(async () => info?.click());
  const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
  expect(side?.querySelector('[data-testid="run-facts"]')).not.toBeNull();
  const before = navigations.length;
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  expect(side?.hidden).toBe(false);
  expect(side?.querySelector('[data-testid="run-facts"]')).not.toBeNull();
  expect(navigations).toHaveLength(before);
  expect(container.querySelector('[data-testid="node-preview"]')?.textContent).toContain('worker');
});

async function withResults(run: RunSessionStore, status: 'succeeded' | 'running' = 'succeeded') {
  await populateGraph(run, [{ ...graphExecution('exec_worker', 'worker'), status: 'succeeded' }]);
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  const version = (id: string, name: string, number: number): ArtifactVersionView => ({
    artifactVersionId: id,
    artifactId: name.toLowerCase(),
    version: number,
    parentVersionId: null,
    name,
    contract: 'draft',
    contentHash: `hash_${id}`,
    byteLength: 10,
    authorExecutionId: 'exec_worker',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
  });
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        status,
        artifacts: {
          artv_draft_1: version('artv_draft_1', 'Draft', 1),
          artv_draft_2: version('artv_draft_2', 'Draft', 2),
          artv_report: version('artv_report', 'Report', 1),
        },
        output: { artifactVersionIds: ['artv_report'] },
      },
    }),
  );
}

it('lists every result version with its source execution and opens it under the view row, then Results returns to the list', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigations } = await mount({});
  await withResults(run);
  // No results-only strip: what the run made is read in its own view.
  const column = container.querySelector<HTMLElement>('[data-testid="run-column"]');
  expect(
    [...(column?.querySelectorAll<HTMLElement>('[aria-label="Results"]') ?? [])].filter(
      (element) =>
        element.dataset.testid !== 'run-document' &&
        !element.closest('[data-run-workspace-view="results"]'),
    ),
  ).toEqual([]);
  await act(async () => viewTab(container, 'Results')?.click());
  const view = container.querySelector<HTMLElement>('[data-run-workspace-view="results"]');
  expect(view?.closest('[hidden]')).toBeNull();
  const rows = [...(view?.querySelectorAll<HTMLElement>('[data-result-version]') ?? [])];
  expect(rows.map((row) => row.dataset.resultVersion)).toEqual([
    'artv_report',
    'artv_draft_2',
    'artv_draft_1',
  ]);
  // One table: the column header shows once and each kind of result is a labelled group of rows.
  expect(view?.querySelectorAll('table')).toHaveLength(1);
  expect(view?.querySelectorAll('thead tr')).toHaveLength(1);
  const groups = [...(view?.querySelectorAll('tbody') ?? [])];
  expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
    'Final results',
    'Work in between',
  ]);
  expect(groups[0]?.querySelector('th[scope="rowgroup"]')?.textContent).toBe('Final results1');
  // Made by names the agent, the run's execution that made the version, its attempt.
  for (const row of rows) {
    expect(row.textContent).toContain('worker · execution 1 · Attempt 1');
    expect(row.textContent).not.toMatch(/token|cost|\$/i);
  }
  expect(rows[0]?.textContent).toContain('Report');
  expect(rows[0]?.textContent).toContain('v1');
  expect(rows[1]?.textContent).toContain('v2');
  const open = rows[0]?.querySelector<HTMLButtonElement>('button');
  open?.focus();
  await act(async () => {
    open?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(navigations.at(-1)?.patch.result).toBe('artv_report');
  const reader = container.querySelector<HTMLElement>('[data-testid="run-document"]');
  expect(reader?.hidden).toBe(false);
  expect(reader?.querySelector('[data-testid="results"]')).not.toBeNull();
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  // Results, chosen again while reading, goes to the list: the address drops the result.
  const results = viewTab(container, 'Results');
  results?.focus();
  await act(async () => {
    results?.click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(navigations.at(-1)?.patch).toMatchObject({
    result: undefined,
    artifact: undefined,
    view: undefined,
  });
  expect(reader?.hidden).toBe(true);
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
  expect(view?.closest('[hidden]')).toBeNull();
  // Focus stays on the view the person chose.
  expect(document.activeElement).toBe(results);
});

it('opens an intermediate version with the artifact reader and Back returns to the list', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run, navigate } = await mount({});
  // While the run goes on, the latest draft is still readable; the earlier one is not.
  await withResults(run, 'running');
  await act(async () => viewTab(container, 'Results')?.click());
  expect(container.querySelector('[data-result-version="artv_draft_1"] button')).toBeNull();
  expect(container.querySelector('[data-result-version="artv_draft_1"]')?.textContent).toContain(
    'Text no longer kept',
  );
  const draft = container.querySelector<HTMLButtonElement>(
    '[data-result-version="artv_draft_2"] button',
  );
  await act(async () => draft?.click());
  expect(
    container.querySelector('[data-testid="run-document"] [data-testid="artifact"]')?.textContent,
  ).toBe('artv_draft_2');
  // Browser Back drops the version from the address.
  await navigate({ artifact: undefined });
  expect(container.querySelector<HTMLElement>('[data-testid="run-document"]')?.hidden).toBe(true);
  expect(viewTab(container, 'Results')?.getAttribute('aria-selected')).toBe('true');
});

it('names the run by its request, or the recorded brief when no title is supplied, without its number', async () => {
  // The path bar names the run by its number; the header does not repeat it.
  const asked = await mount({}, 'Summarise the release');
  expect(asked.container.querySelector('[data-testid="run-header"] h2')?.textContent).toBe(
    'Summarise the release',
  );
  const unnamed = await mount({});
  expect(unnamed.container.querySelector('[data-testid="run-header"] h2')?.textContent).toBe(
    runSnapshot().input.brief,
  );
  expect(unnamed.container.querySelector('[data-testid="run-header"]')?.textContent).not.toMatch(
    /#\d/,
  );
});

it('reads run usage only in Run info › Usage, split by agent', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const { container, run } = await mount({});
  await populateGraph(run, [
    { ...graphExecution('exec_worker', 'worker'), status: 'succeeded', modelCallIds: ['call_a'] },
  ]);
  const projection = run.getState().projection;
  if (!projection) throw new Error('Missing projection');
  await act(async () =>
    run.setState({
      projection: {
        ...projection,
        modelCalls: {
          call_a: {
            modelCallId: 'call_a',
            executionId: 'exec_worker',
            contextSnapshotId: 'ctx',
            profile: 'model-a',
            configRevision: 0,
            directiveIds: [],
            inputArtifactVersionIds: [],
            finished: true,
            usage: {
              inputTokens: 10,
              outputTokens: 321,
              cachedInputTokens: null,
              reasoningTokens: null,
            },
            rawUsage: null,
            certainty: 'reported',
          },
        },
      },
    }),
  );
  const info = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Run info',
  );
  await act(async () => info?.click());
  const usageTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
    el.textContent?.includes('Usage'),
  );
  expect(usageTab).toBeDefined();
  await act(async () => usageTab?.click());
  const table = container.querySelector('table[aria-label="Usage by agent"]');
  expect(table?.closest('[hidden]')).toBeNull();
  expect(table?.textContent).toContain('worker');
  expect(table?.textContent).toContain('321');
  // The usage panel is the only place on the run page with the run's usage.
  const shown = [...container.querySelectorAll<HTMLElement>('*')].filter(
    (element) =>
      element.children.length === 0 &&
      element.textContent?.includes('321') &&
      !element.closest('[role="tabpanel"][data-value="usage"], [data-run-usage]'),
  );
  expect(shown).toEqual([]);
});

// presence.md: each place that says a state in words carries the target it speaks of.
it('labels the header’s state, the way to respond, and each execution by their targets', async () => {
  const { container, run } = await mountGraph({});
  const runId = run.getState().projection?.runId;
  expect(runId).toBeTruthy();
  const status = container.querySelector('[data-testid="run-status"] [data-presence-label]');
  expect(status?.getAttribute('data-presence-label')).toBe(`run:${runId}`);
  await populateGraph(run, [graphExecution('first', 'worker'), graphExecution('second', 'worker')]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
  );
  const preview = container.querySelector('[data-testid="node-preview"]');
  for (const id of ['first', 'second'])
    expect(
      preview
        ?.querySelector(`[data-execution-id="${id}"] [data-presence-label]`)
        ?.getAttribute('data-presence-label'),
    ).toBe(`execution:${id}`);
});

it('names the state on the way to respond by the run it is', async () => {
  fixture.pending = 1;
  const { container, run } = await mount({});
  const runId = run.getState().projection?.runId;
  const label = container.querySelector('[data-testid="run-respond"] [data-presence-label]');
  expect(label?.getAttribute('data-presence-label')).toBe(`run:${runId}`);
  // Said once: the header has no badge of its own beside the way to respond.
  expect(container.querySelectorAll(`[data-presence-label="run:${runId}"]`)).toHaveLength(1);
});

// A conversation's own Advisor has no name of its own: the run page calls it by the one word,
// never by the name stored for the model (features/advisor.md, 보이는 곳). The run is one whose
// Advisor is reviewing now, with more executions than a node's preview lists.
const workingOutriderRun = () => {
  const projection = advisorRunProjection(advisorRunEvents());
  const first = projection.executions.advisor_1;
  if (!first) throw new Error('Missing the Advisor execution');
  const ids = ['advisor_1', 'advisor_2', 'advisor_3', 'advisor_4'];
  return {
    ...projection,
    executions: {
      ...projection.executions,
      ...Object.fromEntries(
        ids.map((id, at) => [
          id,
          { ...first, executionId: id, attemptNo: at + 1, status: at === 3 ? 'active' : 'failed' },
        ]),
      ),
    },
    executionOrder: [...projection.executionOrder.filter((id) => !ids.includes(id)), ...ids],
  } satisfies RunProjection;
};

// The page's text without the mock canvas's printout of its snapshot.
const pageText = (container: HTMLElement) => {
  const copy = container.cloneNode(true) as HTMLElement;
  copy.querySelector('[data-testid="layout"]')?.remove();
  return copy.textContent ?? '';
};

describe.each(['en', 'ko'] as const)('a conversation’s Advisor on the run page (%s)', (locale) => {
  const text = locale === 'ko' ? ko : messages;
  const snapshot = runSnapshot({
    ...advisorSnapshot(),
    advisor: agentConfig({ name: 'Stored observer' }),
  });
  const nodeId = 'task_advisor_1';

  it('is named by the one word in the run facts’ working list', async () => {
    const view = await mount({}, undefined, false, snapshot, undefined, {
      projection: workingOutriderRun(),
      locale,
    });
    await act(async () =>
      [...view.container.querySelectorAll('button')]
        .find((button) => button.textContent === text.RunMonitor.runInfo)
        ?.click(),
    );
    const prefix = text.RunPage.working.split('{labels}')[0] as string;
    const line = [...view.container.querySelectorAll('span')].find((span) =>
      span.textContent?.startsWith(prefix),
    );
    expect(line?.textContent).toContain(text.Advice.advisor);
    expect(pageText(view.container)).not.toContain('Stored observer');
  });

  it('is named by the one word in its node’s executions and the details heading', async () => {
    const view = await mountGraph({}, undefined, false, snapshot, undefined, {
      projection: workingOutriderRun(),
      locale,
    });
    await act(async () =>
      view.container.querySelector<HTMLButtonElement>(`[data-testid="select-${nodeId}"]`)?.click(),
    );
    const listName = text.RunPage.nodeExecutions.replace('{label}', text.Advice.advisor);
    const preview = view.container.querySelector('[data-testid="node-preview"]');
    expect(preview?.querySelector(`section[aria-label="${listName}"]`)).not.toBeNull();
    const showAll = [...(preview?.querySelectorAll('button') ?? [])].find((button) =>
      button.textContent?.trim().startsWith(text.RunPage.allExecutions),
    );
    expect(showAll).toBeDefined();
    await act(async () => showAll?.click());
    expect(view.container.querySelector('[data-testid="node-preview"]')).toBeNull();
    expect(view.container.querySelector(`section[aria-label="${listName}"]`)).not.toBeNull();
    expect(
      [...view.container.querySelectorAll('h2')].some(
        (heading) => heading.textContent?.trim() === text.Advice.advisor,
      ),
    ).toBe(true);
    expect(pageText(view.container)).not.toContain('Stored observer');
  });
});

/** worker, watched by the Advisor "Watcher"; both still working. */
async function watchedRun(search: RunDetailSearch, locale: 'en' | 'ko' = 'en') {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  const snapshot = runSnapshot({
    main: agentConfig({ name: 'worker' }),
    advisor: agentConfig({ name: 'Watcher' }),
  });
  const projection = {
    ...emptyProjection('run_layout'),
    status: 'running' as const,
    startedAt: '2026-10-26T09:05:00.000Z',
  };
  const mounted = await mountGraph(search, undefined, false, snapshot, undefined, {
    projection,
    locale,
  });
  await populateGraph(mounted.run, [
    graphExecution('exec_worker', 'worker'),
    {
      ...graphExecution('exec_watcher', 'watcher'),
      purpose: 'advisor',
      name: 'Watcher',
      status: 'waiting_message',
    },
  ]);
  return mounted;
}
const buttonTexts = (root: Element | null | undefined) =>
  [...(root?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim());

// An Advisor takes no person's instruction (features/advisor.md "보이는 곳";
// execution-monitor.md, Run controls): its execution reads like any other but offers no Give instruction.
it.each([
  ['en', 'Give instruction', messages.RunMonitor.calls],
  ['ko', '지시하기', ko.RunMonitor.calls],
] as const)(
  'an address naming an Advisor’s execution shows its details but no instruction, and opens no Run controls (%s)',
  async (locale, instruct, calls) => {
    const { container, navigate } = await watchedRun({ execution: 'exec_watcher' }, locale);
    const side = container.querySelector<HTMLElement>('[data-testid="run-side"]');
    expect(side?.hidden).toBe(false);
    expect(side?.querySelector('h2')?.textContent).toBe(
      (locale === 'ko' ? ko : messages).Advice.advisor,
    );
    // Its work reads as any execution's does: its call conversation is there.
    expect(side?.querySelector(`section[aria-label="${calls}"]`)).not.toBeNull();
    expect(buttonTexts(side)).not.toContain(instruct);
    expect(container.querySelector<HTMLElement>('[data-testid="run-instructions"]')?.hidden).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="reins-probe"]')).toBeNull();
    // The quick view of the Advisor's node: its execution's details, no instruction.
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="select-watcher"]')?.click(),
    );
    const preview = () => container.querySelector('[data-testid="node-preview"]');
    expect(preview()?.querySelector('[data-execution-id="exec_watcher"]')).not.toBeNull();
    expect(buttonTexts(preview())).not.toContain(instruct);
    // An ordinary execution still offers it, in the side and in its node's quick view.
    await navigate({ execution: 'exec_worker' });
    expect(buttonTexts(side)).toContain(instruct);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="select-worker"]')?.click(),
    );
    expect(buttonTexts(preview())).toContain(instruct);
  },
);

// execution-monitor.md: a session's run tab beside an operable conversation does not say again
// what the conversation's answer row and activity bar say; over the conversation (maximized, a
// drawer) it shows the whole head.
describe('a run tab beside the conversation and over it', () => {
  const beside = (respond = vi.fn()) => ({ sessionId: 'session_layout', respond, operable: true });
  const runInfo = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Run info',
    );
  const viewRow = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-run-view-row]');

  it('has no head for a going run with nothing to answer or confirm, and opens Run info from the snapshot’s first row', async () => {
    const { container, run, setOperable } = await mount(
      {},
      'Summarise the release',
      false,
      undefined,
      beside(),
    );
    await waitFor(run, 0);
    expect(header(container)).toBeNull();
    expect(container.querySelector('[data-run-title]')).toBeNull();
    expect(container.querySelector('[data-testid="run-status"]')).toBeNull();
    // Beside the conversation the tab is the snapshot: no view row, Run info on its first row.
    const info = runInfo(container);
    expect(viewRow(container)?.hidden).toBe(true);
    expect(info?.closest('[data-run-snapshot-row]')).not.toBeNull();
    await act(async () =>
      run.setState({
        events: [
          {
            type: 'run.started',
            payload: { permissionMode: 'ask', permissionModeSource: 'conversation' },
          },
        ] as never,
      }),
    );
    await act(async () => info?.click());
    expect(side(container)?.querySelector('[data-testid="run-facts"]')).not.toBeNull();
    // The conversation's turn says the run's permissions; Run info beside it does not say them again.
    expect(container.querySelector('[data-run-permission]')).toBeNull();
    // Maximized, the head brings back the request, the state and the clock.
    await setOperable(false);
    expect(container.querySelectorAll('[data-run-permission]')).toHaveLength(1);
    expect(header(container)?.querySelector('[data-run-title]')?.textContent).toBe(
      'Summarise the release',
    );
    expect(header(container)?.querySelector('[data-testid="run-status"]')).not.toBeNull();
    // Over the conversation Run info stands at the end of the view row, after the views.
    const row = viewRow(container);
    const over = runInfo(container);
    expect(row?.hidden).toBe(false);
    expect(over?.closest('[data-run-view-row]')).toBe(row);
    const views = row?.querySelector('[aria-label="Run views"]') as Node;
    expect(
      (views?.compareDocumentPosition(over as Node) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  const selectedView = (container: HTMLElement) =>
    viewRow(container)?.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '';
  const chooseView = (container: HTMLElement, name: string) =>
    act(async () =>
      [...(viewRow(container)?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
        .find((tab) => tab.textContent?.includes(name))
        ?.click(),
    );

  it('is a snapshot beside the conversation and a trace over it: Trace Overview until a view is chosen, then that view', async () => {
    const onOpenTrace = vi.fn();
    const { container, setOperable, setTrace } = await mount(
      {},
      'Summarise the release',
      false,
      undefined,
      { ...beside(), onOpenTrace },
    );
    const snapshot = () => container.querySelector<HTMLElement>('[data-run-snapshot]');
    expect(viewRow(container)?.hidden).toBe(true);
    expect(snapshot()?.querySelector('[data-testid="run-summary"]')).not.toBeNull();
    expect(snapshot()?.textContent).toContain(messages.RunSummary.noSteps);
    expect(container.querySelector('[data-testid="open-trace"]')).toBeNull();
    expect(container.querySelector('[data-run-snapshot-row]')?.textContent).not.toContain(
      'Replay run',
    );
    const row = container.querySelector('[data-run-snapshot-row]');
    expect(row?.textContent).toContain('Completed');
    expect(row?.textContent).toContain('1:30');
    const scroll = snapshot();
    if (!scroll) throw new Error('Missing snapshot');
    scroll.scrollTop = 120;
    await setOperable(false);
    await setTrace(true);
    expect(snapshot()).toBeNull();
    expect(viewRow(container)?.hidden).toBe(false);
    expect(selectedView(container)).toContain('Overview');
    await chooseView(container, 'Timeline');
    expect(
      container.querySelector('[aria-label="Timeline"] [aria-selected="true"]')?.textContent,
    ).toContain('Waterfall');
    await chooseView(container, 'Tasks and relationships');
    const graph = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Tasks and relationships"] [role=tab]',
      ),
    ).find((tab) => tab.textContent?.includes('Graph'));
    await act(async () => graph?.click());
    await setTrace(false);
    await setOperable(true);
    expect(viewRow(container)?.hidden).toBe(true);
    expect(snapshot()?.scrollTop).toBe(120);
    await setOperable(false);
    await setTrace(true);
    expect(selectedView(container)).toContain('Tasks and relationships');
    expect(
      container.querySelector('[aria-label="Tasks and relationships"] [aria-selected="true"]')
        ?.textContent,
    ).toContain('Graph');
  });

  it('opens the existing comparison for the traced run and a selected finished run', async () => {
    const host = beside();
    const { container, setOperable, setTrace } = await mount(
      {},
      'Summarise the release',
      false,
      undefined,
      host,
    );
    const conversation = {
      sessionId: host.sessionId,
      projectId: 'project_trace',
      title: 'Release notes',
      entries: [
        { runId: 'run_previous', intent: 'next', text: 'Earlier notes' },
        { runId: 'run_running', intent: 'next', text: 'In progress' },
      ],
    };
    const services = fixture.services as { transport: object; repository: object };
    Object.assign(services.transport, {
      listRuns: async () => [
        {
          runId: 'run_previous',
          sessionId: host.sessionId,
          status: 'succeeded',
          startedAt: '2026-10-25T09:00:00.000Z',
        },
        {
          runId: 'run_running',
          sessionId: host.sessionId,
          status: 'running',
          startedAt: '2026-10-26T10:00:00.000Z',
        },
      ],
    });
    Object.assign(services.repository, {
      getSession: async () => conversation,
      listSessions: async () => [conversation],
    });
    const button = () =>
      [...container.querySelectorAll('button')].find(
        (item) => item.textContent?.trim() === messages.Compare.heading,
      );
    expect(button()).toBeUndefined();
    await setOperable(false);
    await setTrace(true);
    expect(button()).toBeDefined();
    routed.mockClear();
    await act(async () => button()?.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const previous = options.find((item) => item.textContent?.includes('Earlier notes'));
    expect(previous).toBeDefined();
    expect(options.some((item) => item.textContent?.includes('In progress'))).toBe(false);
    await act(async () => previous?.click());
    expect(routed).toHaveBeenCalledExactlyOnceWith({
      to: '/compare',
      search: { session: host.sessionId, runs: 'run_layout,run_previous' },
    });
  });

  it('opens on Executions over the conversation when the tab is not the trace (a drawer)', async () => {
    const { container } = await mount({}, 'Summarise the release', false, undefined, {
      ...beside(),
      operable: false,
    });
    expect(viewRow(container)?.hidden).toBe(false);
    expect(selectedView(container)).toContain('Tasks and relationships');
    expect(viewTab(container, 'Executions')?.getAttribute('aria-selected')).toBe('true');
    expect(viewTab(container, 'Graph')?.closest('[hidden]')).toBeNull();
  });

  it('shows the views beside the conversation while the address names a record, and keeps them once one is chosen there', async () => {
    const { container, setOperable, setTrace } = await mount(
      { event: 'evt_addressed' },
      undefined,
      false,
      undefined,
      beside(),
    );
    expect(viewRow(container)?.hidden).toBe(false);
    expect(selectedView(container)).toContain('Events');
    await chooseRunView(container, 'Executions', 'Tasks and relationships');
    expect(viewRow(container)?.hidden).toBe(false);
    expect(selectedView(container)).toContain('Tasks and relationships');
    expect(viewTab(container, 'Executions')?.getAttribute('aria-selected')).toBe('true');
    // A visit to the trace gives the tab beside the conversation its snapshot back.
    await setOperable(false);
    await setTrace(true);
    await setTrace(false);
    await setOperable(true);
    expect(viewRow(container)?.hidden).toBe(true);
  });

  it('keeps Run info at the end of the view row on the run page too', async () => {
    const { container } = await mount({});
    expect(runInfo(container)?.closest('[data-run-view-row]')).toBe(viewRow(container));
    expect(runInfo(container)?.closest('[data-testid="run-header"]')).toBeNull();
  });

  it('heads a failed run with its reason and its entry only, without its state', async () => {
    const { container, run } = await mount({}, 'Summarise the release', false, undefined, beside());
    await populateGraph(run, [
      { ...graphExecution('exec_inspect', 'investigation'), status: 'succeeded' },
    ]);
    await failRun(run, { reason: 'execution_failed: main', error: 'request failed' });
    expect(endReason(container)?.textContent).toBe('worker failed');
    expect(failureEntry(container)).toBeDefined();
    expect(container.querySelector('[data-run-title]')).toBeNull();
    expect(header(container)?.querySelector('[data-testid="run-status"]')).toBeNull();
    expect(header(container)?.textContent).not.toContain(messages.Presence.state.failed);
  });

  it('keeps a receipt that still needs confirming as the head', async () => {
    const { container, run } = await mount({}, 'Summarise the release', false, undefined, beside());
    await waitFor(run, 0);
    expect(header(container)).toBeNull();
    await act(async () =>
      run.setState({
        receipts: {
          cmd_pause: {
            commandId: 'cmd_pause',
            runId: 'run_layout',
            status: 'accepted',
            acceptedSeq: 1,
            target: 'run:run_layout',
            requestedBoundary: 'safe_boundary',
            relatedEventIds: [],
          },
        },
      }),
    );
    expect(header(container)?.querySelector('[data-testid="receipt-cmd_pause"]')).not.toBeNull();
    expect(container.querySelector('[data-run-title]')).toBeNull();
    // One line: its group keeps its name, with no heading on screen.
    const group = header(container)?.querySelector('[role="group"]');
    expect(group?.getAttribute('aria-label')).toBe(messages.Reins.receipts);
    expect(group?.querySelector('[data-testid="receipt-cmd_pause"]')).not.toBeNull();
    expect(header(container)?.querySelector('h3')).toBeNull();
  });

  it('leaves the head out for a lost instruction to one execution, which its Run controls says', async () => {
    const { container, run } = await mount({}, 'Summarise the release', false, undefined, beside());
    await waitFor(run, 0);
    await act(async () =>
      run.setState({
        commandError: 'Failed to fetch',
        unconfirmedCommands: {
          cmd_steer: {
            error: 'Failed to fetch',
            command: {
              schemaVersion: '0.1',
              runId: 'run_layout',
              commandId: 'cmd_steer',
              type: 'steer',
              payload: { targetExecutionId: 'exec_1', text: 'Shorter', delivery: 'next_request' },
            },
          },
        },
      }),
    );
    expect(header(container)).toBeNull();
    expect(container.textContent).not.toContain('Failed to fetch');
  });

  it('puts only Respond in the head for a new approval, opening the response area only once maximized', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
    const respond = vi.fn();
    const { container, run, setOperable } = await mount(
      {},
      'Summarise the release',
      false,
      undefined,
      beside(respond),
    );
    await waitFor(run, 1);
    // Wide as it is, nothing opens beside an operable conversation.
    expect(side(container)?.hidden).toBe(true);
    const entry = container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
    // Respond alone: the state is the conversation's to say.
    expect(entry?.textContent).toBe('Respond');
    expect(entry?.textContent).not.toContain(messages.Presence.state.awaiting_user);
    await act(async () => entry?.click());
    expect(respond).toHaveBeenCalledTimes(1);
    expect(side(container)?.hidden).toBe(true);
    // Maximized: the response area opens to read, and the head names the state without Respond.
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
    expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="run-respond"]')).toBeNull();
    // Beside again, it closes; maximized again, it opens again: that close was not the person's.
    await setOperable(true);
    expect(side(container)?.hidden).toBe(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
    // Closed by the person, it stays closed for the same approval.
    await act(async () =>
      side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
    );
    await setOperable(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(true);
  });

  it('opens the response area once for a question that arrived beside, when the conversation is covered', async () => {
    const { container, run, setOperable } = await mount({}, undefined, false, undefined, beside());
    await waitFor(run, 1);
    expect(side(container)?.hidden).toBe(true);
    // The time beside did not use the once up.
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
  });

  it('in a narrow drawer, a new question opens the response area once in place of the view row, focus unmoved', async () => {
    // clientWidth 900: narrower than the record's 1000px.
    const { container, run } = await mount({}, undefined, false, undefined, {
      sessionId: 'session_layout',
      respond: vi.fn(),
      operable: false,
    });
    const focused = document.activeElement;
    await waitFor(run, 1);
    expect(side(container)?.hidden).toBe(false);
    expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
    expect(container.querySelector<HTMLElement>('[data-testid="run-column"]')?.hidden).toBe(true);
    expect(document.activeElement).toBe(focused);
    await act(async () =>
      side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
    );
    await waitFor(run, 1);
    expect(side(container)?.hidden).toBe(true);
    await waitFor(run, 1, 'b');
    expect(side(container)?.hidden).toBe(false);
  });

  it('gives the focus to this record’s own title when the last answer closes the response area', async () => {
    // Another run tab's record is mounted earlier in the page.
    const other = document.createElement('h2');
    other.setAttribute('data-run-title', '');
    other.tabIndex = -1;
    document.body.prepend(other);
    cleanup.push(async () => other.remove());
    const { container, run } = await mount({}, 'Summarise the release', false, undefined, {
      sessionId: 'session_layout',
      respond: vi.fn(),
      operable: false,
    });
    await waitFor(run, 1);
    expect(side(container)?.hidden).toBe(false);
    await act(async () => responseArea(container)?.focus());
    expect(document.activeElement).toBe(responseArea(container));
    await waitFor(run, 0);
    await frames();
    expect(document.activeElement).toBe(container.querySelector('[data-run-title]'));
  });

  it('gives the focus to Run info when the snapshot’s head loses its Respond', async () => {
    const other = document.createElement('h2');
    other.setAttribute('data-run-title', '');
    other.tabIndex = -1;
    document.body.prepend(other);
    cleanup.push(async () => other.remove());
    const { container, run } = await mount({}, undefined, false, undefined, beside());
    await waitFor(run, 1);
    const entry = container.querySelector<HTMLButtonElement>('[data-testid="run-respond"]');
    await act(async () => entry?.focus());
    expect(document.activeElement).toBe(entry);
    // Answered in the conversation: the head goes, and with it the focused Respond.
    await waitFor(run, 0);
    await frames();
    expect(header(container)).toBeNull();
    expect(document.activeElement).toBe(runInfo(container));
  });
});

// execution-monitor.md: the conversation says what an extension leaves after its question is
// answered. Beside it the run tab does not; over it a new notice opens the response area once.
describe('an extension’s notice in a run tab', () => {
  const target = { requestId: 'request_1', executionId: 'exec_worker', attemptNo: 1 };
  const hash = 'b'.repeat(64);
  const event = (runSeq: number, type: string, payload: Record<string, unknown>) =>
    RunEvent.parse({
      schemaVersion: '0.1',
      eventId: `evt_${runSeq}`,
      runId: 'run_layout',
      runSeq,
      recordedAt: '2026-10-26T09:06:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    });
  const asked = event(1, 'extension.ui_requested', {
    ...target,
    kind: 'confirm',
    bodyRef: 'prompt_1',
    bodyHash: hash,
    deadline: '2026-10-26T09:16:00.000Z',
  });
  const answered = event(2, 'extension.ui_answered', {
    ...target,
    answerRef: 'answer_1',
    answerHash: hash,
  });
  const said = event(3, 'extension.ui_notified', {
    executionId: 'exec_worker',
    kind: 'notify',
    key: 'notice',
    level: 'info',
    bodyRef: 'notice_1',
    bodyHash: hash,
  });
  const close = (container: HTMLElement) =>
    act(async () =>
      side(container)?.querySelector<HTMLButtonElement>('[aria-label="Close details"]')?.click(),
    );

  async function answeredBeside() {
    const view = await mount({}, undefined, false, undefined, {
      sessionId: 'session_layout',
      respond: vi.fn(),
      operable: true,
    });
    await act(async () => view.run.setState({ events: [asked, answered] }));
    await waitFor(view.run, 0);
    await act(async () => view.run.setState({ events: [asked, answered, said] }));
    return view;
  }

  it('is not shown beside the conversation, and opens the response area once maximized', async () => {
    const { container, setOperable } = await answeredBeside();
    expect(side(container)?.hidden).toBe(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
    expect(side(container)?.querySelector('[data-testid="run-needs-you"]')).not.toBeNull();
    // Beside again it closes, and that close is not the person's: maximized again, it opens.
    await setOperable(true);
    expect(side(container)?.hidden).toBe(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
  });

  it('stays closed for the same notice once the person closed it', async () => {
    const { container, setOperable } = await answeredBeside();
    await setOperable(false);
    expect(side(container)?.hidden).toBe(false);
    await close(container);
    expect(side(container)?.hidden).toBe(true);
    await setOperable(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(true);
  });

  it('opens nothing over the conversation for a notice with no answered question before it', async () => {
    const { container, run, setOperable } = await mount({}, undefined, false, undefined, {
      sessionId: 'session_layout',
      respond: vi.fn(),
      operable: true,
    });
    await waitFor(run, 0);
    await act(async () => run.setState({ events: [said] }));
    expect(side(container)?.hidden).toBe(true);
    await setOperable(false);
    expect(side(container)?.hidden).toBe(true);
  });

  it('leaves the run page as it was: a notice alone opens nothing there', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
    const { container, run } = await mount({});
    await act(async () => run.setState({ events: [asked, answered] }));
    await waitFor(run, 0);
    await act(async () => run.setState({ events: [asked, answered, said] }));
    expect(side(container)?.hidden).toBe(true);
  });
});

it.each([true, false])(
  'keeps one recovery decision in the record header and follows no link automatically (beside conversation: %s)',
  async (beside) => {
    const projection = emptyProjection('run_source');
    projection.status = 'interrupted';
    projection.recovery = {
      sourceRunId: projection.runId,
      trigger: 'provider_stream_cut',
      status: 'continued',
      successorRunId: 'run_following',
      mode: 'fresh',
    };
    const { container, run, navigations } = await mount(
      {},
      undefined,
      false,
      undefined,
      beside ? { sessionId: 'session', respond: () => {}, operable: true } : undefined,
      { projection, locale: 'en' },
    );
    const header = () => container.querySelector('[data-testid="run-header"]');
    expect(header()?.textContent?.match(/Resumed/g)).toHaveLength(1);
    expect(header()?.textContent).toContain('Model response was interrupted');
    expect(header()?.textContent).toContain('Open continued run');
    expect(header()?.textContent).not.toMatch(/run_source|run_following|provider_stream_cut/);
    await act(async () =>
      run.setState({
        projection: {
          ...projection,
          recovery: {
            sourceRunId: projection.runId,
            trigger: 'server_restart',
            status: 'refused',
            reason: 'waiting_for_person',
          },
        },
      }),
    );
    expect(header()?.textContent).toContain('Not resumed');
    expect(header()?.textContent).toContain('Was waiting for you');
    expect(header()?.textContent).not.toContain('Open continued run');
    expect(navigations).toEqual([]);
  },
);

it('reads a pending interruption, follows its decision and shows its cause from the source on the successor', async () => {
  const sourceRunId = 'run_lost';
  const successorRunId = 'run_next';
  let outcome: 'pending' | 'continued' = 'pending';
  const calls: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    expect(init?.method ?? 'GET').toBe('GET');
    return Response.json({
      recovery: {
        sourceRunId,
        trigger: 'server_restart',
        status: outcome,
        ...(outcome === 'continued' ? { successorRunId, mode: 'checkpoint' } : {}),
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const projection = emptyProjection(sourceRunId);
  projection.status = 'interrupted';
  const first = await mount({}, undefined, false, undefined, undefined, {
    projection,
    locale: 'en',
    server: true,
  });
  const head = (root: HTMLElement) => root.querySelector('[data-testid="run-header"]')?.textContent;
  await vi.waitFor(() =>
    expect(head(first.container)).toContain('Checking whether this run can resume…'),
  );
  outcome = 'continued';
  await act(async () => window.dispatchEvent(new Event('focus')));
  await vi.waitFor(() => expect(head(first.container)).toContain('Open continued run'));
  expect(first.navigations).toEqual([]);
  const successor = emptyProjection(successorRunId);
  successor.status = 'running';
  successor.recoveryOf = { sourceRunId, mode: 'checkpoint' };
  const next = await mount({}, undefined, false, undefined, undefined, {
    projection: successor,
    locale: 'ko',
    server: true,
  });
  await vi.waitFor(() => expect(head(next.container)).toContain('서버 재시작'));
  expect(head(next.container)).toContain('이전 실행 열기');
  expect(head(next.container)).not.toContain('자동');
  expect(next.navigations).toEqual([]);
  expect(new Set(calls)).toEqual(new Set(['/api/v1/runs/run_lost/recovery']));
});

it('retries an unreadable pending recovery and keeps the committed decision when an older read arrives', async () => {
  const runId = 'recovery_late';
  const last = Promise.withResolvers<Response>();
  const response = (value: object) =>
    Response.json({ recovery: { sourceRunId: runId, trigger: 'server_restart', ...value } });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response({ status: 'pending' }))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'private diagnostic' } },
        { status: 503 },
      ),
    )
    .mockReturnValueOnce(last.promise);
  vi.stubGlobal('fetch', fetch);
  const projection = emptyProjection(runId);
  projection.status = 'interrupted';
  projection.recoveryOf = { sourceRunId: 'earlier', mode: 'fresh' };
  const scene = await mount({}, undefined, false, undefined, undefined, {
    projection,
    locale: 'en',
    server: true,
  });
  const header = () => scene.container.querySelector<HTMLElement>('[data-testid="run-header"]');
  await vi.waitFor(() =>
    expect(header()?.textContent).toContain('Checking whether this run can resume…'),
  );
  await act(async () => window.dispatchEvent(new Event('focus')));
  await vi.waitFor(() =>
    expect(header()?.textContent).toContain('Couldn’t read the recovery record'),
  );
  expect(header()?.textContent).not.toContain('Open previous run');
  expect(header()?.textContent).not.toContain('private diagnostic');
  const retry = [...(header()?.querySelectorAll('button') ?? [])].find(
    (b) => b.textContent === 'Try again',
  );
  expect(retry).toBeDefined();
  await act(async () => retry?.click());
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  const checkpoints = vi.fn(async () => []);
  Object.assign(fixture.services, { workspaces: { runtimeCheckpoints: checkpoints } });
  await act(async () =>
    scene.run.setState({
      projection: {
        ...projection,
        mode: 'live',
        recovery: {
          sourceRunId: runId,
          status: 'continued',
          trigger: 'server_restart',
          successorRunId: 'winner',
          mode: 'checkpoint',
        },
      },
    }),
  );
  await act(async () => last.resolve(response({ status: 'refused', reason: 'disabled' })));
  expect(header()?.textContent).toContain('Open continued run');
  expect(header()?.textContent).not.toContain('Not resumed');
  expect(scene.container.querySelector('[data-testid="runtime-recovery"]')).toBeNull();
  expect(checkpoints).not.toHaveBeenCalled();
  expect(scene.navigations).toEqual([]);
});

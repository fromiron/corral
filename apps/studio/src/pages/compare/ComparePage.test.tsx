// @vitest-environment jsdom

import type { CreateProposal } from '@corral/contracts';
import { linearCorral } from '@corral/testkit';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith } from '../../../../../packages/react/src/stories/fixtures.tsx';
import { ComparePage } from './ComparePage.tsx';

const fixture = vi.hoisted(() => ({
  search: {} as { a?: string; b?: string },
  getSnapshot: vi.fn(async () => {
    throw new Error('Not found');
  }),
  services: {},
}));
vi.mock('../../router.tsx', () => ({ compareRoute: { useSearch: () => fixture.search } }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../prices.ts', () => ({ useModelPrices: () => undefined }));
vi.mock('../../projects.ts', () => ({ currentProject: () => 'project_current' }));
vi.mock('../changes/ReviewPage.tsx', () => ({ FileDiff: () => null }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
    hash,
    search,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    hash?: string;
    search?: Record<string, string>;
  }) => (
    <a
      href={`${Object.entries(params ?? {}).reduce(
        (path, [key, value]) => path.replace(`$${key}`, value),
        to,
      )}${search ? `?${new URLSearchParams(search)}` : ''}${hash ? `#${hash}` : ''}`}
    >
      {children}
    </a>
  ),
}));
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function renderPage() {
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
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ComparePage />
      </IntlProvider>,
    ),
  );
  return container;
}

it.each([{}, { a: 'run_one' }])(
  'guides an incomplete comparison to the existing project Runs list without querying empty IDs (%j)',
  async (search) => {
    fixture.search = search;
    fixture.services = { transport: { getSnapshot: fixture.getSnapshot }, repository: {} };
    const container = await renderPage();
    expect(fixture.getSnapshot).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    // One empty state: its title line, and inside the box the one way to the Runs list.
    const state = container.querySelector('[data-slot="empty-state"]') as HTMLElement;
    expect(state.querySelector('b')?.textContent).toBe(messages.Compare.empty);
    expect(state.querySelectorAll('p')).toHaveLength(0);
    const toRuns = [...container.querySelectorAll('a[href="/projects/project_current#runs"]')];
    expect(toRuns.map((link) => link.textContent)).toEqual([messages.Compare.chooseRuns]);
    expect(state.contains(toRuns[0] as Element)).toBe(true);
    expect(container.querySelectorAll('main p')).toHaveLength(0);
  },
);

it('compares recorded requests and pinned team names even after the current team was renamed', async () => {
  fixture.search = { a: 'run_session', b: 'run_standalone' };
  const renamed = vi.fn(async () => ({ definition: { name: 'Renamed current team' } }));
  const definition = linearCorral(['writer']);
  definition.input.brief = '';
  definition.sourceTeam = { corralId: 'team', name: 'Original team', revision: 1 };
  const summary = {
    status: 'succeeded',
    corralId: 'team',
    projectId: 'project_current',
    startedAt: '2026-10-30T01:00:00Z',
  };
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({ runId, startedAt: summary.startedAt, corralId: 'team' }),
      }),
      listRuns: async () => [
        { ...summary, runId: 'run_standalone', sessionId: null },
        { ...summary, runId: 'run_session', sessionId: 'session' },
      ],
      getRunDefinition: async () => definition,
    },
    repository: {
      get: renamed,
      getSession: async () => ({
        sessionId: 'session',
        title: 'Release notes',
        entries: [{ runId: 'run_session', intent: 'next', text: 'Original request' }],
      }),
    },
  };
  const container = await renderPage();
  expect(container.textContent).toContain('Release notes · Run #1');
  expect(container.textContent).toContain('Original request');
  expect(container.textContent).toContain('Original team');
  expect(container.textContent).not.toContain('Renamed current team');
  expect(renamed).not.toHaveBeenCalled();
});

it('names each side by its model when two sibling runs share a conversation name and number', async () => {
  fixture.search = { a: 'run_left', b: 'run_right' };
  const model = (modelId: string) => ({
    model: { profile: modelId, provider: 'openai', modelId, auth: 'oauth' as const },
  });
  const summary = (runId: string, sessionId: string) => ({
    runId,
    sessionId,
    status: 'succeeded',
    corralId: 'team',
    projectId: 'project_current',
    startedAt: '2026-10-30T01:00:00Z',
  });
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          status: 'succeeded',
          startedAt: '2026-10-30T01:00:00Z',
          corralId: 'team',
          modelProfiles: model(runId === 'run_left' ? 'gpt-test-a' : 'gpt-test-b'),
        }),
      }),
      listRuns: async () => [
        summary('run_left', 'session_left'),
        summary('run_right', 'session_right'),
      ],
      getRunDefinition: async () => linearCorral(['writer']),
    },
    repository: {
      getSession: async (sessionId: string) => ({
        sessionId,
        title: 'Same request',
        entries: [{ runId: sessionId.replace('session', 'run'), intent: 'next', text: 'Same' }],
      }),
    },
  };
  const container = await renderPage();
  await settle();
  const heads = [...container.querySelectorAll('[data-part="run"] h4')].map((h) => h.textContent);
  expect(heads).toEqual([
    'Same request · Run #1 · gpt-test-a',
    'Same request · Run #1 · gpt-test-b',
  ]);
  const columns = [...container.querySelectorAll('th[scope="col"]')].map(
    (cell) => cell.firstElementChild?.textContent,
  );
  expect(columns).toEqual(heads);
});

const chooseLink = (container: HTMLElement) =>
  container.querySelector('a[href="/projects/project_current#runs"]');
const named = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === name);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

it('shows the kit loading presentation while the two runs are read', async () => {
  fixture.search = { a: 'run_a', b: 'run_b' };
  fixture.services = {
    transport: {
      getSnapshot: () => new Promise(() => {}),
      listRuns: async () => [],
      getRunDefinition: async () => null,
    },
    repository: {},
  };
  const container = await renderPage();
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    messages.Compare.loading,
  );
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('names each run that is not found and offers the run picker, with no retry', async () => {
  fixture.search = { a: 'run_gone', b: 'run_lost' };
  fixture.services = {
    transport: {
      getSnapshot: async () => {
        throw new Error('run does not exist');
      },
      listRuns: async () => [],
      getRunDefinition: async () => null,
    },
    repository: {},
  };
  const container = await renderPage();
  await settle();
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(messages.Compare.notFound.replace('{runId}', 'run_gone'));
  expect(alert?.textContent).toContain(messages.Compare.notFound.replace('{runId}', 'run_lost'));
  expect(chooseLink(container)?.textContent).toBe(messages.Compare.chooseRuns);
  expect(named(container, messages.Compare.retry)).toBeUndefined();
});

it('says a failed read failed, offers the run picker and Try again, which reads again', async () => {
  fixture.search = { a: 'run_a', b: 'run_b' };
  let offline = true;
  const getSnapshot = vi.fn(async (runId: string) => {
    if (offline) throw new Error('Failed to fetch');
    return {
      projection: projectionWith({ runId, startedAt: '2026-10-30T01:00:00Z', corralId: 'team' }),
    };
  });
  fixture.services = {
    transport: {
      getSnapshot,
      listRuns: async () => [],
      getRunDefinition: async () => {
        if (offline) throw new Error('Failed to fetch');
        return linearCorral(['writer']);
      },
      getArtifactText: async () => null,
    },
    repository: {},
  };
  const container = await renderPage();
  await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(messages.Compare.readFailed);
  expect(chooseLink(container)).not.toBeNull();
  offline = false;
  await act(async () => named(container, messages.Compare.retry)?.click());
  await settle();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(getSnapshot.mock.calls.map(([runId]) => runId)).toEqual([
    'run_a',
    'run_b',
    'run_a',
    'run_b',
  ]);
});

it('reads no body for a released result and says so; a run in a conversation links to its changes', async () => {
  fixture.search = { a: 'run_origin', b: 'run_fork' };
  const result = (id: string, bodyAvailable: boolean) =>
    ({ artifactVersionId: id, name: 'report', version: 1, bodyAvailable }) as never;
  const getArtifactText = vi.fn(async () => 'Fork result');
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          status: 'succeeded',
          startedAt: '2026-10-30T01:00:00Z',
          corralId: 'team',
          output: { nodeId: 'out', artifactVersionIds: [`artv_${runId}`] },
          artifacts: { [`artv_${runId}`]: result(`artv_${runId}`, runId === 'run_fork') },
        }),
      }),
      listRuns: async () => [
        {
          runId: 'run_fork',
          status: 'succeeded',
          corralId: 'team',
          projectId: 'project_current',
          startedAt: '2026-10-30T01:00:00Z',
          sessionId: 'session_branch',
        },
      ],
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText,
    },
    repository: { getSession: async () => null },
    workspaces: {
      changes: async () => ({
        from: 'x',
        to: 'y',
        unavailable: null,
        files: [{ path: 'report.md', status: 'modified' }],
      }),
      runSnapshots: async () => [],
      verifications: async () => [],
      binding: async () => null,
    },
  };
  const container = await renderPage();
  await settle();
  expect(getArtifactText.mock.calls).toEqual([['run_fork', 'artv_run_fork']]);
  expect(container.textContent).toContain(messages.Compare.released);
  expect(container.textContent).toContain('Fork result');
  expect(container.textContent).not.toContain(messages.Compare.noOutput);
  expect(named(container, messages.Compare.showDiff)).toBeUndefined();
  const links = [...container.querySelectorAll('a')].map(
    (link) => `${link.textContent} -> ${link.getAttribute('href')}`,
  );
  // Each run's name opens that run, once; only the run that has a conversation offers its changes.
  expect(links.filter((link) => link.endsWith('/runs/run_origin'))).toHaveLength(1);
  expect(links.filter((link) => link.endsWith('/runs/run_fork'))).toHaveLength(1);
  expect(links.filter((link) => link.startsWith(messages.Compare.viewChanges))).toEqual([
    `${messages.Compare.viewChanges} -> /sessions/session_branch/review?scope=run&runId=run_fork`,
  ]);
});

it('shows where a fork split, what its definition changed, and what each run left on its own contents', async () => {
  fixture.search = { a: 'run_origin', b: 'run_fork' };
  const END = { run_origin: 'a'.repeat(40), run_fork: 'b'.repeat(40) } as Record<string, string>;
  const original = linearCorral(['planner', 'writer']);
  const edited = structuredClone(original);
  (edited.roles[1] as { prompt: string }).prompt = 'Write the note under notes/.';
  const executions = (nodeIds: string[]) => ({
    executionOrder: nodeIds.map((nodeId) => `exec_${nodeId}`),
    executions: Object.fromEntries(
      nodeIds.map((nodeId) => [`exec_${nodeId}`, { executionId: `exec_${nodeId}`, nodeId }]),
    ) as never,
  });
  const summary = (runId: string, sessionId: string) => ({
    runId,
    sessionId,
    status: 'succeeded',
    corralId: 'team',
    projectId: 'project_current',
    startedAt: '2026-10-30T01:00:00Z',
  });
  const record = (tree: string, verdict: 'pass' | 'fail') => ({
    commandId: 'check_note',
    name: 'note in place',
    tree,
    report: { state: 'completed', verdict },
  });
  const createHarnessProposal = vi.fn(async (_session: string, input: CreateProposal) => ({
    ...input,
    proposalId: 'proposal_1',
    status: 'draft',
    text: 'Write the note under notes/.',
    diff: '',
  }));
  fixture.services = {
    mode: 'server',
    automation: {
      sharedConfig: async () => ({ state: 'absent', items: [] }),
      createHarnessProposal,
    },
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          status: 'succeeded',
          startedAt: '2026-10-30T01:00:00Z',
          corralId: 'team',
          ...(runId === 'run_fork'
            ? {
                ...executions(['writer']),
                forkedFrom: {
                  runId: 'run_origin',
                  nodeId: 'writer',
                  carried: [{ nodeId: 'planner', artifactVersionIds: ['artv_plan'] }],
                  files: { checkpointId: 'step_ctx_1', tree: 'c'.repeat(40) },
                },
              }
            : executions(['planner', 'writer'])),
        }),
      }),
      listRuns: async () => [
        summary('run_fork', 'session_branch'),
        summary('run_origin', 'session_main'),
      ],
      getRunDefinition: async (runId: string) => (runId === 'run_fork' ? edited : original),
      getArtifactText: async () => null,
    },
    repository: {
      getSession: async (sessionId: string) => ({
        sessionId,
        title: sessionId === 'session_main' ? 'Evidence note' : 'writer again',
        entries: [],
      }),
    },
    workspaces: {
      worktree: async () => ({ removedAt: null, missing: false }),
      changes: async (sessionId: string) => ({
        from: 'x',
        to: 'y',
        unavailable: null,
        files: [
          {
            path: sessionId === 'session_main' ? 'WALK-NOTE.md' : 'notes/evidence.md',
            status: 'added',
          },
        ],
      }),
      runSnapshots: async (sessionId: string) =>
        sessionId === 'session_main'
          ? [{ runId: 'run_origin', phase: 'end', tree: END.run_origin }]
          : [{ runId: 'run_fork', phase: 'end', tree: END.run_fork }],
      verifications: async (sessionId: string) =>
        sessionId === 'session_main'
          ? []
          : [record('d'.repeat(40), 'fail'), record(END.run_fork as string, 'pass')],
      binding: async () => ({ verifyCommands: [{ id: 'check_note', name: 'note in place' }] }),
    },
  };
  const container = await renderPage();
  await settle();
  const cell = (part: string, runId: string) =>
    container.querySelector(`[data-part="${part}"][data-run="${runId}"]`);
  const split = container.querySelector('[data-part="split"]');
  expect(split?.textContent).toContain('Forked at writer');
  expect(split?.textContent).toContain(messages.Compare.filesFromThen);
  expect(split?.textContent).toContain(`${messages.Compare.carried}planner`);
  expect(container.querySelector('[data-part="definition"]')?.textContent).toContain(
    'writer · instructions',
  );
  expect(container.querySelector('[data-diff="added"]')?.textContent).toContain(
    'Write the note under notes/.',
  );
  expect(cell('changes', 'run_origin')?.textContent).toContain('WALK-NOTE.md');
  expect(cell('changes', 'run_fork')?.textContent).toContain('notes/evidence.md');
  expect(cell('check', 'run_origin')?.textContent).toContain(messages.Compare.verdict.none);
  expect(cell('check', 'run_fork')?.textContent).toContain(messages.Compare.verdict.pass);
  expect(container.textContent).not.toContain(messages.Compare.verdict.fail);
  expect(container.querySelectorAll('[data-part="check-name"]')).toHaveLength(1);
  expect(cell('check', 'run_fork')?.querySelector('a')?.getAttribute('href')).toBe(
    '/sessions/session_branch?panel=checks',
  );
  expect(cell('changes', 'run_origin')?.querySelector('a')?.getAttribute('href')).toBe(
    '/sessions/session_main/review?scope=run&runId=run_origin',
  );
  expect(container.querySelector('table')?.closest('[hidden]')).not.toBeNull();
  await act(async () =>
    named(
      container,
      messages.Proposals.proposeFrom.definition.replace('{role}', 'writer'),
    )?.click(),
  );
  await settle();
  expect(createHarnessProposal).toHaveBeenCalledWith('session_branch', {
    source: { kind: 'fork', runId: 'run_fork', roleId: 'writer_role' },
    target: { kind: 'worktree', path: 'AGENTS.md' },
  });
});

it('puts the original first for a request run again and says how it was run again', async () => {
  const summary = (runId: string, sessionId: string) => ({
    runId,
    sessionId,
    status: 'succeeded',
    corralId: 'team',
    projectId: 'project_current',
    startedAt: '2026-10-30T01:00:00Z',
  });
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          status: 'succeeded',
          startedAt: '2026-10-30T01:00:00Z',
          corralId: 'team',
          ...(runId === 'run_again'
            ? {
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
              }
            : {}),
        }),
      }),
      listRuns: async () => [
        summary('run_again', 'session_branch'),
        summary('run_origin', 'session_main'),
      ],
      getRunDefinition: async () => linearCorral(['writer'], 'team'),
      getArtifactText: async () => null,
    },
    repository: {
      getSession: async (sessionId: string) => ({
        sessionId,
        title: sessionId === 'session_main' ? 'Orders' : 'Again: Make the order list faster.',
        entries: [],
      }),
    },
    workspaces: {
      changes: async () => ({ from: 'x', to: 'y', unavailable: null, files: [] }),
      runSnapshots: async () => [],
      verifications: async () => [],
      binding: async () => ({ verifyCommands: [] }),
    },
  };
  fixture.search = { a: 'run_again', b: 'run_origin' };
  const container = await renderPage();
  await settle();
  const split = container.querySelector('[data-part="split"]');
  expect(split?.textContent).toContain(messages.Compare.rerun);
  expect(split?.textContent).toContain(messages.Compare.filesFromThen);
  expect(split?.textContent).not.toContain(messages.Compare.filesNow);
  expect(split?.textContent).not.toContain(messages.Compare.carried);
  const heads = [...container.querySelectorAll('[data-part="run"]')].map((cell) =>
    cell.getAttribute('data-run'),
  );
  expect(heads).toEqual(['run_origin', 'run_again']);
  expect(container.querySelector('[data-part="definition"]')).toBeNull();
});

it('says no record, not no changes, when a run in a conversation has no file record to compare', async () => {
  fixture.search = { a: 'run_a', b: 'run_b' };
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({ runId, status: 'succeeded', corralId: 'team' }),
      }),
      listRuns: async () =>
        ['run_a', 'run_b'].map((runId) => ({
          runId,
          sessionId: `session_${runId}`,
          status: 'succeeded',
          corralId: 'team',
          projectId: 'project_current',
          startedAt: '2026-10-30T01:00:00Z',
        })),
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText: async () => null,
    },
    repository: { getSession: async () => null },
    workspaces: {
      changes: async (sessionId: string) =>
        sessionId === 'session_run_a'
          ? { from: null, to: null, unavailable: 'no baseline', files: [] }
          : { from: 'x', to: 'y', unavailable: null, files: [] },
      runSnapshots: async () => [],
      verifications: async () => [],
      binding: async () => ({ verifyCommands: [{ id: 'check_note', name: 'note in place' }] }),
    },
  };
  const container = await renderPage();
  await settle();
  const cell = (part: string, runId: string) =>
    container.querySelector(`[data-part="${part}"][data-run="${runId}"]`)?.textContent;
  expect(cell('changes', 'run_a')).toContain(messages.Compare.noRecord);
  expect(cell('changes', 'run_b')).toContain(messages.Compare.noChanges);
  expect(cell('check', 'run_a')).toContain(messages.Compare.noRecord);
  expect(container.querySelector('[data-part="split"]')).toBeNull();
  expect(container.querySelector('table')?.closest('[hidden]')).toBeNull();
});

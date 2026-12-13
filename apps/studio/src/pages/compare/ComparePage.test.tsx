// @vitest-environment jsdom

import type { AttemptGroup, CreateProposal } from '@corral/contracts';
import { linearCorral } from '@corral/testkit';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith } from '../../../../../packages/react/src/stories/fixtures.tsx';
import { bundleCheck, resultBundle } from '../../workbench/runResult.fixture.ts';
import { ComparePage } from './ComparePage.tsx';

const fixture = vi.hoisted(() => ({
  search: {} as { runs?: string; session?: string; group?: string },
  entry: { group: null as AttemptGroup | null, projectId: 'project_current' as string | null },
  getSnapshot: vi.fn(async () => {
    throw new Error('Not found');
  }),
  services: {},
}));
vi.mock('../../router.tsx', () => ({
  compareRoute: {
    useSearch: () => fixture.search,
    useLoaderData: () => fixture.entry,
    useNavigate: () => vi.fn(),
  },
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../prices.ts', () => ({ useModelPrices: () => undefined }));
vi.mock('../../projects.ts', () => ({ currentProject: () => 'project_current' }));
vi.mock('../changes/ReviewPage.tsx', () => ({ FileDiff: () => null }));
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const { defaultStringifySearch } =
    await importOriginal<typeof import('@tanstack/react-router')>();
  return {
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
        )}${defaultStringifySearch(search ?? {})}${hash ? `#${hash}` : ''}`}
      >
        {children}
      </a>
    ),
  };
});
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  fixture.entry = { group: null, projectId: 'project_current' };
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

it.each([{}, { runs: 'run_one' }])(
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
  fixture.search = { runs: 'run_session,run_standalone' };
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
        projection: projectionWith({
          runId,
          status: 'succeeded',
          startedAt: summary.startedAt,
          corralId: 'team',
        }),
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
  fixture.search = { runs: 'run_left,run_right' };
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
          permissionMode: runId === 'run_left' ? 'ask' : 'accept_edits',
          modelProfiles: model(runId === 'run_left' ? 'gpt-test-a' : 'gpt-test-b'),
        }),
      }),
      listRuns: async () => [
        summary('run_left', 'session_left'),
        summary('run_right', 'session_right'),
      ],
      getRunDefinition: async (id: string) => {
        const definition = linearCorral(['writer']);
        if (id === 'run_right') definition.roles[0]!.reasoning = { mode: 'fixed', level: 'high' };
        return definition;
      },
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
    'Baseline A · #1 · gpt-test-a · Same request · Run #1',
    'Comparison B · #2 · gpt-test-b · Same request · Run #1',
  ]);
  const columns = [...figures(container).querySelectorAll('th[scope="col"]')].map(
    (cell) => cell.firstElementChild?.textContent,
  );
  expect(columns).toEqual(heads);
  expect(container.querySelector('[data-part="definition"]')?.textContent).toContain(
    messages.Compare.field.reasoning,
  );
  for (const [id, mode] of [
    ['run_left', 'Ask'],
    ['run_right', 'Accept edits'],
  ] as const) {
    expect(container.querySelector(`[data-attempt="${id}"]`)?.textContent).toContain(mode);
    expect(container.querySelector(`[data-part="run"][data-run="${id}"]`)?.textContent).toContain(
      mode,
    );
  }
});

const figures = (container: HTMLElement) =>
  [...container.querySelectorAll('table')].at(-1) as HTMLTableElement;
const changed = (path: string, status: 'added' | 'modified') => ({
  path,
  status,
  additions: 1,
  deletions: 0,
  binary: false,
  beforeBlob: null,
  afterBlob: null,
  provenance: 'managed_agent' as const,
});
const snapshot = (to: string, files: ReturnType<typeof changed>[]) => ({
  kind: 'snapshot' as const,
  from: 'x'.repeat(40),
  to,
  files,
});
const typeInto = (input: HTMLInputElement | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('lists three runs as attempts with the failed one first, keeps it through a search, and opens a pair when two are chosen', async () => {
  fixture.search = { runs: 'run_one,run_bad,run_two' };
  const titles: Record<string, string> = { run_one: 'Alpha', run_bad: 'Bravo', run_two: 'Charlie' };
  const statusOf = (runId: string) => (runId === 'run_bad' ? 'failed' : 'succeeded');
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          status: statusOf(runId),
          startedAt: '2026-10-30T01:00:00Z',
          endedAt: '2026-10-30T01:00:30Z',
          corralId: 'team',
          modelProfiles: {
            model: {
              profile: 'model',
              provider: 'openai',
              modelId: runId === 'run_two' ? 'gpt-test-b' : 'gpt-test-a',
              auth: 'oauth' as const,
            },
          },
        }),
      }),
      listRuns: async () =>
        Object.keys(titles).map((runId) => ({
          runId,
          sessionId: `session_${runId}`,
          status: statusOf(runId),
          corralId: 'team',
          projectId: 'project_current',
          startedAt: '2026-10-30T01:00:00Z',
        })),
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText: async () => null,
    },
    repository: {
      getSession: async (sessionId: string) => ({
        sessionId,
        title: titles[sessionId.replace('session_', '')],
        entries: [
          { runId: sessionId.replace('session_', ''), intent: 'next', text: 'Same request' },
        ],
      }),
    },
    workspaces: {
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({
          sessionId,
          runId,
          status: statusOf(runId),
          source: runId === 'run_two' ? 'direct' : 'pr_review',
          checks: [bundleCheck('unit', runId === 'run_bad' ? 'fail' : 'pass')],
          claimReport: runId === 'run_one' ? 'missing' : 'present',
          claims:
            runId === 'run_bad'
              ? [
                  {
                    claimId: 'tool_1:1',
                    executionId: 'exec_1',
                    toolCallId: 'tool_1',
                    kind: 'tests',
                    text: 'private model claim',
                    status: 'contradicted',
                    cites: [
                      {
                        ref: 'command_id',
                        evidenceId: 'command_id',
                        evidenceName: 'pnpm',
                        outcome: 'fail_end',
                        lines: null,
                        linesValid: null,
                      },
                    ],
                  },
                ]
              : [],
          usage: { requests: 2, outputTokens: 8120, unknown: runId === 'run_one' ? 1 : 0 },
        }),
      binding: async () => null,
    },
  };
  const container = await renderPage();
  await settle();
  const attempts = () =>
    [...container.querySelectorAll('[data-attempt]')].map((row) =>
      row.getAttribute('data-attempt'),
    );
  const row = (runId: string) => container.querySelector(`[data-attempt="${runId}"]`);
  expect(attempts()).toEqual(['run_bad', 'run_one', 'run_two']);
  expect(row('run_one')?.textContent).toContain('≥ 8,120 · 1 unknown');
  expect(row('run_one')?.textContent).toContain('1/1 passed');
  expect(row('run_bad')?.textContent).toContain('1 failed');
  expect(row('run_bad')?.textContent).toContain('Contradicted 1');
  expect(row('run_bad')?.textContent).toContain('pnpm');
  expect(row('run_bad')?.textContent).not.toContain('command_id');
  expect(row('run_bad')?.textContent).not.toContain('private model claim');
  expect(row('run_one')?.textContent).toContain(messages.Claims.missing);
  expect(row('run_two')?.textContent).toContain(messages.Claims.empty);
  expect(row('run_bad')?.textContent).toContain('Repeat 2 of 2');
  expect(row('run_two')?.textContent).toContain(messages.Attempts.once);
  expect(container.textContent?.split('Same request')).toHaveLength(2);
  expect(container.querySelector('[data-part="run"]')).toBeNull();

  const find = container.querySelector<HTMLInputElement>(
    `input[aria-label="${messages.Attempts.find}"]`,
  );
  await typeInto(find, 'Charlie');
  expect(attempts()).toEqual(['run_bad', 'run_two']);
  await typeInto(find, '');

  for (const runId of ['run_one', 'run_two'])
    await act(async () => row(runId)?.querySelector<HTMLElement>('[role="checkbox"]')?.click());
  await settle();
  expect(
    [...container.querySelectorAll('[data-part="run"]')].map((cell) =>
      cell.getAttribute('data-run'),
    ),
  ).toEqual(['run_one', 'run_two']);
  expect(
    [...container.querySelectorAll('a[href*="brief=true"]')].map(
      (link) => link.getAttribute('href')?.split('?')[0],
    ),
  ).toEqual(['/sessions/session_run_one']);
  const fileComparison = [...container.querySelectorAll('a')].find(
    (link) => link.textContent === messages.Attempts.compareFiles,
  );
  expect(inspectionLink(fileComparison)).toEqual({
    path: '/sessions/session_run_one',
    search: {
      panel: 'changes',
      review: 'true',
      scope: 'runs',
      runId: 'run_one',
      otherRunId: 'run_two',
    },
    compare: {
      sourceRunIds: ['run_one', 'run_bad', 'run_two'],
      pickedRunIds: ['run_one', 'run_two'],
      filterQuery: '',
      diffMode: false,
    },
  });
  expect(container.textContent).not.toMatch(/winner|score/i);
});

const chooseLink = (container: HTMLElement) =>
  container.querySelector('a[href="/projects/project_current#runs"]');
const named = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === name);
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

function inspectionLink(link: HTMLAnchorElement | undefined) {
  if (!link) throw new Error('Expected an inspection link');
  const url = new URL(link.href);
  const { compare, ...search } = Object.fromEntries(url.searchParams);
  return { path: url.pathname, search, compare: compare ? JSON.parse(compare) : null };
}

it('shows ACP model observation and exact-tree checks without merging different registrations', async () => {
  const ids = ['run_acp_a', 'run_acp_b', 'run_pi'];
  fixture.search = { runs: ids.join(',') };
  const descriptor = (runId: string) => ({
    agentId: runId === 'run_acp_b' ? 'agent_b' : 'agent_a',
    name: 'Codex ACP',
    modelId: 'gpt-shared',
    preset: 'codex-acp' as const,
  });
  const status = 'succeeded' as const;
  const start = '2026-10-30T01:00:00Z';
  const endTree = 'b'.repeat(40);
  const summary = (runId: string) => ({
    runId,
    status,
    corralId: 'team',
    startedAt: start,
    sessionId: `session_${runId}`,
    projectId: 'project_current',
  });
  fixture.services = {
    transport: {
      getSnapshot: async (runId: string) => ({
        projection: projectionWith({
          runId,
          mode: 'live',
          status,
          startedAt: start,
          modelProfiles: {
            pi: { profile: 'pi', provider: 'openai', modelId: 'gpt-shared', auth: 'oauth' },
          },
          ...(runId === 'run_acp_b'
            ? {
                usage: {
                  exec_acp: {
                    usageId: 'exec_acp',
                    kind: 'external_acp',
                    attemptNo: 1,
                    profileId: 'pi',
                    inputTokens: null,
                    outputTokens: 42,
                    totalTokens: null,
                    costMicros: null,
                    unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
                  },
                },
              }
            : {}),
        }),
      }),
      listRuns: async () => ids.map(summary),
      getRunDefinition: async (runId: string) => {
        const definition = linearCorral(['writer']);
        if (runId === 'run_pi') return definition;
        return {
          ...definition,
          roles: definition.roles.map((role) => ({
            ...role,
            externalAgentId: descriptor(runId).agentId,
            externalAgentConfig: { model: { configId: 'model', value: 'gpt-shared' } },
          })),
        };
      },
    },
    repository: {
      getSession: async (sessionId: string) => ({
        sessionId,
        title: 'Shared comparison',
        entries: [{ runId: sessionId.replace('session_', ''), intent: 'next', text: 'Same' }],
        comparisonOrigin: { externalAgent: descriptor(sessionId.replace('session_', '')) },
      }),
    },
    workspaces: {
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({
          sessionId,
          runId,
          status,
          changes: snapshot(endTree, []),
          checks: [
            bundleCheck('unit', 'pass', { tree: endTree }),
            bundleCheck('old', 'fail', { tree: 'c'.repeat(40), matchesFinalTree: false }),
          ],
        }),
      binding: async () => null,
    },
  };

  const container = await renderPage();
  await settle();
  const row = (id: string) => container.querySelector(`[data-attempt="${id}"]`);
  const tokens = (id: string) => row(id)?.querySelector('td[data-label="Tokens"]')?.textContent;
  expect(
    [...container.querySelectorAll('[data-attempt]')].map((node) =>
      node.getAttribute('data-attempt'),
    ),
  ).toEqual(ids);
  expect(row('run_acp_a')?.textContent).toContain('gpt-shared · Codex ACP');
  expect(row('run_acp_b')?.textContent).toContain('gpt-shared · Codex ACP');
  expect(row('run_pi')?.textContent).not.toContain('ACP');
  expect(tokens('run_acp_a')).toBe('Model requests not observed');
  expect(tokens('run_acp_b')).toContain('42');
  expect(tokens('run_acp_b')).toContain('Model requests not observed');
  expect(row('run_acp_a')?.textContent).toContain('1/1 passed');
  expect(row('run_acp_a')?.textContent).not.toContain('old');

  for (const id of ['run_acp_a', 'run_pi'])
    await act(async () => row(id)?.querySelector<HTMLElement>('[role="checkbox"]')?.click());
  const counts = [...figures(container).querySelectorAll('tr')].find(
    (line) => line.firstElementChild?.textContent === messages.Compare.row.modelCalls,
  );
  expect([...(counts?.querySelectorAll('td') ?? [])].map((cell) => cell.textContent)).toEqual([
    'Model requests not observed',
    '0',
  ]);
});

it('shows the kit loading presentation while the two runs are read', async () => {
  fixture.search = { runs: 'run_a,run_b' };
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
  fixture.search = { runs: 'run_gone,run_lost' };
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
  fixture.search = { runs: 'run_a,run_b' };
  let offline = true;
  const getSnapshot = vi.fn(async (runId: string) => {
    if (offline) throw new Error('Failed to fetch');
    return {
      projection: projectionWith({
        runId,
        status: 'succeeded',
        startedAt: '2026-10-30T01:00:00Z',
        corralId: 'team',
      }),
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

it('shows a released result as its conversation turn’s answer; a run in a conversation links to its changes', async () => {
  fixture.search = { runs: 'run_origin,run_fork' };
  const result = (id: string, bodyAvailable: boolean) =>
    ({ artifactVersionId: id, name: 'report', version: 1, bodyAvailable }) as never;
  const getArtifactText = vi.fn(async () => 'Fork result');
  const getConversationTurn = vi.fn(async (runId: string) => ({
    runId,
    request: 'Write the report.',
    answer: 'Origin answer',
    status: 'succeeded' as const,
    artifactVersionId: `artv_${runId}`,
  }));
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
      getConversationTurn,
    },
    repository: { getSession: async () => null },
    workspaces: {
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({
          sessionId,
          runId,
          changes: snapshot('y'.repeat(40), [changed('report.md', 'modified')]),
        }),
      binding: async () => null,
    },
  };
  const container = await renderPage();
  await settle();
  expect(getArtifactText.mock.calls).toEqual([['run_fork', 'artv_run_fork']]);
  expect(getConversationTurn.mock.calls).toEqual([['run_origin']]);
  expect(container.textContent).toContain('Origin answer');
  expect(container.textContent).not.toContain(messages.Compare.released);
  expect(container.textContent).toContain('Fork result');
  expect(container.textContent).not.toContain(messages.Compare.noOutput);
  expect(named(container, messages.Compare.showDiff)).toBeDefined();
  const links = [...container.querySelectorAll('a')];
  // A known conversation opens its Trace; an unowned run keeps its standalone record.
  expect(links.filter((link) => link.pathname === '/runs/run_origin')).toHaveLength(1);
  const compare = {
    sourceRunIds: ['run_origin', 'run_fork'],
    pickedRunIds: ['run_origin', 'run_fork'],
    filterQuery: '',
    diffMode: false,
  };
  expect(
    links.filter((link) => new URL(link.href).searchParams.get('trace')).map(inspectionLink),
  ).toEqual([
    {
      path: '/sessions/session_branch',
      search: { panel: 'run', run: 'run_fork', trace: 'true' },
      compare,
    },
  ]);
  expect(
    links.filter((link) => link.textContent === messages.Compare.viewChanges).map(inspectionLink),
  ).toEqual([
    {
      path: '/sessions/session_branch',
      search: { panel: 'changes', review: 'true', scope: 'run', runId: 'run_fork' },
      compare,
    },
  ]);
});

it('says a released result is released when its conversation turn has no answer either', async () => {
  fixture.search = { runs: 'run_origin,run_fork' };
  const result = (id: string, bodyAvailable: boolean) =>
    ({ artifactVersionId: id, name: 'report', version: 1, bodyAvailable }) as never;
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
      listRuns: async () => [],
      getRunDefinition: async () => linearCorral(['writer']),
      getArtifactText: async () => 'Fork result',
      getConversationTurn: async (runId: string) =>
        runId === 'run_origin'
          ? {
              runId,
              request: 'Write the report.',
              answer: null,
              status: 'succeeded' as const,
              artifactVersionId: null,
            }
          : null,
    },
    repository: {},
  };
  const container = await renderPage();
  await settle();
  expect(container.textContent).toContain(messages.Compare.released);
  expect(container.textContent).toContain('Fork result');
  expect(named(container, messages.Compare.showDiff)).toBeUndefined();
});

it('shows where a fork split, what its definition changed, and what each run left on its own contents', async () => {
  fixture.search = { runs: 'run_origin,run_fork' };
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
  const record = (tree: string, verdict: 'pass' | 'fail') =>
    bundleCheck('note in place', verdict, {
      commandId: 'check_note',
      tree,
      matchesFinalTree: tree === END.run_fork,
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
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({
          sessionId,
          runId,
          changes: snapshot(END[runId] as string, [
            changed(sessionId === 'session_main' ? 'WALK-NOTE.md' : 'notes/evidence.md', 'added'),
            changed('notes/shared #1.md', 'modified'),
          ]),
          checks:
            sessionId === 'session_main'
              ? []
              : [
                  record(END.run_fork as string, 'pass'),
                  record(END.run_fork as string, 'fail'),
                  record('d'.repeat(40), 'pass'),
                ],
        }),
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
  expect(cell('check', 'run_fork')?.textContent).toContain(messages.Compare.verdict.fail);
  const summaryCheck = container.querySelector('[data-attempt="run_fork"] td[data-label="Checks"]');
  expect(summaryCheck?.textContent).toContain('0/1 passed');
  expect(summaryCheck?.textContent).toContain('1 failed');
  expect(container.querySelectorAll('[data-part="check-name"]')).toHaveLength(1);
  const compare = {
    sourceRunIds: ['run_origin', 'run_fork'],
    pickedRunIds: ['run_origin', 'run_fork'],
    filterQuery: '',
    diffMode: false,
  };
  expect(inspectionLink(cell('check', 'run_fork')?.querySelector('a') ?? undefined)).toEqual({
    path: '/sessions/session_branch',
    search: { panel: 'checks' },
    compare,
  });
  expect(
    inspectionLink(
      cell('changes', 'run_origin')?.querySelector<HTMLAnchorElement>('a[href*="brief=true"]') ??
        undefined,
    ),
  ).toEqual({
    path: '/sessions/session_main',
    search: { panel: 'changes', brief: 'true' },
    compare,
  });
  expect(
    inspectionLink(
      [...(cell('changes', 'run_origin')?.querySelectorAll('a') ?? [])].find(
        (link) => link.textContent === messages.Compare.viewChanges,
      ),
    ),
  ).toEqual({
    path: '/sessions/session_main',
    search: { panel: 'changes', review: 'true', scope: 'run', runId: 'run_origin' },
    compare,
  });
  for (const [runId, sessionId] of [
    ['run_origin', 'session_main'],
    ['run_fork', 'session_branch'],
  ] as const) {
    const link = [...(cell('changes', runId)?.querySelectorAll('a') ?? [])].find((link) =>
      link.textContent?.includes('notes/shared #1.md'),
    );
    expect(inspectionLink(link)).toEqual({
      path: `/sessions/${sessionId}`,
      search: { panel: 'changes', review: 'true', scope: 'run', runId, file: 'notes/shared #1.md' },
      compare,
    });
  }
  expect(figures(container).closest('[hidden]')).not.toBeNull();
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
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({ sessionId, runId, changes: snapshot('y'.repeat(40), []) }),
      binding: async () => ({ verifyCommands: [] }),
    },
  };
  fixture.search = { runs: 'run_again,run_origin' };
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
  fixture.search = { runs: 'run_a,run_b' };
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
      runResultBundle: async (sessionId: string, runId: string) =>
        resultBundle({
          sessionId,
          runId,
          changes:
            sessionId === 'session_run_a'
              ? { kind: 'unavailable', reason: 'snapshot_missing' }
              : snapshot('y'.repeat(40), []),
        }),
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
  expect(figures(container).closest('[hidden]')).toBeNull();
});

it('opens the recorded group including its refused model, without reading or inventing evidence for it', async () => {
  const getSnapshot = vi.fn(async (runId: string) => ({
    projection: projectionWith({ runId, status: 'succeeded' }),
  }));
  fixture.services = {
    transport: { listRuns: async () => [], getSnapshot, getRunDefinition: async () => null },
    repository: {},
  };
  fixture.search = { session: 'parent', group: 'multi_model:cmd' };
  fixture.entry = {
    projectId: 'project_a',
    group: {
      groupId: 'multi_model:cmd',
      origin: 'multi_model',
      relation: 'alternatives',
      createdAt: '2026-12-11T00:00:00Z',
      requestHash: null,
      startTree: null,
      members: ['run_a', 'run_b', null].map((runId, index) => ({
        index,
        runId,
        sessionId: `s_${index}`,
        modelProfile: `model-${index}`,
        status: runId ? 'started' : 'not_started',
        error: runId
          ? null
          : { code: 'CAPABILITY_DENIED', message: 'The setup command was refused.' },
      })),
    },
  };
  const page = await renderPage();
  await settle();
  expect(getSnapshot.mock.calls.map(([id]) => id)).toEqual(['run_a', 'run_b']);
  const table = page.querySelector('table[aria-label="3 attempts"]');
  const refused = table?.querySelector('tbody tr');
  expect(refused?.textContent).toContain('model-2');
  expect(refused?.textContent).toContain('The setup command was refused.');
  expect(refused?.textContent).toContain('No file diff');
  expect(refused?.textContent).toContain('No checks ran');
  expect(refused?.querySelector('a')).toBeNull();
  expect(table?.querySelectorAll('tbody tr')).toHaveLength(3);
});
it.each([
  ['project_a', '/projects/project_a'],
  [null, '/projects'],
])(
  'routes home using the verified comparison project (%s), not the previously opened project',
  async (projectId, href) => {
    fixture.search = { runs: 'run_a,run_b' };
    fixture.entry = { group: null, projectId };
    fixture.services = {
      transport: {
        listRuns: async () => [],
        getRunDefinition: async () => null,
        getSnapshot: async (runId: string) => ({
          projection: projectionWith({ runId, status: 'succeeded' }),
        }),
      },
      repository: {},
    };
    const page = await renderPage();
    await settle();
    expect(page.querySelector('h2 + a')?.getAttribute('href')).toBe(href);
    expect(page.querySelector('h2 + a')?.textContent).toBe(
      projectId ? messages.Compare.back : 'Choose a project',
    );
  },
);

it('keeps a manually picked interrupted run and its evidence when a confirmed successor finishes on a different tree', async () => {
  fixture.search = { runs: 'base,source' };
  const decision = {
    sourceRunId: 'source',
    trigger: 'server_restart',
    status: 'continued',
    successorRunId: 'successor',
    mode: 'fresh',
  } as const;
  const statuses = {
    base: 'succeeded',
    source: 'interrupted',
    successor: 'succeeded',
    fork: 'succeeded',
  } as const;
  const snapshots = vi.fn(async (id: keyof typeof statuses) => ({
    seq: 10,
    projection: projectionWith({
      runId: id,
      status: statuses[id],
      ...(id === 'source'
        ? { recovery: decision }
        : id === 'successor'
          ? { recoveryOf: { sourceRunId: 'source', mode: 'fresh' } }
          : {}),
    }),
  }));
  const bundles = vi.fn(async (_session: string, id: string) =>
    resultBundle({
      runId: id,
      changes: {
        kind: 'snapshot',
        from: 'a'.repeat(40),
        to: (id === 'source' ? 'b' : 'c').repeat(40),
        files: [changed(id + '-only.ts', 'modified')],
      },
      checks: [
        bundleCheck('Lint', id === 'source' ? 'fail' : 'pass', {
          tree: (id === 'source' ? 'b' : 'c').repeat(40),
        }),
      ],
    }),
  );
  fixture.services = {
    transport: {
      getSnapshot: snapshots,
      getRunDefinition: async () => linearCorral(['writer']),
      listRuns: async () =>
        Object.entries(statuses).map(([runId, status]) => ({
          runId,
          status,
          corralId: 'c',
          sessionId: 'conversation',
          projectId: 'project_current',
          startedAt: '2026-11-01T00:00:00Z',
        })),
    },
    repository: {
      getSession: async () => ({
        sessionId: 'conversation',
        title: 'Comparison fixture',
        entries: [],
      }),
    },
    workspaces: {
      runResultBundle: bundles,
      binding: async () => ({ verifyCommands: [{ id: 'command_Lint', name: 'Lint' }] }),
    },
  };
  const view = await renderPage();
  expect(
    [...view.querySelectorAll('[data-attempt]')].map((e) => e.getAttribute('data-attempt')),
  ).toContain('source');
  const row = view.querySelector('[data-attempt="source"]')!;
  const continued = row.querySelector('a[href*="successor"]');
  expect(continued?.textContent).toContain('Continued run: Completed');
  expect(row.textContent).toContain('Interrupted');
  expect(view.querySelector('[data-attempt="successor"]')).toBeNull();
  expect(view.querySelector('[data-attempt="fork"]')).toBeNull();
  expect(view.querySelector('[data-evidence-run="source"]')?.textContent).toContain('bbbbbbb');
  expect(view.querySelector('[data-evidence-run="successor"]')).toBeNull();
  expect(view.querySelector('[data-part="changes"][data-run="source"]')?.textContent).toContain(
    'source-only.ts',
  );
  expect(view.querySelector('[data-part="check"][data-run="source"]')?.textContent).toContain(
    messages.Compare.verdict.fail,
  );
  expect(view.textContent).not.toContain('successor-only.ts');
  expect(bundles.mock.calls.some(([, id]) => id === 'successor')).toBe(false);
});

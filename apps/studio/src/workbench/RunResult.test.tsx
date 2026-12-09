// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { RunIntegrationRevert, RunResultBundle } from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { countsChangedFiles, RunResult, useRunResult } from './RunResult.tsx';
import { bundleCheck, planFile, resultBundle, wholeCopyPlan } from './runResult.fixture.ts';
import { CHECKS_CHANGED } from './workspaceEvents.ts';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
  }: {
    children?: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => <a href={`${to}?${new URLSearchParams(search).toString()}`}>{children}</a>,
}));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values ? `${namespace}.${key}${JSON.stringify(values)}` : `${namespace}.${key}`,
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const absent = () => new ApiError(404, 'TARGET_NOT_FOUND', 'none');

function server(bundle: () => Promise<RunResultBundle>) {
  return {
    runResultBundle: vi.fn(bundle),
    wholeCopyPlan: vi.fn(async () => wholeCopyPlan([planFile('src/app.ts')])),
    runIntegration: vi.fn(async () => Promise.reject(absent())),
    runIntegrationRevert: vi.fn<() => Promise<RunIntegrationRevert>>(async () =>
      Promise.reject(absent()),
    ),
    proofCaptureImageUrl: (_sessionId: string, captureId: string) => `/capture/${captureId}`,
  };
}

function Ended({
  onOpenBrief,
  onOpenPanel,
  held,
}: {
  onOpenBrief: () => void;
  onOpenPanel: (panel: 'checks' | 'changes') => void;
  held: boolean;
}) {
  const result = useRunResult('session', 'run_2', 'succeeded');
  return (
    <div data-counts-files={String(countsChangedFiles(result))}>
      <RunResult
        result={result}
        sessionId="session"
        runId="run_2"
        held={held}
        runNumber={() => 2}
        onOpenBrief={onOpenBrief}
        onOpenPanel={onOpenPanel}
      />
    </div>
  );
}

async function mount(
  workspaces: ReturnType<typeof server>,
  onOpenBrief = vi.fn(),
  { held = false, onOpenPanel = vi.fn() } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.services = { workspaces };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(<Ended onOpenBrief={onOpenBrief} onOpenPanel={onOpenPanel} held={held} />),
  );
  await act(async () => {});
  return { container, onOpenBrief, onOpenPanel };
}

const countsFiles = (view: HTMLElement) =>
  view.querySelector('[data-counts-files]')?.getAttribute('data-counts-files');
const line = (view: HTMLElement) =>
  view.querySelector<HTMLButtonElement>('[data-testid="run-result-line"]');
const open = async (view: HTMLElement) => {
  await act(async () => line(view)?.click());
  await act(async () => {});
};

it('says a finished run’s result in one line and reads no plan until the person opens it', async () => {
  const workspaces = server(async () =>
    resultBundle({
      checks: [bundleCheck('lint', 'pass'), bundleCheck('unit', 'fail')],
      criteria: {
        rows: [
          {
            index: 1,
            text: 'Be brief.',
            reviewFindings: [
              {
                runId: 'run_2',
                executionId: 'e',
                round: 1,
                text: 'Too long',
                severity: 'required',
              },
            ],
            counterFindings: [],
            linkedChecks: [],
          },
        ],
        latestVerdict: 'revise',
        versionId: null,
        candidateVersionId: null,
      },
    }),
  );
  const { container, onOpenBrief } = await mount(workspaces);
  expect(line(container)?.textContent).toBe(
    'Workbench.changeCount{"count":2}+42 −7·RunResult.checks.fail{"count":1}·Criteria.last{"verdict":"Artifact.verdict.revise"}',
  );
  expect(line(container)?.getAttribute('aria-expanded')).toBe('false');
  expect(workspaces.wholeCopyPlan).not.toHaveBeenCalled();
  expect(countsFiles(container)).toBe('true');
  expect(container.querySelector('[data-testid="run-result-files"]')).toBeNull();

  await open(container);
  expect(line(container)?.getAttribute('aria-expanded')).toBe('true');
  const files = [...container.querySelectorAll('[data-testid="run-result-files"] a')];
  expect(files.map((file) => file.getAttribute('href'))).toEqual([
    '/sessions/$sessionId/review?scope=run&runId=run_2&file=src%2Fnotes%2Fsummary.md',
    '/sessions/$sessionId/review?scope=run&runId=run_2&file=src%2Fapp.ts',
  ]);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-checks"] li')].map(
      (check) => check.textContent,
    ),
  ).toEqual(['lintRunResult.tone.pass', 'unitRunResult.tone.fail']);
  expect(container.querySelector('[data-testid="run-result-criteria"]')?.textContent).toBe(
    '1.Be brief.RunResult.required{"count":1}',
  );
  expect(container.querySelector('[data-testid="apply-original"]')?.textContent).toBe(
    'RunResult.apply{"count":1}',
  );
  await act(async () =>
    container.querySelector<HTMLElement>('[data-testid="run-result-brief"]')?.click(),
  );
  expect(onOpenBrief).toHaveBeenCalledOnce();
});

it('draws nothing for a run that had no folder and left no record', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({ source: 'none', changes: { kind: 'unavailable', reason: 'no_workspace' } }),
    ),
  );
  expect(container.textContent).toBe('');
});

it('draws nothing while the run has not ended on the server', async () => {
  const { container } = await mount(
    server(async () => Promise.reject(new ApiError(409, 'RUN_ALREADY_ACTIVE', 'active'))),
  );
  expect(container.textContent).toBe('');
});

it('says a failed read once and reads again on Try again', async () => {
  const workspaces = server(async () => resultBundle());
  workspaces.runResultBundle.mockRejectedValueOnce(new ApiError(503, 'STORAGE_UNAVAILABLE', 'x'));
  const { container } = await mount(workspaces);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('RunResult.readFailed');
  await act(async () => container.querySelector('button')?.click());
  await act(async () => {});
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(line(container)).not.toBeNull();
});

it('lists what a direct-folder run’s commands were seen to change, and offers no apply', async () => {
  const workspaces = server(async () =>
    resultBundle({
      source: 'direct',
      changes: {
        kind: 'direct_commands',
        files: [
          { path: 'made.txt', before: null, after: { mode: '100644', oid: 'a'.repeat(40) } },
          {
            path: 'gone.txt',
            before: { mode: '100644', oid: 'b'.repeat(40) },
            after: null,
          },
        ],
        incomplete: true,
      },
    }),
  );
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toBe('Workbench.changeCount{"count":2}·Sessions.notChecked');
  expect(countsFiles(container)).toBe('false');
  await open(container);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-files"] li')].map(
      (file) => file.textContent,
    ),
  ).toEqual(['AFiles.status.addedmade.txt', 'DFiles.status.deletedgone.txt']);
  expect(container.querySelector('[data-testid="run-result-files"] a')).toBeNull();
  expect(container.textContent).toContain('RunResult.direct RunResult.incomplete');
  expect(container.querySelector('[data-testid="run-apply"]')).toBeNull();
  expect(workspaces.wholeCopyPlan).not.toHaveBeenCalled();
});

it('offers no apply to the original from a PR review worktree, and says so', async () => {
  const workspaces = server(async () => resultBundle({ source: 'pr_review' }));
  const { container } = await mount(workspaces);
  await open(container);
  expect(container.querySelector('[data-testid="run-apply"]')).toBeNull();
  expect(container.textContent).toContain('RunResult.review');
  expect(workspaces.wholeCopyPlan).not.toHaveBeenCalled();
});

it('says once why a run’s changes cannot be read, instead of calling them none', async () => {
  const workspaces = server(async () =>
    resultBundle({ changes: { kind: 'unavailable', reason: 'copy_replaced' } }),
  );
  workspaces.wholeCopyPlan.mockRejectedValue(
    new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason: 'copy_changed' }),
  );
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toBe('RunResult.unread·Sessions.notChecked');
  await open(container);
  expect(container.textContent).toContain('RunResult.unavailable.copy_replaced');
  expect(container.textContent).not.toContain('RunResult.planGone');
});

it('reads the line again when a check ends, without the screen being opened again', async () => {
  const checks: RunResultBundle['checks'] = [];
  const workspaces = server(async () => resultBundle({ checks: [...checks] }));
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toContain('Sessions.notChecked');
  checks.push(bundleCheck('lint', 'pass'));
  await act(async () => {
    window.dispatchEvent(new Event(CHECKS_CHANGED));
  });
  await act(async () => {});
  expect(line(container)?.textContent).toContain('RunResult.checks.pass{"count":1}');
  expect(line(container)?.textContent).not.toContain('Sessions.notChecked');
});

it('does not call an apply that was reverted applied', async () => {
  const workspaces = server(async () =>
    resultBundle({
      integrations: [
        { operationId: 'cmd_1', runId: 'run_2', state: 'applied', revert: { state: 'reverted' } },
      ],
    }),
  );
  // The summary takes the revert from the result itself, whatever its receipt read says.
  const { container } = await mount(workspaces);
  expect(container.querySelector('[data-testid="run-result-applied"]')?.textContent).toBe(
    'RunResult.state.revert_reverted',
  );
});

it('keeps a long list of files to the first eight until asked for the rest', async () => {
  const many = Array.from({ length: 11 }, (_, index) => ({
    path: `src/file-${index}.ts`,
    status: 'modified' as const,
    additions: 1,
    deletions: 0,
    binary: false,
    beforeBlob: null,
    afterBlob: null,
    provenance: 'managed_agent' as const,
  }));
  const { container } = await mount(
    server(async () =>
      resultBundle({ changes: { kind: 'snapshot', from: 'a', to: 'b', files: many } }),
    ),
  );
  await open(container);
  const rows = () => container.querySelectorAll('[data-testid="run-result-files"] li').length;
  expect(rows()).toBe(8);
  const more = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('RunResult.more{"count":3}'),
  );
  await act(async () => more?.click());
  expect(rows()).toBe(11);
});

const point: RunResultBundle['restorePoint'] = {
  checkpointId: 'before',
  manifestHash: 'b'.repeat(64),
  target: 'working_copy',
  latestRestore: null,
};
const restores = (view: HTMLElement) => view.querySelectorAll('[data-testid="run-restore"]');

it('offers going back to before the run once, inside the opened result, under the run’s name', async () => {
  const planCheckpointRestore = vi.fn(async () => ({
    target: 'working_copy',
    checkpointId: 'before',
    manifestHash: 'b'.repeat(64),
    expectedTree: 'c'.repeat(40),
    targetTree: 'a'.repeat(40),
    files: [{ path: 'src/app.ts', status: 'M' }],
  }));
  const workspaces = {
    ...server(async () => resultBundle({ restorePoint: point })),
    planCheckpointRestore,
  };
  const { container } = await mount(workspaces);
  expect(restores(container)).toHaveLength(0);
  await open(container);
  expect(restores(container)).toHaveLength(1);
  expect(workspaces.runResultBundle).toHaveBeenCalledTimes(1);
  await act(async () => (restores(container)[0] as HTMLButtonElement).click());
  expect(planCheckpointRestore).toHaveBeenCalledExactlyOnceWith(
    'session',
    'before',
    'b'.repeat(64),
  );
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
    'Checkpoints.run.title{"run":"Sessions.runNumber{\\"number\\":2}"}',
  );
});

it.each([
  ['a run that changed no file', { restorePoint: point }, 'none', false],
  ['a run whose record cannot be proven', { restorePoint: point }, 'unavailable', false],
  ['a run without a restore point', { restorePoint: null }, 'files', false],
  ['a run of a conversation that is still working', { restorePoint: point }, 'files', true],
] as const)('%s offers no going back', async (_name, part, changes, held) => {
  const whole = resultBundle(part);
  const workspaces = server(async () => ({
    ...whole,
    changes:
      changes === 'unavailable'
        ? { kind: 'unavailable', reason: 'copy_replaced' }
        : changes === 'none' && whole.changes.kind === 'snapshot'
          ? { ...whole.changes, files: [] }
          : whole.changes,
  }));
  const { container } = await mount(workspaces, vi.fn(), { held });
  await open(container);
  expect(line(container)).not.toBeNull();
  expect(restores(container)).toHaveLength(0);
});

const proposal = (
  proposalId: string,
  state: RunResultBundle['proposals'][number]['state'],
): RunResultBundle['proposals'][number] => ({
  proposalId,
  executionId: 'execution_1',
  title: `Fix ${proposalId}`,
  hash: 'c'.repeat(64),
  state,
});
const review = (
  more: Partial<NonNullable<RunResultBundle['sessionReview']>> = {},
): RunResultBundle['sessionReview'] => ({
  check: null,
  integration: null,
  pullRequest: null,
  ...more,
});

it('carries what left Needs you: proposals waiting and the conversation’s review records that need a hand', async () => {
  const onOpenPanel = vi.fn();
  const { container } = await mount(
    server(async () =>
      resultBundle({
        proposals: [proposal('p1', 'pending'), proposal('p2', 'applied')],
        sessionReview: review({
          check: { verificationId: 'v', name: 'e2e', tree: 'a'.repeat(40), state: 'failed' },
          integration: { integrationId: 'i', state: 'partial' },
          pullRequest: { number: 12, headSha: 'h', url: 'https://x/12', reason: 'remarks' },
        }),
      }),
    ),
    vi.fn(),
    { onOpenPanel },
  );
  expect(line(container)?.textContent).toBe(
    [
      'Workbench.changeCount{"count":2}+42 −7',
      'RunResult.proposals{"count":1}',
      'RunResult.manualFailed{"name":"e2e"}',
      'RunResult.reviewApply.partial',
      'RunResult.pullRequest.remarks{"number":12}',
    ].join('·'),
  );
  await open(container);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-proposals"] a')].map((row) => [
      row.textContent,
      row.getAttribute('href'),
    ]),
  ).toEqual([
    ['Fix p1LspProposals.states.pending', '/sessions/$sessionId/review?'],
    ['Fix p2LspProposals.states.applied', '/sessions/$sessionId/review?'],
  ]);
  const records = [
    ...container.querySelectorAll<HTMLElement>('[data-testid="run-result-conversation"] li > *'),
  ];
  expect(records.map((row) => row.textContent)).toEqual([
    'RunResult.conversation.check{"name":"e2e"}RunResult.tone.fail',
    'RunResult.reviewApply.partial',
    'RunResult.pullRequest.remarks{"number":12}',
  ]);
  expect(records[1]?.getAttribute('href')).toBe('/sessions/$sessionId/review?');
  await act(async () => records[0]?.click());
  await act(async () => records[2]?.click());
  expect(onOpenPanel.mock.calls).toEqual([['checks'], ['changes']]);
});

it('names a manual check once when it ran on the run’s final tree and the checks already list it', async () => {
  const manual = bundleCheck('notes', 'pass', { match: 'end_tree' });
  const { container } = await mount(
    server(async () =>
      resultBundle({
        checks: [manual],
        sessionReview: review({
          check: {
            verificationId: manual.verificationId,
            name: 'notes',
            tree: manual.tree,
            state: 'passed',
          },
          integration: { integrationId: 'i', state: 'partial' },
        }),
      }),
    ),
  );
  await open(container);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-checks"] li')].map(
      (check) => check.textContent,
    ),
  ).toEqual(['notesRunResult.tone.pass']);
  expect(
    [
      ...container.querySelectorAll<HTMLElement>('[data-testid="run-result-conversation"] li > *'),
    ].map((row) => row.textContent),
  ).toEqual(['RunResult.reviewApply.partial']);
});

it('draws a line for a run without a folder when the conversation’s review needs a hand, and none when it does not', async () => {
  const quiet = {
    source: 'none',
    changes: { kind: 'unavailable', reason: 'no_workspace' },
  } as const;
  const calm = await mount(
    server(async () =>
      resultBundle({
        ...quiet,
        sessionReview: review({
          check: { verificationId: 'v', name: 'lint', tree: 'a'.repeat(40), state: 'passed' },
          integration: { integrationId: 'i', state: 'applied' },
          pullRequest: { number: 3, headSha: 'h', url: 'https://x/3', reason: null },
        }),
      }),
    ),
  );
  expect(calm.container.textContent).toBe('');
  const waiting = await mount(
    server(async () =>
      resultBundle({
        ...quiet,
        sessionReview: review({
          pullRequest: { number: 3, headSha: 'h', url: 'https://x/3', reason: 'review' },
        }),
      }),
    ),
  );
  expect(line(waiting.container)?.textContent).toBe('RunResult.pullRequest.review{"number":3}');
  await open(waiting.container);
  expect(
    waiting.container.querySelector('[data-testid="run-result-conversation"]')?.textContent,
  ).toBe('RunResult.pullRequest.review{"number":3}');
});

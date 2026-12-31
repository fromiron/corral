// @vitest-environment jsdom
import { ApiError, type WorkspaceBindingView } from '@corral/client';
import type {
  ObservedRunCommand,
  RunIntegrationRevert,
  RunResultBundle,
  WorkRequest,
} from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { orderScreen, pair } from '../pages/changes/brief/brief.fixture.tsx';
import type { BriefTarget } from './briefAnchor.ts';
import type { ReviewSearch } from './panels/routes.ts';
import { countsChangedFiles, RunResult, useRunResult } from './RunResult.tsx';
import { bundleCheck, planFile, resultBundle, wholeCopyPlan } from './runResult.fixture.ts';
import { useWorkOutcome, type WorkOutcome } from './session/WorkResponse.tsx';
import { CHECKS_CHANGED } from './workspaceEvents.ts';

const fixture = vi.hoisted(() => ({ services: {}, navigate: vi.fn() }));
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
  useNavigate: () => fixture.navigate,
}));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useLocale: () => 'en',
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        values ? `${namespace}.${key}${JSON.stringify(values)}` : `${namespace}.${key}`,
      { has: (key: string) => key.replace('reasons.', '') in messages.WorkResult.reasons },
    ),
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
  edit,
  onOpenBrief,
  onOpenPanel,
  onOpenChanges,
  onInspect,
  held,
  latest,
  outcome,
}: {
  outcome: WorkOutcome | null;
  edit: boolean;
  onOpenBrief: (target?: BriefTarget) => void;
  onOpenPanel: (panel: 'checks' | 'changes') => void;
  onOpenChanges: (review: ReviewSearch) => void;
  onInspect: () => void;
  held: boolean;
  latest: boolean;
}) {
  const result = useRunResult('session', 'run_2', 'succeeded');
  return (
    <div data-counts-files={String(countsChangedFiles(result))}>
      <RunResult
        edit={edit ? 'edit' : null}
        outcome={outcome}
        checksAbove={!!outcome}
        result={result}
        sessionId="session"
        runId="run_2"
        latest={latest}
        held={held}
        runNumber={() => 2}
        onOpenBrief={onOpenBrief}
        onOpenPanel={onOpenPanel}
        onInspect={onInspect}
        onOpenChanges={onOpenChanges}
      />
    </div>
  );
}

async function mount(
  workspaces: ReturnType<typeof server>,
  onOpenBrief = vi.fn(),
  {
    edit = false,
    held = false,
    latest = false,
    outcome = null as WorkOutcome | null,
    onInspect = vi.fn(),
    onOpenPanel = vi.fn(),
    onOpenChanges = vi.fn(),
    services = {} as Record<string, unknown>,
  } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.services = { workspaces, ...services };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <Ended
        edit={edit}
        onInspect={onInspect}
        onOpenBrief={onOpenBrief}
        onOpenPanel={onOpenPanel}
        onOpenChanges={onOpenChanges}
        latest={latest}
        held={held}
        outcome={outcome}
      />,
    ),
  );
  await act(async () => {});
  return { container, onOpenBrief, onOpenPanel, onOpenChanges };
}

const countsFiles = (view: HTMLElement) =>
  view.querySelector('[data-counts-files]')?.getAttribute('data-counts-files');
const line = (view: HTMLElement) =>
  view.querySelector<HTMLButtonElement>('[data-testid="run-result-line"]');
const open = async (view: HTMLElement) => {
  await act(async () => line(view)?.click());
  await act(async () => {});
};
const evaluated: NonNullable<RunResultBundle['verdict']> = {
  runStatus: 'succeeded',
  retriedBeforeSuccess: false,
  unresolvedToolFailures: 0,
  changedFilesCount: 2,
  checks: { kind: 'evaluated', passed: 1, evaluatedTotal: 1, unconfiguredSiblings: 0 },
  usageCompleteness: 'complete',
  evidenceAuthority: 'host_verified',
  nextAction: 'review_changes',
};
function reviewButton(view: HTMLElement) {
  const button = [...view.querySelectorAll('button')].find(
    (item) => item.textContent === 'RunVerdict.review',
  );
  if (!button) throw new Error('Missing review button');
  return button;
}

function reviewWorkspace() {
  const target = wholeCopyPlan([]).target;
  const bundle = resultBundle({
    target,
    verdict: evaluated,
    checks: [bundleCheck('lint', 'pass')],
  });
  return {
    ...server(async () => bundle),
    worktree: vi.fn(async () => ({ ...target, missing: false })),
    changes: vi.fn(async () => ({
      from: 'a'.repeat(40),
      to: 'b'.repeat(40),
      unavailable: null as string | null,
    })),
  };
}

it.each(['cancelled', 'interrupted'] as const)(
  'opens saved changes from an earlier %s answer without implying it finished',
  async (status) => {
    const bundle = resultBundle({
      status,
      target: wholeCopyPlan([]).target,
      verdict: { ...evaluated, runStatus: status },
    });
    if (bundle.changes.kind !== 'snapshot') throw new Error('Missing recorded comparison');
    const { container, onOpenChanges, onOpenBrief } = await mount(server(async () => bundle));
    const entry = container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]');
    if (!entry) throw new Error('Missing run evidence');
    await act(async () => entry.click());
    expect(onOpenChanges).toHaveBeenCalledExactlyOnceWith(
      { scope: 'run', runId: bundle.runId },
      expect.objectContaining({
        evidence: true,
        recorded: expect.objectContaining({ files: bundle.changes.files }),
      }),
    );
    expect(onOpenBrief).not.toHaveBeenCalled();
  },
);

it('checks the working copy before opening the latest answer’s Brief', async () => {
  const api = reviewWorkspace();
  const { container, onOpenBrief, onOpenChanges } = await mount(api, vi.fn(), { latest: true });
  const brief = container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]');
  if (!brief) throw new Error('Missing Brief action');
  api.changes.mockResolvedValueOnce({
    from: 'a'.repeat(40),
    to: 'c'.repeat(40),
    unavailable: null,
  });
  await act(async () => brief.click());
  expect(api.runResultBundle).toHaveBeenLastCalledWith('session', 'run_2', { scope: 'run' });
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'run', runId: 'run_2' },
    expect.objectContaining({
      notice: 'changed',
      evidence: true,
      checks: [bundleCheck('lint', 'pass')],
    }),
  );
  expect(onOpenBrief).not.toHaveBeenCalled();
  const target = wholeCopyPlan([]).target;
  api.worktree.mockResolvedValueOnce({
    ...target,
    missing: false,
    copyGeneration: target.copyGeneration + 1,
  });
  await act(async () => brief.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'session' },
    { sessionId: 'session', notice: 'replaced' },
  );
  expect(onOpenBrief).not.toHaveBeenCalled();
  await act(async () => brief.click());
  expect(onOpenBrief).toHaveBeenCalledExactlyOnceWith();
  expect(onOpenChanges).toHaveBeenCalledTimes(2);
});

it('hands the matching read-only comparison to the panel once and rechecks a changed copy on the next press', async () => {
  const target = wholeCopyPlan([]).target;
  const view = {
    sessionId: 'session',
    baseTree: 'a'.repeat(40),
    headTree: 'b'.repeat(40),
    details: {
      target,
      files: [{ path: 'src/app.ts' }],
      presentation: {
        provisional: false,
        run: { runId: 'run_2', status: 'succeeded', matches: true },
      },
    },
  };
  const api = { ...reviewWorkspace(), proofBrief: vi.fn(async () => view) };
  const { container, onOpenBrief, onOpenChanges } = await mount(api, vi.fn(), {
    latest: true,
    edit: true,
    services: { mode: 'server' },
  });
  const press = async () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]')?.click(),
    );
  expect(api.proofBrief).not.toHaveBeenCalled();
  await press();
  expect(api.proofBrief).toHaveBeenCalledExactlyOnceWith('session', 'en', {
    readOnly: true,
    includeDetails: true,
  });
  expect(api.changes).not.toHaveBeenCalled();
  const prepared = onOpenBrief.mock.calls[0]?.[0]?.prepared;
  expect(await prepared(api, 'session', 'en')).toBe(view);
  expect(prepared(api, 'session', 'en')).toBeUndefined();
  const replacement = { ...target, copyGeneration: target.copyGeneration + 1 };
  api.proofBrief.mockResolvedValueOnce({
    ...view,
    details: { ...view.details, target: replacement },
  });
  api.worktree.mockResolvedValueOnce({ ...replacement, missing: false });
  await press();
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'session' },
    { sessionId: 'session', notice: 'replaced' },
  );
  const later = 'c'.repeat(40);
  api.proofBrief.mockResolvedValueOnce({ ...view, headTree: later });
  api.changes.mockResolvedValueOnce({ from: view.baseTree, to: later, unavailable: null });
  await press();
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'run', runId: 'run_2' },
    expect.objectContaining({ notice: 'changed', evidence: true }),
  );
  expect(onOpenBrief).toHaveBeenCalledTimes(1);
});

it('compares the files on press, forgets a later edit once restored and names earlier changes separately', async () => {
  const api = reviewWorkspace();
  const { container, onOpenChanges } = await mount(api);
  expect(api.changes).not.toHaveBeenCalled();
  expect(api.worktree).not.toHaveBeenCalled();
  const button = reviewButton(container);
  const file = 'src/notes/summary.md';
  api.changes.mockResolvedValueOnce({
    from: 'a'.repeat(40),
    to: 'c'.repeat(40),
    unavailable: null,
  });
  await act(async () => button.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'run', runId: 'run_2', file },
    expect.objectContaining({ notice: 'changed', checks: [bundleCheck('lint', 'pass')] }),
  );
  await act(async () => button.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'session', file },
    expect.objectContaining({ notice: null }),
  );
  api.changes.mockResolvedValueOnce({
    from: 'd'.repeat(40),
    to: 'b'.repeat(40),
    unavailable: null,
  });
  await act(async () => button.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    { scope: 'session', file },
    expect.objectContaining({ notice: 'earlier' }),
  );
  expect(api.wholeCopyPlan).not.toHaveBeenCalled();
});

it.each(['replaced', 'missing', 'lookup', 'unknownTree', 'differentTarget'] as const)(
  'opens the current conversation without the old file when comparison is unavailable (%s)',
  async (cause) => {
    const api = reviewWorkspace();
    const { container, onOpenChanges } = await mount(api);
    if (cause === 'replaced')
      api.worktree.mockResolvedValueOnce({
        ...wholeCopyPlan([]).target,
        copyGeneration: 2,
        missing: false,
      });
    if (cause === 'missing')
      api.runResultBundle.mockResolvedValueOnce(
        resultBundle({
          target: wholeCopyPlan([]).target,
          changes: { kind: 'unavailable', reason: 'snapshot_missing' },
        }),
      );
    if (cause === 'lookup') api.changes.mockRejectedValueOnce(new Error('offline'));
    if (cause === 'unknownTree')
      api.changes.mockResolvedValueOnce({ from: '', to: '', unavailable: 'snapshot_missing' });
    if (cause === 'differentTarget')
      api.runResultBundle.mockResolvedValueOnce(
        resultBundle({ target: { ...wholeCopyPlan([]).target, bindingId: 'another' } }),
      );
    await act(async () => reviewButton(container).click());
    expect(onOpenChanges).toHaveBeenCalledExactlyOnceWith(
      { scope: 'session' },
      expect.objectContaining({ notice: cause === 'replaced' ? 'replaced' : 'unknown' }),
    );
  },
);

it('still offers the current changes after an answer reloads without its end record', async () => {
  const api = reviewWorkspace();
  api.runResultBundle.mockResolvedValue(
    resultBundle({
      target: wholeCopyPlan([]).target,
      verdict: { ...evaluated, nextAction: 'none', changedFilesCount: null },
      changes: { kind: 'unavailable', reason: 'snapshot_missing' },
    }),
  );
  const { container, onOpenChanges } = await mount(api);
  await act(async () => reviewButton(container).click());
  expect(onOpenChanges).toHaveBeenCalledExactlyOnceWith(
    { scope: 'session' },
    expect.objectContaining({ notice: 'unknown' }),
  );
});

it('keeps the same review control busy, ignores repeats and never opens a late result over another action', async () => {
  const api = reviewWorkspace();
  const { container, onOpenChanges } = await mount(api);
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.changes>>>();
  api.changes.mockReturnValueOnce(pending.promise);
  const button = reviewButton(container);
  button.focus();
  await act(async () => button.click());
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(reviewButton(container)).toBe(button);
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  expect(api.changes).toHaveBeenCalledTimes(1);
  await open(container);
  const file = fileRows(container)[1];
  if (!file) throw new Error('Missing second file');
  file.focus();
  await act(async () => file.click());
  await act(async () =>
    pending.resolve({ from: 'a'.repeat(40), to: 'b'.repeat(40), unavailable: null }),
  );
  expect(onOpenChanges).toHaveBeenCalledExactlyOnceWith({
    scope: 'run',
    runId: 'run_2',
    file: 'src/app.ts',
  });
  expect(button.getAttribute('aria-busy')).not.toBe('true');
});

it.each(['direct', 'pr_review'] as const)(
  'keeps %s review on this run without comparing the worktree',
  async (source) => {
    const api = reviewWorkspace();
    api.runResultBundle.mockResolvedValue(resultBundle({ source, verdict: evaluated }));
    const { container, onOpenChanges } = await mount(api);
    await act(async () => reviewButton(container).click());
    expect(onOpenChanges).toHaveBeenCalledExactlyOnceWith({ scope: 'run', runId: 'run_2' });
    expect(api.changes).not.toHaveBeenCalled();
  },
);
it.each(['no_workspace', 'no_command', 'unchanged'] as const)(
  'skips the duplicate success footer on a plain answer with %s',
  async (reason) => {
    const bundle = resultBundle({
      changes:
        reason === 'unchanged'
          ? { kind: 'snapshot', from: 'a'.repeat(40), to: 'a'.repeat(40), files: [] }
          : { kind: 'unavailable', reason },
      verdict: {
        ...evaluated,
        checks: { kind: 'unconfigured' },
        changedFilesCount: 0,
        nextAction: 'none',
      },
    });
    const { container } = await mount(server(async () => bundle));
    expect(line(container)).toBeNull();
  },
);
const earlier = bundleCheck('payment', 'pass', {
  verificationId: 'earlier',
  matchesFinalTree: false,
  tree: 'a'.repeat(40),
  qualifiesForRunEnd: false,
});
it.each(['review_changes', 'inspect_failure'] as const)(
  'offers one inspection action after expanding %s',
  async (nextAction) => {
    const onInspect = vi.fn();
    const { container } = await mount(
      server(async () => resultBundle({ verdict: { ...evaluated, nextAction } })),
      vi.fn(),
      { onInspect },
    );
    const actions = () =>
      [...container.querySelectorAll('button')].filter((button) =>
        ['SessionPanel.trace', 'RunSummary.inspectFailure'].includes(button.textContent ?? ''),
      );
    expect(actions()).toHaveLength(nextAction === 'inspect_failure' ? 1 : 0);
    await open(container);
    expect(actions()).toHaveLength(1);
    await act(async () => actions()[0]?.click());
    expect(onInspect).toHaveBeenCalledTimes(1);
  },
);

it.each([
  ['not_run', 'notRun', 'simulated'],
  ['unconfigured', 'unconfigured', 'unobserved'],
] as const)(
  'keeps %s checks and %s evidence separate from run success',
  async (kind, label, observation) => {
    const bundle = resultBundle({
      verdict: {
        ...evaluated,
        checks: { kind },
        usageCompleteness: observation === 'simulated' ? 'simulated' : 'partial_unreported',
      },
    });
    if (observation === 'unobserved') bundle.observation.modelRequests = { level: 'unobserved' };
    const { container } = await mount(server(async () => bundle));
    expect(line(container)?.textContent).toContain(`RunVerdict.${label}`);
    expect(line(container)?.textContent).toContain(`RunVerdict.${observation}`);
    expect(line(container)?.textContent).not.toContain('RunVerdict.passed');
  },
);

it('separates older-only checks from checks on the end tree and leaves the comparison closed', async () => {
  const workspaces = {
    ...server(async () =>
      resultBundle({ verdict: evaluated, checks: [earlier, bundleCheck('lint', 'pass')] }),
    ),
    changesSinceCheck: vi.fn(),
  };
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toContain('RunVerdict.earlierOnly{"count":1}');
  expect(line(container)?.textContent).not.toContain('RunVerdict.passed');
  expect(container.textContent).toContain('RunVerdict.sinceCheck');
  expect(workspaces.changesSinceCheck).not.toHaveBeenCalled();
});
it('retains the earlier comparison when the final check of the same command cannot start', async () => {
  const workspaces = {
    ...server(async () =>
      resultBundle({
        verdict: { ...evaluated, checks: { kind: 'not_run', unconfirmed: 1 } },
        checks: [earlier],
        checkQueue: [skipped('payment', 'untrusted_content')],
      }),
    ),
    changesSinceCheck: vi.fn(),
  };
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toContain('RunVerdict.earlierOnly{"count":1}');
  expect(line(container)?.textContent).toContain('RunResult.checks.unconfirmed{"count":1}');
  expect(container.textContent).toContain('RunVerdict.sinceCheck');
});
it('a later check of the same command on the end tree replaces the earlier-only warning', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({ verdict: evaluated, checks: [earlier, bundleCheck('payment', 'pass')] }),
    ),
  );
  expect(line(container)?.textContent).toContain('RunVerdict.passed');
  expect(container.textContent).not.toContain('RunVerdict.sinceCheck');
  expect(container.textContent).not.toContain('RunVerdict.earlierOnly');
});
it('keeps a cancelled recheck visible even though the last completed check passed', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: evaluated,
        checks: [
          bundleCheck('payment', 'pass'),
          bundleCheck('payment', 'not_evaluated', { state: 'cancelled', verificationId: 'again' }),
        ],
      }),
    ),
  );
  expect(line(container)?.textContent).toContain(
    'RunResult.checks.unconfirmed{"count":1} — payment: CheckQueue.reason.cancelled',
  );
  expect(line(container)?.textContent).not.toContain('RunVerdict.passed');
});
it('names a missing command once, on the result line, and says which check was skipped', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: { ...evaluated, checks: { kind: 'not_run' } },
        checkQueue: [
          {
            commandId: 'unit',
            name: 'Unit',
            state: 'skipped',
            reason: 'command_not_found',
            missingCommand: 'node',
            attempts: 0,
          },
        ],
      }),
    ),
  );
  expect(line(container)?.textContent).toContain(
    'RunResult.checks.unconfirmed{"count":1} — Unit: CheckQueue.commandMissing{"command":"node"}',
  );
  await open(container);
  expect(container.querySelector('[data-testid="run-result-checks"]')?.textContent).toContain(
    'CheckQueue.reason.command_not_found',
  );
  expect(container.textContent?.match(/node/g)).toHaveLength(1);
});

const skipped = (
  name: string,
  reason: RunResultBundle['checkQueue'][number]['reason'],
): RunResultBundle['checkQueue'][number] => ({
  commandId: `command_${name}`,
  name,
  state: 'skipped',
  reason,
  attempts: 1,
});

it('preserves incomplete checks alongside passes and failures in a result without a verdict', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        checks: [bundleCheck('lint', 'pass'), bundleCheck('build', 'fail')],
        checkQueue: [skipped('unit', null)],
      }),
    ),
  );
  const summary = line(container)?.textContent;
  expect.soft(summary).toContain('RunResult.checks.fail{"count":1}');
  expect.soft(summary).toContain('RunResult.checks.unconfirmed{"count":1} — unit');
  expect.soft(summary).toContain('RunResult.checks.pass{"count":1}');
  await open(container);
  expect(container.querySelector('[data-testid="run-result-checks"]')?.textContent).toContain(
    'unitCompare.verdict.none',
  );
});

it('says beside a pass that another check never started, and why', async () => {
  const { container, onOpenPanel } = await mount(
    server(async () =>
      resultBundle({
        verdict: evaluated,
        checks: [bundleCheck('lint', 'pass')],
        checkQueue: [skipped('unit', 'start_failed'), skipped('types', 'untrusted_content')],
      }),
    ),
  );
  const said = line(container);
  expect(said?.textContent).toContain('RunResult.checks.pass{"count":1}');
  expect(said?.textContent).not.toContain('RunVerdict.passed');
  expect(said?.querySelector('.text-warning')?.textContent).toBe(
    ' · RunResult.checks.unconfirmed{"count":2} — unit: CheckQueue.reason.start_failed +1',
  );
  const show = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'RunVerdict.openChecks',
  );
  await act(async () => show?.click());
  expect(onOpenPanel).toHaveBeenCalledWith('checks');
  await open(container);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-checks"] li')].map(
      (check) => check.textContent,
    ),
  ).toEqual([
    'lintRunResult.tone.pass',
    'unitCheckQueue.skipped{"reason":"CheckQueue.reason.start_failed"}',
    'typesCheckQueue.skipped{"reason":"CheckQueue.reason.untrusted_content"}',
  ]);
});

it('says why a recorded check has no verdict on the line and in the list, never as a failure', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: { ...evaluated, checks: { kind: 'not_run' } },
        checks: [
          bundleCheck('unit', 'inconclusive', { state: 'error', reason: 'runtime_unavailable' }),
          bundleCheck('perf', 'inconclusive', {
            state: 'error',
            reason: 'timed_out',
            tree: 'c'.repeat(40),
            matchesFinalTree: false,
          }),
        ],
      }),
    ),
  );
  expect(line(container)?.querySelector('.text-warning')?.textContent).toContain(
    'unit: CheckQueue.reason.runtime_unavailable',
  );
  await open(container);
  const list = container.querySelector('[data-testid="run-result-checks"]');
  expect([...(list?.querySelectorAll('li') ?? [])].map((item) => item.textContent)).toEqual([
    'unitCheckQueue.reason.runtime_unavailable',
    'perfCheckQueue.reason.timed_outRunResult.earlier',
  ]);
  expect(list?.querySelector('.text-destructive')).toBeNull();
});

it('says why a request could not verify its check, once', async () => {
  const outcomeOf = (reason: string, bundled: boolean) => {
    const work = {
      runIds: ['run_2'],
      reason,
      checks: [
        {
          runId: 'run_2',
          commandId: 'command_unit',
          verificationId: 'verification_unit',
          name: 'unit',
          verdict: 'unverified',
          reason,
        },
      ],
    } as unknown as WorkRequest;
    const run = {
      runId: 'run_2',
      status: 'succeeded',
      work: { phase: 'unverified' },
    } as unknown as RunSummary;
    let outcome: WorkOutcome | null = null;
    function Read() {
      outcome = useWorkOutcome({
        run,
        current: { work, failed: false, retry() {} },
        ...(bundled
          ? {
              bundle: resultBundle({
                checks: [
                  bundleCheck('unit', 'inconclusive', {
                    state: 'error',
                    reason: reason as 'setup_failed',
                  }),
                ],
              }),
            }
          : {}),
        onRun() {},
        onChecks() {},
        onRevise: undefined,
      });
      return null;
    }
    renderToStaticMarkup(<Read />);
    const { note, details } = outcome as unknown as WorkOutcome;
    return {
      note: renderToStaticMarkup(<>{note}</>),
      details: renderToStaticMarkup(<>{details}</>),
    };
  };
  const setup = outcomeOf('setup_failed', false);
  expect(setup.note).toContain('unit: CheckQueue.reason.setup_failed');
  expect(setup.details).toContain('CheckQueue.reason.setup_failed');
  expect(outcomeOf('timed_out', false).note).toContain('WorkResult.reasons.timed_out');
  expect(outcomeOf('timed_out', true).note).toContain('unit: CheckQueue.reason.timed_out');
  expect(outcomeOf('timed_out', true).note).not.toContain('WorkResult.reasons.timed_out');
  const moved = outcomeOf('target_changed', false);
  expect(moved.note).toContain('WorkResult.reasons.target_changed');
  expect(moved.details).not.toContain('CheckQueue.reason.target_changed');
  const changed = outcomeOf('target_changed', true);
  expect(changed.details).toContain('CheckQueue.reason.target_changed');
  expect(changed.note).not.toContain('WorkResult.reasons.target_changed');
  const earlier = outcomeOf('checked_earlier_tree', false);
  expect(earlier.note).toContain('WorkResult.reasons.checked_earlier_tree');
  expect(earlier.details).toContain('CheckQueue.reason.checked_earlier_tree');
  expect(outcomeOf('setup_changed_tree', false).details).toContain(
    'CheckQueue.reason.setup_changed_tree',
  );
});

it('drops what was not confirmed once the same check passes on the same files', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: evaluated,
        checks: [bundleCheck('unit', 'pass')],
        checkQueue: [skipped('unit', 'start_failed')],
      }),
    ),
  );
  expect(line(container)?.textContent).toContain('RunVerdict.passed');
  expect(line(container)?.textContent).not.toContain('unconfirmed');
});

it('keeps a check unconfirmed when only its earlier settings passed', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: { ...evaluated, checks: { kind: 'not_run' } },
        checks: [bundleCheck('unit', 'pass', { matchesQueue: false })],
        checkQueue: [skipped('unit', 'start_failed')],
      }),
    ),
  );
  expect(line(container)?.textContent).toContain('RunResult.checks.unconfirmed{"count":1}');
  expect(line(container)?.textContent).not.toContain('checks.pass');
  await open(container);
  const listed = container.querySelector('[data-testid="run-result-checks"]')?.textContent;
  expect(listed).toContain('unitRunResult.tone.passRunResult.earlierSettings');
  expect(listed).toContain('unitCheckQueue.skipped');
});

it('names a check that failed before the work without counting it as a failure', async () => {
  const lint = bundleCheck('lint', 'fail', { advisory: 'already_failing' });
  const read = async (checks: RunResultBundle['checks']) => {
    const verdict: typeof evaluated = {
      ...evaluated,
      checks: {
        kind: 'evaluated',
        passed: 1,
        evaluatedTotal: checks.length,
        unconfiguredSiblings: 0,
      },
    };
    return (await mount(server(async () => resultBundle({ verdict, checks })))).container;
  };
  const quiet = await read([bundleCheck('unit', 'pass'), lint]);
  const words = line(quiet)?.textContent;
  expect(words).toContain('RunResult.checks.pass{"count":1}');
  expect(words).toContain('MeetingsHandoff.checksAlreadyFailing: lint');
  expect(words).not.toContain('checks.fail');
  expect(line(quiet)?.querySelector('.text-warning')).toBeNull();
  expect(quiet.textContent).not.toContain('RunVerdict.openChecks');
  await open(quiet);
  const listed = quiet.querySelector('[data-testid="run-result-checks"]')?.textContent;
  expect(listed).toContain('lintMeetingsHandoff.checksAlreadyFailing');
  expect(listed).not.toContain('RunResult.tone.fail');

  const both = line(await read([bundleCheck('unit', 'fail'), lint]))?.textContent ?? '';
  expect(both).toContain('RunResult.checks.fail{"count":1}');
  expect(both.indexOf('checks.fail')).toBeLessThan(both.indexOf('checksAlreadyFailing'));
});

it.each([
  [
    'completed',
    ['pass', 'pass', 'before'],
    /RunResult\.checks\.pass\{"count":2\} · .*AlreadyFailing: lint$/,
  ],
  [
    'completed',
    ['before'],
    /WorkResult\.completed \S* ?MeetingsHandoff\.checksAlreadyFailing: lint$/,
  ],
  [
    'needs_revision',
    ['fail', 'before'],
    /unit WorkResult\.verdict\.fail · .*AlreadyFailing: lint$/,
  ],
] as const)(
  'tells the failures of %s work from a check that failed before it (%j)',
  async (phase, verdicts, words) => {
    const names = { pass: 'unit', fail: 'unit', before: 'lint' };
    const work = {
      runIds: ['run_2'],
      reason: phase === 'completed' ? undefined : 'checks_failed',
      checks: verdicts.map((verdict, index) => ({
        runId: 'run_2',
        commandId: `check_${index}`,
        name: names[verdict],
        verdict: verdict === 'pass' ? 'pass' : 'fail',
        ...(verdict === 'before' ? { advisory: 'already_failing' } : {}),
      })),
    } as unknown as WorkRequest;
    const run = { runId: 'run_2', status: 'succeeded', work: { phase } } as unknown as RunSummary;
    let outcome: WorkOutcome | null = null;
    function Read() {
      outcome = useWorkOutcome({
        run,
        current: { work, failed: false, retry() {} },
        onRun() {},
        onChecks() {},
        onRevise: undefined,
      });
      return null;
    }
    renderToStaticMarkup(<Read />);
    const { container } = await mount(
      server(() => Promise.reject(absent())),
      vi.fn(),
      { outcome },
    );
    expect(container.querySelector('[data-testid="run-outcome"] button')?.textContent).toMatch(
      words,
    );
  },
);

it.each(['cancelled', 'failed', 'waiting'] as const)(
  'keeps the completed condition separate from a %s recheck',
  async (state) => {
    const original = bundleCheck('Unit', 'pass');
    const work = {
      runIds: ['run_2'],
      checks: [{ ...original, runId: 'run_2' }],
    } as unknown as WorkRequest;
    const run = {
      runId: 'run_2',
      status: 'succeeded',
      work: { phase: 'completed' },
    } as unknown as RunSummary;
    const followUp =
      state === 'cancelled'
        ? bundleCheck('Unit', 'not_evaluated', { state, verificationId: 'again' })
        : bundleCheck('Unit', 'fail', { verificationId: 'again' });
    const bundle = resultBundle({
      checks: [original, followUp],
      checkQueue: state === 'waiting' ? [{ ...skipped('Unit', 'run_live'), state }] : [],
      verdict: evaluated,
    });
    let outcome: WorkOutcome | null = null;
    function Read() {
      outcome = useWorkOutcome({
        run,
        current: { work, failed: false, retry() {} },
        bundle,
        onRun() {},
        onChecks() {},
        onRevise: undefined,
      });
      return null;
    }
    renderToStaticMarkup(<Read />);
    const { container } = await mount(
      server(async () => bundle),
      vi.fn(),
      { outcome },
    );
    const words = line(container)?.textContent;
    expect(words).toContain('WorkResult.completed');
    expect(words).not.toContain('checkPassed');
    expect(words).toContain(
      {
        cancelled: 'CheckQueue.reason.cancelled',
        failed: 'ReviewEvidence.checkFailed{"name":"Unit"}',
        waiting: 'RunVerdict.queued{"completed":0,"total":1}',
      }[state],
    );
    await open(container);
    expect(container.querySelector('[aria-label="WorkResult.conditions"]')?.textContent).toContain(
      'WorkResult.verdict.pass',
    );
    const list = container.querySelector('[data-testid="run-result-checks"]');
    expect(list?.querySelectorAll('li')).toHaveLength(1);
    expect(list?.textContent).toContain(
      {
        cancelled: 'CheckQueue.reason.cancelled',
        failed: 'RunResult.tone.fail',
        waiting: 'RunResult.tone.waiting',
      }[state],
    );
  },
);

it('shows the waiting check instead of the previous failure in the expanded result', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        checks: [bundleCheck('Extra', 'fail')],
        checkQueue: [{ ...skipped('Extra', 'run_live'), state: 'waiting' }],
      }),
    ),
  );
  await open(container);
  const list = container.querySelector('[data-testid="run-result-checks"]');
  expect(list?.textContent).toContain('ExtraRunResult.tone.waiting');
  expect(list?.textContent).not.toContain('RunResult.tone.fail');
});

it('says that checks wait for their turn until one of them runs', async () => {
  const queued = (state: 'waiting' | 'running') => ({
    commandId: `command_${state}`,
    name: state,
    state,
    reason: state === 'waiting' ? ('run_live' as const) : null,
    attempts: 0,
  });
  const reading = async (checkQueue: ReturnType<typeof queued>[]) => {
    const checks = { kind: 'running' as const, completed: 0, total: checkQueue.length };
    const { container } = await mount(
      server(async () => resultBundle({ verdict: { ...evaluated, checks }, checkQueue })),
    );
    return line(container)?.textContent;
  };
  const waiting = await reading([queued('waiting')]);
  expect(waiting).toContain('RunVerdict.queued{"completed":0,"total":1}');
  expect(waiting).not.toContain('RunVerdict.running');
  const started = await reading([queued('waiting'), queued('running')]);
  expect(started).toContain('RunVerdict.running{"completed":0,"total":2}');
  expect(started).not.toContain('RunVerdict.queued');
});
it('never describes an unavailable end snapshot as changed since the check', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        verdict: { ...evaluated, checks: { kind: 'not_run' } },
        checks: [earlier],
        changes: { kind: 'unavailable', reason: 'snapshot_missing' },
      }),
    ),
  );
  expect(line(container)?.textContent).toContain('RunVerdict.noCheckRecord');
  expect(container.textContent).not.toContain('RunVerdict.sinceCheck');
  expect(container.textContent).not.toContain('RunVerdict.earlierOnly');
});
it('links a meeting criterion to its dissent with the exact handoff wording, preserving the brief action', async () => {
  const workspaces = server(async () =>
    resultBundle({
      criteria: {
        versionId: 'edited',
        candidateVersionId: null,
        latestVerdict: null,
        source: {
          sessionId: 'planning',
          title: 'Checkout',
          deleted: false,
          items: [{ itemId: 'how_many', original: 'One notice per request' }],
        },
        rows: [
          {
            index: 1,
            text: 'One notice per attempt',
            meetingItemId: 'how_many',
            meetingDissentCardIds: ['dissent_1'],
            linkedChecks: [],
            reviewFindings: [],
            counterFindings: [],
          },
        ],
      },
    }),
  );
  const { container, onOpenBrief } = await mount(workspaces);
  await open(container);
  const criteria = container.querySelector('[data-testid="run-result-criteria"]');
  expect(criteria?.querySelector('a')?.getAttribute('href')).toContain('card=dissent_1');
  expect(criteria?.querySelector('details')?.textContent).toContain('One notice per request');
  await act(async () =>
    criteria?.querySelector<HTMLButtonElement>('[data-criterion="1"]')?.click(),
  );
  expect(onOpenBrief).toHaveBeenCalledWith({
    criterion: 1,
    runId: 'run_2',
    versionId: 'edited',
    number: 2,
  });
});
const fileRows = (view: HTMLElement) => [
  ...view.querySelectorAll<HTMLElement>('[data-testid="run-result-files"] [data-review-file]'),
];

it('offers Brief beside the file review without promising a guide for eligible files', async () => {
  const { container, onOpenBrief, onOpenChanges } = await mount(
    server(async () =>
      resultBundle({
        verdict: evaluated,
        sessionReview: { check: null, integration: null, pullRequest: null, guideFiles: 2 },
      }),
    ),
    vi.fn(),
    { latest: true },
  );
  expect(line(container)?.textContent).toContain('+42 −7');
  const beside = [...(line(container)?.parentElement?.querySelectorAll('button') ?? [])];
  expect(beside.map((button) => button.textContent).slice(1)).toEqual([
    'RunResult.briefLabel',
    'RunVerdict.review',
  ]);
  await act(async () => beside[1]?.click());
  expect(onOpenBrief).toHaveBeenCalledExactlyOnceWith();
  expect(onOpenChanges).not.toHaveBeenCalled();
});

const conditions: WorkOutcome = {
  phase: 'needs_changes',
  checkIds: [bundleCheck('lint', 'fail').commandId],
  attention: true,
  icon: null,
  heading: <span>Changes needed</span>,
  note: 'lint failed',
  actions: <button type="button">Ask for a fix</button>,
  details: <p>lint: fail</p>,
};

it('says what the request’s conditions came to and what the run changed in one row', async () => {
  const workspaces = server(async () =>
    resultBundle({
      verdict: evaluated,
      checks: [bundleCheck('lint', 'fail'), bundleCheck('unit', 'pass')],
    }),
  );
  const { container } = await mount(workspaces, vi.fn(), { outcome: conditions });
  expect(container.querySelectorAll('[data-testid="run-result"]')).toHaveLength(1);
  expect(container.querySelector('[data-testid="run-outcome"]')).toBeNull();
  expect(line(container)?.textContent).toMatch(/^Changes needed.*lint failed.*2/);
  // The run's own state would say it a second time beside the request's.
  expect(line(container)?.textContent).not.toContain('succeeded');
  expect([...container.querySelectorAll('button')].map((node) => node.textContent)).toContain(
    'Ask for a fix',
  );
  await open(container);
  expect(container.textContent).toContain('lint: fail');
  // A check the conditions already list is not listed again among the run's.
  const listed = [...container.querySelectorAll('li')].map((row) => row.textContent ?? '');
  expect(listed.some((text) => text.includes('unit'))).toBe(true);
  expect(listed.some((text) => text.includes('lint'))).toBe(false);
});

it('keeps the request’s outcome where the run left no result to read', async () => {
  const { container } = await mount(
    server(async () => Promise.reject(absent())),
    vi.fn(),
    {
      outcome: conditions,
    },
  );
  const row = container.querySelector('[data-testid="run-outcome"]');
  expect(row?.textContent).toContain('Changes needed');
  expect(row?.textContent).toContain('Ask for a fix');
});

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
                attemptId: 'review',
                artifactVersionId: 'answer',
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
  const { container, onOpenBrief, onOpenChanges } = await mount(workspaces, vi.fn(), {
    latest: true,
  });
  expect(line(container)?.textContent).toBe(
    'Workbench.changeCount{"count":2}+42 −7·RunResult.checks.fail{"count":1}·Criteria.last{"verdict":"Artifact.verdict.revise"}',
  );
  expect(line(container)?.getAttribute('aria-expanded')).toBe('false');
  expect(workspaces.wholeCopyPlan).not.toHaveBeenCalled();
  expect(countsFiles(container)).toBe('true');
  expect(container.querySelector('[data-testid="run-result-files"]')).toBeNull();

  await open(container);
  expect(line(container)?.getAttribute('aria-expanded')).toBe('true');
  expect(fileRows(container).map((file) => file.dataset.reviewFile)).toEqual([
    'src/notes/summary.md',
    'src/app.ts',
  ]);
  expect(fileRows(container)[1]?.textContent).toContain(
    'src/app.ts · Files.status.modified · +30 −7 · Files.provenance.managed_agent',
  );
  await act(async () => fileRows(container)[1]?.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith({
    scope: 'run',
    runId: 'run_2',
    file: 'src/app.ts',
  });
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
  expect(onOpenBrief).toHaveBeenCalledExactlyOnceWith();
  await act(async () =>
    container
      .querySelector<HTMLElement>('[data-testid="run-result-criteria"] button[data-criterion="1"]')
      ?.click(),
  );
  expect(onOpenBrief).toHaveBeenLastCalledWith({
    criterion: 1,
    runId: 'run_2',
    versionId: null,
    number: 2,
  });
});

it('says on the result line that the run wrote beside an owner or write whose end is unconfirmed', async () => {
  const { container } = await mount(server(async () => resultBundle({ ownerUnconfirmed: true })));
  expect(line(container)?.textContent).toBe(
    'Workbench.changeCount{"count":2}+42 −7·RunResult.ownerUnconfirmed·Sessions.notChecked',
  );
  const settled = await mount(server(async () => resultBundle()));
  expect(line(settled.container)?.textContent).not.toContain('RunResult.ownerUnconfirmed');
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

it('reads a direct-folder run from its commands’ snapshots like any run, sets writes outside them apart, and offers no apply', async () => {
  const workspaces = server(async () =>
    resultBundle({
      source: 'direct',
      changes: {
        ...(resultBundle().changes as Extract<RunResultBundle['changes'], { kind: 'snapshot' }>),
        partial: [{ path: 'notes/late.md', at: 'after_last_command', hash: 'c'.repeat(40) }],
      },
    }),
  );
  const { container, onOpenChanges } = await mount(workspaces);
  expect(line(container)?.textContent).toBe(
    'Workbench.changeCount{"count":2}+42 −7·Sessions.notChecked',
  );
  expect(countsFiles(container)).toBe('true');
  await open(container);
  expect(fileRows(container).map((file) => file.dataset.reviewFile)).toEqual([
    'src/notes/summary.md',
    'src/app.ts',
  ]);
  await act(async () => fileRows(container)[0]?.click());
  expect(onOpenChanges).toHaveBeenLastCalledWith({
    scope: 'run',
    runId: 'run_2',
    file: 'src/notes/summary.md',
  });
  expect(container.querySelector('[data-testid="run-result-partial"]')?.textContent).toBe(
    'DirectSnapshot.outsidenotes/late.md',
  );
  expect(container.querySelector('[data-testid="run-result-brief"]')).toBeNull();
  expect(container.querySelector('[data-testid="run-apply"]')).toBeNull();
  expect(workspaces.wholeCopyPlan).not.toHaveBeenCalled();
});

it.each([
  ['worktree', 'changedWorktree'],
  ['pr_review', 'changedWorktree'],
  ['direct', 'changedProject'],
] as const)('says which folder the files of a %s run were counted in', async (source, key) => {
  const { container } = await mount(
    server(async () => resultBundle({ source, verdict: { ...evaluated, changedFilesCount: 0 } })),
  );
  expect(line(container)?.textContent).toContain(`RunVerdict.${key}{"count":0}`);
});

it('says in one line why a direct-folder run has no snapshot', async () => {
  const workspaces = server(async () =>
    resultBundle({ source: 'direct', changes: { kind: 'unavailable', reason: 'capture_limit' } }),
  );
  const { container } = await mount(workspaces);
  expect(line(container)?.textContent).toBe('RunResult.unread·Sessions.notChecked');
  await open(container);
  expect(container.textContent).toContain(
    'DirectSnapshot.noSnapshot{"reason":"DirectSnapshot.reason.capture_limit"}',
  );
  expect(container.querySelector('[data-testid="run-result-files"]')).toBeNull();
  const noCommand = await mount(
    server(async () =>
      resultBundle({ source: 'direct', changes: { kind: 'unavailable', reason: 'no_command' } }),
    ),
  );
  expect(noCommand.container.textContent).toBe('');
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
  const rows = () => fileRows(container).length;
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

it.each([
  ['timed_out', 'CheckQueue.reason.timed_out'],
  [undefined, 'RunResult.tone.open'],
] as const)('does not call a manual check without a verdict failed: %s', async (reason, said) => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        sessionReview: review({
          check: {
            verificationId: 'v',
            name: 'e2e',
            tree: 'a'.repeat(40),
            state: 'error',
            ...(reason ? { reason } : {}),
          },
        }),
      }),
    ),
  );
  expect(line(container)?.textContent).toContain(said);
  expect(line(container)?.textContent).not.toContain('manualFailed');
  expect(line(container)?.querySelector('.text-destructive')).toBeNull();
  await open(container);
  expect(container.querySelector('[data-testid="run-result-conversation"]')?.textContent).toBe(
    `RunResult.conversation.check{"name":"e2e"}${said}`,
  );
});

it('says a manual check was cancelled in the same quiet words as its listed record', async () => {
  const manual = bundleCheck('e2e', 'not_evaluated', { state: 'cancelled', match: 'end_tree' });
  const { container } = await mount(
    server(async () =>
      resultBundle({
        checks: [manual],
        sessionReview: review({
          check: {
            verificationId: manual.verificationId,
            name: 'e2e',
            tree: manual.tree,
            state: 'error',
          },
        }),
      }),
    ),
  );
  const said = [...(line(container)?.querySelectorAll('span') ?? [])].find((part) =>
    part.textContent?.startsWith('RunResult.conversation.check'),
  );
  expect(said?.textContent).toBe(
    'RunResult.conversation.check{"name":"e2e"} — CheckQueue.reason.cancelled',
  );
  expect(said?.querySelector('.text-warning')).toBeNull();
  expect(said?.querySelector('.text-muted-foreground')).not.toBeNull();
  expect(line(container)?.textContent).not.toContain('RunResult.tone.open');
  await open(container);
  const record = container.querySelector('[data-testid="run-result-checks"] li');
  expect(record?.textContent).toBe('e2eCheckQueue.reason.cancelled');
  expect(record?.querySelector('.text-warning')).toBeNull();
});

it('says a check was cancelled when only the conversation still knows it', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        sessionReview: review({
          check: { verificationId: 'v', name: 'e2e', tree: 'a'.repeat(40), state: 'cancelled' },
        }),
      }),
    ),
  );
  const said = 'RunResult.conversation.check{"name":"e2e"}';
  expect(line(container)?.textContent).toContain(`${said} — CheckQueue.reason.cancelled`);
  await open(container);
  expect(container.querySelector('[data-testid="run-result-conversation"]')?.textContent).toBe(
    `${said}CheckQueue.reason.cancelled`,
  );
});

it('lets a long manual check name wrap so its reason stays in view', async () => {
  const name = 'ProductionIntegrationDependencyCompatibilityVerificationAndReconciliationCheck';
  const { container } = await mount(
    server(async () =>
      resultBundle({
        sessionReview: review({
          check: {
            verificationId: 'v',
            name,
            tree: 'a'.repeat(40),
            state: 'error',
            reason: 'timed_out',
          },
        }),
      }),
    ),
  );
  const part = [...(line(container)?.querySelectorAll('span') ?? [])]
    .find((span) => span.textContent?.startsWith('RunResult.conversation.check'))
    ?.closest('.inline-flex.gap-1');
  expect(part?.textContent).toContain(name);
  expect(part?.textContent).toContain('CheckQueue.reason.timed_out');
  expect(part?.classList).toContain('wrap-anywhere');
  expect(part?.classList).not.toContain('whitespace-nowrap');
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

const ended = (runId: string, sessionId: string, startedAt: string, more = {}): RunSummary => ({
  runId,
  status: 'succeeded',
  requestId: 'request_1',
  round: 1,
  projectId: 'project',
  sessionId,
  startedAt,
  ...more,
});
const conversation = (sessionId: string, title: string, requests: [string, string][]) =>
  ({
    sessionId,
    projectId: 'project',
    title,
    entries: requests.map(([runId, text]) => ({ runId, text, intent: 'request' })),
  }) as unknown as WorkSession;

it('never fetches unrelated conversations to compare a response when expanding its evidence', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const listSessions = vi.fn(async () => [
    conversation('session', 'Notes', [
      ['run_1', 'Draft the notes'],
      ['run_2', 'Shorten them'],
    ]),
    conversation('session_b', 'Second try', [['run_9', 'Draft the notes again']]),
  ]);
  const listRuns = vi.fn(async () => [
    ended('run_live', 'session', '2026-11-10T04:00:00Z', { status: 'running' }),
    ended('run_2', 'session', '2026-11-10T02:00:00Z'),
    ended('run_1', 'session', '2026-11-10T01:00:00Z'),
    ended('run_9', 'session_b', '2026-11-10T03:00:00Z'),
    ended('run_far', 'session_far', '2026-11-10T03:30:00Z', { projectId: 'elsewhere' }),
  ]);
  const { container } = await mount(
    server(async () => resultBundle()),
    vi.fn(),
    {
      services: {
        transport: { listRuns },
        repository: { listSessions, getSession: async () => conversation('session', 'Notes', []) },
      },
    },
  );
  const compare = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="run-result-compare"]');
  expect(compare()).toBeNull();
  await open(container);
  expect(compare()).toBeNull();
  expect(listRuns).not.toHaveBeenCalled();
});

it('lists the automatic checks still waiting or left out beside the ones with a verdict', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        checks: [bundleCheck('lint', 'pass'), bundleCheck('build', 'pass')],
        checkQueue: [
          { commandId: 'command_lint', name: 'lint', state: 'waiting', reason: null, attempts: 1 },
          {
            commandId: 'command_unit',
            name: 'unit',
            state: 'waiting',
            reason: 'run_live',
            attempts: 0,
          },
          { commandId: 'command_e2e', name: 'e2e', state: 'running', reason: null, attempts: 1 },
          {
            commandId: 'command_types',
            name: 'types',
            state: 'skipped',
            reason: 'untrusted_content',
            attempts: 0,
          },
        ],
      }),
    ),
  );
  await open(container);
  expect(
    [...container.querySelectorAll('[data-testid="run-result-checks"] li')].map(
      (check) => check.textContent,
    ),
  ).toEqual([
    'buildRunResult.tone.pass',
    'lintRunResult.tone.waiting',
    'unitRunResult.tone.waiting',
    'e2eRunResult.tone.running',
    'typesCheckQueue.skipped{"reason":"CheckQueue.reason.untrusted_content"}',
  ]);
});

it('includes only verified reused images and identifies the original run', async () => {
  const image = (letter: string) => ({
    captureId: letter,
    width: 200,
    height: 200,
    provenance: {
      kind: 'observed' as const,
      sourceKind: 'capture' as const,
      sourceId: letter,
      tree: letter.repeat(40),
      recordedAt: new Date(0).toISOString(),
    },
  });
  const base = image('a');
  const head = image('c');
  const { container } = await mount(
    server(async () =>
      resultBundle({
        captures: ['b', 'd'].map((letter) => ({
          scenarioId: 'checkout',
          scenarioRevision: 1,
          viewport: { label: 'phone', width: 200, height: 200 },
          theme: 'light',
          baseTree: base.provenance.tree,
          headTree: head.provenance.tree,
          provenance: head.provenance,
          base,
          head,
          reusedFrom: { runId: 'run_1', runNumber: 1, forTree: letter.repeat(40) },
        })),
      }),
    ),
  );
  await open(container);
  const row = container.querySelector('[data-testid="run-result-captures"]');
  expect(row?.querySelectorAll('img')).toHaveLength(2);
  expect(row?.textContent).toContain('BriefCapture.reused{"number":1}');
});

it('identifies each automatic run image by path, actions, size, theme and ready signal', async () => {
  const captures = [
    pair({ capturedRunNumber: 2, route: '/cart' }),
    pair({
      capturedRunNumber: 2,
      screen: orderScreen,
      readyOnlyAfter: true,
      theme: 'dark',
      base: { ...pair().base, captureId: 'before_filters' },
      head: { ...pair().head, captureId: 'after_filters' },
    }),
  ];
  const { container } = await mount(server(async () => resultBundle({ captures })));
  await open(container);
  const [cart, orders] = container.querySelectorAll('[data-testid="run-result-captures"] li');
  expect(cart?.textContent).toContain('/cart');
  expect(cart?.querySelector('img')?.alt).toContain('/cart');
  expect(orders?.textContent).toMatch(/\/orders.*Filters.*Pending/);
  expect(orders?.textContent).toContain('1280×800');
  expect(orders?.textContent).toContain('ProofBrief.visual.themes.dark');
  expect(orders?.textContent).toContain('Only the new version had the ready signal.');
  expect(cart?.textContent).not.toContain('ready signal');
});

it('shows the last state reached in the previous version separately from the completed screen', async () => {
  const shot = pair({
    scenarioId: 'screen_abcdef0123456789abcdef01',
    screen: orderScreen,
    routeSource: 'agent_proposal',
    previousStateUnavailable: true,
    pixelDiffRatio: undefined,
  });
  const { container } = await mount(server(async () => resultBundle({ captures: [shot] })));
  await open(container);
  const row = container.querySelector('[data-testid="run-result-captures"]');
  expect(row?.textContent).toContain('The previous version could not open this state.');
  const images = [...(row?.querySelectorAll('img') ?? [])];
  expect(images.map((img) => img.getAttribute('src'))).toEqual([
    '/capture/capture_head',
    '/capture/capture_base',
  ]);
  expect(images[1]?.alt).toContain('Last state reached');
  expect(images[1]?.closest('figure')?.textContent).toContain('Last state reached');
});

it('marks private comparison images in the completed run result', async () => {
  const p = {
    kind: 'observed' as const,
    sourceKind: 'capture' as const,
    sourceId: 'id',
    tree: 'a'.repeat(40),
    recordedAt: new Date(0).toISOString(),
  };
  const image = { width: 200, height: 200, provenance: p };
  const { container } = await mount(
    server(async () =>
      resultBundle({
        captures: [
          {
            scenarioId: 'account',
            scenarioRevision: 1,
            private: true,
            viewport: { label: 'phone', width: 200, height: 200 },
            theme: 'light',
            baseTree: p.tree,
            headTree: p.tree,
            provenance: p,
            base: { captureId: 'before', ...image },
            head: { captureId: 'after', ...image },
          },
        ],
      }),
    ),
  );
  await open(container);
  const row = container.querySelector('[data-testid="run-result-captures"]');
  expect(row?.querySelectorAll('img')).toHaveLength(2);
  expect(row?.textContent).toContain('ProofBrief.visual.private');
});

it.each(['worktree', 'pr_review'] as const)(
  'opens the full guide from the collapsed latest %s result, also after a no-change check',
  async (source) => {
    const bundle = resultBundle({
      source,
      changes: { kind: 'snapshot', from: 'a', to: 'a', files: [] },
      sessionReview: {
        check: null,
        integration: null,
        pullRequest: null,
        guideFiles: 3,
        guide: true,
      },
    });
    const { container, onOpenBrief } = await mount(
      server(async () => bundle),
      vi.fn(),
      { latest: true },
    );
    const guide = () =>
      container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]');
    expect(line(container)?.getAttribute('aria-expanded')).toBe('false');
    expect(guide()?.closest('button button')).toBeNull();
    expect(guide()?.textContent).toBe(
      source === 'pr_review' ? 'RunResult.guidePr' : 'RunResult.guideSession',
    );
    await act(async () => guide()?.click());
    expect(onOpenBrief).toHaveBeenCalledExactlyOnceWith('guide');
    await open(container);
    expect(container.querySelectorAll('[data-testid="run-result-brief"]')).toHaveLength(1);
    const older = await mount(server(async () => bundle));
    expect(
      older.container.querySelector('[data-testid="run-result-brief"]')?.textContent,
    ).toContain('RunResult.runEvidence');
    await open(older.container);
    expect(older.container.querySelector('[data-testid="run-result-brief"]')).not.toBeNull();
  },
);

it.each([0, 3])(
  'opens the Brief itself when there are %i eligible files but no known saved guide',
  async (guideFiles) => {
    const { container, onOpenBrief } = await mount(
      server(async () =>
        resultBundle({
          source: 'worktree',
          sessionReview: { check: null, integration: null, pullRequest: null, guideFiles },
        }),
      ),
      vi.fn(),
      { latest: true },
    );
    const entry = container.querySelector<HTMLButtonElement>('[data-testid="run-result-brief"]');
    expect(entry?.textContent).toBe('RunResult.briefLabel');
    await act(async () => entry?.click());
    expect(onOpenBrief).toHaveBeenCalledExactlyOnceWith();
  },
);

it('keeps a plain Brief action outside the disclosure if the conversation has no guide comparison', async () => {
  const { container } = await mount(
    server(async () =>
      resultBundle({
        source: 'worktree',
        sessionReview: { check: null, integration: null, pullRequest: null, guideFiles: null },
      }),
    ),
    vi.fn(),
    { latest: true },
  );
  expect(container.querySelector('[data-testid="run-result-brief"]')?.textContent).toContain(
    'RunResult.briefLabel',
  );
  expect(line(container)?.getAttribute('aria-expanded')).toBe('false');
});

const ranCommand = (more: Partial<ObservedRunCommand> = {}): ObservedRunCommand => ({
  operationId: 'operation_1',
  outcome: 'exited',
  exitCode: 0,
  signal: null,
  durationMs: 1234,
  endedAt: '2026-12-28T01:02:03.000Z',
  changedDuring: false,
  differsFromEnd: false,
  display: 'pnpm run test',
  cwd: '.',
  kind: 'test',
  earlier: [],
  truncated: false,
  ...more,
});
async function openCommands(
  commands: ObservedRunCommand[],
  more: Partial<RunResultBundle> = {},
  binding?: Partial<WorkspaceBindingView>,
) {
  const api = {
    ...server(async () =>
      resultBundle({
        target: wholeCopyPlan([]).target,
        verdict: { ...evaluated, checks: { kind: 'unconfigured' } } as typeof evaluated,
        observedCommands: commands,
        ...more,
      }),
    ),
    binding: vi.fn(async () => ({
      bindingId: 'binding',
      checksRevision: 1,
      verifyCommands: [],
      ...binding,
    })),
  };
  const view = await mount(api, vi.fn(), { services: { mode: 'server' } });
  await open(view.container);
  const rows = [...view.container.querySelectorAll<HTMLElement>('[data-testid="run-command"]')];
  return { ...view, rows, api };
}

it('lists what the agent ran without a verdict: exit 0 stays neutral and other ends warn', async () => {
  const { container, rows } = await openCommands([
    ranCommand(),
    ranCommand({ operationId: 'operation_2', exitCode: 1, cwd: 'packages/core' }),
    ranCommand({
      operationId: 'operation_3',
      outcome: 'signalled',
      exitCode: null,
      signal: 'SIGKILL',
    }),
    ranCommand({ operationId: 'operation_4', outcome: 'cancelled', exitCode: null, cwd: null }),
  ]);
  const list = container.querySelector('[data-testid="run-commands"]');
  expect(list?.textContent).toContain('AgentCommands.headingAgentCommands.note');
  expect(list?.querySelector('.text-success, .text-destructive, svg')).toBeNull();
  expect(rows.map((row) => row.querySelector('.text-warning')?.textContent)).toEqual([
    undefined,
    'AgentCommands.exited{"code":1}',
    'AgentCommands.signalled{"signal":"SIGKILL"}',
    undefined,
  ]);
  expect(rows.map((row) => row.textContent?.includes('AgentCommands.cwd'))).toEqual([
    false,
    true,
    false,
    false,
  ]);
  expect(line(container)?.textContent).not.toContain('AgentCommands');
});

it.each([
  [false, false, ['sameFiles']],
  [true, false, ['changedDuring']],
  [false, true, ['changedAfter']],
  [true, true, ['changedDuring', 'changedAfter']],
  [false, null, ['changedAfterUnknown']],
  [true, null, ['changedDuring', 'changedAfterUnknown']],
  [null, true, ['changedDuringUnknown', 'changedAfter']],
  [null, null, ['filesUnknown']],
])('says each file fact by itself: during %s, after %s', async (during, after, facts) => {
  const { rows } = await openCommands([
    ranCommand({ changedDuring: during, differsFromEnd: after }),
  ]);
  const said = rows[0]?.textContent?.match(
    /AgentCommands\.(?:sameFiles|filesUnknown|changed\w+?)(?=AgentCommands|$)/g,
  );
  expect(said).toEqual(facts.map((fact) => `AgentCommands.${fact}`));
});

it('keeps earlier attempts folded, says one failed, and sends omitted ones to the trace', async () => {
  const { container, rows } = await openCommands(
    [
      ranCommand({
        truncated: true,
        earlier: [ranCommand({ operationId: 'earlier_1', exitCode: 2 })].map(
          ({ operationId, outcome, exitCode, signal, durationMs, endedAt }) => ({
            operationId,
            outcome,
            exitCode,
            signal,
            durationMs,
            endedAt,
            changedDuring: null,
            differsFromEnd: null,
          }),
        ),
      }),
    ],
    { observedCommandsTruncated: true },
  );
  expect(rows[0]?.querySelector('summary')?.textContent).toBe(
    'AgentCommands.earlier{"count":1} AgentCommands.failedEarlier',
  );
  expect(
    [...container.querySelectorAll('[data-testid="run-commands"] button')].filter(
      (button) => button.textContent === 'RunSummary.openTrace',
    ),
  ).toHaveLength(2);
});

it('hands only the registration candidate to project settings, never the shown words', async () => {
  fixture.navigate.mockClear();
  const registrationCandidate = { name: 'test', argv: ['pnpm', 'run', 'test'] };
  const { container, rows } = await openCommands([
    ranCommand({ registrationCandidate }),
    ranCommand({ operationId: 'operation_2', display: 'pnpm run lint' }),
  ]);
  const register = [...container.querySelectorAll('button')].filter(
    (button) => button.textContent === 'AgentCommands.register',
  );
  expect(register).toHaveLength(1);
  expect(rows[0]?.contains(register[0] ?? null)).toBe(true);
  await act(async () => register[0]?.click());
  expect(fixture.navigate).toHaveBeenCalledOnce();
  expect(JSON.stringify(fixture.navigate.mock.calls)).not.toContain('pnpm');
});

it.each([
  [
    'is registered under any name',
    { verifyCommands: [{ id: 'a', name: 'Unit', argv: ['pnpm', 'run', 'test'], timeoutMs: 1 }] },
    'AgentCommands.registered',
  ],
  [
    'has no room',
    {
      verifyCommands: Array.from({ length: 10 }, (_, i) => ({
        id: `c${i}`,
        name: `C${i}`,
        argv: ['node', `${i}`],
        timeoutMs: 1,
      })),
    },
    'AgentCommands.registrationFull{"max":10}',
  ],
  ['ran in another folder', { bindingId: 'binding_2' }, null],
])('offers no registration when the command %s', async (_why, binding, said) => {
  const { container, rows } = await openCommands(
    [ranCommand({ registrationCandidate: { name: 'test', argv: ['pnpm', 'run', 'test'] } })],
    {},
    binding,
  );
  expect(container.textContent).not.toContain('AgentCommands.register{');
  expect(
    [...container.querySelectorAll('button')].some(
      (button) => button.textContent === 'AgentCommands.register',
    ),
  ).toBe(false);
  if (said) expect(rows[0]?.textContent).toContain(said);
});

it('links to the check settings from the open details of a run without checks', async () => {
  const { container } = await openCommands([]);
  const links = [...container.querySelectorAll('a')].filter(
    (link) => link.textContent === 'RunResult.setUpChecks',
  );
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute('href')).toContain('/settings/project');
});

it('gives the review of an older run the commands it ran', async () => {
  const api = reviewWorkspace();
  const bundle = await api.runResultBundle();
  api.runResultBundle.mockResolvedValue({ ...bundle, observedCommands: [ranCommand()] });
  api.changes.mockResolvedValue({ from: 'a'.repeat(40), to: 'c'.repeat(40), unavailable: null });
  const { container, onOpenChanges } = await mount(api);
  await act(async () => reviewButton(container).click());
  expect(onOpenChanges).toHaveBeenLastCalledWith(
    expect.objectContaining({ scope: 'run' }),
    expect.objectContaining({ observedCommands: [ranCommand()], target: bundle.target }),
  );
});

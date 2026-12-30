// @vitest-environment jsdom
import {
  ApiError,
  type SnapshotVerificationView,
  type StartSnapshotVerification,
  type VerificationResultView,
  type WorkspaceBindingView,
} from '@corral/client';
import { VerificationReason, type VerificationReport } from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Checks } from './ChecksView.tsx';
import { RunResult, useRunResult } from './RunResult.tsx';
import { bundleCheck, resultBundle } from './runResult.fixture.ts';
import { CHECKS_CHANGED, WORKSPACE_CHANGED } from './workspaceEvents.ts';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    search,
    ...rest
  }: {
    children?: ReactNode;
    to: string;
    search?: Record<string, string>;
  }) => (
    <a
      href={`${to}?${new URLSearchParams(search).toString()}`}
      aria-label={(rest as { 'aria-label'?: string })['aria-label']}
    >
      {children}
    </a>
  ),
}));
vi.mock('use-intl', () => ({
  useLocale: () => 'en',
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    values?.name || values?.command
      ? `${namespace}.${key}:${values.name ?? values.command}`
      : `${namespace}.${key}`,
}));
Element.prototype.getAnimations ??= () => [];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(
  results: VerificationResultView[],
  commands: WorkspaceBindingView['verifyCommands'] = [],
  verify = vi.fn(async () => ({})),
  folderFailed?: string,
  readFailureSaid = false,
  services: Record<string, unknown> = {},
  folder: Partial<WorkspaceBindingView> = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.services = {
    mode: 'server',
    workspaceId: 'host',
    workspaces: { verifications: async () => results, verify },
    ...services,
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <Checks
        sessionId="session"
        projectId="project_a"
        binding={
          folderFailed ? null : ({ verifyCommands: commands, ...folder } as WorkspaceBindingView)
        }
        {...(folderFailed ? { folderFailed, readFailureSaid } : {})}
        changed={0}
        titled={false}
      />,
    ),
  );
  await act(async () => {});
  return container;
}

const record = (argv: string[]): VerificationResultView => ({
  verificationId: 'verification_1',
  commandId: 'readme',
  name: 'README has a title',
  argv,
  tree: 'a'.repeat(40),
  state: 'passed',
  exitCode: 0,
  signal: null,
  timedOut: false,
  durationMs: 354,
  output: 'README has a title',
  startedAt: '2026-11-10T01:02:00.000Z',
  endedAt: '2026-11-10T01:02:01.000Z',
  stale: false,
});

// docs/specs/workbench.md: a failed folder read is never taken as "none".
it('a failed folder read says why and offers Try again where the checks would be', async () => {
  const container = await mount([], [], undefined, 'offline');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Files.folderReadFailed');
  expect(container.querySelector('[data-testid="checks-empty"]')).toBeNull();
  const asked = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, asked);
  cleanups.push(async () => window.removeEventListener(WORKSPACE_CHANGED, asked));
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Files.retry')
      ?.click(),
  );
  expect(asked).toHaveBeenCalledOnce();
});

it('says nothing where the host already said the folder link could not be read', async () => {
  const container = await mount([], [], undefined, 'offline', true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[data-testid="checks-empty"]')).toBeNull();
});

it('keeps the records it read while the folder link cannot be read', async () => {
  const container = await mount([record(['true'])], [], undefined, 'offline');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Files.folderReadFailed');
  expect(container.querySelectorAll('[data-testid="check-result"]')).toHaveLength(1);
});

it('with no checks, the empty state opens the project tools settings of this project', async () => {
  const container = await mount([]);
  const empty = container.querySelector('[data-testid="checks-empty"]');
  // The shared empty view, as every empty part of Changes uses it.
  expect(empty?.getAttribute('data-slot')).toBe('empty-view');
  expect(empty?.textContent).toContain('Files.noChecks');
  const link = empty?.querySelector('a');
  expect(link?.textContent).toBe('Checks.openProjectTools');
  const url = new URL(link?.getAttribute('href') ?? '', 'http://corral.local');
  expect(url.pathname).toBe('/settings/project');
  expect(url.searchParams.get('projectId')).toBe('project_a');
  // One empty state, and nothing else to read.
  expect(container.querySelectorAll('[data-testid="check-result"]')).toHaveLength(0);
});

it('colours the verdict, not the run state: a completed check that failed reads Fail in red', async () => {
  const report = (verdict: 'pass' | 'fail') =>
    ({
      verificationId: `verification_${verdict}`,
      owner: { kind: 'manual', sessionId: 'session' },
      sessionId: 'session',
      commandId: 'readme',
      configRevision: 1,
      fingerprint: 'f'.repeat(64),
      tree: 'a'.repeat(40),
      state: 'completed',
      verdict,
      exitCode: verdict === 'pass' ? 0 : 1,
      signal: null,
      timedOut: false,
      cleanupConfirmed: true,
      targetUnchanged: true,
      durationMs: 354,
      startedAt: '2026-11-10T01:02:00.000Z',
      endedAt: '2026-11-10T01:02:01.000Z',
      output: { text: '', bytes: 0, hash: 'c'.repeat(64), truncated: false },
    }) as const;
  const container = await mount([
    {
      ...record(['node', '-e', 'process.exit(1)']),
      verificationId: 'verification_fail',
      state: 'failed',
      exitCode: 1,
      report: { ...report('fail'), isolation: 'linux-bwrap' },
    },
    { ...record(['node', '-e', '0']), verificationId: 'verification_pass', report: report('pass') },
  ]);
  const [failedRow, passedRow] = [
    ...container.querySelectorAll<HTMLElement>('[data-testid="check-result"]'),
  ];
  const part = (row: HTMLElement | undefined, text: string) =>
    [...(row?.querySelectorAll<HTMLElement>('span') ?? [])].find(
      (span) => span.textContent === text,
    );
  // A completed run is the normal case: the verdict says the outcome, not "Completed" too.
  for (const row of [failedRow, passedRow])
    expect(part(row, 'Files.checkReportState.completed')).toBeUndefined();
  const fail = part(failedRow, 'Files.checkVerdict.fail');
  expect(fail?.className).toContain('text-destructive');
  expect(fail?.querySelector('svg')).not.toBeNull();
  const pass = part(passedRow, 'Files.checkVerdict.pass');
  expect(pass?.className).toContain('text-success');
  expect(pass?.querySelector('svg')).not.toBeNull();
  const receipt = failedRow?.querySelector('details')?.children[1];
  expect(receipt?.textContent).toBe('Files.isolationConfirmed');
  expect(receipt?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  expect(failedRow?.querySelector('.text-success')).toBeNull();
  expect(passedRow?.querySelector('details')?.children[1]?.textContent).toBe(
    'Files.isolationNotRecorded',
  );
  expect(passedRow?.textContent).not.toContain('Files.isolationConfirmed');
});

const reported = (
  more: Partial<VerificationReport>,
  view: Partial<VerificationResultView> = {},
): VerificationResultView => ({
  ...record(['node', 'check.mjs']),
  state: 'error',
  report: {
    verificationId: 'verification_1',
    owner: { kind: 'manual', sessionId: 'session' },
    sessionId: 'session',
    commandId: 'readme',
    configRevision: 1,
    fingerprint: 'f'.repeat(64),
    tree: 'a'.repeat(40),
    state: 'error',
    verdict: 'inconclusive',
    exitCode: null,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    targetUnchanged: true,
    durationMs: 12,
    startedAt: '2026-11-10T01:02:00.000Z',
    endedAt: '2026-11-10T01:02:01.000Z',
    output: { text: '', bytes: 0, hash: 'c'.repeat(64), truncated: false },
    ...more,
  },
  ...view,
});
const attachable = async (result: VerificationResultView, more: Record<string, unknown> = {}) => {
  const container = await show(
    { onAttach: vi.fn(), runId: 'run_1' },
    {
      verifications: async () => [result],
      runResultBundle: async () => resultBundle(more),
    },
  );
  const [row] = rows(container);
  if (!row) throw new Error('Missing check row');
  return { container, row };
};

it('says a check without a recorded reason had an error, not that it failed', async () => {
  const { row } = await attachable(reported({ verdict: 'not_evaluated' }));
  expect(row.querySelector('.text-warning')?.textContent).toBe('CheckQueue.reason.error');
  expect(row.querySelector('.text-destructive')).toBeNull();
  expect(row.textContent).not.toContain('Files.checkVerdict');
  expect(row.textContent).not.toContain('Checks.draftFix');
});

it('names a cancelled check beside its missing verdict', async () => {
  const { row } = await attachable(reported({ state: 'cancelled', verdict: 'not_evaluated' }));
  expect(row.textContent).toContain('Files.checkReportState.cancelled');
  expect(row.textContent).toContain('Files.checkVerdict.not_evaluated');
  expect(row.textContent).not.toContain('Checks.draftFix');
});

it.each(VerificationReason.options)(
  'says %s once in place of a verdict, with its next step first and no fix request',
  async (reason) => {
    const { row } = await attachable(
      reported(
        {
          reason,
          state: reason === 'target_changed' ? 'completed' : 'error',
          exitCode: reason === 'isolation_unconfirmed' ? 1 : null,
          timedOut: reason === 'timed_out',
          targetUnchanged: reason !== 'target_changed',
          cleanupConfirmed: reason !== 'cleanup_unconfirmed',
        },
        { timedOut: reason === 'timed_out' },
      ),
    );
    expect([...row.querySelectorAll('.text-warning')].map((item) => item.textContent)).toEqual([
      `CheckQueue.reason.${reason}`,
    ]);
    expect(row.querySelector('.text-destructive')).toBeNull();
    for (const repeated of ['Files.checkVerdict', 'Files.checkReportState'])
      expect(row.textContent).not.toContain(repeated);
    expect(row.textContent).not.toContain('Checks.draftFix');
    const details = row.querySelector('details');
    if (reason === 'target_changed')
      expect(details?.children[1]?.textContent).toBe('Files.isolationNotRecorded');
    expect(details?.children[reason === 'target_changed' ? 2 : 1]?.textContent).toBe(
      `CheckQueue.next.${reason}`,
    );
    expect(details?.querySelector('a')?.getAttribute('href') ?? null).toBe(
      reason === 'start_failed' ? '/settings/project?projectId=project_a' : null,
    );
  },
);

const isolationAdvice = [
  'Files.preparation.isolated',
  'Files.preparation.isolatedNext',
  'Files.preparation.withoutInstallation',
];

async function isolationRow(
  report: Partial<VerificationReport>,
  checksRevision: number,
  install = true,
) {
  const result = reported(
    { reason: 'isolation_unconfirmed', targetUnchanged: null, ...report },
    { output: '', exitCode: report.exitCode ?? null },
  );
  const verify = vi.fn();
  const container = await show(
    {
      onAttach: vi.fn(),
      binding: {
        checksRevision,
        verifyCommands: [
          {
            id: result.commandId,
            name: result.name,
            argv: result.argv,
            timeoutMs: 1000,
            ...(install ? { preparation: 'pnpm_frozen' } : {}),
          },
        ],
      } as WorkspaceBindingView,
    },
    { verifications: async () => [result], verify },
  );
  const [row] = rows(container);
  if (!row) throw new Error('Missing check record');
  return { row, verify };
}

it.each([
  ['the recorded refusal survives changed settings', 'preparation_isolation_unsupported', 2, false],
  ['a legacy refusal matches the current revision', undefined, 1, true],
] as const)(
  'shows the isolation conflict when %s',
  async (_, preparationRefusal, revision, install) => {
    const { row, verify } = await isolationRow({ preparationRefusal }, revision, install);
    expect(row.querySelector('.text-warning')?.textContent).toBe('Files.preparation.conflict');
    const details = row.querySelector('details');
    expect(details?.open).toBe(true);
    expect([...row.querySelectorAll('details p')].slice(0, 3).map((p) => p.textContent)).toEqual(
      isolationAdvice,
    );
    expect(row.textContent).not.toContain('CheckQueue.next.isolation_unconfirmed');
    expect(row.textContent).not.toContain('Files.isolationConfirmed');
    expect(row.querySelectorAll('a, button')).toHaveLength(1);
    expect(details?.querySelector('a')?.textContent).toBe('Checks.openProjectTools');
    expect(details?.querySelector('a')?.getAttribute('href')).toBe(
      '/settings/project?projectId=project_a',
    );
    expect(buttonNamed('Files.runCheck:README has a title')).toBeDefined();
    expect(verify).not.toHaveBeenCalled();
  },
);

it('does not infer an isolation conflict or suggest retrying a legacy check after a revision change', async () => {
  const { row } = await isolationRow({}, 2);
  expect(row.querySelector('.text-warning')?.textContent).toBe(
    'CheckQueue.reason.isolation_unconfirmed',
  );
  expect(row.textContent).not.toContain('Files.preparation.isolated');
  expect(row.textContent).not.toContain('CheckQueue.next.isolation_unconfirmed');
  expect(row.querySelector('details')?.open).toBe(false);
});

it('keeps the retry step when isolation was unconfirmed after the check started', async () => {
  const { row } = await isolationRow({ exitCode: 0 }, 1);
  expect(row.querySelector('.text-warning')?.textContent).toBe(
    'CheckQueue.reason.isolation_unconfirmed',
  );
  expect(row.querySelector('details')?.children[1]?.textContent).toBe(
    'CheckQueue.next.isolation_unconfirmed',
  );
  expect(row.textContent).not.toContain('Files.preparation.isolated');
  expect(row.textContent).not.toContain('Files.isolationConfirmed');
});

it('wraps a long check name on its record and on the button that runs it', async () => {
  const name = 'ProductionIntegrationDependencyCompatibilityVerificationAndReconciliationCheck';
  const command = { id: 'other', name, argv: ['true'] };
  const container = await mount([{ ...reported({}), name }], [
    command,
  ] as WorkspaceBindingView['verifyCommands']);
  const shown = [...container.querySelectorAll('[data-testid="check-result"] span')].find(
    (part) => part.textContent === name,
  );
  expect([...(shown?.classList ?? [])]).toEqual(
    expect.arrayContaining(['min-w-0', 'wrap-anywhere']),
  );
  const run = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === `Files.runCheck:${name}`,
  );
  expect([...(run?.classList ?? [])]).toEqual(
    expect.arrayContaining(['max-w-full', 'whitespace-normal', 'wrap-anywhere']),
  );
  expect(run?.classList).not.toContain('whitespace-nowrap');
  const note = [...container.querySelectorAll('button')].find((button) =>
    button.getAttribute('aria-label')?.startsWith('Files.isolatedChecksNote'),
  );
  expect([...(note?.classList ?? [])]).toEqual(
    expect.arrayContaining(['pointer-coarse:min-h-11', 'pointer-coarse:min-w-11']),
  );
});

it('gives both disclosures of a record a full target, apart from what they open', async () => {
  const { row } = await attachable({ ...reported({ reason: 'timed_out' }), output: 'log' });
  const summaries = [...(row?.querySelectorAll('summary') ?? [])];
  expect(summaries.map((summary) => summary.textContent)).toEqual([
    'Files.checkEvidence',
    'Checks.output',
  ]);
  for (const summary of summaries) {
    expect([...summary.classList]).toEqual(
      expect.arrayContaining(['min-h-6', 'pointer-coarse:min-h-11', 'pointer-coarse:min-w-11']),
    );
    expect(summary.parentElement?.className).toContain('open:[&>summary]:mb-1.5');
  }
});

const prepared = (
  preparation: Partial<NonNullable<VerificationReport['preparation']>>,
  more: Partial<VerificationReport> = {},
) =>
  reported({
    reason: 'setup_failed',
    preparation: { method: 'pnpm_frozen', inputDigest: 'e'.repeat(64), ...preparation },
    ...more,
  });
async function withPreparation(
  result: VerificationResultView,
  preparationOutput: () => Promise<unknown>,
) {
  const container = await show({}, { verifications: async () => [result], preparationOutput });
  const section = container.querySelector<HTMLElement>('[data-testid="check-preparation"]');
  if (!section) throw new Error('Missing preparation');
  const details = section.querySelector('details');
  const open = async (value = true) => {
    await act(async () => {
      const toggled = new Promise((resolve) => details?.addEventListener('toggle', resolve));
      if (details) details.open = value;
      await toggled;
    });
  };
  return { container, section, details, open };
}

it('reads the preparation output only when it is opened, and reads it once', async () => {
  let answer: (output: unknown) => void = () => {};
  const read = vi.fn(() => new Promise((resolve) => (answer = resolve)));
  const { container, section, open } = await withPreparation(
    { ...prepared({ state: 'failed', durationMs: 4200 }), output: 'log' },
    read,
  );
  const line = section.querySelector('p');
  expect(line?.textContent).toBe(
    'Files.preparation.title · Files.preparation.state.failed · Files.preparation.seconds',
  );
  expect(line?.classList).toContain('text-warning');
  const output = [...container.querySelectorAll('summary')].find(
    (summary) => summary.textContent === 'Checks.output',
  );
  expect(output && section.compareDocumentPosition(output)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(read).not.toHaveBeenCalled();
  await open();
  expect(read).toHaveBeenCalledExactlyOnceWith('session', 'verification_1');
  expect(section.querySelector('[role="status"]')?.textContent).toBe('Files.preparation.loading');
  await act(async () => answer({ available: true, text: 'ERR_PNPM', truncated: true }));
  expect(section.querySelector('pre')?.textContent).toBe('ERR_PNPM');
  expect(section.textContent).toContain('Files.preparation.truncated');
  await open(false);
  await open();
  expect(read).toHaveBeenCalledOnce();
});

it('says a preparation output is not kept without an alarm, and offers a failed read again', async () => {
  const read = vi
    .fn<() => Promise<unknown>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ available: false });
  const { section, open } = await withPreparation(prepared({ state: 'failed' }), read);
  await open();
  expect(section.querySelector('[role="alert"]')?.textContent).toBe('Files.preparation.unread');
  await act(async () => section.querySelector('button')?.click());
  expect(section.querySelector('[role="alert"]')).toBeNull();
  expect(section.textContent).toContain('Files.preparation.unavailable');
  expect(section.querySelector('pre')).toBeNull();
});

it.each([undefined, 'running'] as const)(
  'offers no preparation output for a record that has none yet: %s',
  async (state) => {
    const { section, details } = await withPreparation(
      prepared(state ? { state } : {}),
      vi.fn(async () => ({ available: false })),
    );
    expect(section.textContent).toBe(
      ['Files.preparation.title', ...(state ? ['Files.preparation.state.running'] : [])].join(
        ' · ',
      ),
    );
    expect(details).toBeNull();
  },
);

it('does not ask for a narrower check when the installation ran out of time', async () => {
  const { container } = await withPreparation(
    prepared({ state: 'failed' }, { reason: 'timed_out', timedOut: true }),
    vi.fn(),
  );
  expect(container.textContent).toContain('CheckQueue.next.setup_failed');
  expect(container.textContent).not.toContain('CheckQueue.next.timed_out');
});

it.each([
  ['runtime_unavailable', 'Files.preparation.refused.runtime_unavailable'],
  ['preparation_inputs_unsupported', 'Files.preparation.refused.preparation_inputs_unsupported'],
  ['preparation_isolation_unsupported', 'Files.preparation.isolated'],
])('says what a refused installation needs by its reason: %s', async (reason, said) => {
  const command = { id: 'unit', name: 'Unit', argv: ['pnpm', 'test'], timeoutMs: 1000 };
  const container = await mount(
    [],
    [{ ...command, preparation: 'pnpm_frozen' }],
    vi.fn(async () => {
      throw new ApiError(403, 'CAPABILITY_DENIED', 'any words', { reason });
    }),
  );
  await act(async () =>
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Files.runCheck:Unit')
      ?.click(),
  );
  const alert = container.querySelector('[role="alert"]')?.textContent;
  expect(alert?.startsWith(said)).toBe(true);
  if (reason === 'preparation_isolation_unsupported') expect(alert).toBe(isolationAdvice.join(' '));
});

it('keeps exit 127 from a check that ran as a failure that can draft a fix', async () => {
  const { row } = await attachable(
    reported(
      { state: 'completed', verdict: 'fail', exitCode: 127 },
      { state: 'failed', exitCode: 127, output: 'module not found' },
    ),
  );
  expect(row.querySelector('.text-destructive')?.textContent).toBe('Files.checkVerdict.fail');
  expect(row.querySelector('.text-warning')).toBeNull();
  expect(row.textContent).toContain('Checks.draftFix');
});

it('says on the record itself which command was missing, without a second line above', async () => {
  const { container, row } = await attachable(reported({ reason: 'start_failed' }), {
    checkQueue: [
      {
        verificationId: 'verification_1',
        commandId: 'readme',
        name: 'README has a title',
        state: 'skipped',
        reason: 'command_not_found',
        missingCommand: 'node',
        attempts: 1,
      },
    ],
  });
  expect(row.querySelector('.text-warning')?.textContent).toBe('CheckQueue.commandMissing:node');
  expect(container.textContent).not.toContain('Errors.checkCommandNotFound');
});

it('runs a check from its own row once it has one, and from the bar above until then', async () => {
  const verify = vi.fn(async () => ({}));
  const container = await mount(
    [record(['node', '-e', '0'])],
    [
      { id: 'readme', name: 'README has a title', argv: ['node'], timeoutMs: 1000 },
      { id: 'lint', name: 'Lint', argv: ['node'], timeoutMs: 1000 },
    ],
    verify,
  );
  const row = container.querySelector<HTMLElement>('[data-testid="check-result"]');
  const named = (scope: Element | null | undefined, name: string) =>
    [...(scope?.querySelectorAll('button') ?? [])].filter(
      (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
    );
  // The row's own Run, named for its check; the bar above keeps only the check without a row.
  const rowRun = named(row, 'Files.runCheck:README has a title');
  expect(rowRun).toHaveLength(1);
  expect(named(container, 'Files.runCheck:README has a title')).toHaveLength(1);
  expect(named(container, 'Files.runCheck:Lint')).toHaveLength(1);
  expect(row?.contains(named(container, 'Files.runCheck:Lint')[0] ?? null)).toBe(false);
  await act(async () => rowRun[0]?.click());
  expect(verify).toHaveBeenCalledWith('session', 'readme');
});

const readmeCheck = [{ id: 'readme', name: 'README has a title', argv: ['node'], timeoutMs: 1000 }];
const buttonNamed = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
  );

it('names the missing executable when a person runs a check', async () => {
  const verify = vi
    .fn<() => Promise<object>>()
    .mockRejectedValue(new ApiError(404, 'CHECK_COMMAND_NOT_FOUND', 'Command not found: node'));
  const container = await mount([], readmeCheck, verify);
  await act(async () => buttonNamed('Files.runCheck:README has a title')?.click());
  expect(alerts(container)).toEqual(['Errors.checkCommandNotFound:node']);
});

it.each([false, true])(
  'shows a skipped automatic check without a failed result or fix action (registered=%s)',
  async (registered) => {
    const verify = vi
      .fn<() => Promise<object>>()
      .mockRejectedValue(new ApiError(404, 'CHECK_COMMAND_NOT_FOUND', 'Command not found: node'));
    const container = await show(
      {
        runId: 'run_1',
        binding: registered ? ({ verifyCommands: readmeCheck } as WorkspaceBindingView) : null,
      },
      {
        verify,
        verifications: async () => [],
        runResultBundle: async () =>
          resultBundle({
            checkQueue: [
              {
                commandId: 'readme',
                name: 'README has a title',
                state: 'skipped',
                reason: 'command_not_found',
                missingCommand: 'node',
                attempts: 0,
              },
            ],
          }),
      },
    );
    expect(container.textContent).toContain('Errors.checkCommandNotFound:node');
    expect(container.textContent).not.toContain('Checks.draftFix');
    expect(emptyState(container)).toBeNull();
    expect(rows(container)).toHaveLength(0);
    if (!registered) return;
    await act(async () => buttonNamed('Files.runCheck:README has a title')?.click());
    expect(alerts(container)).toEqual(['Errors.checkCommandNotFound:node']);
    expect(container.textContent?.match(/Errors\.checkCommandNotFound:node/g)).toHaveLength(1);
  },
);

it('says why an automatic check never started', async () => {
  const container = await show(
    { runId: 'run_1' },
    {
      verifications: async () => [],
      runResultBundle: async () =>
        resultBundle({
          checkQueue: [
            {
              commandId: 'unit',
              name: 'Unit',
              state: 'skipped',
              reason: 'start_failed',
              attempts: 3,
            },
          ],
        }),
    },
  );
  expect(container.textContent).toContain('Unit · CheckQueue.reason.start_failed');
  expect(emptyState(container)).toBeNull();
});

it('says that a check already failed before the work, without calling it a failure of the work', async () => {
  const failedCheck = { ...record(['false']), state: 'failed', exitCode: 1 } as const;
  const read = async (runId: string, checks: ReturnType<typeof bundleCheck>[]) =>
    show(
      { runId },
      {
        verifications: async () => [failedCheck],
        runResultBundle: async () => resultBundle({ checks }),
      },
    );
  const ours = { verificationId: failedCheck.verificationId, commandId: 'readme' };
  const before = await read('run_before', [
    bundleCheck('readme', 'fail', { ...ours, advisory: 'already_failing' }),
  ]);
  expect(rows(before)[0]?.textContent).toContain('MeetingsHandoff.checksAlreadyFailing');
  expect(rows(before)[0]?.textContent).not.toContain('Files.checkState.failed');
  expect(before.querySelector('.text-destructive')).toBeNull();
  const after = await read('run_after', [bundleCheck('readme', 'fail', ours)]);
  expect(rows(after)[0]?.textContent).toContain('Files.checkState.failed');
  const fixed = await read('run_fixed', [
    bundleCheck('readme', 'fail', { ...ours, advisory: 'already_failing' }),
    bundleCheck('readme', 'pass', { verificationId: 'later', commandId: 'readme' }),
  ]);
  expect(rows(fixed)[0]?.textContent).toContain('MeetingsHandoff.checksAlreadyFailing');
});

it('says in one line that invalid repository content refused a check, and opens no review', async () => {
  const verify = vi.fn<(...args: unknown[]) => Promise<object>>().mockRejectedValueOnce(
    new ApiError(403, 'REPOSITORY_TRUST_REQUIRED', 'Invalid repository execution content.', {
      recovery: { kind: 'review_repository_trust' },
    }),
  );
  const container = await mount([], readmeCheck, verify);
  await act(async () => buttonNamed('Files.runCheck:README has a title')?.click());
  expect(verify).toHaveBeenCalledWith('session', 'readme');
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.textContent).not.toContain('Checks.needsReview');
  expect(buttonNamed('Checks.review')).toBeUndefined();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('shows a record command with the quoting a shell needs to read the same arguments', async () => {
  const container = await mount(
    [record(['node', '-e', "console.log('README has a title')"])],
    [{ id: 'readme', name: 'README has a title', argv: ['node'], timeoutMs: 1000 }],
  );
  expect(container.querySelector('[data-testid="checks-empty"]')).toBeNull();
  expect(container.querySelector('[data-testid="check-result"] code')?.textContent).toBe(
    `node -e "console.log('README has a title')"`,
  );
  // The project tools stay one step away once checks exist.
  expect(container.querySelector('a[aria-label="Checks.openProjectTools"]')).not.toBeNull();
});

async function show(
  props: Partial<Parameters<typeof Checks>[0]>,
  workspaces: Record<string, unknown> | null = { verifications: async () => [], verify: vi.fn() },
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.services = workspaces
    ? { mode: 'server', workspaceId: 'host', workspaces }
    : { mode: 'browser' };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <Checks
        sessionId="session"
        projectId="project_a"
        binding={null}
        changed={0}
        titled={false}
        {...props}
      />,
    ),
  );
  await act(async () => {});
  return container;
}
const emptyState = (container: HTMLElement) =>
  container.querySelector('[data-testid="checks-empty"]');
const alerts = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent);
const rows = (container: HTMLElement) => container.querySelectorAll('[data-testid="check-result"]');
const again = (container: HTMLElement) =>
  [...container.querySelectorAll('button')].filter(
    (button) => button.textContent === 'Files.retry',
  );
const reads = () => vi.fn<() => Promise<VerificationResultView[]>>();

// docs/specs/workbench.md: what is not read yet, or could not be read, is never shown as none.
it('does not say there are no checks while the folder link is being read', async () => {
  const container = await show({ binding: undefined });
  expect(emptyState(container)).toBeNull();
});

it('does not say there are no checks before the records are read', async () => {
  const container = await show({}, { verifications: () => new Promise(() => {}), verify: vi.fn() });
  expect(emptyState(container)).toBeNull();
});

it('says there are no checks where there is no service to read them from', async () => {
  const container = await show({}, null);
  expect(emptyState(container)).not.toBeNull();
});

it('a failed read of the records says why and offers Try again, never "no checks"', async () => {
  const verifications = reads()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([record(['true'])]);
  const container = await show({}, { verifications, verify: vi.fn() });
  expect(alerts(container)).toEqual(['Files.checksReadFailed']);
  expect(emptyState(container)).toBeNull();
  await act(async () => again(container)[0]?.click());
  await act(async () => {});
  expect(alerts(container)).toEqual([]);
  expect(rows(container)).toHaveLength(1);
});

it('updates a pass after an external edit while open and coalesces background reads', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  cleanups.push(async () => {
    focus.mockRestore();
    visibility.mockRestore();
    vi.useRealTimers();
  });
  const passed = record(['true']);
  const delayed = Promise.withResolvers<VerificationResultView[]>();
  const verifications = reads()
    .mockResolvedValueOnce([passed])
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue([{ ...passed, stale: true }]);
  const container = await show({}, { verifications });
  expect(container.textContent).toContain('Checks.current');
  const advance = async (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  focus.mockReturnValue(false);
  await advance(15000);
  visibility.mockReturnValue('hidden');
  focus.mockReturnValue(true);
  await advance(15000);
  expect(verifications).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue('visible');
  await advance(15000);
  expect(verifications).toHaveBeenCalledTimes(2);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    delayed.resolve([passed]);
  });
  expect(verifications).toHaveBeenCalledTimes(3);
  expect(container.textContent).toContain('Files.stale');
  expect(container.textContent).not.toContain('Checks.current');
});

it('keeps the rows and goes on reading a running check when a later read fails', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  cleanups.push(async () => {
    focus.mockRestore();
    vi.useRealTimers();
  });
  const verifications = reads()
    .mockResolvedValueOnce([{ ...record(['true']), state: 'running' }])
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([record(['true'])]);
  const container = await show({}, { verifications, verify: vi.fn() });
  expect(rows(container)).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(alerts(container)).toEqual(['Files.checksReadFailed']);
  expect(rows(container)).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(alerts(container)).toEqual([]);
  expect(verifications).toHaveBeenCalledTimes(3);
});

it('says one failure when the folder link and the records both cannot be read, and Try again reads both', async () => {
  const verifications = reads().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
  const container = await show({ folderFailed: 'offline' }, { verifications, verify: vi.fn() });
  expect(alerts(container)).toEqual(['Files.folderReadFailed']);
  expect(again(container)).toHaveLength(1);
  const asked = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, asked);
  cleanups.push(async () => window.removeEventListener(WORKSPACE_CHANGED, asked));
  await act(async () => again(container)[0]?.click());
  expect(asked).toHaveBeenCalledOnce();
  expect(verifications).toHaveBeenCalledTimes(2);
});

it('adds no failure of its own under one the host already says', async () => {
  const verifications = reads().mockRejectedValue(new Error('offline'));
  const container = await show(
    { folderFailed: 'offline', readFailureSaid: true },
    { verifications, verify: vi.fn() },
  );
  expect(alerts(container)).toEqual([]);
  expect(emptyState(container)).toBeNull();
});

it('a run row reads its check again when a check starts or ends, without a reload', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const results: VerificationResultView[] = [];
  const verify = vi.fn(async () => {
    results.push(record(['node', 'check.mjs']));
    return {};
  });
  fixture.services = {
    mode: 'server',
    workspaceId: 'host',
    workspaces: {
      verifications: async () => [...results],
      verify,
      runResultBundle: async () =>
        resultBundle({ runId: 'run_1', checks: results.map(() => bundleCheck('readme', 'pass')) }),
    },
  };
  const Row = () => (
    <output>
      <RunResult
        result={useRunResult('session', 'run_1', 'succeeded')}
        sessionId="session"
        runId="run_1"
        latest
        held={false}
        onOpenBrief={() => {}}
        onOpenChanges={() => {}}
        onOpenPanel={() => {}}
      />
    </output>
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <>
        <Row />
        <Checks
          sessionId="session"
          projectId="project_a"
          binding={
            {
              verifyCommands: [
                { id: 'readme', name: 'README has a title', argv: ['node', 'check.mjs'] },
              ],
            } as WorkspaceBindingView
          }
          changed={0}
          titled={false}
        />
      </>,
    ),
  );
  await act(async () => {});
  expect(container.querySelector('output')?.textContent).toContain('Sessions.notChecked');
  const heard = vi.fn();
  window.addEventListener(CHECKS_CHANGED, heard);
  cleanups.push(async () => window.removeEventListener(CHECKS_CHANGED, heard));
  await act(async () => {
    [...container.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('README has a title'))
      ?.click();
  });
  await act(async () => {});
  expect(verify).toHaveBeenCalled();
  expect(heard).toHaveBeenCalledTimes(1);
  expect(container.querySelector('output')?.textContent).toContain('RunResult.checks.pass');
  expect(container.querySelector('output')?.textContent).not.toContain('Sessions.notChecked');
});

it('offers the checks found in the manifest from the empty view, in project settings', async () => {
  const candidates = [
    { name: 'test', argv: ['pnpm', 'run', 'test'] },
    { name: 'lint', argv: ['pnpm', 'run', 'lint'] },
  ];
  const checkCandidates = vi.fn(async () => ({ bindingId: 'binding', candidates }));
  const container = await mount(
    [],
    [],
    undefined,
    undefined,
    false,
    { workspaces: { verifications: async () => [], checkCandidates } },
    { bindingId: 'binding' },
  );
  const link = container.querySelector('[data-testid="checks-empty"] a');
  expect(link?.textContent).toBe('Checks.reviewSuggested');
  expect(link?.getAttribute('href')).toContain('/settings/project');
  expect(checkCandidates).toHaveBeenCalledExactlyOnceWith('project_a');
});

const direct = { bindingId: 'binding', identity: 'e'.repeat(64), checksRevision: 4 };
const snapshotRecord = (
  operationId: string,
  more: Partial<VerificationReport> = {},
): SnapshotVerificationView => {
  const { report, ...row } = reported({ state: 'completed', verdict: 'pass', ...more });
  if (!report) throw new Error('missing report');
  const capturedAt = '2026-12-28T01:02:00.000Z';
  return {
    verificationId: `snapshot_${operationId}`,
    commandId: row.commandId,
    name: row.name,
    argv: row.argv,
    tree: row.tree,
    capturedAt,
    output: row.output,
    configChanged: false,
    report: {
      ...report,
      owner: {
        kind: 'direct_snapshot',
        sessionId: 'session',
        operationId,
        bindingId: 'binding',
        identity: direct.identity,
        capturedAt,
      },
    },
  };
};
async function mountDirect(
  start: (id: string, request: StartSnapshotVerification) => Promise<{ verificationId: string }>,
  records: () => SnapshotVerificationView[],
) {
  const cancelVerification = vi.fn(async () => {});
  const container = await mount(
    [],
    [{ id: 'readme', name: 'Readme', argv: ['node', 'readme.cjs'], timeoutMs: 1000 }],
    undefined,
    undefined,
    false,
    {
      workspaces: {
        verifications: async () => [],
        snapshotVerifications: async () => ({ target: direct, records: records() }),
        startSnapshotVerification: start,
        cancelVerification,
      },
    },
    { bindingId: 'binding', checksRevision: 4 },
  );
  const named = (name: string) =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === name);
  const press = async (name: string) => {
    await act(async () => named(name)?.click());
    await act(async () => {});
  };
  return { container, named, press, cancelVerification };
}

it('starts one snapshot check however often the answer is lost', async () => {
  const requests: StartSnapshotVerification[] = [];
  const start = vi.fn(async (_id: string, request: StartSnapshotVerification) => {
    requests.push(request);
    if (requests.length === 1) throw new TypeError('lost');
    if (requests.length === 2) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'lost');
    return { verificationId: 'verification' };
  });
  let received: SnapshotVerificationView[] = [];
  const { container, named, press } = await mountDirect(start, () => received);
  const button = named('Files.snapshot.run');
  expect(named('Files.runCheck:Readme')).toBeUndefined();
  expect(document.getElementById(button?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'Files.snapshot.note',
  );
  await press('Files.snapshot.run');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Files.snapshot.unconfirmed');
  await press('Files.snapshot.run');
  await press('Files.snapshot.run');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(requests[0]).toEqual({
    operationId: expect.any(String),
    commandId: 'readme',
    expectedBindingId: 'binding',
    expectedIdentity: direct.identity,
    expectedChecksRevision: 4,
  });
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]).toEqual(requests[0]);
  start.mockImplementationOnce(async (_id, request) => {
    requests.push(request);
    received = [snapshotRecord(request.operationId)];
    throw new TypeError('lost');
  });
  await press('Files.snapshot.run');
  expect(requests[3]?.operationId).not.toBe(requests[0]?.operationId);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await press('Files.snapshot.run');
  expect(requests[4]?.operationId).not.toBe(requests[3]?.operationId);
});

it('forgets a refused snapshot request instead of sending it again', async () => {
  const requests: string[] = [];
  const { container, press } = await mountDirect(
    async (_id, { operationId }) => {
      requests.push(operationId);
      throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
    },
    () => [],
  );
  await press('Files.snapshot.run');
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/^Errors\.changed/);
  await press('Files.snapshot.run');
  expect(requests[1]).not.toBe(requests[0]);
});

it.each([
  { code: 'RUN_ALREADY_ACTIVE', status: 409, said: 'Files.snapshot.busy' },
  { code: 'LIMIT_REACHED', status: 409, said: 'Files.snapshot.limit' },
  { code: 'LIMIT_REACHED', status: 429, said: 'Errors.rate' },
] as const)(
  'explains a snapshot refused with $code and $status as $said',
  async ({ code, status, said }) => {
    const { container, press } = await mountDirect(
      async () => {
        throw new ApiError(status, code, 'refused');
      },
      () => [],
    );
    await press('Files.snapshot.run');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(said);
  },
);

it('names a snapshot result by its tree and time and never calls it current', async () => {
  const done = snapshotRecord('done');
  const running = snapshotRecord('running', {
    state: 'running',
    verdict: 'not_evaluated',
    endedAt: null,
  });
  const { container, press, named, cancelVerification } = await mountDirect(
    async () => ({ verificationId: 'verification' }),
    () => [running, { ...done, configChanged: true }],
  );
  const rows = [...container.querySelectorAll('[data-testid="snapshot-result"]')];
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.querySelector('time')?.textContent).toBe('Files.snapshot.label');
    expect(row.textContent).not.toContain('Checks.current');
  }
  expect(rows[1]?.textContent).toContain('Files.configChanged');
  expect(named('Files.snapshot.run')?.disabled).toBe(true);
  await press('Files.cancelCheck');
  expect(cancelVerification).toHaveBeenCalledExactlyOnceWith('session', running.verificationId);
});

it.each([
  { mode: 'worktree', target: null, shown: 'Files.runCheck:Readme', hidden: 'Files.snapshot.run' },
  { mode: 'direct', target: direct, shown: 'Files.snapshot.run', hidden: 'Files.runCheck:Readme' },
])(
  'offers no check until the first snapshot read answers, then the $mode one after Retry',
  async ({ target, shown, hidden }) => {
    const down = () => Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
    const snapshotVerifications =
      vi.fn<() => Promise<{ target: typeof target; records: SnapshotVerificationView[] }>>(down);
    const container = await mount(
      [record(['true'])],
      [
        { id: 'readme', name: 'Readme', argv: ['true'], timeoutMs: 1000 },
        { id: 'unit', name: 'Unit', argv: ['true'], timeoutMs: 1000 },
      ],
      undefined,
      undefined,
      false,
      { workspaces: { verifications: async () => [record(['true'])], snapshotVerifications } },
      { bindingId: 'binding', checksRevision: 4 },
    );
    const labels = () =>
      [...container.querySelectorAll('button')].map(
        (button) => button.getAttribute('aria-label') ?? button.textContent ?? '',
      );
    const startable = () =>
      labels().filter((label) => /^Files\.(runCheck|snapshot\.run)/.test(label));
    const alert = () => container.querySelector('[role="alert"]')?.textContent;
    const retry = async () => {
      const button = [...container.querySelectorAll('button')].find(
        (item) => item.textContent === 'Files.retry',
      );
      button?.focus();
      await act(async () => button?.click());
      await act(async () => {});
      return button;
    };
    expect(alert()).toBe('Files.snapshot.unknown');
    expect(startable()).toEqual([]);

    const pressed = await retry();
    expect(snapshotVerifications).toHaveBeenCalledTimes(2);
    expect(alert()).toBe('Files.snapshot.unknown');
    expect(document.activeElement).toBe(pressed);
    expect(startable()).toEqual([]);

    const answer = Promise.withResolvers<{ target: typeof target; records: [] }>();
    snapshotVerifications.mockReturnValue(answer.promise);
    await retry();
    expect(pressed?.getAttribute('aria-busy')).toBe('true');
    expect(alert()).toBe('Files.snapshot.unknown');
    expect(startable()).toEqual([]);

    await act(async () => answer.resolve({ target, records: [] }));
    expect(alert()).toBeUndefined();
    expect(labels()).not.toContain('Files.retry');
    expect(startable().some((label) => label.startsWith(shown))).toBe(true);
    expect(startable().some((label) => label.startsWith(hidden))).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('section'));
  },
);

it('keeps what it knows about the folder when a later snapshot read fails, and reads it again', async () => {
  let down = false;
  const { container, named, press } = await mountDirect(
    async () => ({ verificationId: 'verification' }),
    () => {
      if (down) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'down');
      return [];
    },
  );
  down = true;
  await press('Files.snapshot.run');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Files.snapshot.unread');
  expect(named('Files.snapshot.run')).toBeDefined();
  down = false;
  await press('Files.retry');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it.each([
  { order: 'records first', first: 'records', snapshotAnswers: true },
  { order: 'the snapshot first', first: 'snapshot', snapshotAnswers: true },
  { order: 'both together', first: 'both', snapshotAnswers: true },
  { order: 'only the records', first: 'records', snapshotAnswers: false },
])('keeps the focus in Checks when both reads failed and recover: $order', async (example) => {
  const { first, snapshotAnswers } = example;
  const down = () => Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
  const verifications = vi.fn<() => Promise<VerificationResultView[]>>(down);
  const snapshotVerifications = vi.fn<() => Promise<{ target: null; records: [] }>>(down);
  const container = await mount(
    [],
    [{ id: 'readme', name: 'Readme', argv: ['true'], timeoutMs: 1000 }],
    undefined,
    undefined,
    false,
    { workspaces: { verifications, snapshotVerifications } },
  );
  const region = container.querySelector('section');
  const retries = () =>
    [...container.querySelectorAll('button')].filter((item) => item.textContent === 'Files.retry');
  const alerts = () =>
    [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
  expect(alerts()).toEqual(['Files.checksReadFailed', 'Files.snapshot.unknown']);
  expect(retries()).toHaveLength(1);

  const records = Promise.withResolvers<VerificationResultView[]>();
  const snapshot = Promise.withResolvers<{ target: null; records: [] }>();
  verifications.mockReturnValue(records.promise);
  snapshotVerifications.mockReturnValue(snapshot.promise);
  const pressed = retries()[0];
  pressed?.focus();
  await act(async () => pressed?.click());
  expect(document.activeElement).toBe(pressed);

  const readRecords = () => records.resolve([]);
  const readSnapshot = () => {
    if (snapshotAnswers) snapshot.resolve({ target: null, records: [] });
    else snapshot.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
  };
  if (first === 'both') {
    await act(async () => {
      readRecords();
      readSnapshot();
    });
  } else if (first === 'records') {
    await act(async () => readRecords());
    expect(alerts()).toEqual(['Files.snapshot.unknown']);
    expect(pressed?.isConnected).toBe(false);
    expect(retries()).toHaveLength(1);
    expect(retries()[0]?.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(retries()[0]);
    await act(async () => readSnapshot());
  } else {
    await act(async () => readSnapshot());
    expect(alerts()).toEqual(['Files.checksReadFailed']);
    expect(document.activeElement).toBe(pressed);
    await act(async () => readRecords());
  }
  expect(alerts()).toEqual(snapshotAnswers ? [] : ['Files.snapshot.unknown']);
  expect(document.activeElement).toBe(snapshotAnswers ? region : retries()[0]);
});

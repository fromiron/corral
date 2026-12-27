// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  RunIntegrationReceipt,
  RunIntegrationRevert,
  RunResultBundle,
  WholeCopyApply,
  WholeCopyPlan,
} from '@corral/contracts';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LatestRunApply, RunApply, WorktreeApply } from './RunApply.tsx';
import {
  applyReceipt,
  applyRevert,
  EARLIER,
  planFile,
  resultBundle,
  wholeCopyPlan,
} from './runResult.fixture.ts';

const fixture = vi.hoisted(() => ({ services: {} }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, search }: { children?: ReactNode; search?: Record<string, string> }) => (
    <a href={`/open?${new URLSearchParams(search).toString()}`}>{children}</a>
  ),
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
const applied = (operationId = 'cmd_1') =>
  applyReceipt(
    'applied',
    [{ path: 'own.ts', action: 'write', outcome: 'applied', reason: null }],
    operationId,
  );

interface Server {
  wholeCopyPlan: ReturnType<typeof vi.fn<() => Promise<WholeCopyPlan>>>;
  applyWholeCopy: ReturnType<
    typeof vi.fn<(sessionId: string, command: WholeCopyApply) => Promise<RunIntegrationReceipt>>
  >;
  runIntegration: ReturnType<
    typeof vi.fn<(sessionId: string, operationId: string) => Promise<RunIntegrationReceipt>>
  >;
  runIntegrationRevert: ReturnType<
    typeof vi.fn<(sessionId: string, operationId: string) => Promise<RunIntegrationRevert | null>>
  >;
  revertRunIntegration: ReturnType<typeof vi.fn<() => Promise<RunIntegrationRevert>>>;
}

function server(plan: WholeCopyPlan): Server {
  return {
    wholeCopyPlan: vi.fn(async () => plan),
    applyWholeCopy: vi.fn(async (_sessionId, command) => applied(command.operationId)),
    runIntegration: vi.fn(async (_sessionId, operationId) => applied(operationId)),
    runIntegrationRevert: vi.fn(async () => null),
    revertRunIntegration: vi.fn(async () =>
      applyRevert('reverted', [{ path: 'own.ts', outcome: 'reverted', reason: null }]),
    ),
  };
}

async function mount(
  workspaces: Server,
  props: {
    integrations?: RunResultBundle['integrations'];
    held?: boolean;
    listed?: readonly string[];
  } = {},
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
    root.render(
      <RunApply
        sessionId="session"
        runId="run_2"
        integrations={props.integrations ?? []}
        held={props.held ?? false}
        runNumber={(runId) => (runId === 'run_1' ? 1 : undefined)}
        listed={props.listed}
      />,
    ),
  );
  await act(async () => {});
  return container;
}

const applyButton = (view: HTMLElement) =>
  view.querySelector<HTMLButtonElement>('[data-testid="apply-original"]');
const press = async (button: HTMLElement | null | undefined) => {
  await act(async () => button?.click());
  await act(async () => {});
};
const named = (view: HTMLElement, name: string) =>
  [...view.querySelectorAll('button')].find((button) => button.textContent?.includes(name));
const receipts = (view: HTMLElement) =>
  [...view.querySelectorAll<HTMLElement>('[data-testid="apply-receipt"]')].map(
    (receipt) => receipt.dataset.state,
  );

it('lists what it will not write and folds the files it will, counting those from elsewhere', async () => {
  const view = await mount(
    server(
      wholeCopyPlan([
        planFile('own.ts'),
        planFile('clash.ts', 'conflict'),
        planFile('earlier.ts', 'apply', [EARLIER]),
        planFile('outside.ts', 'apply', [{ kind: 'outside_run' }], { action: 'delete' }),
        planFile('same.ts', 'skip'),
      ]),
    ),
    { listed: ['own.ts'] },
  );
  const rows = [...view.querySelectorAll('[data-testid="apply-plan"] li')].map(
    (row) => row.textContent,
  );
  expect(rows).toEqual([
    'RunResult.outcome.conflictclash.tsRunResult.conflict · RunResult.reason.original_changed',
  ]);
  expect(view.querySelector('[data-testid="apply-own"]')?.hasAttribute('hidden')).toBe(true);
  expect(view.textContent).toContain('RunResult.included{"foreign":2}');
  expect(view.textContent).toContain('RunResult.same{"count":1}');
  expect(view.textContent?.indexOf('RunResult.wholeWorktree')).toBeGreaterThanOrEqual(0);
  expect(view.textContent?.indexOf('RunResult.wholeWorktree')).toBeLessThan(
    view.textContent?.indexOf('clash.ts') ?? 0,
  );
  expect(applyButton(view)?.textContent).toBe('RunResult.apply{"count":3}');
  await press(named(view, 'RunResult.included'));
  expect(view.querySelector('[data-testid="apply-own"]')?.hasAttribute('hidden')).toBe(false);
  expect(
    [...view.querySelectorAll('[data-testid="apply-own"] li')].map((row) => row.textContent),
  ).toEqual([
    'earlier.tsRunResult.action.write · RunResult.origin.run{"number":1}',
    'outside.tsRunResult.action.delete · RunResult.origin.outside_run',
    'own.tsRunResult.action.write',
  ]);
});

it('leaves the own count out when it would only repeat the changed files listed above it', async () => {
  const echo = await mount(server(wholeCopyPlan([planFile('own.ts')])), { listed: ['own.ts'] });
  expect(echo.textContent).not.toContain('RunResult.own');
  expect(applyButton(echo)?.textContent).toBe('RunResult.apply{"count":1}');
  const more = await mount(server(wholeCopyPlan([planFile('own.ts')])), {
    listed: ['own.ts', 'gone.ts'],
  });
  expect(more.textContent).toContain('RunResult.own{"count":1}');
});

it('one press sends the plan that is shown as the consent, and its receipt takes the place of the action', async () => {
  const plan = wholeCopyPlan([planFile('own.ts')]);
  const workspaces = server(plan);
  const view = await mount(workspaces);
  workspaces.wholeCopyPlan.mockResolvedValue(wholeCopyPlan([planFile('own.ts', 'skip')], 'f'));
  await press(applyButton(view));
  expect(workspaces.applyWholeCopy).toHaveBeenCalledOnce();
  const command = workspaces.applyWholeCopy.mock.calls[0]?.[1];
  expect(command).toEqual({
    operationId: expect.stringMatching(/^cmd_/),
    scope: plan.scope,
    target: plan.target,
    copyTree: plan.copyTree,
    originalsHash: plan.originalsHash,
    planDigest: plan.planDigest,
  });
  expect(receipts(view)).toEqual(['applied']);
  expect(view.textContent).toContain('RunResult.receipt.applied{"count":1}');
  expect(applyButton(view)).toBeNull();
  expect(view.querySelector('[data-testid="apply-nothing"]')).toBeNull();
  expect(view.querySelector('[data-testid="apply-revert"]')).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each(['copy_changed', 'original_changed', 'scope_mismatch'])(
  'a plan refused for %s is read again and waits for a new press, which is a new consent',
  async (reason) => {
    const workspaces = server(wholeCopyPlan([planFile('own.ts')], 'd'));
    const view = await mount(workspaces);
    workspaces.applyWholeCopy.mockRejectedValueOnce(
      new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason }),
    );
    const fresh = wholeCopyPlan([planFile('own.ts'), planFile('new.ts')], 'f');
    workspaces.wholeCopyPlan.mockResolvedValue(fresh);
    await press(applyButton(view));
    expect(workspaces.applyWholeCopy).toHaveBeenCalledOnce();
    expect(view.querySelector('[data-testid="apply-plan-changed"]')?.textContent).toBe(
      'RunResult.planChanged',
    );
    expect(receipts(view)).toEqual([]);
    expect(applyButton(view)?.textContent).toBe('RunResult.apply{"count":2}');
    await press(applyButton(view));
    const [first, second] = workspaces.applyWholeCopy.mock.calls.map((call) => call[1]);
    expect(second?.planDigest).toBe(fresh.planDigest);
    expect(second?.operationId).not.toBe(first?.operationId);
    expect(view.querySelector('[data-testid="apply-plan-changed"]')).toBeNull();
  },
);

it('offers a retry when the plan refresh fails after an original change', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts')]));
  const view = await mount(workspaces);
  workspaces.applyWholeCopy.mockRejectedValueOnce(
    new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason: 'original_changed' }),
  );
  const fresh = wholeCopyPlan([planFile('own.ts'), planFile('new.ts')], 'f');
  workspaces.wholeCopyPlan.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(fresh);
  await press(applyButton(view));
  expect(view.textContent).toContain('RunResult.planFailed');
  expect(applyButton(view)).toBeNull();
  await press(named(view, 'Files.retry'));
  expect(applyButton(view)?.textContent).toBe('RunResult.apply{"count":2}');
  expect(workspaces.applyWholeCopy).toHaveBeenCalledOnce();
});

it('an apply that was not answered is looked up by its own operation before anything is sent again', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts')]));
  const view = await mount(workspaces);
  workspaces.applyWholeCopy.mockRejectedValueOnce(new TypeError('fetch failed'));
  workspaces.runIntegration.mockRejectedValueOnce(new TypeError('fetch failed'));
  await press(applyButton(view));
  const sent = workspaces.applyWholeCopy.mock.calls[0]?.[1];
  expect(workspaces.runIntegration).toHaveBeenCalledWith('session', sent?.operationId);
  expect(view.querySelector('[role="alert"]')?.textContent).toBe('RunResult.unconfirmed');
  expect(applyButton(view)).toBeNull();
  await press(named(view, 'RunResult.checkAgain'));
  expect(workspaces.applyWholeCopy).toHaveBeenCalledOnce();
  expect(receipts(view)).toEqual(['applied']);
});

it('checking again resends the same body under the same operation only when no receipt exists', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts')]));
  const view = await mount(workspaces);
  workspaces.applyWholeCopy.mockRejectedValueOnce(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
  workspaces.runIntegration.mockRejectedValueOnce(absent()).mockRejectedValueOnce(absent());
  await press(applyButton(view));
  expect(view.querySelector('[role="alert"]')?.textContent).toBe('RunResult.unconfirmed');
  await press(named(view, 'RunResult.checkAgain'));
  const [first, second] = workspaces.applyWholeCopy.mock.calls.map((call) => call[1]);
  expect(second).toEqual(first);
  expect(receipts(view)).toEqual(['applied']);
});

it('a denial is said in the screen’s words and leaves the plan to press again', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts')]));
  const view = await mount(workspaces);
  workspaces.applyWholeCopy.mockRejectedValueOnce(new ApiError(409, 'RUN_ALREADY_ACTIVE', 'busy'));
  await press(applyButton(view));
  expect(view.querySelector('[role="alert"]')?.textContent).toBe(
    'Errors.busy{"command":"gh auth login"}',
  );
  expect(applyButton(view)?.disabled).toBe(false);
});

it('cannot be pressed while a run of the conversation is going, and says why', async () => {
  const view = await mount(server(wholeCopyPlan([planFile('own.ts')])), { held: true });
  expect(applyButton(view)?.disabled).toBe(true);
  expect(view.textContent).toContain('RunResult.held');
});

it('says in one line that there is nothing to apply, with no action', async () => {
  const view = await mount(server(wholeCopyPlan([planFile('same.ts', 'skip')])));
  expect(view.querySelector('[data-testid="apply-nothing"]')?.textContent).toBe(
    'RunResult.nothing',
  );
  expect(applyButton(view)).toBeNull();
  expect(view.querySelectorAll('button')).toHaveLength(0);
});

it('offers no retry where the copy was made again since the run', async () => {
  const workspaces = server(wholeCopyPlan([]));
  workspaces.wholeCopyPlan.mockRejectedValue(
    new ApiError(409, 'REVISION_CONFLICT', 'conflict', { reason: 'copy_changed' }),
  );
  const view = await mount(workspaces);
  expect(view.textContent).toBe('RunResult.planGone.copy_changed');
  expect(view.querySelectorAll('button')).toHaveLength(0);
});

it('reverting takes one press and says what was left as it is', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts', 'skip')]));
  workspaces.runIntegration.mockResolvedValue(
    applyReceipt('applied', [
      { path: 'own.ts', action: 'write', outcome: 'applied', reason: null },
      { path: 'edited.ts', action: 'write', outcome: 'applied', reason: null },
    ]),
  );
  const undone = applyRevert('partial', [
    { path: 'own.ts', outcome: 'reverted', reason: null },
    { path: 'edited.ts', outcome: 'conflict', reason: 'original_changed' },
  ]);
  workspaces.revertRunIntegration.mockResolvedValue(undone);
  const view = await mount(workspaces, {
    integrations: [{ operationId: 'cmd_1', runId: 'run_2', state: 'applied', revert: null }],
  });
  expect(view.textContent).toContain('RunResult.receipt.applied{"count":2}');
  // The result says this apply was never reverted, so no revert receipt is asked for.
  expect(workspaces.runIntegrationRevert).not.toHaveBeenCalled();
  workspaces.runIntegrationRevert.mockResolvedValue(undone);
  await press(view.querySelector<HTMLElement>('[data-testid="apply-revert"]'));
  expect(workspaces.revertRunIntegration).toHaveBeenCalledExactlyOnceWith('session', 'cmd_1');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(receipts(view)).toEqual(['revert:partial']);
  expect(view.textContent).toContain('RunResult.reverted.partial{"reverted":1,"kept":1}');
  expect(view.querySelector('[data-testid="apply-outcomes"]')?.textContent).toBe(
    'edited.tsRunResult.outcome.conflict · RunResult.reason.original_changed',
  );
  expect(view.querySelector('[data-testid="apply-revert"]')).toBeNull();
});

it('a receipt read later still shows an apply that was reverted as reverted', async () => {
  const workspaces = server(wholeCopyPlan([planFile('own.ts')]));
  workspaces.runIntegrationRevert.mockResolvedValue(
    applyRevert('reverted', [{ path: 'own.ts', outcome: 'reverted', reason: null }]),
  );
  const view = await mount(workspaces, {
    integrations: [
      { operationId: 'cmd_1', runId: 'run_2', state: 'applied', revert: { state: 'reverted' } },
    ],
  });
  expect(receipts(view)).toEqual(['revert:reverted']);
  expect(view.querySelector('[data-testid="apply-revert"]')).toBeNull();
  expect(applyButton(view)?.textContent).toBe('RunResult.apply{"count":1}');
});

it.each([
  [
    'partial',
    [
      { path: 'a.ts', action: 'write', outcome: 'applied', reason: null },
      { path: 'b.ts', action: 'write', outcome: 'conflict', reason: 'original_changed' },
    ],
    'RunResult.receipt.partial{"applied":1,"missed":1}',
    'b.tsRunResult.outcome.conflict · RunResult.reason.original_changed',
    true,
  ],
  [
    'conflict',
    [{ path: 'b.ts', action: 'write', outcome: 'conflict', reason: 'original_changed' }],
    'RunResult.receipt.conflict',
    'b.tsRunResult.outcome.conflict · RunResult.reason.original_changed',
    false,
  ],
  [
    'failed',
    [{ path: 'b.ts', action: 'write', outcome: 'unattempted', reason: 'checkpoint_failed' }],
    'RunResult.receipt.failed',
    'b.tsRunResult.outcome.unattempted · RunResult.reason.checkpoint_failed',
    false,
  ],
  [
    'uncertain',
    [
      { path: 'a.ts', action: 'write', outcome: 'applied', reason: null },
      { path: 'c.ts', action: 'write', outcome: 'uncertain', reason: 'interrupted' },
    ],
    'RunResult.receipt.uncertain{"count":1}',
    'c.tsRunResult.outcome.uncertain · RunResult.reason.interrupted',
    true,
  ],
] as const)(
  'a %s apply reads as what happened and offers only what can be done',
  async (state, files, line, rows, revertible) => {
    const workspaces = server(wholeCopyPlan([planFile('same.ts', 'skip')]));
    workspaces.runIntegration.mockResolvedValue(applyReceipt(state, [...files]));
    const view = await mount(workspaces, {
      integrations: [{ operationId: 'cmd_1', runId: 'run_2', state, revert: null }],
    });
    expect(receipts(view)).toEqual([state]);
    expect(view.querySelector('[data-testid="apply-receipt"] [role="status"]')?.textContent).toBe(
      line,
    );
    expect(view.querySelector('[data-testid="apply-outcomes"]')?.textContent).toBe(rows);
    expect(view.querySelector('[data-testid="apply-revert"]') !== null).toBe(revertible);
    expect(applyButton(view)).toBeNull();
    const inspect = view.querySelector('[data-testid="apply-outcomes"] a')?.getAttribute('href');
    expect(inspect ?? null).toBe(
      state === 'uncertain' ? '/open?panel=document&file=c.ts&target=original' : null,
    );
  },
);

it('a conflict the plan still lists is said once, by the plan, and the receipt keeps the ones it no longer lists', async () => {
  const workspaces = server(wholeCopyPlan([planFile('b.ts', 'conflict')]));
  workspaces.runIntegration.mockResolvedValue(
    applyReceipt('conflict', [
      { path: 'b.ts', action: 'write', outcome: 'conflict', reason: 'original_changed' },
      { path: 'gone.ts', action: 'write', outcome: 'conflict', reason: 'original_changed' },
    ]),
  );
  const view = await mount(workspaces, {
    integrations: [{ operationId: 'cmd_1', runId: 'run_2', state: 'conflict', revert: null }],
  });
  expect(view.querySelector('[data-testid="apply-outcomes"]')?.textContent).toBe(
    'gone.tsRunResult.outcome.conflict · RunResult.reason.original_changed',
  );
  expect(
    [...view.querySelectorAll('[data-testid="apply-plan"] li')].map((row) => row.textContent),
  ).toEqual([
    'RunResult.outcome.conflictb.tsRunResult.conflict · RunResult.reason.original_changed',
  ]);
});

// docs/specs/workbench.md: a conversation with no finished run applies its whole worktree.
async function mountWorktree(
  workspaces: Server & { integrations: ReturnType<typeof vi.fn> },
  held = false,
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
  await act(async () => root.render(<WorktreeApply sessionId="session" held={held} changed={0} />));
  await act(async () => {});
  return container;
}
const listed = (integrationId: string, state: string, runId?: string | null) => ({
  integrationId,
  decisionId: `decision_${integrationId}`,
  state,
  createdAt: '2026-12-10T00:00:00.000Z',
  ...(runId === undefined ? {} : { runId }),
  files: [],
});

it('plans the whole worktree when no run has finished, and shows its applies oldest first', async () => {
  const workspaces = {
    ...server({ ...wholeCopyPlan([planFile('own.ts')]), scope: { kind: 'whole_copy' } }),
    integrations: vi.fn(async () => [
      listed('cmd_new', 'applied', null),
      listed('cmd_decision', 'applied'),
      listed('cmd_old', 'applied', null),
    ]),
  };
  workspaces.runIntegrationRevert.mockImplementation(async (_session, operationId) =>
    operationId === 'cmd_old'
      ? applyRevert('reverted', [{ path: 'own.ts', outcome: 'reverted', reason: null }])
      : null,
  );
  const view = await mountWorktree(workspaces);
  expect(workspaces.wholeCopyPlan).toHaveBeenCalledWith('session', undefined);
  // No result bundle covers these applies, so each one's revert is read from its own receipt.
  expect(workspaces.runIntegrationRevert.mock.calls.map((call) => call[1]).sort()).toEqual([
    'cmd_new',
    'cmd_old',
  ]);
  expect(receipts(view)).toEqual(['revert:reverted', 'applied']);
  expect(applyButton(view)?.disabled).toBe(false);
  await press(applyButton(view));
  expect(workspaces.applyWholeCopy).toHaveBeenCalledOnce();
  expect(workspaces.applyWholeCopy.mock.calls[0]?.[1].scope).toEqual({ kind: 'whole_copy' });
});

it('cannot apply the worktree while a run of the conversation is going', async () => {
  const workspaces = {
    ...server(wholeCopyPlan([planFile('own.ts')])),
    integrations: vi.fn(async () => []),
  };
  const view = await mountWorktree(workspaces, true);
  expect(applyButton(view)?.disabled).toBe(true);
});

it('offers nothing where the worktree cannot be applied, and a retry only for a failed read', async () => {
  const refused = {
    ...server(wholeCopyPlan([])),
    integrations: vi.fn(async () => []),
  };
  refused.wholeCopyPlan.mockRejectedValue(new ApiError(403, 'CAPABILITY_DENIED', 'no worktree'));
  const quiet = await mountWorktree(refused);
  expect(quiet.textContent).toBe('');
  const unread = {
    ...server(wholeCopyPlan([])),
    integrations: vi.fn(async () => []),
  };
  unread.wholeCopyPlan.mockRejectedValue(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down'));
  const failed = await mountWorktree(unread);
  expect(failed.querySelector('[role="alert"]')?.textContent).toBe('RunResult.planFailed');
  expect(named(failed, 'Files.retry')).toBeDefined();
});

it('finds an earlier card’s exact apply and revert in session review alongside the other whole-worktree receipts', async () => {
  const workspaces = {
    ...server(wholeCopyPlan([])),
    runResultBundle: vi.fn(async () =>
      resultBundle({
        integrations: [{ operationId: 'cmd_run', runId: 'run_2', state: 'applied', revert: null }],
      }),
    ),
    integrations: vi.fn(async () => [
      listed('cmd_run', 'applied', 'run_2'),
      listed('cmd_free', 'applied', null),
      listed('cmd_past', 'applied', 'run_1'),
      listed('cmd_decision', 'applied'),
    ]),
  };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.services = { workspaces };
  const view = document.createElement('div');
  document.body.append(view);
  const root = createRoot(view);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    view.remove();
  });
  await act(async () =>
    root.render(
      <LatestRunApply
        sessionId="session"
        runId="run_2"
        held={false}
        changed={0}
        runNumber={(id) => (id === 'run_1' ? 1 : 2)}
      />,
    ),
  );
  await act(async () => {});
  expect(workspaces.runIntegration.mock.calls.map((call) => call[1]).sort()).toEqual([
    'cmd_free',
    'cmd_past',
    'cmd_run',
  ]);
  expect(receipts(view)).toEqual(['applied', 'applied', 'applied']);
  const [past, free] = view.querySelectorAll<HTMLElement>('[data-testid="apply-receipt"]');
  expect(past?.textContent).toContain('Sessions.runNumber{"number":1}');
  await press(past?.querySelector<HTMLElement>('[data-testid="apply-revert"]'));
  expect(workspaces.revertRunIntegration).toHaveBeenCalledWith('session', 'cmd_past');
  await press(free?.querySelector<HTMLElement>('[data-testid="apply-revert"]'));
  expect(workspaces.revertRunIntegration).toHaveBeenCalledWith('session', 'cmd_free');
});

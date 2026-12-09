// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { CheckpointRestorePlan, RunResultBundle } from '@corral/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { RunRestoreOffer } from './RunRestore.tsx';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const M = messages.Checkpoints.run;
const point = { checkpointId: 'before', manifestHash: 'b'.repeat(64), target: 'working_copy' };
const snapshot = (paths: string[]) => ({
  kind: 'snapshot',
  from: 'a'.repeat(40),
  to: 'c'.repeat(40),
  files: paths.map((path) => ({ path })),
});
const bundleOf = (part: Partial<RunResultBundle>) =>
  ({ sessionId: 'session', runId: 'run', restorePoint: point, ...part }) as RunResultBundle;
const planOf = (part: Partial<CheckpointRestorePlan> = {}): CheckpointRestorePlan => ({
  target: 'working_copy',
  checkpointId: 'before',
  manifestHash: 'b'.repeat(64),
  expectedTree: 'c'.repeat(40),
  targetTree: 'a'.repeat(40),
  files: [
    { path: 'src/app.ts', status: 'M' },
    { path: 'notes/old.md', status: 'A' },
    { path: 'src/new.ts', status: 'D' },
  ],
  ...part,
});

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
});

async function mount(bundle: RunResultBundle, workspaces: Record<string, unknown> = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const api = {
    runResultBundle: vi.fn(async () => bundle),
    planCheckpointRestore: vi.fn(async () => planOf()),
    restoreCheckpoint: vi.fn(async () => ({ state: 'applied' })),
    ...workspaces,
  };
  fixture.services = { mode: 'server', workspaces: api };
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  roots.push(root);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunRestoreOffer sessionId="session" runId="run" name="Run #2" />
      </IntlProvider>,
    ),
  );
  const button = (name: string) =>
    [...document.body.querySelectorAll('button')].find(
      (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
    );
  const press = (name: string) => act(async () => button(name)?.click());
  const dialog = () => document.body.querySelector('[role="dialog"]');
  return { api, button, press, dialog };
}

it('one press shows what goes back, and one more restores it and says so', async () => {
  const changed = vi.fn();
  window.addEventListener(WORKSPACE_CHANGED, changed);
  const f = await mount(bundleOf({ changes: snapshot(['src/app.ts']) as never }));
  expect(f.dialog()).toBeNull();
  await f.press(M.action);
  expect(f.api.planCheckpointRestore).toHaveBeenCalledExactlyOnceWith(
    'session',
    'before',
    'b'.repeat(64),
  );
  const rows = [...(f.dialog()?.querySelectorAll('li') ?? [])].map((row) => row.textContent);
  expect(rows).toEqual([
    `src/app.ts${M.change.reverted}`,
    `notes/old.md${M.change.restored}`,
    `src/new.ts${M.change.removed}`,
  ]);
  expect(f.dialog()?.textContent).toContain('Restore to before Run #2');
  expect(f.api.restoreCheckpoint).not.toHaveBeenCalled();
  await f.press(M.confirm.workingCopy);
  expect(f.api.restoreCheckpoint).toHaveBeenCalledExactlyOnceWith('session', {
    operationId: expect.stringMatching(/^restore_[a-f0-9]{32}$/),
    checkpointId: 'before',
    manifestHash: 'b'.repeat(64),
    expectedTree: 'c'.repeat(40),
  });
  expect(f.dialog()?.querySelector('[role="status"]')?.textContent).toBe(
    'The worktree is back to before Run #2.',
  );
  expect(f.button(M.confirm.workingCopy)).toBeUndefined();
  expect(changed).toHaveBeenCalled();
  window.removeEventListener(WORKSPACE_CHANGED, changed);
});

it.each([
  ['a run that changed no file', bundleOf({ changes: snapshot([]) as never })],
  [
    'a run whose record cannot be proven',
    bundleOf({ changes: { kind: 'unavailable', reason: 'snapshot_missing' } }),
  ],
  [
    'a run without a restore point',
    bundleOf({ changes: snapshot(['a.txt']) as never, restorePoint: null }),
  ],
])('%s offers no restore', async (_name, bundle) => {
  const f = await mount(bundle);
  expect(f.api.runResultBundle).toHaveBeenCalledExactlyOnceWith('session', 'run');
  expect(f.button(M.action)).toBeUndefined();
});

it('a tree that already matches says so and offers nothing to press', async () => {
  const f = await mount(bundleOf({ changes: snapshot(['src/app.ts']) as never }), {
    planCheckpointRestore: vi.fn(async () => planOf({ files: [] })),
  });
  await f.press(M.action);
  expect(f.dialog()?.querySelector('[role="status"]')?.textContent).toBe(M.matches);
  expect(f.button(M.confirm.workingCopy)).toBeUndefined();
});

it('files that changed after the list was read are not restored; reading again makes a new plan', async () => {
  const restoreCheckpoint = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, 'REVISION_CONFLICT', 'private'))
    .mockResolvedValueOnce({ state: 'applied' });
  const f = await mount(bundleOf({ changes: snapshot(['src/app.ts']) as never }), {
    restoreCheckpoint,
  });
  await f.press(M.action);
  await f.press(M.confirm.workingCopy);
  expect(f.dialog()?.querySelector('[role="alert"]')?.textContent).toBe(M.changed);
  expect(f.dialog()?.textContent).not.toContain('private');
  expect(f.button(M.confirm.workingCopy)).toBeUndefined();
  await f.press(M.reread);
  expect(f.api.planCheckpointRestore).toHaveBeenCalledTimes(2);
  expect(f.dialog()?.querySelector('[role="alert"]')).toBeNull();
  await f.press(M.confirm.workingCopy);
  const [first, second] = restoreCheckpoint.mock.calls.map(([, input]) => input.operationId);
  expect(second).not.toBe(first);
  expect(f.dialog()?.querySelector('[role="status"]')).not.toBeNull();
});

it('another failure keeps the plan, and the same press sends the same operation again', async () => {
  const restoreCheckpoint = vi
    .fn()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ state: 'applied' });
  const f = await mount(bundleOf({ changes: snapshot(['src/app.ts']) as never }), {
    restoreCheckpoint,
  });
  await f.press(M.action);
  await f.press(M.confirm.workingCopy);
  expect(f.dialog()?.querySelector('[role="alert"]')?.textContent).toBe(M.failed);
  await f.press(M.confirm.workingCopy);
  const [first, second] = restoreCheckpoint.mock.calls.map(([, input]) => input.operationId);
  expect(second).toBe(first);
});

it('a plan that cannot be read says so and reads again on request', async () => {
  const planCheckpointRestore = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(planOf());
  const f = await mount(bundleOf({ changes: snapshot(['src/app.ts']) as never }), {
    planCheckpointRestore,
  });
  await f.press(M.action);
  expect(f.dialog()?.querySelector('[role="alert"]')?.textContent).toBe(M.unread);
  await f.press(M.reread);
  expect(f.dialog()?.querySelectorAll('li')).toHaveLength(3);
});

it('an original-folder run names its target, what it leaves alone, and a partial result', async () => {
  const original = { ...point, target: 'original' } as const;
  const f = await mount(
    bundleOf({
      restorePoint: original,
      changes: {
        kind: 'direct_commands',
        files: [{ path: 'a.txt', before: null, after: { mode: '100644', oid: 'f'.repeat(40) } }],
        incomplete: false,
      },
    }),
    {
      planCheckpointRestore: vi.fn(async () =>
        planOf({
          target: 'original',
          files: [{ path: 'a.txt', status: 'D' }],
          excludedPaths: [{ path: 'b.txt', reason: 'ambiguous' }],
          excludedCounts: { ambiguous: 1, unfinished: 0 },
        }),
      ),
      restoreCheckpoint: vi.fn(async () => ({ state: 'partial' })),
    },
  );
  await f.press(M.action);
  expect(f.dialog()?.textContent).toContain(messages.Checkpoints.original);
  expect(f.dialog()?.querySelector('[data-restore-excluded]')?.textContent).toContain('b.txt');
  await f.press(M.confirm.original);
  expect(f.dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
    messages.Checkpoints.restoreState.partial,
  );
});

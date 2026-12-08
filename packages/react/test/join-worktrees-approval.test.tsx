import type { JoinWorktrees, Receipt } from '@corral/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import { ApprovalPanel } from '../src/components/ApprovalPanel.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

const TREE = 'a'.repeat(40);
const join = (extra: Partial<JoinWorktrees> = {}): JoinWorktrees => ({
  purpose: 'join_worktrees',
  splitActivationId: 'split_1',
  arms: [
    {
      armIndex: 1,
      firstStepLabel: 'Write the tests',
      ref: 'refs/corral/run/run_1/arm/split_1/1',
      treeHash: TREE,
      changedFiles: ['src/a.ts', 'test/a.test.ts'],
    },
    {
      armIndex: 0,
      firstStepLabel: 'Fix the parser',
      ref: 'refs/corral/run/run_1/arm/split_1/0',
      treeHash: TREE,
      changedFiles: ['src/a.ts'],
    },
    {
      armIndex: 2,
      firstStepLabel: 'Read the docs',
      ref: 'refs/corral/run/run_1/arm/split_1/2',
      treeHash: TREE,
      changedFiles: [],
    },
  ],
  canApply: true,
  mergeStatus: 'clean',
  mergedTreeHash: TREE,
  conflictFiles: [],
  controlRevision: 3,
  ...extra,
});

function setup(
  value: JoinWorktrees,
  onMergeInGit?: (approval: unknown) => Promise<{ armIndex: number; branch: string }[]>,
) {
  const resolveApproval = vi.fn(async () => ({ status: 'applied' }) as Receipt);
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: {
        approval_join: {
          approvalId: 'approval_join',
          kind: 'route',
          joinWorktrees: value,
          routes: [{ id: 'apply_and_continue', label: 'route label from the server' }],
          subjectVersionIds: [],
          criteriaVersionId: null,
          status: 'pending',
        },
      },
    }),
    resolveApproval,
  });
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ApprovalPanel
        session={session}
        onOpenArtifact={() => {}}
        {...(onMergeInGit ? { onMergeInGit } : {})}
      />
    </IntlProvider>,
  );
  const card = screen.getByTestId('approval-approval_join');
  const button = (name: string) => within(card).queryByRole('button', { name });
  return { resolveApproval, card, button };
}

it('names each branch by its first step in arm order and decides by its own two routes', async () => {
  const f = setup(join());
  const rows = [...f.card.querySelectorAll('[data-join-arm] summary')].map(
    (row) => row.textContent,
  );
  expect(rows).toEqual([
    'Fix the parser1 file',
    'Write the tests2 files',
    'Read the docsNo changes',
  ]);
  expect(f.card.textContent).not.toContain('route label from the server');
  expect(f.button('Stop here')).toBeNull();
  expect(f.button('Apply to the worktree and continue')).toBeEnabled();
  fireEvent.click(f.button('Apply to the worktree and continue') as HTMLElement);
  await vi.waitFor(() =>
    expect(f.resolveApproval).toHaveBeenCalledWith('approval_join', 'approve', {
      routeId: 'apply_and_continue',
    }),
  );
  await vi.waitFor(() => expect(f.button('Continue with the current worktree')).toBeEnabled());
  fireEvent.click(f.button('Continue with the current worktree') as HTMLElement);
  await vi.waitFor(() =>
    expect(f.resolveApproval).toHaveBeenLastCalledWith('approval_join', 'approve', {
      routeId: 'continue_without_apply',
    }),
  );
});

it('holds the apply back with its reason on a conflict, counting each branch’s own', () => {
  const f = setup(
    join({
      mergeStatus: 'conflict',
      mergedTreeHash: null,
      conflictFiles: ['src/a.ts'],
      canApply: false,
    }),
  );
  const apply = f.button('Apply to the worktree and continue');
  expect(apply).toBeDisabled();
  const reason = within(f.card).getByRole('status');
  expect(reason.textContent).toBe(
    '1 conflicting file: merge in the Git view, then continue with the current worktree.',
  );
  expect(apply?.getAttribute('aria-describedby')).toBe(reason.id);
  const counts = [...f.card.querySelectorAll('[data-join-arm]')].map(
    (row) => row.querySelector('[data-slot="badge"]')?.textContent ?? null,
  );
  expect(counts).toEqual(['1 conflict', '1 conflict', null]);
  const conflicting = [...f.card.querySelectorAll('[data-join-arm="0"] li')].map(
    (line) => line.textContent,
  );
  expect(conflicting).toEqual(['src/a.ts · conflict']);
});

it.each([
  [
    join({ mergeStatus: 'indeterminate', mergedTreeHash: null, canApply: false }),
    'Could not tell whether these merge cleanly. Merge them in the Git view.',
  ],
  [
    join({ canApply: false }),
    "Another run or command was using this session's worktree when the branches joined, so these cannot be applied. Merge them in the Git view.",
  ],
])('holds the apply back with its own line when it cannot apply (%#)', (value, line) => {
  const f = setup(value);
  expect(f.button('Apply to the worktree and continue')).toBeDisabled();
  expect(within(f.card).getByRole('status').textContent).toBe(line);
  expect(f.button('Continue with the current worktree')).toBeEnabled();
});

it('creates the branches once for the Git view, leaves the decision open and names them', async () => {
  const onMergeInGit = vi.fn(async () => [
    { armIndex: 0, branch: 'corral/run_1/split_1/arm-0' },
    { armIndex: 1, branch: 'corral/run_1/split_1/arm-1' },
  ]);
  const f = setup(join(), onMergeInGit);
  fireEvent.click(f.button('Merge in the Git view') as HTMLElement);
  expect(await within(f.card).findByText('corral/run_1/split_1/arm-0')).toBeVisible();
  expect(onMergeInGit).toHaveBeenCalledTimes(1);
  expect(f.resolveApproval).not.toHaveBeenCalled();
  expect(f.card.querySelector('[data-join-arm="1"]')?.textContent).toContain(
    'corral/run_1/split_1/arm-1',
  );
});

it('says why the branches could not be made and decides nothing', async () => {
  const f = setup(join(), async () => {
    throw new Error('local branch already changed');
  });
  fireEvent.click(f.button('Merge in the Git view') as HTMLElement);
  expect((await within(f.card).findByRole('alert')).textContent).toBe(
    'Could not create the branches: local branch already changed',
  );
  expect(f.resolveApproval).not.toHaveBeenCalled();
  expect(f.button('Apply to the worktree and continue')).toBeEnabled();
});

it('draws no Git view action without a host to open it', () => {
  const f = setup(join());
  expect(f.button('Merge in the Git view')).toBeNull();
});

it('says which way a decided Join went', () => {
  const session = sessionStore({
    projection: projectionWith({
      status: 'running',
      approvals: {
        approval_join: {
          approvalId: 'approval_join',
          kind: 'route',
          joinWorktrees: join(),
          routeId: 'continue_without_apply',
          subjectVersionIds: [],
          criteriaVersionId: null,
          status: 'approved',
        },
        approval_next: {
          approvalId: 'approval_next',
          kind: 'user_action',
          subjectVersionIds: [],
          criteriaVersionId: null,
          status: 'pending',
        },
      },
    }),
  });
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ApprovalPanel session={session} onOpenArtifact={() => {}} headed={false} />
    </IntlProvider>,
  );
  expect(screen.getByTestId('approved-approval_join').textContent).toBe(
    'Continued with the current worktree',
  );
});

it('marks the active primary button for response focus when apply is blocked', async () => {
  const onMergeInGit = vi.fn(async () => [{ armIndex: 0, branch: 'corral/run_1/split_1/arm-0' }]);
  const f = setup(
    join({
      mergeStatus: 'conflict',
      mergedTreeHash: null,
      conflictFiles: ['src/a.ts'],
      canApply: false,
    }),
    onMergeInGit,
  );
  expect(f.card.querySelector('[data-approval-action="primary"]')?.textContent?.trim()).toBe(
    'Merge in the Git view',
  );
  fireEvent.click(f.button('Merge in the Git view') as HTMLElement);
  await vi.waitFor(() =>
    expect(f.card.querySelector('[data-approval-action="primary"]')?.textContent?.trim()).toBe(
      'Continue with the current worktree',
    ),
  );
});

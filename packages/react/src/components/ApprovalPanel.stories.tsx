import type { CheckPlan } from '@corral/contracts';
import { type RunProjection, toolPermissionPlan } from '@corral/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, within } from 'storybook/test';
import { projectionWith, sessionStore } from '../stories/fixtures.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import { Button } from './index.ts';

type Approval = RunProjection['approvals'][string];

const plan: CheckPlan = {
  commandId: 'types',
  name: 'Type check',
  argv: ['pnpm', 'typecheck'],
  timeoutMs: 10000,
  configRevision: 2,
  fingerprint: 'a'.repeat(64),
  tree: 'b'.repeat(40),
};

const checkApproval: Approval = {
  approvalId: 'approval_check',
  kind: 'user_action',
  subjectVersionIds: ['check_body'],
  criteriaVersionId: null,
  status: 'pending',
  tool: {
    executionId: 'exec_reviewer',
    attemptNo: 1,
    effectId: 'effect_1',
    toolCallId: 'tool_1',
    bodyRef: 'check_body',
    fingerprint: plan.fingerprint,
    targetTree: plan.tree,
    deadline: '2099-10-18T00:00:00.000Z',
  },
};

const outputApproval: Approval = {
  approvalId: 'approval_output',
  kind: 'final_output',
  subjectVersionIds: ['report_v2'],
  criteriaVersionId: null,
  status: 'pending',
};

const commandPermission = toolPermissionPlan(
  { snapshotHash: 'c'.repeat(64), policyRevision: 1 },
  {
    name: 'run_command',
    source: 'corral',
    schemaHash: 'd'.repeat(64),
    exposure: 'direct',
    sideEffect: 'external',
  },
  {
    operationId: 'command_1',
    hostId: 'local',
    sessionId: 'session_1',
    workspaceBindingId: 'binding_1',
    worktreeId: 'worktree_1',
    rootIdentity: 'a'.repeat(64),
    tree: 'b'.repeat(40),
    shellId: 'bash',
    command: 'npm test',
    executable: 'bash',
    argv: ['-lc', 'npm test'],
    cwd: '.',
    environmentHash: 'c'.repeat(64),
    timeoutMs: 120000,
    mode: 'foreground',
    launchFingerprint: 'e'.repeat(64),
    fingerprint: 'd'.repeat(64),
    request: { command: 'npm test' },
  },
);

const toolApproval: Approval = {
  approvalId: 'approval_tool',
  kind: 'user_action',
  subjectVersionIds: ['tool_body'],
  criteriaVersionId: null,
  status: 'pending',
  tool: {
    purpose: 'tool',
    allowScopes: ['once', 'conversation'],
    executionId: 'exec_writer',
    attemptNo: 1,
    toolCallId: 'tool_2',
    bodyRef: 'tool_body',
    fingerprint: commandPermission.fingerprint,
    deadline: '2099-10-18T00:00:00.000Z',
  },
};

function store(approvals: Approval[], resolveApproval = fn()) {
  return sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: Object.fromEntries(approvals.map((a) => [a.approvalId, a])),
    }),
    artifactTexts: {
      check_body: JSON.stringify(plan),
      tool_body: JSON.stringify(commandPermission),
    },
    resolveApproval: async (...args: unknown[]) => {
      resolveApproval(...args);
      return { status: 'applied' } as never;
    },
  });
}

const meta = {
  title: 'Run/ApprovalPanel',
  component: ApprovalPanel,
  args: { session: store([checkApproval, outputApproval]), onOpenArtifact: fn() },
} satisfies Meta<typeof ApprovalPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A check launch and a final output, each waiting on its own buttons. */
export const Waiting: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('pnpm typecheck')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Run this check once' })).toBeEnabled();
  },
};

const decided = fn();

/** Enter and Escape on the card decide nothing; only the buttons send a decision. */
export const ButtonsOnly: Story = {
  args: { session: store([checkApproval], decided) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = await canvas.findByTestId('approval-approval_check');
    await canvas.findByText('pnpm typecheck');
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: 'Escape' });
    await expect(decided).not.toHaveBeenCalled();
  },
};

const allowed = fn();

export const ToolPermission: Story = {
  args: {
    session: store([toolApproval], allowed),
    policySettingsAction: (
      <Button variant="ghost" render={<a href="#rules" />}>
        Tool rules for future runs
      </Button>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('npm test')).toBeVisible();
    const run = canvas.getByRole('button', { name: 'Allow for this conversation' });
    await expect(canvas.getByRole('button', { name: 'Allow once' })).toBeEnabled();
    await expect(run).toBeEnabled();
    fireEvent.click(run);
    await expect(allowed).toHaveBeenCalledWith('approval_tool', 'approve', {
      scope: 'conversation',
    });
  },
};

const buildPermission = toolPermissionPlan(
  { snapshotHash: 'c'.repeat(64), policyRevision: 1 },
  {
    name: 'run_command',
    source: 'corral',
    schemaHash: 'd'.repeat(64),
    exposure: 'direct',
    sideEffect: 'external',
  },
  {
    operationId: 'command_2',
    hostId: 'local',
    sessionId: 'session_1',
    workspaceBindingId: 'binding_1',
    worktreeId: 'worktree_1',
    rootIdentity: 'a'.repeat(64),
    tree: 'b'.repeat(40),
    shellId: 'bash',
    command: 'npm run build',
    executable: 'bash',
    argv: ['-lc', 'npm run build'],
    cwd: '.',
    environmentHash: 'c'.repeat(64),
    timeoutMs: 120000,
    mode: 'foreground',
    launchFingerprint: 'f'.repeat(64),
    fingerprint: 'e'.repeat(64),
    request: { command: 'npm run build' },
  },
);

/** Two calls asked at once: the one allowed for the conversation folds into its line. */
export const DecidedForConversation: Story = {
  args: {
    session: sessionStore({
      projection: projectionWith({
        status: 'awaiting_user',
        approvals: {
          approval_tool: { ...toolApproval, status: 'approved', scope: 'conversation' },
          approval_build: {
            ...toolApproval,
            approvalId: 'approval_build',
            subjectVersionIds: ['build_body'],
            tool: {
              ...toolApproval.tool!,
              toolCallId: 'tool_3',
              bodyRef: 'build_body',
              fingerprint: buildPermission.fingerprint,
            },
          },
        },
      }),
      artifactTexts: {
        tool_body: JSON.stringify(commandPermission),
        build_body: JSON.stringify(buildPermission),
      },
    }),
    headed: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTestId('approved-approval_tool')).toHaveTextContent(
      'Allowed for this conversation: Run command · npm test',
    );
    await expect(await canvas.findByText('npm run build')).toBeVisible();
  },
};

/** The one-row strip beside the results view. */
export const Compact: Story = {
  args: { compact: true },
};

const checkVerdictApproval: Approval = {
  approvalId: 'approval_checks',
  kind: 'check',
  subjectVersionIds: ['report_v2'],
  criteriaVersionId: null,
  status: 'pending',
};
const rerun = fn();

/** A check step whose checks gave no verdict: run them again or stop. */
export const NoCheckVerdict: Story = {
  args: { session: store([checkVerdictApproval], rerun) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Checks gave no verdict')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Stop here' })).toBeEnabled();
    fireEvent.click(canvas.getByRole('button', { name: 'Run checks again' }));
    await expect(rerun).toHaveBeenCalledWith('approval_checks', 'approve');
  },
};

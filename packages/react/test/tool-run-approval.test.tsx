import type { Receipt } from '@corral/contracts';
import type { RuntimeTransport } from '@corral/core';
import { emptyProjection, toolPermissionPlan } from '@corral/core';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { ApprovalPanel } from '../src/components/ApprovalPanel.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

const RAW_ID = /(?:artv|crit|exec|call|appr)_[A-Za-z0-9]/;

const commandIn = (place: Record<string, unknown> = {}) =>
  toolPermissionPlan(
    { snapshotHash: 'c'.repeat(64), policyRevision: 2 },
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
      request: { command: 'npm test', mode: 'foreground' },
      ...place,
    },
  );
const permission = commandIn();

const approval = (
  approvalId: string,
  status: 'pending' | 'approved',
  bodyRef: string,
  scope?: 'once' | 'run' | 'conversation',
) => ({
  approvalId,
  kind: 'user_action' as const,
  subjectVersionIds: [bodyRef],
  criteriaVersionId: null,
  status,
  ...(scope ? { scope } : {}),
  tool: {
    purpose: 'tool' as const,
    allowScopes: ['once', 'conversation'] as ['once', 'conversation'],
    executionId: 'exec_0001',
    attemptNo: 1,
    toolCallId: `call_${approvalId}`,
    bodyRef,
    fingerprint: permission.fingerprint,
    deadline: '2099-10-18T00:00:00.000Z',
  },
});

function show(
  approvals: Record<string, ReturnType<typeof approval>>,
  locale: 'en' | 'ko' = 'en',
  resolveApproval = vi.fn(async () => ({ status: 'applied' }) as Receipt),
  plan = permission,
) {
  const texts = Object.fromEntries(
    Object.values(approvals).map((a) => [a.tool.bodyRef, JSON.stringify(plan)]),
  );
  const session = sessionStore({
    projection: projectionWith({ status: 'awaiting_user', approvals: approvals as never }),
    artifactTexts: texts,
    resolveApproval,
  });
  const view = render(
    <IntlProvider locale={locale} messages={locale === 'ko' ? ko : en} timeZone="UTC">
      <ApprovalPanel
        session={session}
        onOpenArtifact={() => {}}
        headed={false}
        policySettingsAction={<a href="/settings/harness">{en.Run.permissionSettings}</a>}
      />
    </IntlProvider>,
  );
  return { ...view, resolveApproval };
}

/** Text a person sees: collapsed details are left out. */
function visibleText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  for (const hidden of clone.querySelectorAll('[hidden], .sr-only')) hidden.remove();
  return clone.textContent ?? '';
}

describe('a tool permission card', () => {
  it.each([
    ['Deny', ['approval_tool', 'reject']],
    ['Allow once', ['approval_tool', 'approve']],
    ['Allow for this conversation', ['approval_tool', 'approve', { scope: 'conversation' }]],
  ] as const)('%s sends the matching decision and scope', async (name, call) => {
    const { resolveApproval } = show({
      approval_tool: approval('approval_tool', 'pending', 'tool_body'),
    });
    const button = screen.getByRole('button', { name });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await vi.waitFor(() => expect(resolveApproval).toHaveBeenCalledWith(...call));
    expect(resolveApproval).toHaveBeenCalledTimes(1);
  });

  it('offers only the conversation when the agent cannot allow one call', async () => {
    const pending = approval('approval_tool', 'pending', 'tool_body');
    show({
      approval_tool: {
        ...pending,
        tool: { ...pending.tool, allowScopes: ['conversation'] },
      } as never,
    });
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Allow for this conversation' })).toBeEnabled(),
    );
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });

  it('keeps one main decision, the run-wide one beside it, and the rules as a way out', async () => {
    const { container } = show({
      approval_tool: approval('approval_tool', 'pending', 'tool_body'),
    });
    const card = screen.getByTestId('approval-approval_tool');
    await vi.waitFor(() =>
      expect(within(card).getByRole('button', { name: 'Allow once' })).toBeEnabled(),
    );
    const decisions = [...card.querySelectorAll<HTMLElement>('[data-approval-action]')];
    expect(decisions.map((button) => [button.textContent, button.dataset.approvalAction])).toEqual([
      ['Deny', 'decline'],
      ['Allow for this conversation', 'conversation'],
      ['Allow once', 'primary'],
    ]);
    // The rules of later runs stay reachable from the card's details, outside its decisions.
    fireEvent.click(within(card).getByRole('button', { name: en.Approvals.toolIdentity }));
    await vi.waitFor(() =>
      expect(within(card).getByRole('link', { name: en.Run.permissionSettings })).toBeVisible(),
    );
    // The buttons say the reach of each decision; the card repeats it nowhere.
    expect(card.textContent).not.toContain(en.Approvals.toolOnce);
    expect(visibleText(container)).not.toMatch(RAW_ID);
  });

  it('the conversation decision waits for the verified call like the main one', async () => {
    const session = sessionStore({
      projection: projectionWith({
        status: 'awaiting_user',
        approvals: { approval_tool: approval('approval_tool', 'pending', 'tool_body') } as never,
      }),
      artifactTexts: {
        tool_body: JSON.stringify({ ...permission, arguments: { command: 'something else' } }),
      },
    });
    render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <ApprovalPanel session={session} onOpenArtifact={() => {}} />
      </IntlProvider>,
    );
    await vi.waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(screen.getByRole('button', { name: 'Allow for this conversation' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  });

  it.each(['en', 'ko'] as const)(
    'a call allowed for the run says so in its result line (%s)',
    async (locale) => {
      const messages = locale === 'ko' ? ko : en;
      const { container } = show(
        {
          appr_run: approval('appr_run', 'approved', 'artv_0007', 'run'),
          appr_once: approval('appr_once', 'approved', 'artv_0008', 'once'),
          appr_next: approval('appr_next', 'pending', 'artv_0009'),
        },
        locale,
      );
      const call = `${messages.Turn.tool.run_command} · npm test`;
      await vi.waitFor(() =>
        expect(screen.getByTestId('approved-appr_run').textContent).toBe(
          messages.Approvals.doneToolRun.replace('{call}', call),
        ),
      );
      expect(screen.getByTestId('approved-appr_once').textContent).toBe(
        messages.Approvals.doneTool.replace('{call}', call),
      );
      expect(visibleText(container)).not.toMatch(RAW_ID);
    },
  );

  it('a waiting card the run-wide decision covered leaves without a result line of its own', async () => {
    const covered = {
      ...approval('appr_covered', 'approved', 'artv_0010'),
      reason: 'allowed_for_run' as const,
    };
    show({
      appr_run: approval('appr_run', 'approved', 'artv_0007', 'run'),
      appr_covered: covered as ReturnType<typeof approval>,
      appr_next: approval('appr_next', 'pending', 'artv_0009'),
    });
    await vi.waitFor(() =>
      expect(screen.getByTestId('approved-appr_run').textContent).toContain(
        en.Approvals.doneToolRun.replace(': {call}', ''),
      ),
    );
    expect(screen.queryByTestId('approved-appr_covered')).toBeNull();
  });

  it.each([
    ['en', 'run_command', 'toolConversationCommand'],
    ['en', 'write_file', 'toolConversation'],
    ['ko', 'run_command', 'toolConversationCommand'],
    ['ko', 'write_file', 'toolConversation'],
  ] as const)(
    'the conversation decision says how far it reaches for this kind of call (%s, %s)',
    async (locale, name, key) => {
      const messages = locale === 'ko' ? ko : en;
      // A command is matched by its launch, so it reaches past file changes; another tool's call
      // is matched exactly.
      const write = toolPermissionPlan(
        { snapshotHash: 'c'.repeat(64), policyRevision: 2 },
        {
          name: 'write_file',
          source: 'corral',
          schemaHash: 'd'.repeat(64),
          exposure: 'direct',
          sideEffect: 'workspace',
        },
        { path: 'notes.md', text: 'notes' },
      );
      const command = name === 'run_command';
      const pending = approval('approval_tool', 'pending', 'tool_body');
      const session = sessionStore({
        projection: projectionWith({
          status: 'awaiting_user',
          approvals: {
            approval_tool: {
              ...pending,
              tool: command
                ? { ...pending.tool, grantFingerprint: 'f'.repeat(64) }
                : { ...pending.tool, fingerprint: write.fingerprint },
            },
          } as never,
        }),
        artifactTexts: { tool_body: JSON.stringify(command ? permission : write) },
      });
      render(
        <IntlProvider locale={locale} messages={messages} timeZone="UTC">
          <ApprovalPanel session={session} onOpenArtifact={() => {}} headed={false} />
        </IntlProvider>,
      );
      const run = screen.getByRole('button', { name: messages.Approvals.approveToolConversation });
      await vi.waitFor(() => expect(run).toBeEnabled());
      const reach = messages.Approvals[key];
      expect(reach).toBeTruthy();
      expect(run).toHaveAttribute('title', reach);
      expect(reach).not.toBe(
        messages.Approvals[
          key === 'toolConversation' ? 'toolConversationCommand' : 'toolConversation'
        ],
      );
    },
  );

  it('names the decisions in Korean', async () => {
    show({ approval_tool: approval('approval_tool', 'pending', 'tool_body') }, 'ko');
    expect(screen.getByRole('button', { name: '이번만 허용' })).toBeVisible();
    expect(screen.getByRole('button', { name: '이 대화 동안 허용' })).toBeVisible();
  });
});

describe('the run session', () => {
  it('sends the scope of a decision with resolve_approval, and none when it is not given', async () => {
    const sendCommand = vi.fn(
      async (command: { commandId: string; runId: string }) =>
        ({
          commandId: command.commandId,
          runId: command.runId,
          status: 'applied',
          target: 'approval:approval_tool',
          acceptedSeq: 1,
          requestedBoundary: 'immediate',
          relatedEventIds: [],
        }) as Receipt,
    );
    const session = createRunSession({ sendCommand } as unknown as RuntimeTransport);
    const projection = emptyProjection('run_1');
    projection.approvals = { approval_tool: approval('approval_tool', 'pending', 'tool_body') };
    projection.controlRevision = 3;
    session.setState({ runId: 'run_1', projection });
    await session.getState().resolveApproval('approval_tool', 'approve', { scope: 'conversation' });
    await session.getState().resolveApproval('approval_tool', 'approve');
    expect(sendCommand.mock.calls.map(([command]) => command)).toEqual([
      expect.objectContaining({
        type: 'resolve_approval',
        expectedControlRevision: 3,
        payload: {
          approvalId: 'approval_tool',
          decision: 'approve',
          subjectVersionId: 'tool_body',
          scope: 'conversation',
        },
      }),
      expect.objectContaining({
        payload: {
          approvalId: 'approval_tool',
          decision: 'approve',
          subjectVersionId: 'tool_body',
        },
      }),
    ]);
    session.getState().dispose();
  });
});

// features/permission-surface.md "대화 동안 허용", "직접 모드".
describe('a decision for the conversation', () => {
  it.each(['en', 'ko'] as const)('says so in its result line (%s)', async (locale) => {
    const messages = locale === 'ko' ? ko : en;
    const { container } = show(
      {
        appr_conversation: approval('appr_conversation', 'approved', 'artv_0007', 'conversation'),
        appr_next: approval('appr_next', 'pending', 'artv_0009'),
      },
      locale,
    );
    await vi.waitFor(() =>
      expect(screen.getByTestId('approved-appr_conversation').textContent).toBe(
        messages.Approvals.doneToolConversation.replace(
          '{call}',
          `${messages.Turn.tool.run_command} · npm test`,
        ),
      ),
    );
    expect(visibleText(container)).not.toMatch(RAW_ID);
  });

  it('a waiting card it covered leaves without a result line of its own', async () => {
    const covered = {
      ...approval('appr_covered', 'approved', 'artv_0010'),
      reason: 'allowed_for_conversation' as const,
    };
    show({
      appr_conversation: approval('appr_conversation', 'approved', 'artv_0007', 'conversation'),
      appr_covered: covered as ReturnType<typeof approval>,
      appr_next: approval('appr_next', 'pending', 'artv_0009'),
    });
    await vi.waitFor(() => expect(screen.getByTestId('approved-appr_conversation')).toBeVisible());
    expect(screen.queryByTestId('approved-appr_covered')).toBeNull();
  });

  it.each([
    ['STALE_CONTROL_REVISION', 'The run changed in the meantime'],
    ['APPROVAL_STALE', 'already closed'],
    ['LIMIT_REACHED', 'in a moment'],
  ] as const)(
    'a refused decision (%s) says what to do next, not the server’s sentence',
    async (code, words) => {
      show(
        { approval_tool: approval('approval_tool', 'pending', 'tool_body') },
        'en',
        vi.fn(
          async () =>
            ({ status: 'rejected', error: { code, message: 'raw server sentence' } }) as Receipt,
        ),
      );
      const button = screen.getByRole('button', { name: 'Allow for this conversation' });
      await vi.waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      const refusal = await screen.findByRole('alert');
      expect(refusal.textContent).toContain(words);
      expect(refusal.textContent).not.toContain('raw server sentence');
    },
  );
});

// features/permission-surface.md "직접 모드": the card says where the command runs. A command in the
// source folder is not a command in a worktree, whatever its relative path.
describe('where a command runs', () => {
  it('names local login use and shows the exact GitHub CLI arguments on the decision card', async () => {
    const pending = approval('approval_tool', 'pending', 'tool_body');
    const argv = ['pr', 'create', '--base', 'develop', '--title', 'Fix search'];
    const command = 'gh pr create --base develop --title "Fix search"';
    const plan = commandIn({
      command,
      shellId: 'direct',
      executable: 'gh',
      argv,
      request: { command: 'gh', gitArgs: argv },
    });
    show(
      {
        approval_tool: {
          ...pending,
          tool: { ...pending.tool, fingerprint: plan.fingerprint, allowScopes: ['once'] as never },
        },
      },
      'en',
      undefined,
      plan,
    );
    const summary = (await screen.findByTestId('command-approval-summary')).closest<HTMLElement>(
      '[data-approval]',
    );
    if (!summary) throw new Error('no card');
    expect(visibleText(summary)).toContain(en.Approvals.toolSummary.gitLogin);
    expect(visibleText(summary)).toContain(command);
    expect(screen.queryByRole('button', { name: en.Approvals.approveToolConversation })).toBeNull();
  });
  it.each([
    ['en', {}, 'Worktree root'],
    ['en', { workspaceKind: 'worktree', cwd: 'packages/app' }, 'packages/app'],
    ['en', { workspaceKind: 'project_folder' }, 'Source folder'],
    ['ko', { workspaceKind: 'project_folder' }, '원본 폴더'],
    [
      'en',
      { workspaceKind: 'project_folder', cwd: 'packages/app' },
      'Source folder · packages/app',
    ],
  ] as const)('%s %j reads "%s"', async (locale, place, said) => {
    const plan = commandIn(place);
    const pending = approval('approval_tool', 'pending', 'tool_body');
    show(
      { approval_tool: { ...pending, tool: { ...pending.tool, fingerprint: plan.fingerprint } } },
      locale,
      undefined,
      plan,
    );
    const summary = screen.getByTestId('approval-approval_tool');
    await within(summary).findByText((locale === 'ko' ? ko : en).Approvals.toolSummary.mode);
    const words = (locale === 'ko' ? ko : en).Approvals.toolSummary;
    const label = within(summary).getByText(words.workingDirectory);
    expect(label.nextElementSibling?.textContent).toBe(said);
  });
});

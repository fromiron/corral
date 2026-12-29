import type { CheckPlan, Receipt } from '@corral/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import { ApprovalPanel } from '../src/components/ApprovalPanel.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import koMessages from '../src/messages/ko.json' with { type: 'json' };
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

const plan: CheckPlan = {
  commandId: 'types',
  name: 'Type check',
  argv: ['node', 'check.mjs'],
  timeoutMs: 10000,
  configRevision: 2,
  fingerprint: 'a'.repeat(64),
  tree: 'b'.repeat(40),
};
function setup(text: string | null, purpose?: 'check' | 'lsp') {
  const resolveApproval = vi.fn(async () => ({ status: 'applied' }) as Receipt);
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: {
        approval_check: {
          approvalId: 'approval_check',
          kind: 'user_action',
          subjectVersionIds: ['check_body'],
          criteriaVersionId: null,
          status: 'pending',
          tool: {
            ...(purpose ? { purpose } : {}),
            executionId: 'exec_1',
            attemptNo: 2,
            effectId: 'effect_1',
            toolCallId: 'tool_1',
            bodyRef: 'check_body',
            fingerprint: plan.fingerprint,
            targetTree: plan.tree,
            deadline: '2099-10-18T00:00:00.000Z',
          },
        },
      },
    }),
    artifactTexts: text === null ? {} : { check_body: text },
    resolveApproval,
  });
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ApprovalPanel session={session} onOpenArtifact={() => {}} />
    </IntlProvider>,
  );
  return resolveApproval;
}
it('identifies a language server launch and query without promising a frozen check copy', async () => {
  const decide = setup(
    JSON.stringify({
      ...plan,
      purpose: 'lsp',
      query: {
        serverId: plan.commandId,
        path: 'src/main.ts',
        operation: 'definition',
        position: { line: 0, character: 1 },
      },
    }),
    'lsp',
  );
  expect(await screen.findByText('Approve language server launch')).toBeVisible();
  expect(await screen.findByText('definition · src/main.ts')).toBeVisible();
  expect(screen.queryByText(/frozen copy/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Run this query once' }));
  await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('approval_check', 'approve'));
});
it('shows the exact check command, revision and fingerprint before one-time approval', async () => {
  const decide = setup(JSON.stringify(plan));
  expect(await screen.findByText('node check.mjs')).toBeVisible();
  expect(screen.getByText(/Type check/)).toBeVisible();
  for (const name of [
    'Check identity and fingerprint',
    'Decline this check',
    'Run this check once',
  ])
    expect(screen.getByRole('button', { name })).toHaveClass('pointer-coarse:min-h-11');
  fireEvent.click(screen.getByRole('button', { name: 'Run this check once' }));
  await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('approval_check', 'approve'));
});
it.each([true, false])(
  'shows the dependency installation a check starts with only when it has one: %s',
  async (prepared) => {
    setup(
      JSON.stringify(
        prepared
          ? {
              ...plan,
              preparation: {
                method: 'pnpm_frozen',
                inputDigest: 'd'.repeat(64),
                timeoutMs: 300000,
              },
            }
          : plan,
      ),
    );
    const command = await screen.findByText('node check.mjs');
    const step = screen.queryByTestId('check-preparation');
    if (!prepared) return expect(step).toBeNull();
    expect(step).toHaveTextContent('Installs dependencies first · up to 5 min');
    expect(step).toHaveTextContent(
      'pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --no-runtime',
    );
    expect(step).toHaveTextContent(
      'Installation scripts are disabled. Corral may use the network.',
    );
    expect(step?.compareDocumentPosition(command)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  },
);
it.each([null, JSON.stringify({ ...plan, fingerprint: 'c'.repeat(64) })])(
  'missing or mismatched approval details cannot be approved blindly',
  async (text) => {
    setup(text);
    expect(await screen.findByRole('button', { name: 'Run this check once' })).toBeDisabled();
    expect(
      await screen.findByText(
        'Check details could not be verified. Dismiss this request and try again.',
      ),
    ).toBeVisible();
  },
);

it.each([false, true])(
  'tool approval shows final arguments and refuses a tampered body (%s)',
  async (tampered) => {
    const { toolPermissionPlan } = await import('@corral/core');
    const permission = toolPermissionPlan(
      { snapshotHash: 'c'.repeat(64), policyRevision: 2 },
      {
        name: 'send',
        source: 'extension:fixture@1.0.0',
        schemaHash: 'd'.repeat(64),
        exposure: 'direct',
        sideEffect: 'external',
      },
      { content: 'Approved content' },
    );
    const resolveApproval = vi.fn(async () => ({ status: 'applied' }) as Receipt);
    const session = sessionStore({
      projection: projectionWith({
        status: 'awaiting_user',
        approvals: {
          approval_tool: {
            approvalId: 'approval_tool',
            kind: 'user_action',
            subjectVersionIds: ['tool_body'],
            criteriaVersionId: null,
            status: 'pending',
            tool: {
              purpose: 'tool',
              executionId: 'exec_1',
              attemptNo: 1,
              toolCallId: 'tool_1',
              bodyRef: 'tool_body',
              fingerprint: permission.fingerprint,
              deadline: '2099-10-18T00:00:00.000Z',
            },
          },
        },
      }),
      resolveApproval,
      artifactTexts: {
        tool_body: JSON.stringify(
          tampered ? { ...permission, arguments: { content: 'Different content' } } : permission,
        ),
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ApprovalPanel session={session} onOpenArtifact={() => {}} />
      </IntlProvider>,
    );
    const button = screen.getByRole('button', { name: 'Allow once' });
    if (tampered) {
      await vi.waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
      expect(button).toBeDisabled();
    } else {
      await vi.waitFor(() => expect(button).toBeEnabled());
      expect(screen.getByText(/Approved content/)).toBeVisible();
      fireEvent.click(button);
      await vi.waitFor(() =>
        expect(resolveApproval).toHaveBeenCalledWith('approval_tool', 'approve'),
      );
    }
  },
);

it('command approval leads with source and launch scope, keeps transport in disclosure', async () => {
  const args = {
    operationId: 'command_1',
    hostId: 'host_1',
    sessionId: 'session_1',
    workspaceBindingId: 'binding_1',
    worktreeId: 'worktree_1',
    rootIdentity: 'a'.repeat(64),
    tree: 'b'.repeat(40),
    shellId: 'powershell',
    command: 'Write-Output "hello"',
    executable: 'powershell.exe',
    argv: ['-EncodedCommand', 'TRANSPORT_ONLY_BASE64'],
    cwd: 'src',
    environmentHash: 'c'.repeat(64),
    timeoutMs: 120000,
    mode: 'service',
    launchFingerprint: 'e'.repeat(64),
    fingerprint: 'd'.repeat(64),
    request: { command: 'Write-Output "hello"', mode: 'service' },
  };
  await renderCorralTool('run_command', args);
  expect(await screen.findByText('Write-Output "hello"')).toBeVisible();
  expect(screen.getByText('src')).toBeVisible();
  expect(screen.getByText('PowerShell')).toBeVisible();
  expect(screen.getByText('Service')).toBeVisible();
  expect(screen.getByText('120 s')).toBeVisible();
  expect(screen.getByText(/TRANSPORT_ONLY_BASE64/)).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  await vi.waitFor(() => expect(screen.getByText(/TRANSPORT_ONLY_BASE64/)).toBeVisible());
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
});

it('Hashline approval shows the affected path and multiline operations before technical metadata', async () => {
  await renderCorralTool('edit_hashline', {
    version: 1,
    path: 'src/main.ts',
    tag: 'A123',
    ops: 'PUT 2\n+const value = 2;',
  });
  expect(await screen.findByText('src/main.ts')).toBeVisible();
  expect(screen.getByText('PUT 2 +const value = 2;')).toBeVisible();
  expect(screen.getByText(/"tag": "A123"/)).not.toBeVisible();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
});

it.each(['write_file', 'write'])(
  'file permission previews the exact content before raw arguments (%s)',
  async (name) => {
    const content = '<script>unsafe()</script>\nconst value = 2;';
    await renderCorralTool(
      name,
      name === 'write_file'
        ? { path: 'src/main.ts', text: content }
        : { path: 'src/main.ts', content },
    );
    expect(
      await screen.findByRole('article', { name: 'Allow writing src/main.ts?' }),
    ).toBeVisible();
    expect(screen.getByText('src/main.ts')).toBeVisible();
    expect(screen.getByTestId('file-approval-content')).toHaveTextContent(
      content.replace('\n', ' '),
    );
    expect(screen.getByTestId('file-approval-content').querySelector('script')).toBeNull();
    expect(screen.getByText(/"path": "src\/main.ts"/)).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  },
);

it('edit permission shows the exact replacement pairs without claiming a current file diff', async () => {
  await renderCorralTool('edit', {
    path: 'src/main.ts',
    edits: [{ oldText: 'const value = 1;', newText: 'const value = 2;' }],
  });
  expect(await screen.findByRole('article', { name: 'Allow changing src/main.ts?' })).toBeVisible();
  expect(screen.getByText('- const value = 1;')).toBeVisible();
  expect(screen.getByText('+ const value = 2;')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
});

it('edit permission shows only the lines that change and those beside them', async () => {
  const kept = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => `kept ${from + index}`);
  const around = (middle: string[]) => [...kept(1, 8), ...middle, ...kept(9, 16)].join('\n');
  await renderCorralTool('edit', {
    path: 'src/main.ts',
    edits: [
      { oldText: around(['limit = 1']), newText: around(['limit = 2', 'log(limit)']) },
      { oldText: 'import a;', newText: '' },
    ],
  });
  const [first, second] = await screen.findAllByTestId('edit-approval-lines');
  const lines = (box: HTMLElement | undefined) =>
    [...(box?.querySelectorAll('[data-diff]') ?? [])].map((line) => [
      line.getAttribute('data-diff'),
      line.textContent,
    ]);
  expect(lines(first)).toEqual([
    ['gap', '⋯'],
    ['same', '  kept 7'],
    ['same', '  kept 8'],
    ['removed', '- limit = 1'],
    ['added', '+ limit = 2'],
    ['added', '+ log(limit)'],
    ['same', '  kept 9'],
    ['same', '  kept 10'],
    ['gap', '⋯'],
  ]);
  expect(lines(second)).toEqual([['removed', '- import a;']]);
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  await vi.waitFor(() => expect(screen.getByText(/kept 1\\nkept 2/)).toBeVisible());
});

const commandArgs = (mode: 'service' | 'foreground') => ({
  operationId: 'command_1',
  hostId: 'host_1',
  sessionId: 'session_1',
  workspaceBindingId: 'binding_1',
  worktreeId: 'worktree_1',
  rootIdentity: 'a'.repeat(64),
  tree: 'b'.repeat(40),
  shellId: 'bash',
  command: 'node build.mjs',
  executable: 'bash',
  argv: ['-c', 'node build.mjs'],
  cwd: '.',
  environmentHash: 'c'.repeat(64),
  timeoutMs: 120000,
  mode,
  launchFingerprint: 'e'.repeat(64),
  fingerprint: 'd'.repeat(64),
});
const summaries: [string, Record<string, unknown>][] = [
  ['run_command', commandArgs('foreground')],
  ['run_command', commandArgs('service')],
  ['write_file', { path: 'src/main.ts', text: 'const value = 2;' }],
  ['edit', { path: 'src/main.ts', edits: [{ oldText: 'one', newText: 'two' }] }],
  ['edit_hashline', { version: 1, path: 'src/main.ts', tag: 'A123', ops: 'PUT 1\n+two' }],
];
// What each card asks and the labels of a command's facts, in both catalogs, word for word.
const summaryWords = {
  en: [
    [
      'Allow this command to run?',
      ['Shell', 'Working directory', 'Worktree root', 'Mode', 'Foreground', 'Timeout'],
    ],
    ['Allow this command to run?', ['Mode', 'Service']],
    ['Allow writing src/main.ts?', []],
    ['Allow changing src/main.ts?', []],
    ['Allow changing src/main.ts?', []],
  ],
  ko: [
    [
      '명령 실행을 허용하시겠습니까?',
      ['셸', '작업 디렉터리', '워크트리의 루트', '실행 방식', '완료까지 실행', '시간 제한'],
    ],
    ['명령 실행을 허용하시겠습니까?', ['실행 방식', '서비스']],
    ['src/main.ts 쓰기를 허용하시겠습니까?', []],
    ['src/main.ts 수정을 허용하시겠습니까?', []],
    ['src/main.ts 수정을 허용하시겠습니까?', []],
  ],
} as const;

it.each(
  (['en', 'ko'] as const).flatMap((locale) =>
    summaries.map(([name, args], index) => ({
      locale,
      name,
      args,
      words: summaryWords[locale][index],
    })),
  ),
)('$name approval asks in $locale and labels its facts', async ({ locale, name, args, words }) => {
  if (!words) throw new Error('no words for this summary');
  await renderCorralTool(name, args, locale);
  expect(await screen.findByRole('article', { name: words[0] })).toBeVisible();
  for (const label of words[1]) expect(screen.getByText(label)).toBeVisible();
});

async function renderCorralTool(
  name: string,
  args: Record<string, unknown>,
  locale: 'en' | 'ko' = 'en',
) {
  const { toolPermissionPlan } = await import('@corral/core');
  const permission = toolPermissionPlan(
    { snapshotHash: 'e'.repeat(64), policyRevision: 2 },
    {
      name,
      source: 'corral',
      schemaHash: 'f'.repeat(64),
      exposure: 'direct',
      sideEffect: 'workspace',
    },
    args,
  );
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: {
        approval_command: {
          approvalId: 'approval_command',
          kind: 'user_action',
          subjectVersionIds: ['command_body'],
          criteriaVersionId: null,
          status: 'pending',
          tool: {
            purpose: 'tool',
            executionId: 'exec_1',
            attemptNo: 1,
            toolCallId: 'tool_1',
            bodyRef: 'command_body',
            fingerprint: permission.fingerprint,
            deadline: '2099-10-18T00:00:00.000Z',
          },
        },
      },
    }),
    artifactTexts: { command_body: JSON.stringify(permission) },
  });
  render(
    <IntlProvider locale={locale} messages={locale === 'ko' ? koMessages : messages} timeZone="UTC">
      <ApprovalPanel session={session} onOpenArtifact={() => {}} />
    </IntlProvider>,
  );
}

it('decides only from the approval buttons, never from Enter or Escape on the card', async () => {
  const decide = setup(JSON.stringify(plan));
  const card = await screen.findByTestId('approval-approval_check');
  await screen.findByText('node check.mjs');
  for (const target of [card, screen.getByText('node check.mjs')]) {
    fireEvent.keyDown(target, { key: 'Enter' });
    fireEvent.keyDown(target, { key: 'Escape' });
  }
  expect(decide).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Run this check once' })).toBeEnabled();
});
it.each([false, true])(
  'keeps the exact decision criteria visible before approving in compact=%s',
  async (compact) => {
    const decide = vi.fn(async () => ({ status: 'applied' }) as Receipt);
    const session = sessionStore({
      projection: projectionWith({
        status: 'awaiting_user',
        approvals: {
          decision: {
            approvalId: 'decision',
            kind: 'user_action',
            subjectVersionIds: ['draft_v2'],
            criteriaVersionId: 'criteria_pinned',
            status: 'pending',
          },
        },
      }),
      artifactTexts: {
        criteria_pinned: 'Cite the source of every claim.\nKeep the reviewed version.',
      },
      resolveApproval: decide,
    });
    render(
      <IntlProvider locale="en" messages={messages}>
        <ApprovalPanel session={session} compact={compact} onOpenArtifact={() => {}} />
      </IntlProvider>,
    );
    expect(screen.getByText('Cite the source of every claim.')).toBeVisible();
    expect(screen.getByText('Keep the reviewed version.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Continue with this version' }));
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith('decision', 'approve'));
  },
);

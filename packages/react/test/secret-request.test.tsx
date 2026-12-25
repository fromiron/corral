import type { Receipt } from '@corral/contracts';
import type { ApprovalView, RunProjection } from '@corral/core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import { ApprovalPanel } from '../src/components/ApprovalPanel.tsx';
import { AgentStatusIcon } from '../src/components/agent/agent-primitives.tsx';
import { SecretRequestCard } from '../src/components/SecretRequestCard.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

// features/secret-requests.md: a command's secret value is asked for on its own card, passed to
// that one command and never kept on screen.

const SECRET = 'npm_s3cretValue';
const request = (envSlots: string[], extra: Record<string, unknown> = {}) => ({
  requestId: 'approval_secret',
  hostId: 'host',
  runId: 'run_story',
  executionId: 'exec_1',
  attemptNo: 1,
  effectId: 'effect_1',
  operationId: 'op_1',
  workspaceRef: { kind: 'session', sessionId: 'session_1' },
  copyGeneration: 1,
  planFingerprint: 'c'.repeat(64),
  commandPreview: 'npm publish --access public',
  shell: 'bash',
  cwd: '.',
  workspaceKind: 'worktree',
  envSlots,
  reason: 'Publishing needs your npm token. Run `npm whoami` first to check it.',
  revision: 3,
  ...extra,
});
const approval = (
  envSlots: string[] = ['NPM_TOKEN'],
  extra: Partial<ApprovalView> = {},
  requestExtra: Record<string, unknown> = {},
) =>
  ({
    approvalId: 'approval_secret',
    kind: 'user_action',
    subjectVersionIds: ['secret_body'],
    criteriaVersionId: null,
    status: 'pending',
    tool: {
      purpose: 'secret',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'effect_1',
      toolCallId: 'tool_1',
      bodyRef: 'secret_body',
      fingerprint: 'a'.repeat(64),
      deadline: '2099-10-18T00:00:00.000Z',
    },
    secretRequest: request(envSlots, requestExtra),
    ...extra,
  }) as ApprovalView;

const waitingFinal = {
  approvalId: 'approval_final',
  kind: 'final_output',
  subjectVersionIds: ['draft_v2'],
  criteriaVersionId: null,
  status: 'pending',
} as ApprovalView;

function setup(
  shown: ApprovalView = approval(),
  {
    readOnly = false,
    receipt = { status: 'applied' } as Receipt,
    alsoWaiting = [] as ApprovalView[],
    role = null as string | null,
  } = {},
) {
  const respondToSecret = vi.fn(async () => receipt);
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: Object.fromEntries([shown, ...alsoWaiting].map((item) => [item.approvalId, item])),
      ...(role
        ? {
            executions: {
              exec_1: { purpose: 'main', name: role },
            } as unknown as RunProjection['executions'],
          }
        : {}),
    }),
    respondToSecret,
  });
  const view = () => (
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ApprovalPanel session={session} onOpenArtifact={() => {}} readOnly={readOnly} />
      <SecretRequestCard session={session} readOnly={readOnly} />
    </IntlProvider>
  );
  const rendered = render(view());
  return { session, respondToSecret, rendered, view };
}

const field = (name = 'Value') => screen.getByLabelText<HTMLInputElement>(name);
const type = (input: HTMLInputElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const pass = () => screen.getByRole('button', { name: 'Pass' });

it('draws a secret approval as one card of its own, never as an approval card', () => {
  setup();
  const cards = screen.getAllByRole('article');
  expect(cards).toHaveLength(1);
  expect(within(cards[0] as HTMLElement).getByText('Secret value request')).toBeVisible();
  expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
});

it('shows the command the value goes to, even when the reason names another command', () => {
  setup();
  const card = screen.getByRole('article');
  expect(card.textContent).toContain('NPM_TOKEN → npm publish --access public');
  expect(card.textContent).toContain('Run `npm whoami` first');
});

it.each([
  ['worktree', '.', 'Worktree root'],
  ['project_folder', '.', 'Source folder'],
  ['project_folder', 'scripts', 'Source folder › scripts'],
])('names where the command runs: %s %s', (workspaceKind, cwd, place) => {
  setup(approval(['NPM_TOKEN'], {}, { workspaceKind, cwd }));
  expect(screen.getByRole('article').textContent).toContain(`Bash · ${place}`);
});

it('sends nothing on Enter or Escape', () => {
  const { respondToSecret } = setup();
  const input = field();
  type(input, SECRET);
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(respondToSecret).not.toHaveBeenCalled();
  expect(input.value).toBe(SECRET);
});

it('keeps Pass disabled until every slot has a value', () => {
  setup(approval(['NPM_TOKEN', 'GITHUB_TOKEN']));
  expect(pass()).toBeDisabled();
  type(field('NPM_TOKEN'), SECRET);
  expect(pass()).toBeDisabled();
  type(field('GITHUB_TOKEN'), 'gh_value');
  expect(pass()).toBeEnabled();
});

it('passes the values once, empties the field at once and waits for the receipt', async () => {
  let settle: (receipt: Receipt) => void = () => {};
  const { respondToSecret } = setup();
  respondToSecret.mockImplementationOnce(() => new Promise<Receipt>((done) => (settle = done)));
  type(field(), SECRET);
  fireEvent.click(pass());
  expect(respondToSecret).toHaveBeenCalledWith('approval_secret', {
    decision: 'provide',
    values: { NPM_TOKEN: SECRET },
  });
  expect(field().value).toBe('');
  expect(pass()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Decline' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(respondToSecret).toHaveBeenCalledTimes(1);
  await act(async () => settle({ status: 'applied' } as Receipt));
  expect(document.body.textContent).not.toContain(SECRET);
});

it('declines without values and empties what was typed', async () => {
  const { respondToSecret } = setup();
  type(field(), SECRET);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  expect(respondToSecret).toHaveBeenCalledWith('approval_secret', { decision: 'decline' });
  expect(field().value).toBe('');
  await act(async () => {});
});

it('says a refusal with the fields empty', async () => {
  setup(approval(), {
    receipt: { status: 'rejected', error: { message: 'The request changed' } } as Receipt,
  });
  type(field(), SECRET);
  fireEvent.click(pass());
  expect(await screen.findByRole('alert')).toHaveTextContent('The request changed');
  expect(field().value).toBe('');
});

it('names the role that asks in its head, also in a run of one role', () => {
  setup(approval(), { role: 'Coder' });
  expect(screen.getByRole('article', { name: 'Coder · Secret value request' })).toBeTruthy();
});

it.each([
  [
    'a rejected receipt',
    { status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'owner moved' } },
  ],
  ['a rejected call', null],
] as const)(
  'says a request that is no longer current, and that the value was not passed, on %s',
  async (_, receipt) => {
    const { respondToSecret } = setup(
      approval(),
      receipt ? { receipt: receipt as unknown as Receipt } : {},
    );
    if (!receipt)
      respondToSecret.mockRejectedValueOnce(
        Object.assign(new Error('owner moved'), { code: 'REVISION_CONFLICT' }),
      );
    type(field(), SECRET);
    fireEvent.click(pass());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('This request is no longer current. The value was not passed.');
  },
);

it('starts empty again after it leaves the screen and comes back', () => {
  const { rendered, view } = setup();
  type(field(), SECRET);
  rendered.unmount();
  render(view());
  expect(field().value).toBe('');
});

it('reveals a value by a pressed toggle per slot', () => {
  setup();
  const toggle = screen.getByRole('button', { name: 'Show value' });
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(field().type).toBe('password');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(field().type).toBe('text');
});

it('shows only what is asked in a read-only host', () => {
  setup(approval(), { readOnly: true });
  const card = screen.getByRole('article');
  expect(card.textContent).toContain('Secret value request');
  expect(card.textContent).toContain('NPM_TOKEN → npm publish --access public');
  expect(within(card).queryByRole('textbox')).toBeNull();
  expect(card.querySelector('input')).toBeNull();
  expect(within(card).queryAllByRole('button')).toHaveLength(0);
});

it.each([
  ['provided', 'The value was passed'],
  ['declined', 'The request was declined'],
] as const)('folds a %s answer into one line that says no length', (outcome, line) => {
  setup(
    approval(['NPM_TOKEN'], {
      status: outcome === 'provided' ? 'approved' : 'rejected',
      secretResponse: {
        requestId: 'approval_secret',
        envSlots: ['NPM_TOKEN'],
        outcome,
        injected: false,
      },
    }),
    { alsoWaiting: [waitingFinal] },
  );
  expect(screen.queryByText('Secret value request')).toBeNull();
  expect(screen.getByText(line).textContent).toBe(line);
  const icon = render(
    <AgentStatusIcon status={outcome === 'provided' ? 'done' : 'stopped'} size={12} />,
  ).container.innerHTML;
  expect(screen.getByText(line).querySelector('svg')?.outerHTML).toBe(icon);
  expect(document.body.textContent).not.toMatch(/\d+ (characters|chars|bytes)/);
});

it('sends the request’s own ID and revision to the secret response path', async () => {
  const sendSecretResponse = vi.fn(async () => ({ status: 'applied' }) as Receipt);
  const store = createRunSession({ sendSecretResponse } as never, () => 'cmd_secret');
  store.setState({
    runId: 'run_story',
    projection: projectionWith({ approvals: { approval_secret: approval() } }),
  });
  await store
    .getState()
    .respondToSecret('approval_secret', { decision: 'provide', values: { NPM_TOKEN: SECRET } });
  expect(sendSecretResponse).toHaveBeenCalledWith('run_story', {
    commandId: 'cmd_secret',
    requestId: 'approval_secret',
    expectedRevision: 3,
    decision: 'provide',
    values: { NPM_TOKEN: SECRET },
  });
  expect(JSON.stringify(store.getState())).not.toContain(SECRET);
});

import { RunEvent } from '@corral/contracts';
import type { ExecutionView, RunProjection } from '@corral/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { projectionWith, sessionStore } from '../stories/fixtures.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import { ContinueDecisions } from './ContinueDecisions.tsx';
import { RequestAreaContext, RequestRunContext } from './RequestCard.tsx';
import { SecretRequestCard } from './SecretRequestCard.tsx';

// Every waiting request in one card grammar (RequestCard.tsx): an approval beside a question with
// a written answer, with options, with several questions, and an extension's prompts.

const execution = (executionId: string): ExecutionView => ({
  executionId,
  purpose: 'main',
  name: 'writer',
  taskId: `task_${executionId}`,
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,
  modelProfile: 'model-a',
  configRevision: 0,
  criteriaVersionId: null,
  status: 'waiting_approval',
  activity: null,
  waitingOn: null,
  modelCallIds: [],
  error: null,
});

const outputApproval: RunProjection['approvals'][string] = {
  approvalId: 'approval_output',
  kind: 'final_output',
  subjectVersionIds: [],
  criteriaVersionId: null,
  status: 'pending',
};

type Prompt =
  | { type: 'user_input.requested'; body: unknown }
  | { type: 'extension.ui_requested'; body: unknown };

/** A run waiting on the given prompts, each from its own execution, beside a final output. */
function store(prompts: Prompt[], approvals = [outputApproval]) {
  const executions: RunProjection['executions'] = {};
  const artifactTexts: Record<string, string> = {};
  const events = prompts.map((prompt, index) => {
    const executionId = `exec_${index}`;
    executions[executionId] = execution(executionId);
    artifactTexts[`body_${index}`] = JSON.stringify(prompt.body);
    return RunEvent.parse({
      schemaVersion: '0.1',
      eventId: `event_${index}`,
      runId: 'run_story',
      runSeq: index + 1,
      recordedAt: '2026-11-09T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type: prompt.type,
      payload: {
        requestId: `request_${index}`,
        executionId,
        attemptNo: 1,
        bodyRef: `body_${index}`,
        ...(prompt.type === 'user_input.requested'
          ? { schemaHash: 'b'.repeat(64) }
          : { kind: (prompt.body as { kind: string }).kind, bodyHash: 'b'.repeat(64) }),
        deadline: '2099-11-09T00:01:00.000Z',
      },
    });
  });
  return sessionStore({
    runId: 'run_story',
    projection: projectionWith({
      status: 'awaiting_user',
      executions,
      executionOrder: Object.keys(executions),
      approvals: Object.fromEntries(approvals.map((a) => [a.approvalId, a])),
    }),
    events,
    artifactTexts,
    sendCommand: fn(async () => ({ status: 'applied' }) as never),
  });
}

const written: Prompt = {
  type: 'user_input.requested',
  body: {
    key: 'layout',
    questions: [{ id: 'layout', kind: 'text', prompt: 'Which layout should I keep?' }],
  },
};

const meta = {
  title: 'Run/Request cards',
  component: ApprovalPanel,
  args: { session: store([written]), onOpenArtifact: fn(), showPlan: false, headed: false },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 720 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ApprovalPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Two cards, one frame: the same head, body and answer row for a question and an approval. */
async function sameFrame(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const approval = await canvas.findByTestId('approval-approval_output');
  const heads = canvasElement.querySelectorAll('[data-request-head]');
  const feet = canvasElement.querySelectorAll('[data-request-foot]');
  await expect(heads.length).toBeGreaterThanOrEqual(2);
  for (const head of heads)
    await expect(head.className).toBe(approval.querySelector('[data-request-head]')?.className);
  for (const foot of feet)
    await expect(foot.className).toBe(approval.querySelector('[data-request-foot]')?.className);
}

/** A question with a written answer: Send answer waits for the words. */
export const WrittenAnswer: Story = {
  play: async ({ canvasElement }) => {
    await sameFrame(canvasElement);
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Which layout should I keep?')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Send answer to this run' })).toBeDisabled();
  },
};

/** One option of several, and several options at once. */
export const Options: Story = {
  args: {
    session: store([
      {
        type: 'user_input.requested',
        body: {
          key: 'format',
          questions: [
            {
              id: 'format',
              kind: 'single',
              prompt: 'Which format should the report use?',
              options: [
                { id: 'table', label: 'A table', recommended: true },
                { id: 'list', label: 'A list', description: 'One line per finding' },
              ],
            },
          ],
        },
      },
      {
        type: 'user_input.requested',
        body: {
          key: 'parts',
          questions: [
            {
              id: 'parts',
              kind: 'multiple',
              prompt: 'Which parts should it cover?',
              options: [
                { id: 'auth', label: 'Sign-in' },
                { id: 'billing', label: 'Billing' },
                { id: 'search', label: 'Search' },
              ],
              allowFreeText: true,
            },
          ],
        },
      },
    ]),
  },
  play: async ({ canvasElement }) => sameFrame(canvasElement),
};

/** Several questions, one step at a time, with the step count under the title. */
export const Steps: Story = {
  args: {
    session: store([
      {
        type: 'user_input.requested',
        body: {
          key: 'release',
          questions: [
            { id: 'name', kind: 'text', prompt: 'What should the release be called?' },
            {
              id: 'when',
              kind: 'single',
              prompt: 'When should it go out?',
              options: [
                { id: 'now', label: 'Now' },
                { id: 'monday', label: 'Monday' },
              ],
            },
          ],
        },
      },
    ]),
  },
  play: async ({ canvasElement }) => {
    await sameFrame(canvasElement);
    await expect(within(canvasElement).getByText(/Question 1\/2/)).toBeVisible();
  },
};

/** An extension's confirm, choice and input prompts. */
export const ExtensionPrompts: Story = {
  args: {
    session: store([
      {
        type: 'extension.ui_requested',
        body: {
          kind: 'confirm',
          title: 'Publish the draft?',
          message: 'It goes to the team page.',
        },
      },
      {
        type: 'extension.ui_requested',
        body: { kind: 'select', title: 'Pick a channel', options: ['General', 'Releases'] },
      },
      {
        type: 'extension.ui_requested',
        body: { kind: 'input', title: 'Name the build', placeholder: 'nightly' },
      },
    ]),
  },
  play: async ({ canvasElement }) => sameFrame(canvasElement),
};

/** A choice already answered folds into its one line while the run still waits on the next. */
export const AnsweredExtension: Story = {
  args: {
    session: (() => {
      const session = store(
        [
          {
            type: 'extension.ui_requested',
            body: {
              kind: 'select',
              title: 'Pick a channel',
              options: ['General', 'Releases'],
              timeoutMs: 300000,
            },
          },
          {
            type: 'extension.ui_requested',
            body: {
              kind: 'input',
              title: 'Name the build',
              placeholder: 'nightly',
              timeoutMs: 300000,
            },
          },
        ],
        [],
      );
      const state = session.getState();
      session.setState({
        events: [
          ...state.events,
          RunEvent.parse({
            schemaVersion: '0.1',
            eventId: 'event_answered',
            runId: 'run_story',
            runSeq: 3,
            recordedAt: '2026-11-09T00:00:30.000Z',
            actor: { kind: 'user', id: 'local' },
            causedByEventIds: [],
            type: 'extension.ui_answered',
            payload: {
              requestId: 'request_0',
              executionId: 'exec_0',
              attemptNo: 1,
              answerRef: 'answer_0',
              answerHash: 'c'.repeat(64),
            },
          }),
        ],
        artifactTexts: { ...state.artifactTexts, answer_0: '"Releases"' },
      });
      return session;
    })(),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTestId('answered-request_0')).toHaveTextContent(
      'Answered: Releases',
    );
    await expect(canvas.queryByText('Pick a channel')).toBeNull();
    await expect(canvas.getByText('Name the build')).toBeVisible();
  },
};

const REQUESTS = [
  'Rename the onboarding checklist and move it under Settings so new members find it on day one',
  'Add a dark theme',
];

/**
 * Two runs waiting in one place, as a conversation's tray holds them: each area is named by its
 * run, and inside it every card by its own title, so no two landmarks share a name.
 */
export const SeveralRuns: Story = {
  render: (args) => (
    <div className="flex max-w-[26rem] flex-col gap-3">
      {(['Run #1', 'Run #2'] as const).map((run, index) => (
        <section key={run} aria-label={`${run} · Waiting for you`}>
          <RequestRunContext.Provider value={{ name: run, request: REQUESTS[index] ?? null }}>
            <RequestAreaContext.Provider value={true}>
              <ApprovalPanel
                {...args}
                session={index === 0 ? store([written]) : store([written], [outputApproval])}
              />
            </RequestAreaContext.Provider>
          </RequestRunContext.Provider>
        </section>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('region', { name: 'Run #1 · Waiting for you' })).toBeVisible();
    await expect(canvas.getByRole('region', { name: 'Run #2 · Waiting for you' })).toBeVisible();
    await expect(canvas.queryAllByRole('region', { name: 'Waiting for you' })).toHaveLength(0);
    await expect(canvas.queryAllByRole('article', { name: 'Waiting for you' })).toHaveLength(0);
    const lineOf = (area: string) =>
      canvas
        .getByRole('region', { name: `${area} · Waiting for you` })
        .querySelector<HTMLElement>('[data-request-owner]');
    const [first, second] = [lineOf('Run #1'), lineOf('Run #2')];
    const request = first?.querySelector<HTMLElement>('[data-request-of-run]');
    if (!first || !second || !request) throw new Error('Missing the cards’ run lines');
    await expect(first.textContent).toMatch(/^Run #1 · Rename the onboarding checklist/);
    await expect(second.textContent).toMatch(/^Run #2 · Add a dark theme/);
    await expect(request.scrollWidth).toBeGreaterThan(request.clientWidth);
    for (const part of first.children)
      if (part !== request) await expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    await expect(first.scrollWidth).toBeLessThanOrEqual(first.clientWidth);
  },
};

const limitApproval = (approvalId: string): RunProjection['approvals'][string] => ({
  approvalId,
  kind: 'user_action',
  subjectVersionIds: [],
  criteriaVersionId: null,
  status: 'pending',
  limit: { kind: 'questions', used: 3, max: 3 },
});

/**
 * Two runs at their limits in one place: each continue-or-stop stack is named by its run as well,
 * so the two stacks are told apart.
 */
export const SeveralRunsAtLimits: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {(['Run #1', 'Run #2'] as const).map((run, index) => (
        <section key={run} aria-label={`${run} · Waiting for you`}>
          <RequestRunContext.Provider value={{ name: run, request: REQUESTS[index] ?? null }}>
            <RequestAreaContext.Provider value={true}>
              <ContinueDecisions session={store([], [limitApproval(`limit_${index}`)])} />
            </RequestAreaContext.Provider>
          </RequestRunContext.Provider>
        </section>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole('region', { name: 'Run #1 · Continue or stop' }),
    ).toBeVisible();
    await expect(canvas.getByRole('region', { name: 'Run #2 · Continue or stop' })).toBeVisible();
    await expect(canvas.queryAllByRole('region', { name: 'Continue or stop' })).toHaveLength(0);
    // The stacks fade in on springs; the a11y check runs after play, once nothing still fades.
    await waitFor(
      () => {
        for (const element of canvasElement.querySelectorAll('*'))
          expect(getComputedStyle(element).opacity).toBe('1');
      },
      { timeout: 3000 },
    );
  },
};

const secretApproval = (
  approvalId: string,
  envSlots: string[],
  commandPreview = 'npm publish --access public',
  answered?: 'provided' | 'declined',
): RunProjection['approvals'][string] => ({
  approvalId,
  kind: 'user_action',
  subjectVersionIds: [],
  criteriaVersionId: null,
  status: answered ? (answered === 'provided' ? 'approved' : 'rejected') : 'pending',
  tool: {
    purpose: 'secret',
    executionId: 'exec_0',
    attemptNo: 1,
    effectId: `effect_${approvalId}`,
    toolCallId: `tool_${approvalId}`,
    bodyRef: `body_${approvalId}`,
    fingerprint: 'a'.repeat(64),
    deadline: '2099-11-09T00:01:00.000Z',
  },
  secretRequest: {
    requestId: approvalId,
    hostId: 'host',
    runId: 'run_story',
    executionId: 'exec_0',
    attemptNo: 1,
    effectId: `effect_${approvalId}`,
    operationId: `op_${approvalId}`,
    workspaceRef: { kind: 'session', sessionId: 'session_story' } as never,
    copyGeneration: 1,
    planFingerprint: 'c'.repeat(64),
    commandPreview,
    shell: 'bash',
    cwd: '.',
    workspaceKind: 'worktree',
    envSlots,
    reason: 'Publishing the package needs your npm token. The release script reads it once.',
    revision: 1,
  },
  ...(answered
    ? {
        secretResponse: {
          requestId: approvalId,
          envSlots,
          outcome: answered,
          injected: answered === 'provided',
        },
      }
    : {}),
});

function SecretArea({ approvals }: { approvals: RunProjection['approvals'][string][] }) {
  const session = store([], approvals);
  return (
    <RequestAreaContext.Provider value={true}>
      <ApprovalPanel session={session} onOpenArtifact={fn()} showPlan={false} headed={false} />
      <SecretRequestCard session={session} />
    </RequestAreaContext.Provider>
  );
}

export const SecretOneSlot: Story = {
  render: () => <SecretArea approvals={[secretApproval('secret_one', ['NPM_TOKEN'])]} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('article')).toHaveLength(1);
    await expect(canvas.getByRole('button', { name: 'Pass' })).toBeDisabled();
  },
};

export const SecretTwoSlots: Story = {
  render: () => (
    <SecretArea approvals={[secretApproval('secret_two', ['NPM_TOKEN', 'GITHUB_TOKEN'])]} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText('NPM_TOKEN'), 'npm_example');
    await userEvent.type(canvas.getByLabelText('GITHUB_TOKEN'), 'gh_example');
    const toggles = canvas.getAllByRole('button', { name: 'Show value' });
    await userEvent.click(toggles[1] as HTMLElement);
    await expect(toggles[1]).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getByRole('button', { name: 'Pass' })).toBeEnabled();
  },
};

export const SecretLongCommand: Story = {
  render: () => (
    <SecretArea
      approvals={[
        secretApproval(
          'secret_long',
          ['DEPLOY_TOKEN'],
          `./scripts/deploy.sh --region eu-west-1 --cluster production-main ${Array.from(
            { length: 40 },
            (_, index) => `--service api-${index}`,
          ).join(' ')}`,
        ),
      ]}
    />
  ),
};

export const SecretAnswered: Story = {
  render: () => (
    <SecretArea
      approvals={[
        secretApproval('secret_passed', ['NPM_TOKEN'], undefined, 'provided'),
        secretApproval('secret_declined', ['GITHUB_TOKEN'], undefined, 'declined'),
        outputApproval,
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('The value was passed')).toBeVisible();
    await expect(canvas.getByText('The request was declined')).toBeVisible();
  },
};

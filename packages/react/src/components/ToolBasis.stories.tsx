import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, waitFor, within } from 'storybook/test';
import type { TranscriptEntry } from '../run/transcript.ts';
import { ExecutionToolGroup } from './ExecutionTranscript.tsx';
import { RunNumberContext } from './ToolBasis.tsx';

type Tool = Extract<TranscriptEntry, { kind: 'tool' }>;

const call = (toolCallId: string, name: string, extra: Partial<Tool>): Tool => ({
  kind: 'tool',
  seq: 1,
  toolCallId,
  name,
  status: 'finished',
  detail: null,
  resultRef: null,
  args: {},
  ...extra,
});

const tools: Tool[] = [
  call('rule', 'run_command', {
    basis: {
      kind: 'rule',
      matches: [{ policyIndex: 0, ruleIndex: 2, displayText: 'Bash(npm test:*)' }],
    },
  }),
  call('rule_at', 'write_file', {
    basis: { kind: 'rule', matches: [{ policyIndex: 1, ruleIndex: 0 }] },
  }),
  call('trust', 'project_check', { basis: { kind: 'trust' }, reviewed: 'repository' }),
  call('mine', 'lookup_issue', { basis: { kind: 'trust' }, reviewed: 'personal' }),
  call('run_grant', 'read_file', { basis: { kind: 'run_grant' } }),
  call('conversation', 'search', { basis: { kind: 'conversation_grant', originRunId: 'run_1' } }),
];

const meta = {
  title: 'Run/ToolBasis',
  component: ExecutionToolGroup,
  args: { tools },
  decorators: [
    (Story) => (
      <RunNumberContext.Provider value={(runId) => (runId === 'run_1' ? 1 : null)}>
        <Story />
      </RunNumberContext.Provider>
    ),
  ],
} satisfies Meta<typeof ExecutionToolGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Bases: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const row of canvas.getAllByRole('button', { expanded: false })) fireEvent.click(row);
    await waitFor(async () => {
      await expect(canvas.getByText(/Bash\(npm test:\*\)/)).toBeVisible();
      await expect(canvas.getByText('Reviewed content · repository')).toBeVisible();
      await expect(canvas.getByText('Reused what you allowed in Run #1.')).toBeVisible();
      await expect(
        document.getAnimations().filter((animation) => animation.playState === 'running'),
      ).toHaveLength(0);
    });
  },
};

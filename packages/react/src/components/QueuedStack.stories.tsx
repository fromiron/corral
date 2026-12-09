import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, within } from 'storybook/test';
import { QueuedStack } from './blocks/queued-stack.tsx';
import { Button } from './ui/button.tsx';

const meta = {
  title: 'Composer/Queued stack',
  component: QueuedStack,
  args: {
    queue: [{ id: 'waiting', text: 'Check the updated list', files: [] }],
    bottom: 0,
    onEdit: fn(),
    onRemove: fn(),
    showActions: true,
    renderActions: () => (
      <Button size="compact" variant="ghost">
        Send now
      </Button>
    ),
  },
  decorators: [
    (Story) => (
      <div className="relative h-24 w-full max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QueuedStack>;
export default meta;
export const Conversation: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const button of [
      canvas.getByRole('button', { name: 'Send now' }),
      canvas.getByRole('button', { name: /Edit queued message/ }),
      canvas.getByRole('button', { name: /Remove queued message/ }),
    ]) {
      await expect(button).toBeVisible();
    }
    const controls = canvas.getByRole('button', { name: /Edit queued message/ }).parentElement;
    await expect(controls).toHaveStyle({ opacity: '1' });
  },
};

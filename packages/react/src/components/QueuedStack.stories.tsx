import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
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
    renderActions: () => <Button variant="ghost">Send now</Button>,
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
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvasElement.getAnimations({ subtree: true })).toHaveLength(0), {
      timeout: 10_000,
    });
    for (const button of [
      canvas.getByRole('button', { name: 'Send now' }),
      canvas.getByRole('button', { name: /Edit queued message/ }),
      canvas.getByRole('button', { name: /Remove queued message/ }),
    ]) {
      await expect(button).toBeVisible();
    }
    const controls = canvas.getByRole('button', { name: /Edit queued message/ }).parentElement;
    await expect(controls).toHaveStyle({ opacity: '1' });
    canvas.getByRole('button', { name: 'Send now' }).focus();
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: /Edit queued message/ })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onEdit).toHaveBeenCalledWith(args.queue[0]);
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: /Remove queued message/ })).toHaveFocus();
    canvas.getByRole('button', { name: /Remove queued message/ }).blur();
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).toBeNull(), {
      timeout: 10_000,
    });
    await waitFor(() => expect(document.getAnimations()).toHaveLength(0), { timeout: 10_000 });
  },
};

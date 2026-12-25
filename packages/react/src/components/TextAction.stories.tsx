import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { TextAction } from './index.ts';

const meta = {
  title: 'Design Kit/Text action',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Targets: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4 text-caption">
      <p>
        <TextAction size="inline">first.ts</TextAction>
        <TextAction size="inline">second.ts</TextAction>
        <TextAction size="inline" data-testid="rich">
          src/<strong>main</strong>.ts
        </TextAction>
      </p>
      <TextAction size="inherit" className="text-[11px] leading-[14px]">
        Small
      </TextAction>
    </div>
  ),
  play: async ({ canvas }) => {
    const first = canvas.getByRole('button', { name: 'first.ts' });
    const edge = first.getBoundingClientRect();
    await expect(document.elementFromPoint(edge.right - 1, edge.top + edge.height / 2)).toBe(first);

    const rich = canvas.getByTestId('rich');
    const word = rich.querySelector('strong')?.getBoundingClientRect();
    const before = document.createRange();
    before.selectNodeContents(rich.firstChild as Text);
    await expect((word?.left ?? 0) - before.getBoundingClientRect().right).toBeLessThan(1);

    const small = canvas.getByRole('button', { name: 'Small' });
    const target = small.getBoundingClientRect();
    const middle = target.left + target.width / 2;
    await expect(document.elementFromPoint(middle, target.top + target.height / 2 - 11.5)).toBe(
      small,
    );
    await expect(document.elementFromPoint(middle, target.top + target.height / 2 + 11.5)).toBe(
      small,
    );
  },
};

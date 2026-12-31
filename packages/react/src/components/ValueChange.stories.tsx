import type { Meta, StoryObj } from '@storybook/react-vite';
import { ValueChange } from './ValueChange.tsx';

const labels = { before: 'Before', after: 'After', added: 'Newly added', removed: 'Removed' };
const meta = {
  title: 'Data/ValueChange',
  component: ValueChange,
  args: { labels },
} satisfies Meta<typeof ValueChange>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Values: Story = {
  render: (args) => (
    <div className="grid max-w-md gap-4">
      <ValueChange {...args} before="14" after="30" size="large" mono />
      <ValueChange
        {...args}
        before="Your cart is empty"
        after="Nothing here yet. Saved items appear below."
        size="small"
      />
      <ValueChange {...args} after="Retry" />
      <ValueChange {...args} before="Legacy checkout" />
      <ValueChange {...args} before="3" after="7" claimed />
    </div>
  ),
};

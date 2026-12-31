import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { CompositionGrid, type CompositionItem, ValueChange } from './index.ts';

const labels = { before: 'Before', after: 'After', added: 'Newly added', removed: 'Removed' };

const box = (name: string, height: string) => (
  <div className={`rounded-lg border border-border bg-muted p-3 text-body ${height}`}>{name}</div>
);

const items: CompositionItem[] = [
  { id: 'dialog', column: [0, 1], row: [0, 1], content: box('Checkout dialog', 'h-72') },
  {
    id: 'rule',
    column: [2, 2],
    row: [0, 0],
    size: 'compact',
    content: <ValueChange before="14" after="30" labels={labels} />,
  },
  {
    id: 'phone',
    column: [2, 2],
    row: [1, 1],
    size: 'compact',
    content: box('Phone', 'h-40'),
  },
];

const meta = { title: 'Layout/CompositionGrid', component: CompositionGrid } satisfies Meta<
  typeof CompositionGrid
>;
export default meta;
type Story = StoryObj<typeof meta>;

const at = (width: number) => (canvas: HTMLElement) => {
  const place = (id: string) => {
    const item = canvas.querySelector(`[data-width="${width}"] [data-composition-item="${id}"]`);
    if (!item) throw new Error(`${id} is missing at ${width}`);
    return item.getBoundingClientRect();
  };
  return { dialog: place('dialog'), rule: place('rule'), phone: place('phone') };
};
export const Reflow: Story = {
  args: { columns: 3, items },
  render: (args) => (
    <div className="flex flex-col gap-10">
      {[340, 560, 672].map((width) => (
        <div key={width} data-width={width} style={{ width }}>
          <CompositionGrid {...args} />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const narrow = at(340)(canvasElement);
    await expect(narrow.rule.top).toBeGreaterThan(narrow.dialog.bottom);
    await expect(narrow.phone.top).toBeGreaterThan(narrow.rule.bottom);
    const full = at(672)(canvasElement);
    await expect(full.rule.left).toBeGreaterThan(full.dialog.right);
    await expect(full.phone.top - full.rule.bottom).toBeLessThan(24);
    await expect(full.rule.width).toBeGreaterThan(160);
  },
};

export const PairedBelowTheGrid: Story = {
  args: {
    columns: 4,
    items: items.map((item, index) => ({
      ...item,
      column: index ? ([index + 1, index + 1] as const) : ([0, 1] as const),
      row: [0, 0] as const,
    })),
  },
  render: (args) => (
    <div data-width={600} style={{ width: 600 }}>
      <CompositionGrid {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const { dialog, rule, phone } = at(600)(canvasElement);
    await expect(dialog.width).toBeGreaterThan(590);
    await expect(rule.top).toBeGreaterThan(dialog.bottom);
    await expect(phone.top).toBe(rule.top);
  },
};

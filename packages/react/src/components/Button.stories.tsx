import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { Plus } from '../icons.ts';
import { Button } from './index.ts';

const meta = {
  title: 'Design Kit/Button',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const labelOf = (button: HTMLElement, text: string) => within(button).getByText(text);

export const Labels: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Button>Plain</Button>
      <Button variant="tertiary">
        <Plus /> With icon
      </Button>
      <Button variant="secondary" className="max-w-32">
        <span className="truncate">Typography, quickly jumping</span>
      </Button>
      <Button size="row" variant="ghost" className="w-60">
        A row that wraps onto a second line when it has to
      </Button>
    </div>
  ),
  play: async ({ canvas }) => {
    for (const name of ['Plain', 'With icon', 'Typography, quickly jumping']) {
      const button = canvas.getByRole('button', { name });
      const label = getComputedStyle(labelOf(button, name));
      await expect(label.display).toBe('block');
      await expect(label.getPropertyValue('text-box-trim')).toBe('trim-both');
      await expect(button.getBoundingClientRect().height).toBe(36);
    }
    const cut = getComputedStyle(
      labelOf(canvas.getByRole('button', { name: /^Typography/ }), 'Typography, quickly jumping'),
    );
    const pen = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    pen.font = cut.font;
    await expect(Number.parseFloat(cut.paddingBottom)).toBeGreaterThanOrEqual(
      pen.measureText('gjpqy').actualBoundingBoxDescent,
    );
    const row = canvas.getByRole('button', { name: /^A row/ });
    await expect(row.getBoundingClientRect().height).toBeGreaterThan(36);
  },
};

export const States: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Button>Save changes</Button>
      <Button loading>Save changes</Button>
      <Button variant="ghost" aria-pressed>
        Pressed
      </Button>
      <Button variant="ghost" aria-current="page">
        Current
      </Button>
      <Button variant="ghost">Resting</Button>
    </div>
  ),
  play: async ({ canvas }) => {
    const [idle, busy] = canvas.getAllByRole('button', { name: 'Save changes' });
    const box = (element?: HTMLElement) => element?.getBoundingClientRect();
    await expect(box(busy)?.width).toBeCloseTo(box(idle)?.width ?? 0, 0);
    await expect(box(busy)?.height).toBe(box(idle)?.height);
    const fill = (name: string) =>
      getComputedStyle(canvas.getByRole('button', { name }).firstElementChild as Element)
        .backgroundColor;
    await expect(fill('Pressed')).toBe(fill('Current'));
    await expect(fill('Pressed')).not.toBe(fill('Resting'));
  },
};

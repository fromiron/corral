import type { DataChartBlock, DiagramDiffBlock, MetricCompareBlock } from '@corral/contracts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { VisualBlocks } from './VisualBlocks.tsx';

const TREE = '1f3c5e7a9b2d4f6081a3c5e7f9b1d3f5a7c9e1b3';
const source = {
  sourceKind: 'verification_report' as const,
  sourceId: 'ver_1',
  recordedAt: '2026-12-05T10:00:00.000Z',
};
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

const stages: DataChartBlock = {
  kind: 'data_chart',
  title: 'Seconds per stage',
  provenance: { kind: 'observed', tree: TREE, ...source },
  series: ['Build', 'Test', 'Lint'].map((name, index) => ({
    name,
    points: days.map((label, day) => ({ label, value: 12 + index * 9 + ((day * 7) % 5) })),
  })),
};

const tokens: DataChartBlock = {
  kind: 'data_chart',
  title: 'Tokens per request',
  provenance: {
    kind: 'stale',
    recordedTree: '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d',
    currentTree: TREE,
    ...source,
  },
  series: ['Input', 'Output'].map((name, index) => ({
    name,
    points: Array.from({ length: 16 }, (_, request) => ({
      label: `#${request + 1}`,
      value: (index + 1) * 900 + ((request * 37) % 400),
    })),
  })),
};

const bundle: MetricCompareBlock = {
  kind: 'metric_compare',
  title: 'Bundle',
  provenance: { kind: 'agent_summary' },
  metrics: [
    { name: 'Bundle size', unit: 'kB', base: 120, head: 132 },
    { name: 'Cold start', unit: 'ms', base: 510, head: 480 },
    { name: 'Requests', unit: '', base: null, head: 14 },
  ],
};

const capture: MetricCompareBlock = {
  kind: 'metric_compare',
  title: 'Page weight',
  provenance: { kind: 'unavailable', reason: 'build_failed' },
  metrics: [],
};

const parser: DiagramDiffBlock = {
  kind: 'diagram_diff',
  title: 'Parser split',
  provenance: { kind: 'agent_summary' },
  nodes: [
    { nodeId: 'cli', label: 'CLI entry', change: 'unchanged' },
    { nodeId: 'parser', label: 'Parser', change: 'added' },
    { nodeId: 'lexer', label: 'Lexer', change: 'changed' },
    { nodeId: 'legacy', label: 'Legacy parser', change: 'removed' },
  ],
  edges: [
    { from: 'cli', to: 'parser' },
    { from: 'parser', to: 'lexer' },
    { from: 'cli', to: 'legacy' },
  ],
  fileBindings: [
    { nodeId: 'parser', path: 'src/parser.ts', line: 12 },
    { nodeId: 'lexer', path: 'src/lexer.ts' },
  ],
};

const meta = {
  title: 'Artifacts/VisualBlocks',
  component: VisualBlocks,
  args: { blocks: [], onOpenFile: fn() },
  decorators: [
    (Story) => (
      <div className="max-w-[46rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof VisualBlocks>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Charts: Story = {
  args: { blocks: [stages, tokens, bundle] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvasElement.querySelectorAll('.recharts-bar-rectangle').length).toBe(15);
    await expect(canvasElement.querySelectorAll('path.recharts-line-curve').length).toBe(2);
    await userEvent.click(canvas.getAllByRole('button', { name: 'View as table' })[0] as Element);
    await expect(canvas.getAllByRole('table')).toHaveLength(2);
  },
};

export const Unavailable: Story = {
  args: { blocks: [capture] },
};

export const Diagram: Story = {
  args: { blocks: [parser] },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const open = await canvas.findByRole(
      'button',
      { name: 'Open src/parser.ts' },
      { timeout: 20_000 },
    );
    const added = canvasElement.querySelector('g.node.added');
    await expect(added).not.toBeNull();
    const button = open.getBoundingClientRect();
    const node = (added as Element).getBoundingClientRect();
    await expect(Math.abs(button.left - node.left)).toBeLessThan(2);
    await expect(Math.abs(button.top - node.top)).toBeLessThan(2);
    await expect(Math.abs(button.width - node.width)).toBeLessThan(2);
    await expect(canvas.getByRole('button', { name: 'Open src/lexer.ts' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /CLI|Legacy/ })).toBeNull();
    for (const unbound of canvasElement.querySelectorAll('g.node.unchanged, g.node.removed'))
      await expect(getComputedStyle(unbound).cursor).not.toBe('pointer');
    await userEvent.click(open);
    await expect(args.onOpenFile).toHaveBeenCalledWith('src/parser.ts', 12);
  },
};

export const Folded: Story = {
  args: { blocks: [stages, bundle, capture, tokens, parser] },
};

import type {
  DataChartBlock,
  DiagramDiffBlock,
  MetricCompareBlock,
  ProofProvenance,
} from '@corral/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataChart, MetricCompare, VisualBlocks } from '../src/artifacts/index.ts';

// docs/specs/chat-widgets-contract.md §2.1 and VIS-01..03, VIS-06.

const TREE = '1f3c5e7a9b2d4f6081a3c5e7f9b1d3f5a7c9e1b3';
const OTHER_TREE = '9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d';
const source = {
  sourceKind: 'verification_report' as const,
  sourceId: 'ver_1',
  recordedAt: '2026-12-05T10:00:00.000Z',
};
const observed: ProofProvenance = { kind: 'observed', tree: TREE, ...source };
const stale: ProofProvenance = {
  kind: 'stale',
  recordedTree: OTHER_TREE,
  currentTree: TREE,
  ...source,
};
const agent: ProofProvenance = { kind: 'agent_summary' };

const chart = (
  provenance: ProofProvenance,
  series: DataChartBlock['series'] = [
    {
      name: 'Build',
      points: [
        { label: 'Mon', value: 41 },
        { label: 'Tue', value: 38 },
      ],
    },
    {
      name: 'Test',
      points: [
        { label: 'Mon', value: 12 },
        { label: 'Tue', value: 15 },
      ],
    },
  ],
  title = 'Seconds per stage',
): DataChartBlock => ({ kind: 'data_chart', title, provenance, series });

const metrics = (provenance: ProofProvenance): MetricCompareBlock => ({
  kind: 'metric_compare',
  title: 'Bundle',
  provenance,
  metrics: [
    { name: 'Bundle size', unit: 'kB', base: 120, head: 132 },
    { name: 'Cold start', unit: 'ms', base: null, head: 480 },
  ],
});

const badgeOf = (text: string) => screen.getByText(text).closest('[data-slot="badge"]');

describe('provenance on a visual block', () => {
  it('marks an observed block gray with its short tree and never as a pass', () => {
    render(<DataChart block={chart(observed)} />);
    const badge = badgeOf('Observed · 1f3c5e7');
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute('style') ?? '').not.toMatch(/success|22c55e/);
    expect(badge?.querySelector('.lucide-check, .lucide-circle-check')).toBeNull();
    expect(badge?.querySelector('.lucide-scan-eye')).not.toBeNull();
  });

  it('marks a stale block amber and an agent summary dashed', () => {
    render(
      <>
        <DataChart block={chart(stale)} />
        <DataChart block={chart(agent)} />
      </>,
    );
    expect(badgeOf('Stale')?.getAttribute('style')).toMatch(/--hue-amber/);
    expect(badgeOf('Stale')?.querySelector('.sr-only')?.textContent).toBe(
      'Stale. Recorded on 9e8d7c6; the target is now 1f3c5e7',
    );
    expect(badgeOf('Agent summary')?.className).toMatch(/border-dashed/);
  });

  it('shows an unavailable comparison as a warning with its reason and draws nothing', () => {
    render(<MetricCompare block={metrics({ kind: 'unavailable', reason: 'build_failed' })} />);
    expect(screen.getByText('Comparison unavailable')).toBeInTheDocument();
    expect(screen.getByText('The build failed')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: /View as/ })).toBeNull();
  });

  it('calls a metric observed only when a check or a structured output recorded it', () => {
    render(
      <>
        <MetricCompare block={metrics(observed)} />
        <MetricCompare
          block={{
            ...metrics({ ...observed, sourceKind: 'review_record' }),
            title: 'From a review',
          }}
        />
      </>,
    );
    expect(screen.getAllByText('Observed · 1f3c5e7')).toHaveLength(1);
    const reviewed = screen.getByText('From a review').closest('section') as HTMLElement;
    expect(within(reviewed).getByText('Agent summary')).toBeInTheDocument();
  });
});

describe('DataChart', () => {
  it('switches between the chart and a table of the same values', async () => {
    const user = userEvent.setup();
    render(<DataChart block={chart(agent)} />);
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'View as table' }));
    const table = screen.getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Item', 'Build', 'Test']);
    expect(
      within(table)
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(['ItemBuildTest', 'Mon4112', 'Tue3815']);
    await user.click(screen.getByRole('button', { name: 'View as chart' }));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('names the picture with a one-line summary and reserves its height before measuring', () => {
    render(<DataChart block={chart(agent)} />);
    const figure = screen.getByRole('img', { name: 'Seconds per stage: 2 series over 2 items' });
    expect(figure.style.height).toBe('240px');
  });

  it('draws at most five series and leaves the rest to the table', async () => {
    const user = userEvent.setup();
    const series = Array.from({ length: 7 }, (_, index) => ({
      name: `Series ${index + 1}`,
      points: [{ label: 'Mon', value: index }],
    }));
    render(<DataChart block={chart(agent, series)} />);
    expect(
      within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Series 1', 'Series 2', 'Series 3', 'Series 4', 'Series 5']);
    expect(screen.getByText('2 more series in the table')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View as table' }));
    expect(screen.getAllByRole('columnheader')).toHaveLength(8);
  });

  it('says there is nothing to draw when the block has no values', () => {
    render(<DataChart block={chart(agent, [])} />);
    expect(screen.getByText('No values to show.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View as table' })).toBeNull();
  });
});

describe('DataChart drawing', () => {
  const size = { width: 600, height: 240 };
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      ...size,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: size.width,
      bottom: size.height,
      toJSON: () => ({}),
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(size.width);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(size.height);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(size.width);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(size.height);
  });
  afterEach(() => vi.restoreAllMocks());

  it('draws bars at their final size at once, with no animation', () => {
    const { container } = render(<DataChart block={chart(agent)} variant="bar" />);
    const bars = container.querySelectorAll('.recharts-bar-rectangle path');
    expect(bars).toHaveLength(4);
    for (const bar of bars) expect(bar.getAttribute('d')).toMatch(/\d/);
  });

  it('draws lines whole at once, with no animation', () => {
    const { container } = render(<DataChart block={chart(agent)} variant="line" />);
    const lines = container.querySelectorAll('path.recharts-line-curve');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.getAttribute('stroke-dasharray') ?? '').not.toMatch(/^0/);
  });
});

describe('MetricCompare', () => {
  it('leads with a table of base, head and the change in words', async () => {
    const user = userEvent.setup();
    render(<MetricCompare block={metrics(agent)} />);
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows.map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([
      ['Metric', 'Base', 'Head', 'Change'],
      ['Bundle size', '120 kB', '132 kB', '+12 kB (+10%)'],
      ['Cold start', 'Not measured', '480 ms', 'Not compared'],
    ]);
    await user.click(screen.getByRole('button', { name: 'View as chart' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('img', { name: 'Bundle: base and head for 2 metrics' })).toBeVisible();
    expect(
      within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Base', 'Head']);
  });
});

describe('VisualBlocks', () => {
  const diagram: DiagramDiffBlock = {
    kind: 'diagram_diff',
    title: 'Block 5',
    provenance: agent,
    nodes: [],
    edges: [],
    fileBindings: [],
  };

  it('shows three blocks in a row and folds the rest under their count', () => {
    const blocks = [1, 2, 3, 4].map((n) => chart(agent, [], `Block ${n}`));
    render(<VisualBlocks blocks={[...blocks, diagram]} onOpenFile={vi.fn()} />);
    for (const title of ['Block 1', 'Block 2', 'Block 3'])
      expect(screen.getByText(title)).toBeVisible();
    expect(screen.getByText('Show 2 more')).toBeVisible();
    expect(screen.getByText('Block 4')).not.toBeVisible();
    expect(screen.getByText('Block 5')).not.toBeVisible();
  });

  it('folds nothing when three blocks or fewer are in a row', () => {
    const blocks = [1, 2, 3].map((n) => chart(agent, [], `Block ${n}`));
    render(<VisualBlocks blocks={blocks} onOpenFile={vi.fn()} />);
    expect(screen.queryByText(/^Show \d+ more$/)).toBeNull();
  });
});

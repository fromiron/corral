import type { DiagramDiffBlock } from '@corral/contracts';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultFlowLabels } from '../src/artifacts/charts/labels.ts';
import { FlowComparison } from '../src/artifacts/diagrams/FlowComparison.tsx';
import { DiagramDiff, type DiagramRenderer } from '../src/artifacts/index.ts';

// docs/specs/chat-widgets-contract.md §2.1 and VIS-04, VIS-05: Corral writes the Mermaid
// definition, Mermaid stays strict, and only host-checked file bindings open anything.

const block = (more: Partial<DiagramDiffBlock> = {}): DiagramDiffBlock => ({
  kind: 'diagram_diff',
  title: 'Parser split',
  provenance: { kind: 'agent_summary' },
  nodes: [
    { nodeId: 'parser', label: 'Parser', change: 'added' },
    { nodeId: 'lexer', label: 'Lexer', change: 'changed' },
    { nodeId: 'legacy', label: 'Legacy parser', change: 'removed' },
  ],
  edges: [{ from: 'parser', to: 'lexer' }],
  fileBindings: [
    { nodeId: 'parser', path: 'src/parser.ts', line: 12 },
    { nodeId: 'ghost', path: 'src/ghost.ts' },
  ],
  ...more,
});

const svgWith = (ids: string[], extra = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" style="max-width: 400px;">${extra}<g class="nodes">${ids
    .map(
      (id, index) =>
        `<g class="node default" id="diagram-flowchart-${id}-${index}" data-id="${id}"><rect width="80" height="40"></rect><text>${id}</text></g>`,
    )
    .join('')}</g></svg>`;

const drawn = () => vi.fn<DiagramRenderer>(async () => svgWith(['n0', 'n1', 'n2']));

// A suspended drawing retries inside act only when the render itself is awaited in act.
async function show(ui: ReactElement) {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(ui);
  });
  return view as ReturnType<typeof render>;
}

beforeEach(() => {
  const context = {
    clearRect: () => {},
    fillRect: () => {},
    fillStyle: '',
    getImageData: () => ({ data: Uint8ClampedArray.from([24, 24, 24, 255]) }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 100,
    bottom: 50,
    width: 100,
    height: 50,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.classList.remove('dark');
});

describe('DiagramDiff', () => {
  const split = block({
    view: 'flow',
    explanation: 'The parser now branches before dispatch.',
    impact: 'Malformed input can be retried.',
    nodes: [
      { nodeId: 'read', label: 'Read request', change: 'unchanged' },
      { nodeId: 'parse', label: 'Parse once', beforeLabel: 'Parse twice', change: 'changed' },
      { nodeId: 'stop', label: 'Stop early', change: 'removed' },
      { nodeId: 'retry', label: 'Retry', change: 'added' },
      { nodeId: 'done', label: 'Dispatch', change: 'unchanged' },
    ],
    edges: [
      { from: 'read', to: 'parse', change: 'unchanged' },
      { from: 'parse', to: 'stop', change: 'removed', label: 'No match' },
      { from: 'parse', to: 'retry', change: 'added', label: 'Malformed' },
      { from: 'parse', to: 'done', change: 'changed', beforeLabel: 'Valid', label: 'Accepted' },
      { from: 'retry', to: 'parse', change: 'added', label: 'Try again' },
    ],
    fileBindings: [
      { nodeId: 'parse', path: 'route.ts', side: 'base', line: 7 },
      { nodeId: 'parse', path: 'route.ts', side: 'head', line: 9 },
      { nodeId: 'stop', path: 'legacy.ts', side: 'base', line: 1 },
      { nodeId: 'retry', path: 'missing.ts', side: 'base', line: 1 },
      { nodeId: 'read', path: 'no-line.ts' },
    ],
  });

  it('shows each version of the same branch and opens only its pinned sources by keyboard', async () => {
    const user = userEvent.setup();
    const workspace = vi.fn();
    const source = vi.fn();
    await show(
      <DiagramDiff
        block={split}
        onOpenFile={workspace}
        onOpenSource={source}
        renderDiagram={drawn()}
      />,
    );
    const base = within(screen.getByRole('group', { name: 'Before' }));
    const head = within(screen.getByRole('group', { name: 'After' }));
    expect(screen.getByText('Malformed input can be retried.')).toBeVisible();
    for (const label of ['Parse twice', 'Stop early', 'No match', 'Valid']) {
      expect(base.getByText(label)).toBeVisible();
      expect(head.queryByText(label)).toBeNull();
    }
    for (const label of ['Parse once', 'Retry', 'Malformed', 'Accepted', 'Try again']) {
      expect(head.getByText(label)).toBeVisible();
      expect(base.queryByText(label)).toBeNull();
    }
    expect(screen.queryByText(/missing\.ts|no-line\.ts/)).toBeNull();
    base.getByRole('button', { name: /legacy\.ts:1/ }).focus();
    await user.keyboard('{Enter}');
    expect(source).toHaveBeenCalledWith({ path: 'legacy.ts', line: 1, side: 'base' });
    await user.click(head.getByRole('button', { name: /route\.ts:9/ }));
    expect(source).toHaveBeenCalledWith({ path: 'route.ts', line: 9, side: 'head' });
    expect(workspace).not.toHaveBeenCalled();
  });

  it('compares both versions inline on a narrow panel and lets the reader isolate either one', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(240);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(540);
    const user = userEvent.setup();
    const open = vi.fn();
    await show(<DiagramDiff block={split} onOpenFile={vi.fn()} onOpenSource={open} />);
    const diagram = screen.getByRole('region', { name: 'Flow · Parser split' });
    expect(diagram).toHaveAttribute('tabindex', '0');
    const both = screen.getByRole('button', { name: 'Compare' });
    expect(both).toHaveTextContent('Compare');
    expect(both).toHaveAttribute('aria-pressed', 'true');
    const comparison = within(screen.getByRole('group', { name: 'Before → After' }));
    for (const text of [
      'Parse twice',
      'Parse once',
      'Stop early',
      'Retry',
      'No match',
      'Valid',
      'Accepted',
      'Malformed',
    ])
      expect(comparison.getByText(text)).toBeVisible();
    expect(comparison.getByText('Valid')).toHaveRole('deletion');
    expect(comparison.getByText('Accepted')).toHaveRole('insertion');
    const before = comparison.getByRole('button', { name: 'Before · route.ts:7' });
    before.focus();
    await user.keyboard('{Enter}');
    expect(open).toHaveBeenLastCalledWith({ path: 'route.ts', line: 7, side: 'base' });
    await user.click(comparison.getByRole('button', { name: 'After · route.ts:9' }));
    expect(open).toHaveBeenLastCalledWith({ path: 'route.ts', line: 9, side: 'head' });
    await user.click(screen.getByRole('button', { name: 'Before' }));
    expect(within(diagram).getByText('Valid')).toBeVisible();
    expect(within(diagram).queryByText('Accepted')).toBeNull();
    expect(within(diagram).queryByRole('button', { name: /route\.ts:9/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'After' }));
    expect(within(diagram).getByText('Accepted')).toBeVisible();
    expect(within(diagram).queryByText('Valid')).toBeNull();
    expect(within(diagram).queryByRole('button', { name: /route\.ts:7/ })).toBeNull();
    both.focus();
    await user.keyboard('{Enter}');
    expect(within(diagram).getByText('No match')).toBeVisible();
    expect(within(diagram).getByText('Malformed')).toBeVisible();
  });

  it('keeps a short linear change compact with a spoken path and no empty scroll stop', async () => {
    const simple = block({
      view: 'flow',
      nodes: [
        { nodeId: 'read', label: 'Read', change: 'unchanged' },
        { nodeId: 'parse', label: 'Parse once', beforeLabel: 'Parse twice', change: 'changed' },
        { nodeId: 'done', label: 'Save', beforeLabel: 'Stop', change: 'changed' },
      ],
      edges: [
        { from: 'read', to: 'parse' },
        { from: 'parse', to: 'done' },
      ],
      fileBindings: [],
    });
    await show(<DiagramDiff block={simple} onOpenFile={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Focus on changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Flow · Parser split' })).not.toHaveAttribute(
      'tabindex',
    );
    expect(screen.getByText(/Read → Parse twice/)).toBeInTheDocument();
    expect(screen.getByText(/Read → Parse once/)).toBeInTheDocument();
  });

  it('describes inserted paths without a redundant destination and preserves prior conditions', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const insertion = block({
      view: 'flow',
      nodes: [
        { nodeId: 'read', label: 'Read', change: 'unchanged' },
        { nodeId: 'cache', label: 'Cache', change: 'added' },
        { nodeId: 'done', label: 'Send', beforeLabel: 'Save', change: 'changed' },
      ],
      edges: [
        { from: 'read', to: 'done', change: 'changed', beforeLabel: 'When ready' },
        { from: 'read', to: 'cache', change: 'added' },
        { from: 'cache', to: 'done', change: 'added' },
      ],
      fileBindings: [],
    });
    await show(<DiagramDiff block={insertion} onOpenFile={vi.fn()} />);
    const diagram = within(screen.getByRole('group', { name: 'Before → After' }));
    expect(diagram.getByText(/When ready/)).toBeVisible();
    expect(diagram.getByText(/Read → Save/)).toBeInTheDocument();
    expect(diagram.getByText(/Read → Send/)).toBeInTheDocument();
    expect(diagram.getByText(/Added · Cache → Send/)).toBeInTheDocument();
    expect(diagram.getAllByRole('listitem')).toHaveLength(2);
    expect(within(diagram.getByRole('list')).getByText('Cache')).toBeVisible();
  });

  it('keeps a linear detour compact in each version without losing the spoken paths', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const user = userEvent.setup();
    const detour = block({
      view: 'flow',
      nodes: [
        { nodeId: 'start', label: 'Start', change: 'unchanged' },
        { nodeId: 'check', label: 'Check', change: 'changed', beforeLabel: 'Read' },
        { nodeId: 'login', label: 'Sign in', change: 'added' },
        { nodeId: 'finish', label: 'Send', change: 'unchanged' },
      ],
      edges: [
        { from: 'start', to: 'check' },
        { from: 'check', to: 'finish', change: 'removed' },
        { from: 'check', to: 'login', change: 'added' },
        { from: 'login', to: 'finish', change: 'added' },
      ],
      fileBindings: [],
    });
    const { rerender } = await show(<DiagramDiff block={detour} onOpenFile={vi.fn()} />);
    const region = screen.getByRole('region', { name: 'Flow · Parser split' });
    const diagram = within(region);
    expect(diagram.queryByRole('listitem')).toBeNull();
    expect(diagram.getByText(/Removed · Read → Send/)).toBeInTheDocument();
    expect(diagram.getByText(/Added · Check → Sign in/)).toBeInTheDocument();
    const labeled = {
      ...detour,
      edges: detour.edges.map((edge) =>
        edge.change === 'removed' ? { ...edge, label: 'Already signed in' } : edge,
      ),
    };
    rerender(<DiagramDiff block={labeled} onOpenFile={vi.fn()} />);
    expect(diagram.getByRole('listitem')).toHaveTextContent('Already signed in');
    expect(diagram.getByText(/Added · Check → Sign in/)).toBeInTheDocument();
    rerender(<DiagramDiff block={detour} onOpenFile={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Before' }));
    expect(diagram.queryByRole('listitem')).toBeNull();
    expect(diagram.getByText(/Removed · Read → Send/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(region).not.toHaveAttribute('tabindex');
  });

  it('keeps bare changed connections, branches, skipped stages and loops visible', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const routes = block({
      view: 'flow',
      nodes: [
        ...['Start', 'Read', 'Check', 'Send'].map((label) => ({
          nodeId: label,
          label,
          change: 'unchanged' as const,
        })),
        { nodeId: 'Done', label: 'Done', beforeLabel: 'Saved', change: 'changed' },
      ],
      edges: [
        { from: 'Start', to: 'Read', change: 'changed' },
        { from: 'Read', to: 'Check' },
        { from: 'Read', to: 'Send' },
        { from: 'Read', to: 'Done', change: 'removed' },
        { from: 'Check', to: 'Done', change: 'added' },
        { from: 'Send', to: 'Send' },
        { from: 'Done', to: 'Start' },
      ],
      fileBindings: [],
    });
    await show(<DiagramDiff block={routes} onOpenFile={vi.fn()} />);
    const diagram = within(screen.getByRole('group', { name: 'Before → After' }));
    const paths = diagram.getAllByRole('listitem');
    expect(paths).toHaveLength(7);
    expect(paths.find((path) => within(path).queryByText('Saved'))).toHaveTextContent('Removed');
    expect(paths.find((path) => within(path).queryByText('Done'))).toHaveTextContent('Added');
  });

  it('shares the exact location across two source actions only in the combined view', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const user = userEvent.setup();
    const open = vi.fn();
    const fileBindings = [
      { nodeId: 'parse', path: 'route.ts', line: 7, side: 'head' as const },
      { nodeId: 'parse', path: 'route.ts', line: 8, side: 'base' as const },
      { nodeId: 'parse', path: 'route.ts', line: 7, side: 'base' as const },
    ];
    await show(
      <DiagramDiff block={{ ...split, fileBindings }} onOpenFile={vi.fn()} onOpenSource={open} />,
    );
    const diagram = within(screen.getByRole('group', { name: 'Before → After' }));
    expect(diagram.getByText('route.ts:7')).toBeVisible();
    expect(diagram.getByRole('button', { name: 'Before · route.ts:8' })).toHaveTextContent(
      'route.ts:8',
    );
    for (const [name, side] of [
      ['Before', 'base'],
      ['After', 'head'],
    ] as const) {
      const button = diagram.getByRole('button', { name: `${name} · route.ts:7` });
      button.focus();
      await user.keyboard('{Enter}');
      expect(open).toHaveBeenLastCalledWith({ path: 'route.ts', line: 7, side });
    }
    await user.click(screen.getByRole('button', { name: 'After' }));
    expect(screen.queryByRole('button', { name: 'Before · route.ts:7' })).toBeNull();
    expect(screen.getByRole('button', { name: 'After · route.ts:7' })).toHaveTextContent(
      'route.ts:7',
    );
  });

  it('combines only sources with a shared preview and keeps each version reachable', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const user = userEvent.setup();
    const open = vi.fn();
    const before = { path: 'route.ts', line: 7, side: 'base' as const };
    const after = { ...before, side: 'head' as const };
    const fileBindings = [after, before].flatMap((source) =>
      [7, 8].map((line) => ({ nodeId: 'parse', ...source, line })),
    );
    await show(
      <FlowComparison
        block={{ ...split, fileBindings }}
        labels={defaultFlowLabels}
        open={open}
        canCompareSources={(base, head) =>
          base.side === 'base' && head.side === 'head' && base.line === 7 && head.line === 7
        }
      />,
    );
    const diagram = within(screen.getByRole('group', { name: 'Before → After' }));
    expect(diagram.getAllByRole('button', { name: /route\.ts:7/ })).toHaveLength(1);
    expect(diagram.getByRole('button', { name: 'Before · route.ts:8' })).toBeVisible();
    expect(diagram.getByRole('button', { name: 'After · route.ts:8' })).toBeVisible();
    diagram.getByRole('button', { name: 'Compare · route.ts:7' }).focus();
    await user.keyboard('{Enter}');
    expect(open).toHaveBeenLastCalledWith(after);
    for (const [name, source] of [
      ['Before', before],
      ['After', after],
    ] as const) {
      await user.click(screen.getByRole('button', { name }));
      await user.click(screen.getByRole('button', { name: `${name} · route.ts:7` }));
      expect(open).toHaveBeenLastCalledWith(source);
    }
  });

  it('keeps edge-only changes while folding a long common path and supports zoom reset', async () => {
    const user = userEvent.setup();
    const nodes = ['Entry', 'Decode', 'Route', 'Cache', 'Store', 'Publish'].map((label) => ({
      nodeId: label,
      label,
      change: 'unchanged' as const,
    }));
    const edges = nodes.flatMap(({ nodeId }, i) => {
      const next = nodes[i + 1];
      return next ? [{ from: nodeId, to: next.nodeId, change: 'unchanged' as const }] : [];
    });
    const architecture = block({
      view: 'architecture',
      nodes,
      fileBindings: [],
      edges: [...edges, { from: 'Entry', to: 'Publish', change: 'added', label: 'On hit' }],
    });
    await show(<DiagramDiff block={architecture} onOpenFile={vi.fn()} renderDiagram={drawn()} />);
    const focus = screen.getByRole('button', { name: 'Focus on changes' });
    if (focus.getAttribute('aria-pressed') !== 'true') await user.click(focus);
    const head = within(screen.getByRole('group', { name: 'After' }));
    expect(head.getByText('On hit')).toBeVisible();
    expect(head.getByText('Entry')).toBeVisible();
    expect(head.getByText('Publish')).toBeVisible();
    expect(head.queryByText('Cache')).toBeNull();
    const expand = head.getByRole('button', { name: /4 unchanged/ });
    expect(expand).toHaveTextContent('2–5');
    expand.focus();
    await user.keyboard('{Enter}');
    expect(head.getByText('Cache')).toBeVisible();
    expect(expand).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(head.queryByText('Cache')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('120%')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '120% · Reset zoom' }));
    expect(screen.getByText('100%')).toBeVisible();
  });

  it('starts removal-only comparisons on Before and never enables stale links', async () => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const removed = block({
      view: 'architecture',
      nodes: [{ nodeId: 'legacy', label: 'Legacy parser', change: 'removed' }],
      edges: [],
      fileBindings: [{ nodeId: 'legacy', path: 'legacy.ts', side: 'base', line: 7 }],
      provenance: {
        kind: 'stale',
        recordedTree: 'a'.repeat(40),
        currentTree: 'b'.repeat(40),
        sourceKind: 'artifact_version',
        sourceId: 'source_1',
        recordedAt: '2026-10-02T00:00:00.000Z',
      },
    });
    await show(<DiagramDiff block={removed} onOpenFile={vi.fn()} onOpenSource={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Before' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Legacy parser')).toBeVisible();
    expect(screen.queryByRole('button', { name: /legacy\.ts/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'After' }));
    expect(screen.getByText('No stages in this version.')).toBeVisible();
  });

  it('keeps unverified comparisons inert and never parses labels as markup', async () => {
    const label = '<img src=x onerror=alert(1)>';
    const { container } = await show(
      <DiagramDiff
        block={{ ...split, impact: label }}
        onOpenFile={vi.fn()}
        renderDiagram={drawn()}
      />,
    );
    expect(screen.getByText(label)).toBeVisible();
    expect(container.querySelector('img, script, foreignObject')).toBeNull();
    expect(
      screen.getByText('Open the Brief to check which lines match this diagram.'),
    ).toBeVisible();
    expect(screen.queryByText('No verified links to changed lines.')).toBeNull();
    expect(screen.queryByRole('button', { name: /\.ts:/ })).toBeNull();
  });

  it('keeps Mermaid strict and draws from a definition whose labels cannot become statements', async () => {
    const renderDiagram = drawn();
    render(
      <DiagramDiff
        block={block({
          nodes: [
            { nodeId: 'a', label: 'Parse"] --> X\nclick n0 call alert(1)', change: 'added' },
            { nodeId: 'b', label: '<img src=x onerror=alert(1)> #1 `x`', change: 'unchanged' },
          ],
          edges: [{ from: 'a', to: 'b' }],
          fileBindings: [],
        })}
        onOpenFile={vi.fn()}
        renderDiagram={renderDiagram}
      />,
    );
    await waitFor(() => expect(renderDiagram).toHaveBeenCalled());
    const [definition, config] = renderDiagram.mock.calls[0] ?? [];
    expect(config?.securityLevel).toBe('strict');
    expect(config?.htmlLabels).toBe(false);
    const lines = (definition ?? '').split('\n').map((line) => line.trim());
    expect(lines.filter((line) => /^click\b/.test(line))).toEqual([]);
    expect(lines.filter((line) => line.startsWith('n0['))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('-->'))).toEqual(['n0 --> n1']);
    for (const line of lines.filter((l) => /^n\d+\[/.test(l)))
      expect(line).toMatch(/^n\d+\["[^"\n<>`]*"\](:::\w+)?$/);
  });

  it('opens only files the host bound to nodes of this diagram', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const { container } = await show(
      <DiagramDiff block={block()} onOpenFile={open} renderDiagram={drawn()} />,
    );
    const overlay = await screen.findByRole('button', { name: 'Open src/parser.ts' });
    await user.click(overlay);
    expect(open).toHaveBeenLastCalledWith('src/parser.ts', 12);

    const files = screen.getByRole('list', { name: 'Files in this diagram' });
    const entries = within(files).getAllByRole('button');
    expect(entries.map((entry) => entry.textContent)).toEqual(['src/parser.ts:12']);
    await user.click(entries[0] as HTMLElement);
    expect(open).toHaveBeenCalledTimes(2);

    expect(screen.queryByText(/ghost/)).toBeNull();
    expect(
      screen.getAllByRole('button').filter((b) => /Open/.test(b.getAttribute('aria-label') ?? '')),
    ).toHaveLength(1);
    for (const id of ['n1', 'n2']) {
      const node = container.querySelector(`[data-id="${id}"]`);
      expect(node).not.toBeNull();
      expect(node?.getAttribute('onclick')).toBeNull();
      expect(node?.getAttribute('tabindex')).toBeNull();
      expect(node?.getAttribute('role')).toBeNull();
    }
  });

  it('shows the definition when Mermaid cannot draw it, without breaking the page', async () => {
    const renderDiagram = vi.fn<DiagramRenderer>(async () => {
      throw new Error('Parse error on line 2');
    });
    await show(<DiagramDiff block={block()} onOpenFile={vi.fn()} renderDiagram={renderDiagram} />);
    expect(await screen.findByText('This diagram could not be drawn.')).toBeInTheDocument();
    expect(screen.getByText(/flowchart TD/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Files in this diagram' })).toBeInTheDocument();
  });

  it('never lets markup in the drawing run', async () => {
    const renderDiagram = vi.fn<DiagramRenderer>(async () =>
      svgWith(
        ['n0'],
        '<script>window.ran = true</script><foreignObject><div>x</div></foreignObject><image href="https://example.com/x.png" onload="window.ran = true"></image>',
      ),
    );
    const { container } = await show(
      <DiagramDiff block={block()} onOpenFile={vi.fn()} renderDiagram={renderDiagram} />,
    );
    await screen.findByRole('button', { name: 'Open src/parser.ts' });
    expect(container.querySelector('script, foreignObject')).toBeNull();
    const image = container.querySelector('image');
    expect(image?.getAttribute('onload')).toBeNull();
    expect(image?.getAttribute('href')).toBeNull();
  });

  it('reserves its height before the drawing arrives', () => {
    render(
      <DiagramDiff
        block={block()}
        onOpenFile={vi.fn()}
        renderDiagram={() => new Promise<string>(() => {})}
      />,
    );
    const box = screen.getByTestId('diagram-viewport');
    const height = Number.parseFloat(box.style.height);
    expect(height).toBeGreaterThan(0);
    expect(height).toBeLessThanOrEqual(360);
  });

  it('draws again when the theme changes', async () => {
    let finish!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const renderDiagram = vi.fn<DiagramRenderer>(async (_definition, _config, id) => {
      document.getElementById(id)?.remove();
      return document.documentElement.classList.contains('dark')
        ? pending
        : svgWith(['n0']).replace('<svg ', `<svg id="${id}" `);
    });
    await show(<DiagramDiff block={block()} onOpenFile={vi.fn()} renderDiagram={renderDiagram} />);
    const before = await screen.findByRole('img');
    await waitFor(() => expect(renderDiagram).toHaveBeenCalledTimes(1));
    await act(async () => document.documentElement.classList.add('dark'));
    await waitFor(() => expect(renderDiagram).toHaveBeenCalledTimes(2));
    expect(before).toBeInTheDocument();
    await act(async () => finish(svgWith(['n0', 'n1'])));
    expect(await screen.findByRole('img')).toHaveTextContent('n1');
  });
});

import type { DiagramDiffBlock } from '@corral/contracts';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

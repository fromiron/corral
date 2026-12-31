// @vitest-environment jsdom
import type { FileDiffMetadata } from '@pierre/diffs';
import { act, type ReactNode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { DiffCode, type DiffHandle, SourceCode } from './PierreCode.tsx';

const shown = vi.hoisted(() => ({
  views: [] as {
    containerRef?: Ref<HTMLDivElement>;
    className?: string;
    style?: Record<string, unknown>;
    options: {
      unsafeCSS?: string;
      theme?: unknown;
      themeType?: unknown;
      expandUnchanged?: boolean;
      onGutterUtilityClick?: (range: unknown) => void;
      onLineSelectionEnd?: (range: unknown) => void;
      onPostRender?: (node: HTMLElement, diff: unknown, phase: string) => void;
    };
    ref?: unknown;
  }[],
  palette: null as object | null,
  pool: { setRenderOptions: vi.fn(async (_options: { theme: unknown }) => {}) },
  registered: [] as { name: string; theme: unknown }[],
}));
vi.mock('@pierre/diffs/worker/worker.js?worker', () => ({ default: class {} }));
vi.mock('@pierre/diffs', () => ({
  getResolvedOrResolveTheme: async (name: string) => ({ name }),
  registerCustomTheme: (name: string, load: () => Promise<unknown>) =>
    void load().then((theme) => shown.registered.push({ name, theme })),
}));
vi.mock('@pierre/diffs/react', () => ({
  WorkerPoolContextProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useWorkerPool: () => shown.pool,
  CodeView: (props: (typeof shown.views)[number]) => {
    shown.views.push(props);
    return (
      <div ref={props.containerRef} className={props.className} data-testid="code" tabIndex={-1}>
        <div />
      </div>
    );
  },
}));
vi.mock('./preferences.ts', () => ({ usePreferences: () => ({ theme: 'dark' }) }));
vi.mock('./themes/appearance.ts', () => ({ useAppliedPalette: () => shown.palette }));
vi.mock('use-intl', () => ({ useTranslations: () => (key: string) => key }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  shown.views = [];
  shown.palette = null;
  shown.pool.setRenderOptions.mockClear();
  vi.unstubAllGlobals();
});

async function render(node: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const observed = new Map<Element, () => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      readonly measure: () => void;
      constructor(measure: () => void) {
        this.measure = measure;
      }
      observe(element: Element) {
        observed.set(element, this.measure);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => root.render(node));
  return { container, observed, root };
}

it.each([
  [
    'a diff',
    <DiffCode
      key="diff"
      diff={{ name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata}
      layout="unified"
      comments={[]}
    />,
  ],
  ['a source file', <SourceCode key="source" path="a.ts" text="x" onSelect={() => {}} />],
])('%s sits on the app surface in the kit code type, in either theme', async (_name, node) => {
  await render(node);
  const view = shown.views.at(-1);
  if (!view) throw new Error('Nothing rendered');
  const css = view.options.unsafeCSS ?? '';
  // The renderer's own light and dark backgrounds (GitHub's) give way to the app's surface,
  // and its separators to the app's quiet fill.
  expect(css).toMatch(/--diffs-light-bg:\s*var\(--background\)/);
  expect(css).toMatch(/--diffs-dark-bg:\s*var\(--background\)/);
  expect(css).toMatch(/--diffs-bg-separator-override:\s*var\(--muted\)/);
  // The kit code size comes from its type role, not a number written here.
  expect(css).toMatch(/--diffs-font-size:\s*var\(--fs-caption\)/);
  expect(view.style?.fontSize).toBeUndefined();
});

it.each([
  [
    'a diff',
    <DiffCode
      key="diff"
      diff={{ name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata}
      layout="unified"
      comments={[]}
    />,
  ],
  ['a source file', <SourceCode key="source" path="a.ts" text="x" onSelect={() => {}} />],
])(
  '%s draws its code in the monospace family of the token, with its ligatures off',
  async (_name, node) => {
    await render(node);
    const css = shown.views.at(-1)?.options.unsafeCSS ?? '';
    expect(css).toMatch(/--diffs-font-family:\s*var\(--font-mono\)/);
    expect(css).toMatch(/--diffs-font-features:\s*var\(--font-mono--font-feature-settings\)/);
  },
);

it.each(['unified', 'split'] as const)(
  'keeps the %s diff comment "+" inside the gutter, off the code',
  async (layout) => {
    await render(
      <DiffCode
        diff={{ name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata}
        layout={layout}
        comments={[]}
        onPick={() => {}}
      />,
    );
    const css = shown.views.at(-1)?.options.unsafeCSS ?? '';
    // The renderer's own rule hangs the button past the number column by a line height less one
    // character; with no overhang it covers the line number, never the line's first character.
    expect(css).toMatch(/\[data-utility-button\]\s*\{\s*margin-right:\s*0;?\s*\}/);
  },
);

const sources = [
  [
    'diff',
    () => (
      <DiffCode
        diff={{ name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata}
        layout="unified"
        comments={[]}
      />
    ),
  ],
  ['source view', () => <SourceCode path="a.ts" text="x" onSelect={() => {}} />],
] as const;

it('exposes hunk navigation only while the diff is mounted', async () => {
  const handle = { current: null as DiffHandle | null };
  const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
  const { root } = await render(
    <DiffCode diff={diff} layout="unified" comments={[]} handle={handle} />,
  );
  expect(handle.current?.revealHunk).toBeTypeOf('function');
  await act(async () => root.render(null));
  expect(handle.current).toBeNull();
});

it.each(sources)('adds a single tab stop for the %s only while it scrolls', async (_, node) => {
  const { container, observed, root } = await render(node());
  const box = container.querySelector<HTMLElement>('[data-testid="code"]');
  if (!box?.firstElementChild) throw new Error('Missing code viewport');
  const content = box.firstElementChild;
  expect(box.tabIndex).toBe(-1);
  let height = 240;
  let width = 300;
  Object.defineProperties(box, {
    clientHeight: { get: () => height },
    clientWidth: { value: 300 },
    scrollHeight: { value: 240 },
    scrollWidth: { get: () => width },
  });
  height = 120;
  observed.get(box)?.();
  expect(box.tabIndex).toBe(0);
  expect(box.getAttribute('aria-label')).toContain('a.ts');
  expect(box.getAttribute('role')).toBe('group');
  expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  height = 240;
  observed.get(box)?.();
  expect(box.tabIndex).toBe(-1);
  width = 301;
  observed.get(content)?.();
  expect(box.tabIndex).toBe(0);
  width = 300;
  observed.get(content)?.();
  expect(box.tabIndex).toBe(-1);
  await act(async () => root.render(null));
  expect(observed.size).toBe(0);
});

it.each(sources)(
  'keeps GitHub light and dark syntax colors in the %s without a named theme',
  async (_name, node) => {
    await render(node());
    expect(shown.views.at(-1)?.options.theme).toEqual({
      dark: 'corral-github-dark',
      light: 'corral-github-light',
    });
    expect(shown.pool.setRenderOptions).toHaveBeenLastCalledWith({
      theme: { dark: 'corral-github-dark', light: 'corral-github-light' },
    });
  },
);

it.each(sources)(
  'colors the %s from the root syntax tokens under a named theme',
  async (_name, node) => {
    shown.palette = { name: 'Any' };
    await render(node());
    const named = { dark: 'corral-dark', light: 'corral-light' };
    expect(shown.views.at(-1)?.options.theme).toEqual(named);
    // The shared highlight pool (and its worker) switches to the registered token themes.
    expect(shown.pool.setRenderOptions).toHaveBeenLastCalledWith({ theme: named });
    expect(shown.registered.map((each) => each.name).sort()).toEqual([
      'corral-dark',
      'corral-github-dark',
      'corral-github-light',
      'corral-light',
    ]);
    expect(JSON.stringify(shown.registered)).toContain('var(--syntax-keyword)');
  },
);

it('opens the unchanged lines a search jumps into and keeps them folded otherwise', async () => {
  const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
  await render(<DiffCode diff={diff} layout="unified" comments={[]} />);
  expect(shown.views.at(-1)?.options.expandUnchanged).toBeFalsy();
  await render(
    <DiffCode
      diff={diff}
      layout="unified"
      comments={[]}
      reveal={{ range: { start: 40, end: 44, side: 'deletions' }, at: 1, onShown: () => {} }}
    />,
  );
  expect(shown.views.at(-1)?.options.expandUnchanged).toBe(true);
});

it.each(['already visible', 'rendered later'])(
  'scrolls a jump to its whole range and notifies the page when rows are %s',
  async (rows) => {
    const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
    const range = { start: 12, end: 15, side: 'additions' as const };
    const order: string[] = [];
    const scrollTo = vi.fn(() => void order.push('range'));
    const { container } = await render(
      <DiffCode
        diff={diff}
        layout="unified"
        comments={[]}
        reveal={{ range, at: 1, onShown: () => void order.push('page') }}
      />,
    );
    const host = document.createElement('diffs-container');
    const viewport = container.querySelector('[data-testid="code"]');
    if (rows === 'already visible') viewport?.append(host);
    const view = shown.views.at(-1);
    const attach = view?.ref as (view: { scrollTo: () => void }) => void;
    attach({ scrollTo });
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ type: 'range', range }));
    if (rows === 'rendered later') {
      expect(order).toEqual(['range']);
      viewport?.append(host);
      view?.options.onPostRender?.(host, diff, 'mount');
      await new Promise(requestAnimationFrame);
    }
    expect(order).toEqual(['range', 'page']);
  },
);

it('marks selected lines with system colors where forced colors drop the tint', async () => {
  const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
  await render(<DiffCode diff={diff} layout="unified" comments={[]} />);
  const forced = shown.views.at(-1)?.options.unsafeCSS?.split('(forced-colors: active)')[1];
  expect(forced).toMatch(/\[data-line\]\[data-selected-line\] \{ outline: [^}]*Highlight/);
  expect(forced).toMatch(/\[data-column-number\]\[data-selected-line\] \{[^}]*Highlight/);
});

it.each([
  ['touch', 'data-column-number', true],
  ['mouse', 'data-column-number', false],
  ['touch', 'data-line', false],
])(
  'a %s press on %s keeps the browser from refocusing the diff: %s',
  async (pointerType, part, kept) => {
    const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
    await render(<DiffCode diff={diff} layout="unified" comments={[]} onPick={() => {}} />);
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = `<div ${part}><span>12</span></div>`;
    shown.views.at(-1)?.options.onPostRender?.(host, null, 'mount');
    const press = Object.assign(
      new MouseEvent('pointerdown', { bubbles: true, composed: true, cancelable: true }),
      { pointerType },
    );
    host.shadowRoot?.querySelector('span')?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(kept);
  },
);

it('reports the gutter button as the opener once and can give the focus back to it', async () => {
  const diff = { name: 'a.ts', hunks: [] } as unknown as FileDiffMetadata;
  const handle = { current: null as DiffHandle | null };
  const onPick = vi.fn();
  const { container } = await render(
    <DiffCode diff={diff} layout="unified" comments={[]} handle={handle} onPick={onPick} />,
  );
  const range = { start: 3, end: 3, side: 'additions' as const };
  const options = shown.views.at(-1)?.options;
  options?.onGutterUtilityClick?.(range);
  options?.onLineSelectionEnd?.(range);
  options?.onLineSelectionEnd?.(range);
  expect(onPick.mock.calls).toEqual([
    [range, 'gutter'],
    [range, 'lines'],
  ]);

  const on = { press: vi.fn(), leave: vi.fn(), pointer: vi.fn() };
  expect(handle.current?.focusGutterButton(on)).toBe(false);
  const host = document.createElement('diffs-container');
  const root = host.attachShadow({ mode: 'open' });
  const plus = document.createElement('button');
  plus.dataset.utilityButton = '';
  root.append(plus);
  container.querySelector('[data-testid="code"]')?.append(host);
  expect(handle.current?.focusGutterButton(on)).toBe(true);
  expect(root.activeElement).toBe(plus);
  expect(plus.getAttribute('aria-label')).toBe('addComment');
  plus.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  plus.blur();
  expect(on.press).toHaveBeenCalledOnce();
  expect(on.leave).not.toHaveBeenCalled();
});

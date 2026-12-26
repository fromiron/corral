// @vitest-environment jsdom
import type { ComparisonSearchResult } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ComparisonSearch } from './ComparisonSearch.tsx';

const searchComparison = vi.hoisted(() => vi.fn());
vi.mock('../../services.tsx', () => ({
  useServices: () => ({ workspaces: { searchComparison } }),
}));
vi.mock('use-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
function browser() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
}
afterEach(() => {
  searchComparison.mockReset();
  vi.unstubAllGlobals();
});

const from = 'a'.repeat(40);
const to = 'b'.repeat(40);
const found: ComparisonSearchResult = {
  from,
  to,
  query: 'needle',
  caseSensitive: false,
  matches: [
    {
      path: 'src/a.ts',
      side: 'base',
      line: 3,
      column: 7,
      length: 6,
      preview: 'const needle = 1;',
      highlight: { start: 6, length: 6 },
    },
    {
      path: 'src/b.ts',
      side: 'head',
      line: 9,
      column: 31,
      length: 6,
      preview: `${'x'.repeat(30)}Needle here`,
      highlight: { start: 30, length: 6 },
    },
    {
      path: 'src/a.ts',
      side: 'head',
      line: 4,
      column: 15,
      length: 6,
      preview: '        const needle = needle2;',
      highlight: { start: 14, length: 6 },
    },
    {
      path: 'src/a.ts',
      side: 'head',
      line: 4,
      column: 24,
      length: 6,
      preview: '        const needle = needle2;',
      highlight: { start: 23, length: 6 },
    },
  ],
  searchedFiles: 2,
  totalFiles: 5,
  skippedFiles: 1,
  truncated: true,
};

it('groups matches by file and line, says the search was cut off, and jumps to the chosen line', async () => {
  browser();
  searchComparison.mockResolvedValue(found);
  const onJump = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (head: string) =>
    root.render(<ComparisonSearch sessionId="session" from={from} to={head} onJump={onJump} />);
  try {
    await act(async () => render(to));
    const input = container.querySelector('input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'needle',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form?.requestSubmit());
    expect(searchComparison).toHaveBeenCalledWith(
      'session',
      { from, to, query: 'needle', caseSensitive: false },
      expect.any(AbortSignal),
    );
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'search.summary {"matches":4,"searched":2,"total":5}',
    );
    expect(container.querySelector('[data-testid="comparison-search-truncated"]')).not.toBeNull();
    const groups = [...container.querySelectorAll('search section')];
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'src/a.ts',
      'src/b.ts',
    ]);
    expect(groups[0]?.querySelectorAll('button')).toHaveLength(2);
    expect([...container.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      'needle',
      'needle',
      'needle',
      'Needle',
    ]);
    const previews = [...container.querySelectorAll('[data-testid="comparison-search-match"]')].map(
      (row) => row.lastElementChild?.textContent,
    );
    expect(previews).toEqual([
      'const needle = 1;',
      'const needle = needle2;',
      `…${'x'.repeat(10)}Needle here`,
    ]);
    const rows = container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="comparison-search-match"]',
    );
    await act(async () => rows[1]?.click());
    expect(onJump).toHaveBeenCalledWith(
      expect.objectContaining({ from, to, path: 'src/a.ts', side: 'head', line: 4 }),
    );
    await act(async () => render('c'.repeat(40)));
    expect(container.querySelector('[data-testid="comparison-search-match"]')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('cancels the earlier search when a new one starts and keeps only the latest answer', async () => {
  browser();
  const signals: AbortSignal[] = [];
  const answers: ((value: ComparisonSearchResult) => void)[] = [];
  searchComparison.mockImplementation(
    (_session: string, _input: unknown, signal: AbortSignal) =>
      new Promise<ComparisonSearchResult>((resolve) => {
        signals.push(signal);
        answers.push(resolve);
      }),
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<ComparisonSearch sessionId="session" from={from} to={to} onJump={() => {}} />),
    );
    const input = container.querySelector('input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'x');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form?.requestSubmit());
    await act(async () => input.form?.requestSubmit());
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    await act(async () => answers[0]?.(found));
    expect(container.querySelector('[data-testid="comparison-search-match"]')).toBeNull();
    await act(async () => answers[1]?.({ ...found, truncated: false, matches: [] }));
    expect(container.querySelector('[role="status"]')?.textContent).toContain('"matches":0');
    await act(async () => root.unmount());
    expect(signals[1]?.aborted).toBe(true);
  } finally {
    container.remove();
  }
});

it('marks the hits where the server placed them, keeps a short run of whole words ahead of them and shows the row it opened', async () => {
  browser();
  const masked = 'token=[REDACTED] export const value = load(needle)';
  searchComparison.mockResolvedValue({
    ...found,
    truncated: false,
    matches: [
      {
        path: 'src/c.ts',
        side: 'head',
        line: 2,
        column: 90,
        length: 6,
        preview: masked,
        highlight: { start: masked.indexOf('needle'), length: 6 },
      },
      {
        path: 'src/c.ts',
        side: 'head',
        line: 5,
        column: 7,
        length: 6,
        preview: 'key=[REDACTED]',
        highlight: null,
      },
    ],
  } satisfies ComparisonSearchResult);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (line: number | null) =>
    root.render(
      <ComparisonSearch
        sessionId="session"
        from={from}
        to={to}
        active={line ? { from, to, path: 'src/c.ts', side: 'head', line, at: 1 } : null}
        onJump={() => {}}
      />,
    );
  try {
    await act(async () => render(null));
    const input = container.querySelector('input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        'needle',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form?.requestSubmit());
    const rows = () => [
      ...container.querySelectorAll<HTMLButtonElement>('[data-testid="comparison-search-match"]'),
    ];
    expect([...container.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
      'needle',
    ]);
    expect(rows().map((row) => row.lastElementChild?.textContent)).toEqual([
      '…load(needle)',
      'key=[REDACTED]',
    ]);
    expect(rows()[0]?.title).toBe(masked);
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, null]);
    await act(async () => render(5));
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

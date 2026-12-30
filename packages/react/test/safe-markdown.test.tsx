import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { type AnswerHost, AnswerHostContext } from '../src/components/answerHost.ts';
import { OpenMessageLinkContext, SafeMarkdown } from '../src/components/SafeMarkdown.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

vi.mock('../src/artifacts/diagrams/render.ts', async (original) => ({
  ...(await original<typeof import('../src/artifacts/diagrams/render.ts')>()),
  renderWithMermaid: async () => '<svg viewBox="0 0 10 10"></svg>',
}));

const show = (text: string) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <SafeMarkdown text={text} />
    </IntlProvider>,
  ).container;

describe('SafeMarkdown', () => {
  it('highlights the cited occurrence through formatting without enabling HTML or remote images', () => {
    const quote = '취소 **요청 방법**만';
    const text = `취소 요청 방법만\n\n| 근거 |\n| --- |\n| 이는 ${quote} 규정합니다. |\n\n<img src="https://invalid.test/a"> ![alt](https://invalid.test/b)`;
    const start = text.indexOf(quote);
    const { container } = render(
      <IntlProvider locale="ko" messages={ko} timeZone="UTC">
        <SafeMarkdown text={text} highlight={{ start, end: start + quote.length }} />
      </IntlProvider>,
    );
    expect(container.querySelector('td strong mark')?.textContent).toBe('요청 방법');
    expect([...container.querySelectorAll('mark')].map((node) => node.textContent).join('')).toBe(
      '취소 요청 방법만',
    );
    expect(container.querySelector('p mark, img')).toBeNull();
  });

  it('offers only desktop conversation web links the built-in action and preserves their primary link', async () => {
    const open = vi.fn();
    const external = 'https://docs.example.test/guide';
    const body = `[Guide](${external}) [Contact](mailto:person@example.test) [Session](${window.location.origin}/sessions/example)`;
    const tree = (desktop: boolean) => (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <OpenMessageLinkContext.Provider value={desktop ? open : undefined}>
          <SafeMarkdown text={body} />
        </OpenMessageLinkContext.Provider>
      </IntlProvider>
    );
    const view = render(tree(false));
    const guide = () => view.getByRole('link', { name: 'Guide' });
    expect(guide().getAttribute('target')).toBe('_blank');
    fireEvent.contextMenu(guide());
    expect(view.queryByRole('menu')).toBeNull();
    view.rerender(tree(true));
    for (const name of ['Contact', 'Session']) {
      fireEvent.contextMenu(view.getByRole('link', { name }));
      expect(view.queryByRole('menu')).toBeNull();
    }
    expect(guide().getAttribute('href')).toBe(external);
    expect(guide().getAttribute('target')).toBe('_blank');
    fireEvent.contextMenu(guide());
    const rows = await view.findAllByRole('menuitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      messages.Browser.openBuiltIn.repeat(2),
      messages.Browser.copyLink.repeat(2),
    ]);
    expect(open).not.toHaveBeenCalled();
    const builtIn = rows[0];
    if (!builtIn) throw new Error('Missing link action');
    fireEvent.click(builtIn);
    expect(open).toHaveBeenCalledWith(external);
    const keyboard = userEvent.setup();
    guide().focus();
    await keyboard.keyboard('{Shift>}{F10}{/Shift}');
    await view.findByRole('menu');
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'), {
      timeout: 10000,
    });
    await keyboard.keyboard('{Enter}');
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each(['<!DOCTYPE html>\n<html lang="en">', '  <html>'])(
    'keeps an HTML document readable as source without executing it (%s)',
    (opening) => {
      const text = `${opening}<head><style>body { display: none }</style></head><body><h1>Generated page</h1><img src="https://tracker.example/pixel.png" onerror="alert(1)"><script>alert(2)</script></body></html>`;
      const view = show(text);
      expect(view.querySelector('pre code')?.textContent).toBe(text);
      expect(view.querySelector('script, style, img, h1')).toBeNull();
    },
  );

  it('renders Markdown tables, still without raw HTML in cells', () => {
    const view = show('| a | b |\n|---|---|\n| 1 | <b onclick="x()">2</b> |');
    expect(view.querySelectorAll('table th')).toHaveLength(2);
    expect(view.querySelectorAll('table td')).toHaveLength(2);
    expect(view.querySelector('b')).toBeNull();
  });

  it('renders no raw HTML from model output', () => {
    const view = show('Hello <script>alert(1)</script><img src=x onerror="alert(2)"> <b>bold</b>');
    expect(view.querySelector('script')).toBeNull();
    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('b')).toBeNull();
    expect(view.innerHTML).not.toContain('onerror');
    expect(view.textContent).toContain('Hello');
  });

  it('drops dangerous link targets and opens the rest safely', () => {
    const view = show(
      '[run](javascript:alert(1)) [data](data:text/html;base64,PHNjcmlwdD4=) [ok](https://example.org/a)',
    );
    const links = [...view.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.org/a']);
    expect(links[0]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[0]?.getAttribute('target')).toBe('_blank');
    expect(view.textContent).toContain('run');
  });

  it('does not load remote images; it names them instead', () => {
    const view = show('![chart of results](https://tracker.example/pixel.png)');
    expect(view.querySelector('img')).toBeNull();
    expect(view.textContent).toContain('chart of results');
    expect(view.textContent).toContain('tracker.example');
  });

  it('keeps ordinary Markdown structure', () => {
    const view = show('# Title\n\n- one\n- two\n\n`code`');
    expect(view.querySelector('h1')?.textContent).toBe('Title');
    expect(view.querySelectorAll('li')).toHaveLength(2);
    expect(view.querySelector('code')?.textContent).toBe('code');
  });
});

it('labels and highlights fenced source while keeping its exact copyable text', () => {
  const source = 'const message: string = "<script>safe</script>";\n';
  const view = show(`\`\`\`ts\n${source}\`\`\``);
  expect(view.querySelector('pre code')?.textContent).toBe(source);
  expect(view.querySelectorAll('pre code span').length).toBeGreaterThan(0);
  expect(view.querySelector('button')?.getAttribute('aria-label')).toBe('Copy code');
  expect(view.querySelector('[data-code-language]')?.textContent).toBe('ts');
  expect(view.querySelector('script')).toBeNull();
});

it('keeps unfinished fences and unknown languages as safe readable source', () => {
  const view = show('```unknown\n<script>alert(1)</script>\n');
  expect(view.querySelector('pre code')?.textContent).toBe('<script>alert(1)</script>\n');
  expect(view.querySelector('pre code span')).toBeNull();
  expect(view.querySelector('script')).toBeNull();
});

it.each(['/* '.repeat(30_000), `"${'\\"'.repeat(30_000)}`])(
  'consumes unterminated code tokens once through the end of source',
  (source) => {
    const view = show(`\`\`\`ts\n${source}\n\`\`\``);
    expect(view.querySelector('pre code')?.textContent).toBe(`${source}\n`);
    expect(view.querySelectorAll('pre code span')).toHaveLength(1);
  },
);

it('colors code through the syntax tokens, whose defaults are the code block’s colors before themes', () => {
  const view = show('```ts\nconst n = 42; // note\nreturn "s";\n```');
  const span = (text: string) =>
    [...view.querySelectorAll('pre code span')].find((each) => each.textContent === text);
  expect(span('// note')?.className).toBe('text-syntax-comment');
  expect(span('"s"')?.className).toBe('text-syntax-string');
  expect(span('42')?.className).toBe('text-syntax-number');
  expect(span('const')?.className).toBe('font-semibold text-syntax-keyword');
  // A named theme sets these on the root; without one they are the tokens the block used before.
  const theme = readFileSync(join(import.meta.dirname, '../src/theme.css'), 'utf8');
  for (const [role, before] of [
    ['comment', 'muted-foreground'],
    ['string', 'success'],
    ['number', 'warning'],
    ['keyword', 'foreground'],
  ])
    expect(theme).toContain(`--syntax-${role}: var(--${before});`);
  expect(theme).toMatch(/--color-syntax-keyword:\s*var\(--syntax-keyword\)/);
});

describe('visual blocks in an answer (chat-widgets-contract §2.1, VIS-07/08)', () => {
  const observedChart = {
    kind: 'data_chart',
    title: 'Build seconds',
    provenance: {
      kind: 'observed',
      tree: '1f3c5e7a9b2d4f6081a3c5e7f9b1d3f5a7c9e1b3',
      sourceKind: 'verification_report',
      sourceId: 'ver_1',
      recordedAt: '2026-12-05T10:00:00.000Z',
    },
    series: [
      {
        name: 'Build',
        points: [
          { label: 'Mon', value: 41 },
          { label: 'Tue', value: 38 },
        ],
      },
    ],
  };
  const diagram = {
    kind: 'diagram_diff',
    title: 'Modules touched',
    provenance: { kind: 'agent_summary' },
    nodes: [
      { nodeId: 'a', label: 'parser', change: 'changed' },
      { nodeId: 'b', label: 'lexer', change: 'unchanged' },
    ],
    edges: [{ from: 'a', to: 'b' }],
    fileBindings: [{ nodeId: 'a', path: 'src/parser.ts', line: 12 }],
  };
  const fence = (value: unknown, info = 'corral-visual') =>
    `\`\`\`${info}\n${JSON.stringify(value)}\n\`\`\``;
  const shown = (text: string, host: AnswerHost = {}, locale: 'en' | 'ko' = 'en') =>
    render(
      <IntlProvider locale={locale} messages={locale === 'en' ? messages : ko} timeZone="UTC">
        <AnswerHostContext.Provider value={host}>
          <SafeMarkdown text={text} size="chat" />
        </AnswerHostContext.Provider>
      </IntlProvider>,
    );

  it('draws a block from the answer as an agent summary, whatever source it claims', async () => {
    const view = shown(`Before.\n\n${fence(observedChart)}\n\nAfter.`);
    expect(
      await view.findByRole('heading', { name: 'Build seconds' }, { timeout: 10_000 }),
    ).toBeInTheDocument();
    expect(view.container.querySelector('[data-provenance="agent_summary"]')).not.toBeNull();
    expect(view.container.querySelector('[data-provenance="observed"]')).toBeNull();
    expect(view.getByText('Before.')).toBeInTheDocument();
    expect(view.getByText('After.')).toBeInTheDocument();
    expect(view.container.querySelector('pre code')).toBeNull();
  });

  it('keeps a fence that does not fit the schema, or sits inside another code block, as code', async () => {
    const broken = fence({ kind: 'data_chart', title: 'No series' });
    const nested = `\`\`\`\`markdown\n${fence(observedChart)}\n\`\`\`\``;
    const view = shown(`${broken}\n\n${nested}`);
    const codes = [...view.container.querySelectorAll('pre code')].map((code) => code.textContent);
    expect(codes).toHaveLength(2);
    expect(codes[0]).toContain('"No series"');
    expect(codes[1]).toContain('corral-visual');
    expect(view.queryByRole('heading', { name: 'Build seconds' })).toBeNull();
  });

  it('folds the fourth and later of consecutive blocks', async () => {
    const blocks = [1, 2, 3, 4, 5].map((n) => ({ ...observedChart, title: `Chart ${n}` }));
    const view = shown(blocks.map((block) => fence(block)).join('\n\n'));
    expect(await view.findByRole('heading', { name: 'Chart 3' })).toBeVisible();
    expect(view.getByText('Show 2 more')).toBeInTheDocument();
    expect(view.getByRole('heading', { name: 'Chart 4', hidden: true })).not.toBeVisible();
  });

  it('keeps an unsupported visual as inspectable source without burying the next step', async () => {
    const json = { kind: 'flow', nodes: [{ id: 'cart', label: '장바구니' }] };
    const view = shown(
      `수정했습니다.\n\n${fence(json)}\n\n배포 전에 이전 데이터를 확인하세요.`,
      {},
      'ko',
    );
    const code = view.container.querySelector('pre code');
    expect(view.getByText('배포 전에 이전 데이터를 확인하세요.')).toBeVisible();
    expect(code).toHaveTextContent(JSON.stringify(json));
    expect(code).not.toBeVisible();
    await userEvent.click(view.getByText('시각 자료를 표시할 수 없습니다. 원본 코드 보기'));
    expect(code).toBeVisible();
  });

  it('speaks the reader’s language', async () => {
    const view = shown(fence(observedChart), {}, 'ko');
    expect(await view.findByText(ko.Provenance.agentSummary)).toBeInTheDocument();
    expect(view.getByRole('button', { name: ko.VisualBlocks.viewAsTable })).toBeInTheDocument();
  });

  it('opens a bound file through the host, at its line, and says when the host cannot', async () => {
    const openFile = vi.fn(async (path: string) => {
      if (path === 'src/parser.ts') throw new Error('missing');
    });
    const view = shown(fence(diagram), { openFile });
    await userEvent.click(await view.findByRole('button', { name: /src\/parser\.ts:12/ }));
    expect(openFile).toHaveBeenCalledWith('src/parser.ts', 12);
    expect(await view.findByRole('alert')).toHaveTextContent('Couldn’t open src/parser.ts.');
  });

  it('offers no way to a file where the host cannot open one', async () => {
    const view = shown(fence(diagram));
    expect(await view.findByRole('heading', { name: 'Modules touched' })).toBeInTheDocument();
    expect(view.queryByText(messages.VisualBlocks.filesInDiagram)).toBeNull();
    expect(view.queryByRole('button', { name: /src\/parser\.ts/ })).toBeNull();
  });

  it('hands a canvas fence to the host, and leaves it as code without one', () => {
    const html = '<p>Hi</p><script>alert(1)</script>';
    const canvas = vi.fn((source: string) => <output data-testid="canvas">{source}</output>);
    const hosted = shown(`\`\`\`corral-canvas\n${html}\n\`\`\``, { canvas });
    expect(canvas).toHaveBeenCalledWith(html);
    expect(hosted.getByTestId('canvas')).toHaveTextContent(html);
    expect(hosted.container.querySelector('script')).toBeNull();
    hosted.unmount();
    const bare = shown(`\`\`\`corral-canvas\n${html}\n\`\`\``);
    expect(bare.container.querySelector('pre code')?.textContent).toContain('<script>');
    expect(bare.container.querySelector('script')).toBeNull();
  });
});

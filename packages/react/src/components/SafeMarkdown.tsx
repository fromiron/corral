import { isHtmlDocument } from '@corral/contracts';
import {
  createContext,
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from 'react';
import Markdown, { type Components, defaultUrlTransform, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslations } from 'use-intl';
import { type AnswerPart, answerParts } from '../artifacts/answer.ts';
import { CHART_HEIGHT, SHOWN_BLOCKS } from '../artifacts/charts/series.ts';
import { AnswerHostContext } from './answerHost.ts';
import { CodeBlock } from './CodeBlock.tsx';
import {
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './index.ts';
import { linkClass } from './interactive.ts';

// Model output as Markdown, never as HTML. Raw HTML in the text is
// dropped within Markdown; complete HTML documents stay readable as escaped source. Links
// keep safe schemes, and remote images are named instead of loaded to prevent tracking.

const SAFE_SCHEMES = /^(https?:|mailto:)/i;

function safeUrl(url: string): string {
  const cleaned = defaultUrlTransform(url);
  return cleaned && SAFE_SCHEMES.test(cleaned) ? cleaned : '';
}

export const OpenMessageLinkContext = createContext<((href: string) => void) | undefined>(
  undefined,
);

function MessageLink({ href, children }: { href?: string | undefined; children?: ReactNode }) {
  const open = useContext(OpenMessageLinkContext);
  if (!href) return <span>{children}</span>;
  const anchor = (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {children}
    </a>
  );
  const url = open ? URL.parse(href) : null;
  if (
    !open ||
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.origin === window.location.origin
  )
    return anchor;
  return <MessageLinkMenu anchor={anchor} url={url.href} open={open} />;
}

function MessageLinkMenu({
  anchor,
  url,
  open,
}: {
  anchor: ReactElement;
  url: string;
  open: (href: string) => void;
}) {
  const t = useTranslations('Browser');
  const [selection, setSelection] = useState('');
  return (
    <ContextMenu
      onOpenChange={(shown) => {
        if (!shown) setSelection('');
      }}
    >
      <ContextMenuTrigger
        render={anchor}
        onContextMenu={() => setSelection(document.getSelection()?.toString() ?? '')}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
          event.preventDefault();
          event.stopPropagation();
          const el = event.currentTarget;
          const box = el.getBoundingClientRect();
          el.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              button: 2,
              clientX: box.left,
              clientY: box.bottom,
            }),
          );
        }}
      />
      <ContextMenuPopup>
        {selection ? (
          <MenuItem
            onClick={() => {
              void navigator.clipboard?.writeText(selection).catch(() => {});
            }}
          >
            {t('copySelection')}
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => open(url)}>{t('openBuiltIn')}</MenuItem>
        <MenuItem
          onClick={() => {
            void navigator.clipboard?.writeText(url).catch(() => {});
          }}
        >
          {t('copyLink')}
        </MenuItem>
      </ContextMenuPopup>
    </ContextMenu>
  );
}

type Translate = ReturnType<typeof useTranslations<'Markdown'>>;
const markdownComponents = (t: Translate): Components => ({
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: MessageLink,
  img: ({ alt, src }) => {
    const host = (() => {
      try {
        return src ? new URL(src).host : '';
      } catch {
        return '';
      }
    })();
    return (
      <span className="rounded-sm fill-control px-1 text-caption text-muted-foreground">
        {t('imageNotLoaded', { alt: alt || t('image'), host: host || '—' })}
      </span>
    );
  },
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto">
      <Table size="compact">{children}</Table>
    </div>
  ),
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow className="border-border">{children}</TableRow>,
  th: ({ children }) => <TableHead>{children}</TableHead>,
  td: ({ children }) => <TableCell>{children}</TableCell>,
});

export const LazyAnswerBlocks = lazy(() =>
  import('../artifacts/AnswerBlocks.tsx').then((module) => ({ default: module.AnswerBlocks })),
);

type SourceRange = { start: number; end: number };
type MarkdownElement = NonNullable<ExtraProps['node']>;
type Content = MarkdownElement['children'][number];

function highlightPassage(source: string, range: SourceRange) {
  function highlight(node: Content, parent?: MarkdownElement): Content[] {
    if (node.type === 'element' && node.tagName !== 'pre') {
      node.children = node.children.flatMap((child) => highlight(child, node));
    }
    if (node.type !== 'text') return [node];
    const position = node.position ?? (parent?.tagName === 'code' ? parent.position : undefined);
    const start = position?.start.offset;
    const end = position?.end.offset;
    if (start === undefined || end === undefined || start >= range.end || end <= range.start)
      return [node];
    const raw = source.slice(start, end);
    const offset = raw.indexOf(node.value);
    if (offset < 0 && (range.start > start || range.end < end)) return [node];
    const at = start + Math.max(0, offset);
    const from = Math.max(range.start - at, 0);
    const to = Math.min(range.end - at, node.value.length);
    if (from >= to) return [node];
    const result: Content[] = [];
    if (from) result.push({ type: 'text', value: node.value.slice(0, from) });
    result.push({
      type: 'element',
      tagName: 'mark',
      properties: {
        tabIndex: -1,
        className: 'bg-selected text-foreground underline decoration-2 underline-offset-4'.split(
          ' ',
        ),
      },
      children: [{ type: 'text', value: node.value.slice(from, to) }],
    });
    if (to < node.value.length) result.push({ type: 'text', value: node.value.slice(to) });
    return result;
  }
  return () => (root: Pick<MarkdownElement, 'children'>) => {
    root.children = root.children.flatMap((child) => highlight(child));
  };
}

/**
 * `reader` is the Results view's larger type; `compact` fits side panels; `chat` is a
 * conversation answer: the kit's chat text size in the foreground color, with reading leading.
 */
export function SafeMarkdown({
  text,
  size = 'compact',
  highlight,
  proseOnly = false,
  relativeLink,
}: {
  text: string;
  size?: 'compact' | 'reader' | 'chat';
  highlight?: SourceRange | undefined;
  proseOnly?: boolean;
  relativeLink?: ((path: string, children: ReactNode) => ReactNode) | undefined;
}) {
  const t = useTranslations('Markdown');
  const reader = size === 'reader';
  // The same components every render: new ones would draw a code block, a table or a link
  // anew each time the reply renders, and a passage chosen in it would be lost.
  const components = useMemo<Components>(() => {
    const base = markdownComponents(t);
    if (!relativeLink) return base;
    return {
      ...base,
      a: ({ href, children }) =>
        href && !SAFE_SCHEMES.test(href) ? (
          relativeLink(href, children)
        ) : (
          <MessageLink href={href}>{children}</MessageLink>
        ),
    };
  }, [t, relativeLink]);
  const host = useContext(AnswerHostContext);
  const parts = useMemo(
    () => (proseOnly || highlight ? null : answerParts(text)),
    [text, proseOnly, highlight],
  );
  if (isHtmlDocument(text)) {
    return (
      <div className="typeset typeset-compact min-w-0 max-w-full">
        <CodeBlock>
          <code className="language-html">{text}</code>
        </CodeBlock>
      </div>
    );
  }
  const prose = (source: string) => (
    <div
      className={`corral-markdown typeset min-w-0 max-w-full wrap-anywhere ${reader ? '[--typeset-body:var(--text-reader)] [--typeset-body-leading:var(--text-reader--line-height)]' : size === 'chat' ? 'text-foreground [--typeset-body:var(--text-chat)] [--typeset-body-leading:var(--text-chat--line-height)]' : 'typeset-compact'}`}
    >
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        rehypePlugins={highlight ? [highlightPassage(source, highlight)] : []}
        urlTransform={
          relativeLink
            ? (url, key) => (key === 'href' ? defaultUrlTransform(url) : safeUrl(url))
            : safeUrl
        }
        components={components}
      >
        {source}
      </Markdown>
    </div>
  );
  if (!parts) return prose(text);
  const [only] = parts;
  if (parts.length === 1 && only?.kind === 'markdown') return prose(only.text);
  const part = (item: AnswerPart) => {
    if (item.kind === 'markdown') return prose(item.text);
    if (item.kind === 'unsupportedVisual')
      return (
        <details>
          <summary className="cursor-pointer py-1 text-caption text-muted-foreground">
            {t('unsupportedVisual')}
          </summary>
          {prose(item.source)}
        </details>
      );
    if (item.kind === 'canvas') return host.canvas ? host.canvas(item.html) : prose(item.source);
    return (
      <Suspense
        fallback={
          <div
            style={{ minHeight: Math.min(item.blocks.length, SHOWN_BLOCKS) * (CHART_HEIGHT + 56) }}
          />
        }
      >
        <LazyAnswerBlocks blocks={item.blocks} openFile={host.openFile} />
      </Suspense>
    );
  };
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      {parts.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an answer's parts only grow at its end.
        <div key={`${item.kind}-${index}`} className="min-w-0">
          {part(item)}
        </div>
      ))}
    </div>
  );
}

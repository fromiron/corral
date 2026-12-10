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
import Markdown, { type Components, defaultUrlTransform } from 'react-markdown';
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
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline">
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

const AnswerBlocks = lazy(() =>
  import('../artifacts/AnswerBlocks.tsx').then((module) => ({ default: module.AnswerBlocks })),
);

/**
 * `reader` is the Results view's larger type; `compact` fits side panels; `chat` is a
 * conversation answer: the kit's chat text size in the foreground color, with reading leading.
 */
export function SafeMarkdown({
  text,
  size = 'compact',
}: {
  text: string;
  size?: 'compact' | 'reader' | 'chat';
}) {
  const t = useTranslations('Markdown');
  const reader = size === 'reader';
  // The same components every render: new ones would draw a code block, a table or a link
  // anew each time the reply renders, and a passage chosen in it would be lost.
  const components = useMemo(() => markdownComponents(t), [t]);
  const host = useContext(AnswerHostContext);
  const parts = useMemo(() => answerParts(text), [text]);
  if (/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(text)) {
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
      <Markdown skipHtml remarkPlugins={[remarkGfm]} urlTransform={safeUrl} components={components}>
        {source}
      </Markdown>
    </div>
  );
  const [only] = parts;
  if (parts.length === 1 && only?.kind === 'markdown') return prose(only.text);
  const part = (item: AnswerPart) => {
    if (item.kind === 'markdown') return prose(item.text);
    if (item.kind === 'canvas') return host.canvas ? host.canvas(item.html) : prose(item.source);
    return (
      <Suspense
        fallback={
          <div
            style={{ minHeight: Math.min(item.blocks.length, SHOWN_BLOCKS) * (CHART_HEIGHT + 56) }}
          />
        }
      >
        <AnswerBlocks blocks={item.blocks} openFile={host.openFile} />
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

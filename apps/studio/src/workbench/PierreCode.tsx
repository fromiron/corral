import type { ReviewCommentView } from '@corral/client';
import { cn, focusRing } from '@corral/react/components';
import {
  type CodeViewItem,
  type FileDiffMetadata,
  getResolvedOrResolveTheme,
  registerCustomTheme,
  type SelectedLineRange,
} from '@pierre/diffs';
import {
  CodeView,
  type CodeViewHandle,
  useWorkerPool,
  WorkerPoolContextProvider,
} from '@pierre/diffs/react';
import HighlightWorker from '@pierre/diffs/worker/worker.js?worker';
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { type DiffLabels, localizeDiffLabels } from './diffLabels.ts';
import { usePreferences } from './preferences.ts';
import { CommentBody } from './ReviewCommentForm.tsx';
import { prefersReducedMotion } from './reviewNavigation.ts';
import { useAppliedPalette } from './themes/appearance.ts';
import {
  DEFAULT_DIFF_THEMES,
  type DiffThemes,
  diffThemeRegistration,
  diffThemes,
  NAMED_DIFF_THEMES,
  readableOnChange,
} from './themes/code.ts';

// Public Pierre API only.
const poolOptions = { workerFactory: () => new HighlightWorker(), poolSize: 2 };
// A named theme highlights with themes whose colors are the root's syntax tokens; they are
// resolved here and sent to the highlight workers with the pool's render options.
for (const type of ['light', 'dark'] as const) {
  registerCustomTheme(NAMED_DIFF_THEMES[type], async () => diffThemeRegistration(type));
  registerCustomTheme(DEFAULT_DIFF_THEMES[type], async () =>
    readableOnChange(await getResolvedOrResolveTheme(`github-${type}`, 'shiki-js'), type),
  );
}
// The code sits on the app's own surface in both themes, not on the highlighting theme's
// (GitHub's slate in dark): its background is the app background, its separators the quiet
// fill, and the added/removed tints are mixed from that background. The text uses the kit code
// type (the caption role), on the kit diff's 20px rows. App tokens reach the renderer's shadow
// root by inheritance.
const surfaceCSS = `:host {
  --diffs-light-bg: var(--background);
  --diffs-dark-bg: var(--background);
  --diffs-bg-separator-override: var(--muted);
  --diffs-font-family: var(--font-mono);
  --diffs-font-features: var(--font-mono--font-feature-settings);
  --diffs-font-size: var(--fs-caption);
  --diffs-line-height: var(--lh-body);
}`;
const selectedLineCSS = `:host {
  --diffs-bg-selection-override: color-mix(in lab, var(--diffs-bg) 45%, var(--diffs-modified-base));
}
[data-line][data-selected-line] span {
  color: color-mix(
    in lab,
    light-dark(
      var(--diffs-token-light, var(--diffs-light)),
      var(--diffs-token-dark, var(--diffs-dark))
    ) 50%,
    var(--diffs-fg)
  );
}
@media (forced-colors: active) {
  [data-line][data-selected-line] { outline: 1px solid Highlight; outline-offset: -1px; }
  [data-column-number][data-selected-line] {
    forced-color-adjust: none;
    background-color: Highlight;
  }
  [data-column-number][data-selected-line] [data-line-number-content] { color: HighlightText; }
  [data-utility-button] { forced-color-adjust: auto; }
}`;
const codeOptions = {
  preferredHighlighter: 'shiki-js' as const,
  disableFileHeader: true,
  overflow: 'scroll' as const,
  // GitHub's diff gutter red/green fails 4.5:1; text color keeps every line number readable.
  unsafeCSS: `${surfaceCSS}\n[data-line-number-content] { color: var(--diffs-fg); }\n${selectedLineCSS}`,
};
// The renderer hangs its line "+" past the number column into the code, over the line's first
// character; it stays inside the gutter, over the hovered line's number.
const gutterCSS = '[data-utility-button] { margin-right: 0; }';
const paletteDiffCSS = `:host {
  --diffs-bg-addition-override: color-mix(in srgb, var(--background) 92%, var(--success));
  --diffs-bg-deletion-override: color-mix(in srgb, var(--background) 92%, var(--destructive));
  --diffs-bg-addition-emphasis-override: color-mix(in srgb, var(--background) 84%, var(--success));
  --diffs-bg-deletion-emphasis-override: color-mix(in srgb, var(--background) 84%, var(--destructive));
}`;

const viewerClass = 'h-[min(65vh,600px)] min-h-48 overflow-auto rounded-lg fill-group';

const keepTapFocus = (event: PointerEvent) => {
  const [target] = event.composedPath();
  if (
    event.pointerType !== 'mouse' &&
    target instanceof Element &&
    target.closest('[data-column-number]')
  )
    event.preventDefault();
};

function useCodeViewport(label: string) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    const measure = () => {
      const tabIndex =
        box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth ? 0 : -1;
      if (box.tabIndex !== tabIndex) box.tabIndex = tabIndex;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const content of box.children) observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, [label]);
  return ref;
}

/** The syntax themes in effect: GitHub light/dark, or the root tokens under a named theme. */
function useDiffThemes(): DiffThemes {
  return diffThemes(useAppliedPalette());
}

/** The pool is shared and keeps its first options, so a theme change is sent to it. */
function PoolTheme({ theme }: { theme: DiffThemes }) {
  const pool = useWorkerPool();
  useEffect(() => {
    void pool?.setRenderOptions({ theme }).catch(() => {});
  }, [pool, theme]);
  return null;
}

function CodeFrame({ theme, children }: { theme: DiffThemes; children: ReactNode }) {
  return (
    <WorkerPoolContextProvider
      poolOptions={poolOptions}
      highlighterOptions={{ preferredHighlighter: 'shiki-js', theme }}
    >
      <PoolTheme theme={theme} />
      {children}
    </WorkerPoolContextProvider>
  );
}

export function SourceCode({
  path,
  text,
  onSelect,
  revealRange,
}: {
  path: string;
  text: string;
  onSelect?: (range: { start: number; end: number }) => void;
  revealRange?: { start: number; end: number } | undefined;
}) {
  const { theme: themeType } = usePreferences();
  const theme = useDiffThemes();
  const t = useTranslations('Files');
  const viewport = useCodeViewport(`${t('raw')}: ${path}`);
  const file = useMemo(() => ({ name: path, contents: text }), [path, text]);
  const [seen, setSeen] = useState({ file, version: 0 });
  if (seen.file !== file) setSeen({ file, version: seen.version + 1 });
  const items = useMemo<CodeViewItem<undefined>[]>(
    () => [{ id: path, type: 'file', file, version: seen.version }],
    [path, file, seen.version],
  );
  const start = revealRange?.start;
  const reveal = useCallback(
    (view: CodeViewHandle<undefined, undefined> | null) => {
      if (start !== undefined)
        view?.scrollTo({
          type: 'line',
          id: path,
          lineNumber: start,
          align: 'start',
          behavior: 'instant',
        });
    },
    [path, start],
  );
  return (
    <CodeFrame theme={theme}>
      <CodeView
        ref={revealRange ? reveal : null}
        containerRef={viewport}
        className={cn(viewerClass, focusRing)}
        items={items}
        {...(revealRange ? { selectedLines: { id: path, range: revealRange } } : {})}
        options={{
          ...codeOptions,
          ...(onSelect ? {} : { overflow: 'wrap' }),
          theme,
          themeType,
          enableLineSelection: true,
        }}
        onSelectedLinesChange={(selection) => {
          if (selection)
            onSelect?.({
              start: Math.min(selection.range.start, selection.range.end),
              end: Math.max(selection.range.start, selection.range.end),
            });
        }}
      />
    </CodeFrame>
  );
}

/** Moves within the shown diff. */
export interface DiffHandle {
  revealHunk(index: number): void;
  focusGutterButton(on: GutterFocus): boolean;
}

export interface GutterFocus {
  press(): void;
  leave(): void;
  pointer(): void;
}

/**
 * One file's diff. Lines are picked in the diff itself: a click on a line number, a drag or
 * Shift+click across numbers, or the "+" that follows the pointer in the gutter. `onSelection`
 * follows the range while it is drawn and `onPick` reports the finished one; the owner shows
 * `selection` back as the highlighted range. Long lines wrap, so the diff never runs wider
 * than its column.
 */
export function DiffCode(props: ComponentProps<typeof DiffView> | { diff: null }) {
  const theme = useDiffThemes();
  return <CodeFrame theme={theme}>{props.diff ? <DiffView {...props} /> : null}</CodeFrame>;
}

function DiffView({
  diff,
  layout,
  wrap = true,
  comments,
  selection = null,
  onSelection,
  onPick,
  handle,
  reveal,
  className,
}: {
  diff: FileDiffMetadata;
  layout: 'unified' | 'split';
  wrap?: boolean;
  comments: ReviewCommentView[];
  /** The highlighted line range, if any. */
  selection?: SelectedLineRange | null;
  onSelection?(range: SelectedLineRange): void;
  /** Absent where comments do not apply; lines are then not picked. */
  onPick?(range: SelectedLineRange, opener: 'gutter' | 'lines'): void;
  /** Filled with this diff's scroll moves while it is shown. */
  handle?: RefObject<DiffHandle | null> | undefined;
  reveal?: { range: SelectedLineRange; at: number; onShown: () => void } | undefined;
  /** The scroll box's size; the default suits a diff inside a longer page. */
  className?: string;
}) {
  const t = useTranslations('Review');
  const context = useTranslations('Context');
  const viewport = useCodeViewport(`${context('hunkSource')}: ${diff.name}`);
  const { theme: themeType } = usePreferences();
  const theme = useDiffThemes();
  const td = useTranslations('Review.diff');
  const labels = useRef<DiffLabels | null>(null);
  labels.current = {
    unmodifiedLines: (count) => td('unmodifiedLines', { count }),
    moreContext: td('moreContext'),
    expandAll: td('expandAll'),
    noNewline: td('noNewline'),
    expandUp: td('expandUp'),
    expandDown: td('expandDown'),
    expandBoth: td('expandBoth'),
  };
  const viewer = useRef<CodeViewHandle<ReviewCommentView, undefined>>(null);
  const gutterPicked = useRef(false);
  const revealAt = reveal?.at;
  const revealing = useRef(reveal);
  const awaitingRows = useRef<number | null>(null);
  revealing.current = reveal;
  const attach = useCallback(
    (view: CodeViewHandle<ReviewCommentView, undefined> | null) => {
      viewer.current = view;
      const target = revealing.current;
      if (!view || revealAt === undefined || !target) return;
      view.scrollTo({
        type: 'range',
        id: 'comparison',
        range: target.range,
        align: 'center',
        behavior: 'instant',
      });
      if (viewport.current && !viewport.current.querySelector('diffs-container'))
        awaitingRows.current = revealAt;
      else target.onShown();
    },
    [revealAt, viewport],
  );
  const annotations = useMemo(
    () =>
      comments.map((comment) => ({
        lineNumber: comment.endLine,
        side: comment.side === 'before' ? ('deletions' as const) : ('additions' as const),
        metadata: comment,
      })),
    [comments],
  );
  // CodeView invalidates annotation rows by version, including changes with the same count.
  const [seen, setSeen] = useState({ comments, version: 0 });
  if (seen.comments !== comments) setSeen({ comments, version: seen.version + 1 });
  const items = useMemo<CodeViewItem<ReviewCommentView>[]>(
    () => [{ id: 'comparison', type: 'diff', fileDiff: diff, annotations, version: seen.version }],
    [diff, annotations, seen.version],
  );
  useImperativeHandle(
    handle ?? null,
    (): DiffHandle => ({
      revealHunk(index) {
        const hunk = diff.hunks[index];
        if (!hunk) return;
        const added = hunk.additionCount > 0;
        viewer.current?.scrollTo({
          type: 'line',
          id: 'comparison',
          lineNumber: added ? hunk.additionStart : hunk.deletionStart,
          side: added ? 'additions' : 'deletions',
          align: 'start',
          behavior: prefersReducedMotion() ? 'instant' : 'smooth',
        });
      },
      focusGutterButton(on) {
        const host = viewport.current?.querySelector<HTMLElement>('diffs-container');
        const button = host?.shadowRoot?.querySelector<HTMLElement>('[data-utility-button]');
        if (!host || !button) return false;
        button.setAttribute('aria-label', t('addComment'));
        button.focus();
        if (host.shadowRoot?.activeElement !== button) return false;
        const held = new AbortController();
        const until = (then: () => void) => {
          if (held.signal.aborted) return;
          held.abort();
          then();
        };
        const { signal } = held;
        button.addEventListener('blur', () => until(on.leave), { signal });
        host.addEventListener('pointermove', () => until(on.pointer), { signal });
        button.addEventListener(
          'keydown',
          (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            until(on.press);
          },
          { signal },
        );
        return true;
      },
    }),
    [diff, t, viewport],
  );
  return (
    <CodeView
      ref={attach}
      containerRef={viewport}
      className={cn(
        'min-h-24 scroll-py-2 overflow-auto',
        focusRing,
        className ?? 'max-h-[min(65vh,600px)] rounded-sm',
      )}
      items={items}
      selectedLines={selection ? { id: 'comparison', range: selection } : null}
      onSelectedLinesChange={(next) => {
        if (next) onSelection?.(next.range);
      }}
      options={{
        ...codeOptions,
        unsafeCSS: `${codeOptions.unsafeCSS}\n${gutterCSS}\n${theme === NAMED_DIFF_THEMES ? paletteDiffCSS : ''}`,
        overflow: wrap ? 'wrap' : 'scroll',
        theme,
        themeType,
        diffStyle: layout,
        expandUnchanged: reveal !== undefined,
        enableLineSelection: true,
        enableGutterUtility: Boolean(onPick),
        hunkSeparators: 'line-info',
        // The renderer's own words come from the catalog (diffLabels.ts).
        onPostRender: (node: HTMLElement, _diff: unknown, phase: string) => {
          if (phase !== 'unmount' && labels.current)
            localizeDiffLabels(node.shadowRoot ?? node, labels.current);
          if (phase === 'mount' && awaitingRows.current !== null) {
            const at = awaitingRows.current;
            awaitingRows.current = null;
            requestAnimationFrame(() => {
              if (node.isConnected && revealing.current?.at === at) revealing.current.onShown();
            });
          }
          node.onpointerdown = onPick ? keepTapFocus : null;
        },
        ...(onPick
          ? {
              onLineSelectionEnd: (range: SelectedLineRange | null) => {
                if (range && !gutterPicked.current) onPick(range, 'lines');
                gutterPicked.current = false;
              },
              onGutterUtilityClick: (range: SelectedLineRange) => {
                gutterPicked.current = true;
                onPick(range, 'gutter');
              },
            }
          : {}),
      }}
      renderAnnotation={(...args) => {
        const [{ metadata }] = args;
        return (
          <p
            data-testid="inline-comment"
            className="m-0 border-l-2 border-foreground bg-card px-3 py-2 font-sans text-caption"
          >
            <CommentBody body={metadata.body} />{' '}
            <span className="text-muted-foreground">· {t(`commentState.${metadata.state}`)}</span>
          </p>
        );
      }}
    />
  );
}

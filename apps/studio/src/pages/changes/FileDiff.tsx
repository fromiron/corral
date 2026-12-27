import type {
  ChangeSetView,
  FileChangeView,
  FileSideView,
  ReviewCommentView,
} from '@corral/client';
import {
  Button,
  cn,
  FileChangeRow,
  fontWeights,
  Input,
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  SizeProvider,
  Tooltip,
  useSize,
} from '@corral/react/components';
import {
  AlignJustify,
  Check,
  ChevronDown,
  Columns2,
  FileDiff as FileDiffIcon,
  FileText,
  Info,
  ListFilter,
  MessageSquarePlus,
} from '@corral/react/icons';
import type { FileDiffMetadata, SelectedLineRange } from '@pierre/diffs';
import {
  lazy,
  memo,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslations } from 'use-intl';
import type { ChangeGroup } from '../../workbench/changeGroups.ts';
import { type HunkNavigation, HunkNavigator, hunkLabel } from '../../workbench/HunkNavigator.tsx';
import type { DiffHandle } from '../../workbench/PierreCode.tsx';
import { ReviewCommentForm } from '../../workbench/ReviewCommentForm.tsx';
import { sideText } from '../../workbench/reviewComments.ts';
import type { ReviewMarks } from '../../workbench/reviewMarks.ts';
import { reviewSelection } from '../../workbench/reviewSelection.ts';

const DiffCode = lazy(() =>
  import('../../workbench/PierreCode.tsx').then((module) => ({ default: module.DiffCode })),
);

const semibold = { fontVariationSettings: fontWeights.semibold };

type NewComment = Pick<ReviewCommentView, 'side' | 'startLine' | 'endLine' | 'quote' | 'body'>;

interface ChangeMark {
  pressed: boolean;
  toggle(): void;
}
export const changeMark = (
  marks: ReviewMarks,
  file: FileChangeView | undefined,
): ChangeMark | undefined =>
  file && { pressed: marks.changeReviewed(file), toggle: () => marks.toggleChange(file) };

const VIEWS = [
  ['unified', AlignJustify],
  ['split', Columns2],
  ['raw', FileText],
] as const;
export type View = (typeof VIEWS)[number][0];

function ViewModes({
  value,
  folds,
  onChange,
}: {
  value: View;
  folds: boolean;
  onChange: (value: View) => void;
}) {
  const t = useTranslations('Files');
  const Shown = VIEWS.find(([view]) => view === value)?.[1] ?? AlignJustify;
  return (
    <>
      <fieldset
        className={cn('shrink-0 gap-0.5', folds ? 'hidden @min-[40rem]/review:flex' : 'flex')}
      >
        <legend className="sr-only">{t('viewMode')}</legend>
        {VIEWS.map(([view, Icon]) => (
          <Tooltip key={view} content={t(view)}>
            <Button
              size="icon"
              variant="ghost"
              aria-pressed={value === view}
              onClick={() => onChange(view)}
            >
              <Icon aria-hidden />
              <span className="sr-only">{t(view)}</span>
            </Button>
          </Tooltip>
        ))}
      </fieldset>
      {folds ? (
        <Menu>
          <Tooltip content={t('viewMode')}>
            <MenuTrigger
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('viewMode')}
                  className="@min-[40rem]/review:hidden"
                />
              }
            >
              <Shown aria-hidden />
            </MenuTrigger>
          </Tooltip>
          <MenuPopup align="end">
            <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as View)}>
              {VIEWS.map(([view]) => (
                <MenuRadioItem key={view} value={view} closeOnClick>
                  {t(view)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
}

function PathName({ path }: { path: string }) {
  const cut = path.lastIndexOf('/') + 1;
  return (
    <bdi>
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      {path.slice(cut)}
    </bdi>
  );
}

interface LinePick {
  key: string;
  range: SelectedLineRange;
  open: boolean;
  gutter?: boolean;
}

export interface ComparedFile {
  before: string;
  after: string;
  diff: FileDiffMetadata;
}

const noComments: ReviewCommentView[] = [];
const coarseIcon = 'pointer-coarse:min-h-11 pointer-coarse:min-w-11';

export function FileDiff({
  path,
  loadKey,
  recent,
  keepAs,
  load,
  mark,
  comments = noComments,
  onComment,
  commentSlot,
  onComposing,
  navigation,
  fill = false,
  pathMark,
  toolSlot,
  jump,
  view,
  onView,
}: {
  path: string;
  view?: View | undefined;
  onView?: ((view: View) => void) | undefined;
  pathMark?: ReactNode;
  toolSlot?: HTMLElement | null | undefined;
  loadKey: string;
  recent?: Map<string, ComparedFile>;
  /** Where a comment not added yet is kept after the review goes (the file in this review). */
  keepAs?: string;
  load: () => Promise<{ before: FileSideView; after: FileSideView }>;
  mark?: ChangeMark | undefined;
  comments?: ReviewCommentView[] | undefined;
  onComment?: (comment: NewComment) => Promise<void>;
  commentSlot?: HTMLElement | null;
  onComposing?: ((open: boolean) => void) | undefined;
  navigation?: RefObject<HunkNavigation | null> | undefined;
  fill?: boolean;
  jump?: { line: number; endLine?: number; side: 'base' | 'head'; at: number } | undefined;
}) {
  const t = useTranslations('Files');
  const tr = useTranslations('Review');
  const [sides, setSides] = useState<{ before: FileSideView; after: FileSideView } | null>(null);
  const [ownLayout, setOwnLayout] = useState<View>('unified');
  const layout = view ?? ownLayout;
  const setLayout = onView ?? setOwnLayout;
  const [diff, setDiff] = useState<FileDiffMetadata | 'stopped' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<LinePick | null>(null);
  const viewer = useRef<DiffHandle | null>(null);
  const jumpedAt = jump?.at;
  const box = useRef<HTMLDivElement | null>(null);
  const bringIntoView = useCallback(
    (node: HTMLDivElement | null) => {
      box.current = node;
      if (node && jumpedAt !== undefined) showFile(node);
    },
    [jumpedAt],
  );
  const idleWorker = useRef<Worker | null>(null);
  useEffect(
    () => () => {
      idleWorker.current?.terminate();
      idleWorker.current = null;
    },
    [],
  );
  const [loadedKey, setLoadedKey] = useState(loadKey);
  if (loadedKey !== loadKey) {
    setLoadedKey(loadKey);
    setSides(null);
    setError(null);
    setDiff(null);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: `loadKey` names what `load` reads
  useEffect(() => {
    let live = true;
    let pending: Worker | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      pending?.terminate();
      pending = null;
    };
    void load()
      .then((versions) => {
        if (!live) return;
        setSides(versions);
        const before = sideText(versions.before);
        const after = sideText(versions.after);
        if (before === null || after === null) return;
        const saved = recent?.get(loadKey);
        if (saved && saved.before === before && saved.after === after) {
          setDiff(saved.diff);
          return;
        }
        const worker =
          idleWorker.current ??
          new Worker(new URL('../../diff.worker.ts', import.meta.url), { type: 'module' });
        idleWorker.current = null;
        pending = worker;
        const failed = () => {
          if (pending !== worker) return;
          stop();
          setDiff('stopped');
        };
        timer = setTimeout(failed, 3000);
        worker.onerror = failed;
        worker.onmessage = (event: MessageEvent<{ diff?: FileDiffMetadata; error?: boolean }>) => {
          if (pending !== worker) return;
          if (!event.data.diff) return failed();
          clearTimeout(timer);
          worker.onmessage = null;
          worker.onerror = null;
          pending = null;
          idleWorker.current = worker;
          if (recent) {
            recent.set(loadKey, { before, after, diff: event.data.diff });
            if (recent.size > 2) {
              const oldest = recent.keys().next();
              if (!oldest.done) recent.delete(oldest.value);
            }
          }
          setDiff(event.data.diff);
        };
        worker.postMessage({ path, before, after });
      })
      .catch((failure: unknown) => {
        if (!live) return;
        stop();
        setError(failure instanceof Error ? failure.message : String(failure));
      });
    return () => {
      live = false;
      stop();
    };
  }, [loadKey, path]);
  const hunks = useMemo(
    () =>
      diff && diff !== 'stopped' ? diff.hunks.map((hunk) => ({ label: hunkLabel(hunk) })) : [],
    [diff],
  );
  const notText = (side: FileSideView) =>
    side.kind === 'binary' ? t('binary') : side.kind === 'too_large' ? t('tooLarge') : null;
  const before = sides ? sideText(sides.before) : null;
  const after = sides ? sideText(sides.after) : null;
  const source = sides?.after.kind === 'text' ? sides.after.text : (before ?? '');
  const jumped = jump ? aroundLine(jump.side === 'base' ? before : after, jump.line) : null;
  const raw = jumped ? `${jumped.before}${jumped.line}${jumped.after}` : source;
  const showJump = useCallback(
    (node: HTMLElement | null) => {
      if (node && jumpedAt !== undefined)
        node.scrollIntoView({ block: 'center', inline: 'nearest' });
    },
    [jumpedAt],
  );
  const download = () => {
    const url = URL.createObjectURL(new Blob([raw], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = path.split('/').at(-1) ?? 'file.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  const picked = pick?.key === loadKey ? pick : null;
  const jumpRange: SelectedLineRange | undefined = jump && {
    start: jump.line,
    end: jump.endLine ?? jump.line,
    side: jump.side === 'base' ? 'deletions' : 'additions',
  };
  const range: SelectedLineRange = picked?.range ?? {
    start: 1,
    end: 1,
    side: after ? 'additions' : 'deletions',
  };
  const anchor = sides ? reviewSelection(range, before ?? '', after ?? '') : null;
  const commentable = Boolean(onComment) && before !== null && after !== null;
  const composing = commentable && Boolean(picked?.open);
  useEffect(() => {
    onComposing?.(composing);
  }, [onComposing, composing]);
  useEffect(() => () => onComposing?.(false), [onComposing]);
  const addButton = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const closeForm = () => {
    const within =
      document.activeElement === document.body || form.current?.contains(document.activeElement);
    flushSync(() =>
      setPick((value) => (value?.key === loadKey ? { ...value, open: false } : value)),
    );
    const letGo = () =>
      setPick((value) => (value?.gutter && !value.open ? { ...value, gutter: false } : value));
    const held =
      within &&
      picked?.gutter &&
      viewer.current?.focusGutterButton({
        press: () => setPick((value) => value && { ...value, open: true }),
        leave: letGo,
        pointer: () => {
          addButton.current?.focus({ preventScroll: true });
          letGo();
        },
      });
    if (held) return;
    letGo();
    if (within) addButton.current?.focus();
  };
  const composer =
    onComment && commentable && picked?.open ? (
      <div ref={form}>
        <ReviewCommentForm
          anchor={anchor}
          path={path}
          {...(keepAs ? { keepAs } : {})}
          range={{
            side: range.side === 'deletions' ? 'before' : 'after',
            start: range.start,
            end: range.end,
          }}
          onRange={(next) =>
            setPick({
              ...picked,
              key: loadKey,
              open: true,
              range: {
                start: next.start,
                end: next.end,
                side: next.side === 'before' ? 'deletions' : 'additions',
              },
            })
          }
          onSubmit={async (comment) => {
            await onComment(comment);
            closeForm();
          }}
          onCancel={closeForm}
        />
      </div>
    ) : null;
  const tools = (
    <>
      {pathMark}
      {layout !== 'raw' && diff && diff !== 'stopped' ? (
        <HunkNavigator
          key={loadKey}
          hunks={hunks}
          onReveal={(index) => viewer.current?.revealHunk(index)}
          navigation={navigation}
        />
      ) : null}
      <ViewModes value={layout} folds={toolSlot !== undefined} onChange={setLayout} />
      {commentable && !picked?.open ? (
        <Tooltip content={tr('addComment')}>
          <Button
            variant="ghost"
            size="icon"
            ref={addButton}
            className={coarseIcon}
            onClick={() => setPick({ key: loadKey, range, open: true })}
          >
            <MessageSquarePlus aria-hidden />
            <span className="sr-only">{tr('addComment')}</span>
          </Button>
        </Tooltip>
      ) : null}
      {mark ? (
        <Tooltip content={t('changeReviewNote')} side="bottom" align="end" className="max-w-72">
          <Button
            variant="ghost"
            aria-pressed={mark.pressed}
            onClick={mark.toggle}
            className="ml-auto shrink-0 @max-[40rem]/review:px-2.5"
          >
            <Check aria-hidden className={mark.pressed ? 'text-success' : undefined} />
            <span className="@max-[40rem]/review:sr-only">
              {t(mark.pressed ? 'reviewedFile' : 'markFileReviewed')}
            </span>
          </Button>
        </Tooltip>
      ) : null}
    </>
  );
  const note = fill ? 'm-0 px-3 py-2 text-caption' : 'm-0 text-caption';
  return (
    <div
      ref={bringIntoView}
      className={cn('flex min-w-0 flex-col', fill ? 'min-h-0 flex-1' : 'gap-2')}
      data-testid="file-diff"
    >
      {toolSlot === undefined ? (
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-2 gap-y-1',
            fill && 'min-h-10 shrink-0 border-b border-border px-3 py-1',
          )}
        >
          <h3
            dir="rtl"
            title={path}
            className="m-0 min-w-24 flex-1 truncate text-left font-mono text-caption"
          >
            <PathName path={path} />
          </h3>
          {tools}
        </div>
      ) : toolSlot ? (
        createPortal(<SizeProvider size="compact">{tools}</SizeProvider>, toolSlot)
      ) : null}
      {composer && commentSlot === undefined ? (
        <div className="flex flex-col">{composer}</div>
      ) : null}
      {composer && commentSlot ? createPortal(composer, commentSlot) : null}
      {error ? (
        <p role="alert" className={cn(note, 'text-destructive')}>
          {error}
        </p>
      ) : !sides ? (
        <p className={cn(note, 'text-muted-foreground')}>{t('computing')}</p>
      ) : (
        <>
          {diff === 'stopped' && layout !== 'raw' ? (
            <p role="alert" className={cn(note, 'text-warning')}>
              {t('diffStopped')}
            </p>
          ) : null}
          {diff === null && layout !== 'raw' && !notText(sides.before) && !notText(sides.after) ? (
            <p className={cn(note, 'text-muted-foreground')}>{t('computing')}</p>
          ) : null}
          {notText(sides.before) || notText(sides.after) ? (
            <p className={cn(note, 'text-muted-foreground')}>
              {notText(sides.after) ?? notText(sides.before)}
            </p>
          ) : layout === 'raw' ? (
            <div className={cn('flex min-h-0 flex-col gap-2', fill && 'flex-1 p-3')}>
              <Button variant="tertiary" onClick={download} className="self-start">
                {t('downloadFile')}
              </Button>
              <pre
                className={cn(
                  'm-0 overflow-auto fill-group p-3 font-mono text-caption break-all whitespace-pre-wrap',
                  fill && 'min-h-0 flex-1',
                )}
              >
                {jumped ? (
                  <>
                    {jumped.before}
                    <mark
                      ref={showJump}
                      data-testid="raw-jump-line"
                      className="inline-block w-full rounded-sm bg-selected text-foreground"
                    >
                      {jumped.line}
                    </mark>
                    {jumped.after}
                  </>
                ) : (
                  source
                )}
              </pre>
            </div>
          ) : null}
        </>
      )}
      {layout !== 'raw' &&
      !error &&
      diff !== 'stopped' &&
      (!sides || (!notText(sides.before) && !notText(sides.after))) ? (
        <Suspense
          fallback={
            diff ? <p className={cn(note, 'text-muted-foreground')}>{t('computing')}</p> : null
          }
        >
          {diff ? (
            <DiffCode
              diff={diff}
              layout={layout}
              comments={comments}
              handle={viewer}
              selection={
                picked?.open || picked?.gutter ? (picked?.range ?? null) : (jumpRange ?? null)
              }
              reveal={
                jump && jumpRange
                  ? {
                      range: jumpRange,
                      at: jump.at,
                      onShown: () => box.current && showFile(box.current),
                    }
                  : undefined
              }
              className={
                fill && toolSlot !== undefined
                  ? jump
                    ? 'max-h-[min(70dvh,40rem,max(12rem,100cqh-7.5rem))]'
                    : 'max-h-[min(70dvh,40rem,max(12rem,100cqh-4rem))]'
                  : fill
                    ? 'max-h-[min(70dvh,40rem)] @min-[880px]/review:max-h-none @min-[880px]/review:min-h-0 @min-[880px]/review:flex-1'
                    : 'max-h-[min(65vh,600px)] rounded-lg fill-group'
              }
              {...(commentable
                ? {
                    // A range across both sides quotes neither, so it is never taken.
                    onSelection: (next: SelectedLineRange) => {
                      if (reviewSelection(next, before ?? '', after ?? ''))
                        setPick((value) => ({
                          key: loadKey,
                          range: next,
                          open: value?.key === loadKey && value.open,
                          gutter: value?.key === loadKey && Boolean(value.gutter),
                        }));
                    },
                    onPick: (next: SelectedLineRange, opener: 'gutter' | 'lines') => {
                      if (reviewSelection(next, before ?? '', after ?? ''))
                        setPick({
                          key: loadKey,
                          range: next,
                          open: true,
                          gutter: opener === 'gutter',
                        });
                    },
                  }
                : {})}
            />
          ) : (
            <DiffCode diff={null} />
          )}
        </Suspense>
      ) : null}
    </div>
  );
}

const showFile = (node: HTMLElement) =>
  (node.closest('li') ?? node).scrollIntoView({ block: 'start', inline: 'nearest' });

function aroundLine(text: string | null, line: number) {
  if (text === null) return null;
  const breaks = /\r\n|\n|\r/g;
  let start = 0;
  for (let at = 1; at < line; at++) {
    const found = breaks.exec(text);
    if (!found) return null;
    start = found.index + found[0].length;
  }
  const end = breaks.exec(text)?.index ?? text.length;
  return { before: text.slice(0, start), line: text.slice(start, end), after: text.slice(end) };
}

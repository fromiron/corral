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
  Plus,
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
import { createPortal } from 'react-dom';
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
type View = (typeof VIEWS)[number][0];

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
              variant={value === view ? 'secondary' : 'ghost'}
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
}

export function FileDiff({
  path,
  loadKey,
  keepAs,
  load,
  mark,
  comments = [],
  onComment,
  commentSlot,
  onComposing,
  navigation,
  fill = false,
  pathMark,
  toolSlot,
  jump,
}: {
  path: string;
  pathMark?: ReactNode;
  toolSlot?: HTMLElement | null | undefined;
  loadKey: string;
  /** Where a comment not added yet is kept after the review goes (the file in this review). */
  keepAs?: string;
  load: () => Promise<{ before: FileSideView; after: FileSideView }>;
  mark?: ChangeMark | undefined;
  comments?: ReviewCommentView[];
  onComment?: (comment: NewComment) => Promise<void>;
  commentSlot?: HTMLElement | null;
  onComposing?: ((open: boolean) => void) | undefined;
  navigation?: RefObject<HunkNavigation | null> | undefined;
  fill?: boolean;
  jump?: { line: number; side: 'base' | 'head'; at: number } | undefined;
}) {
  const t = useTranslations('Files');
  const tr = useTranslations('Review');
  const [sides, setSides] = useState<{ before: FileSideView; after: FileSideView } | null>(null);
  const [layout, setLayout] = useState<View>('unified');
  const [diff, setDiff] = useState<FileDiffMetadata | 'stopped' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<LinePick | null>(null);
  const viewer = useRef<DiffHandle | null>(null);
  const jumpedAt = jump?.at;
  const bringIntoView = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && jumpedAt !== undefined)
        node.scrollIntoView({ block: 'start', inline: 'nearest' });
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
  const composer =
    onComment && commentable ? (
      picked?.open ? (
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
            setPick((value) => (value?.key === loadKey ? { ...value, open: false } : value));
          }}
          onCancel={() =>
            setPick((value) => (value?.key === loadKey ? { ...value, open: false } : value))
          }
        />
      ) : (
        <Button
          variant="tertiary"
          className="self-start"
          onClick={() => setPick({ key: loadKey, range, open: true })}
        >
          <Plus aria-hidden />
          {tr('addComment')}
        </Button>
      )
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
      {mark ? (
        <Tooltip content={t('changeReviewNote')}>
          <Button
            variant={mark.pressed ? 'secondary' : 'ghost'}
            aria-pressed={mark.pressed}
            onClick={mark.toggle}
            className="shrink-0 @max-[40rem]/review:px-2.5"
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
        createPortal(tools, toolSlot)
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
                picked?.open
                  ? picked.range
                  : jump
                    ? {
                        start: jump.line,
                        end: jump.line,
                        side: jump.side === 'base' ? 'deletions' : 'additions',
                      }
                    : null
              }
              reveal={
                jump
                  ? {
                      line: jump.line,
                      side: jump.side === 'base' ? 'deletions' : 'additions',
                      at: jump.at,
                    }
                  : undefined
              }
              className={
                fill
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
                        }));
                    },
                    onPick: (next: SelectedLineRange) => {
                      if (reviewSelection(next, before ?? '', after ?? ''))
                        setPick({ key: loadKey, range: next, open: true });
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

const GENERATED =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock|Gemfile\.lock)$|(^|\/)(dist|build|generated|__generated__)\/|\.min\.(js|css)$/;
export const pulledInFile = (file: FileChangeView) => file.provenance === 'pulled_in';
export const foldedFile = (file: FileChangeView) =>
  pulledInFile(file) || (GENERATED.test(file.path) && file.status !== 'deleted');

const ReviewFileRow = memo(FileChangeRow);

export function FileList({
  changes,
  groups,
  runLabel,
  compareLabel,
  onRun,
  selected,
  reviewed,
  onChoose,
  collapsed,
  onFold,
  sinceRead = false,
  search,
  toolSlot,
}: {
  changes: ChangeSetView | null;
  groups: ChangeGroup[] | null;
  runLabel: (runId: string) => string;
  compareLabel: (runId: string) => string;
  onRun: (runId: string) => void;
  selected: string | null;
  reviewed: ReviewMarks;
  onChoose: (path: string) => void;
  collapsed: boolean;
  onFold: (collapsed: boolean) => void;
  sinceRead?: boolean;
  search?: ReactNode;
  toolSlot?: (node: HTMLElement | null) => void;
}) {
  const t = useTranslations('Files');
  const compact = useSize().variant === 'compact';
  const rowHeight = compact ? 'min-h-7' : 'min-h-9';
  const listId = useId();
  const choose = useRef(onChoose);
  choose.current = onChoose;
  const chooseFile = useCallback((path: string) => choose.current(path), []);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | FileChangeView['status']>('all');
  const [unreviewedOnly, setUnreviewedOnly] = useState(false);
  const files = changes && !changes.unavailable ? changes.files : [];
  const needle = query.trim().toLowerCase();
  const matches = files.filter(
    (f) =>
      (!needle || f.path.toLowerCase().includes(needle)) &&
      (kind === 'all' || f.status === kind) &&
      (!unreviewedOnly || !reviewed.changeReviewed(f)),
  );
  const pulledIn = matches.filter(pulledInFile);
  const generated = matches.filter((f) => foldedFile(f) && !pulledInFile(f));
  const main = matches.filter((f) => !foldedFile(f));
  const count = changes
    ? sinceRead
      ? t('newChanges', { count: files.length })
      : t('files', { count: files.length })
    : t('reviewHeading');
  const row = (file: FileChangeView, inGroup = false, unmarked = false) => {
    const isReviewed = reviewed.changeReviewed(file);
    return (
      <li key={file.path}>
        <ReviewFileRow
          file={file}
          whole={!inGroup || (file.runs?.length ?? 0) + (file.outsideRuns ? 1 : 0) < 2}
          selected={selected === file.path}
          reviewed={isReviewed}
          read={!isReviewed && reviewed.contentRead(file)}
          unmarked={unmarked}
          onChoose={chooseFile}
          data-review-file={file.path}
        />
      </li>
    );
  };
  return (
    <>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 py-0.5 pr-2 pl-3 @min-[30rem]/review:flex-nowrap">
        <h3
          className="m-0 hidden text-caption text-muted-foreground @min-[880px]/review:block"
          style={semibold}
        >
          {count}
        </h3>
        <Button
          variant="ghost"
          aria-expanded={!collapsed}
          aria-controls={listId}
          disabled={files.length === 0}
          onClick={() => onFold(!collapsed)}
          title={selected ?? undefined}
          className={cn(
            compact ? '-ml-2' : '-ml-3',
            'min-w-0 max-w-full shrink justify-start @min-[880px]/review:hidden',
          )}
        >
          {selected ? (
            <>
              <span dir="rtl" className="min-w-0 truncate text-left font-mono">
                <PathName path={selected} />
              </span>
              <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">
                {files.length}
              </span>
              <span className="sr-only">{count}</span>
            </>
          ) : (
            count
          )}
          <ChevronDown
            aria-hidden
            className={cn(
              'shrink-0 transition-transform motion-reduce:transition-none',
              !collapsed && 'rotate-180',
            )}
          />
        </Button>
        <div
          ref={toolSlot}
          className="ml-auto flex shrink-0 items-center gap-1 empty:hidden @min-[880px]/review:hidden"
        />
      </div>
      <div
        id={listId}
        className={cn(
          'min-h-0 flex-col',
          files.length === 0 || collapsed ? 'hidden' : 'flex',
          files.length > 0 && '@min-[880px]/review:flex',
          '@min-[880px]/review:flex-1',
        )}
      >
        {search}
        <div className="flex max-h-64 min-h-0 flex-col gap-2 overflow-auto px-2 pb-2 @min-[880px]/review:max-h-none @min-[880px]/review:flex-1">
          <div className="flex items-center gap-1">
            <Input
              type="search"
              aria-label={t('filterSearch')}
              placeholder={t('filterSearch')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Menu>
              <Tooltip content={t('filterFiles')}>
                <MenuTrigger
                  render={
                    <Button
                      variant={kind !== 'all' || unreviewedOnly ? 'secondary' : 'ghost'}
                      size="icon"
                      aria-label={t('filterFiles')}
                    />
                  }
                >
                  <ListFilter aria-hidden />
                </MenuTrigger>
              </Tooltip>
              <MenuPopup align="end" className="min-w-44">
                <MenuRadioGroup
                  value={kind}
                  onValueChange={(value) => setKind(value as typeof kind)}
                >
                  <MenuRadioItem value="all" closeOnClick>
                    {t('kindAll')}
                  </MenuRadioItem>
                  {(['added', 'modified', 'deleted', 'type_changed'] as const).map((value) => (
                    <MenuRadioItem key={value} value={value} closeOnClick>
                      {t(`status.${value}`)}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuCheckboxItem
                  checked={unreviewedOnly}
                  onCheckedChange={(checked) => setUnreviewedOnly(checked)}
                >
                  {t('unreviewedOnly')}
                </MenuCheckboxItem>
              </MenuPopup>
            </Menu>
            <Tooltip content={t('ignoredNote')}>
              <Button variant="ghost" size="icon" aria-label={t('ignoredNote')}>
                <Info aria-hidden />
              </Button>
            </Tooltip>
          </div>
          {matches.length === 0 ? (
            <p className="m-0 px-2 py-1 text-caption text-muted-foreground">{t('noMatches')}</p>
          ) : null}
          {groups ? (
            groups.map((group) => {
              const rows = group.files.filter((file) => main.includes(file));
              if (rows.length === 0) return null;
              const { runId } = group;
              const headId = `${listId}-${runId ?? 'outside'}`;
              const count = (
                <>
                  <span aria-hidden className="tabular-nums">
                    {rows.length}
                  </span>
                  <span className="sr-only">{t('files', { count: rows.length })}</span>
                </>
              );
              return (
                <section
                  key={runId ?? ''}
                  data-review-group={runId ?? 'outside'}
                  className="flex flex-col gap-0.5"
                >
                  <div className={cn('flex items-center justify-between gap-2 pl-2', rowHeight)}>
                    <h4
                      id={headId}
                      className="m-0 flex min-w-0 items-center gap-2 text-caption text-muted-foreground"
                      style={semibold}
                    >
                      <span className="truncate">{runId ? runLabel(runId) : t('outsideRuns')}</span>
                      {count}
                    </h4>
                    {runId ? (
                      <Tooltip content={compareLabel(runId)}>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={compareLabel(runId)}
                          onClick={() => onRun(runId)}
                        >
                          <FileDiffIcon aria-hidden />
                        </Button>
                      </Tooltip>
                    ) : null}
                  </div>
                  <ul aria-labelledby={headId} className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {rows.map((file) => row(file, true))}
                  </ul>
                </section>
              );
            })
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {main.map((file) => row(file))}
            </ul>
          )}
          {pulledIn.length > 0 ? (
            <details data-review-fold="pulled_in" className="text-caption">
              <summary className="cursor-pointer text-muted-foreground">
                {t('pulledIn', { count: pulledIn.length })}
              </summary>
              <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                {pulledIn.map((file) => row(file, false, true))}
              </ul>
            </details>
          ) : null}
          {generated.length > 0 ? (
            <details className="text-caption">
              <summary className="cursor-pointer text-muted-foreground">
                {t('generatedGroup', { count: generated.length })}
              </summary>
              <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                {generated.map((file) => row(file))}
              </ul>
            </details>
          ) : null}
        </div>
      </div>
    </>
  );
}

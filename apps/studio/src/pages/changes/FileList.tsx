import type { ChangeSetView, FileChangeView } from '@corral/client';
import {
  Button,
  cn,
  FileChangeRow,
  focusRing,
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
  Circle,
  CircleCheck,
  FileDiff as FileDiffIcon,
  Info,
  ListFilter,
} from '@corral/react/icons';
import { memo, type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { ChangeGroup } from '../../workbench/changeGroups.ts';
import type { ReviewMarks } from '../../workbench/reviewMarks.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const EXPAND_LIMIT = 20;
const LARGE_LIST = 100;
const INITIAL_ROWS = 40;

const GENERATED =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock|Gemfile\.lock)$|(^|\/)(dist|build|generated|__generated__)\/|\.min\.(js|css)$/;
export const pulledInFile = (file: FileChangeView) => file.provenance === 'pulled_in';
export const foldedFile = (file: FileChangeView) =>
  pulledInFile(file) || (GENERATED.test(file.path) && file.status !== 'deleted');

const ReviewFileRow = memo(FileChangeRow);

function createRowObserver() {
  const rows = new Map<Element, (near: boolean) => void>();
  let observer: IntersectionObserver | undefined;
  return (node: HTMLLIElement, setNear: (near: boolean) => void) => {
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) rows.get(entry.target)?.(entry.isIntersecting);
      },
      { root: node.closest('[data-testid="review-stream"]'), rootMargin: '600px 0px' },
    );
    rows.set(node, setNear);
    observer.observe(node);
    return () => {
      rows.delete(node);
      observer?.unobserve(node);
      if (!rows.size) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  };
}

interface Row {
  key: string;
  file: FileChangeView;
  inGroup?: boolean;
  unmarked?: boolean;
}

export type FileDetail = (path: string, tools: HTMLElement | null) => ReactNode;

export function FileList({
  changes,
  groups,
  runLabel,
  compareLabel,
  onRun,
  selected,
  revealed,
  reviewed,
  onChoose,
  finding,
  search,
  detail,
  above,
}: {
  changes: ChangeSetView | null;
  groups: ChangeGroup[] | null;
  runLabel: (runId: string) => string;
  compareLabel: (runId: string) => string;
  onRun: (runId: string) => void;
  selected: string | null;
  revealed?: number | undefined;
  reviewed: ReviewMarks;
  onChoose: (path: string) => void;
  finding: boolean;
  search?: ReactNode;
  detail?: FileDetail | undefined;
  above?: { path: string; node: ReactNode } | undefined;
}) {
  const t = useTranslations('Files');
  const tl = useTranslations('ReviewFiles');
  const compact = useSize().variant === 'compact';
  const listId = useId();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | FileChangeView['status']>('all');
  const [unreviewedOnly, setUnreviewedOnly] = useState(false);
  const files = changes && !changes.unavailable ? changes.files : [];
  const needle = finding ? query.trim().toLowerCase() : '';
  const matches = files.filter(
    (f) =>
      (!needle || f.path.toLowerCase().includes(needle)) &&
      (!finding || kind === 'all' || f.status === kind) &&
      (!finding || !unreviewedOnly || !reviewed.changeReviewed(f)),
  );
  const included = finding && groups ? new Set(matches) : null;
  const sections = groups
    ? groups
        .map(({ runId, files }) => ({
          runId,
          rows: (included ? files.filter((file) => included.has(file)) : files).map(
            (file): Row => ({ key: `${runId ?? ''}\n${file.path}`, file, inGroup: true }),
          ),
        }))
        .filter(({ rows }) => rows.length > 0)
    : null;
  const plain = (list: FileChangeView[], unmarked = false) =>
    list.map((file): Row => ({ key: `\n${file.path}`, file, unmarked }));
  const flat = sections ? [] : plain(matches.filter((f) => !foldedFile(f)));
  const pulledIn = plain(matches.filter(pulledInFile), true);
  const generated = plain(matches.filter((f) => foldedFile(f) && !pulledInFile(f)));
  const listed = sections ? sections.flatMap(({ rows }) => rows) : flat;
  const every = [...listed, ...pulledIn, ...generated];
  const [observeRow] = useState(createRowObserver);
  const observe =
    detail && every.length > LARGE_LIST && typeof IntersectionObserver !== 'undefined'
      ? observeRow
      : undefined;
  const initialRows = observe && new Set(every.slice(0, INITIAL_ROWS));

  const selectedRow = detail && every.find(({ file }) => file.path === selected);
  const wanted = selectedRow ? `${selectedRow.key}\n${revealed ?? ''}` : null;
  const [held, setHeld] = useState<{ wanted: string | null; open: ReadonlySet<string> }>({
    wanted: null,
    open: new Set(),
  });
  let open = held.open;
  if (selectedRow && wanted !== held.wanted) {
    if (!every.some(({ key, file }) => file.path === selected && open.has(key)))
      open = new Set([...open, selectedRow.key]);
    setHeld({ wanted, open });
  }
  const setOpen = (next: Iterable<string>) => setHeld({ ...held, open: new Set(next) });
  const toggle = (row: Row) => {
    if (open.has(row.key)) return setOpen([...open].filter((key) => key !== row.key));
    setOpen([...open, row.key]);
    if (row.file.path !== selected) onChoose(row.file.path);
  };
  const mark = (row: Row) => {
    const done = !reviewed.changeReviewed(row.file);
    reviewed.toggleChange(row.file);
    if (!done || !open.has(row.key)) return;
    const at = every.indexOf(row);
    const next = [...every.slice(at + 1), ...every.slice(0, at)].find(
      ({ file }) => file.path !== row.file.path && !reviewed.changeReviewed(file),
    );
    setOpen([
      ...[...open].filter((key) => !key.endsWith(`\n${row.file.path}`)),
      ...(next ? [next.key] : []),
    ]);
    if (next) onChoose(next.file.path);
  };
  const act = useRef({ onChoose, toggle, mark, every });
  act.current = { onChoose, toggle, mark, every };
  const chooseFile = useCallback((path: string) => act.current.onChoose(path), []);

  const onRow = useCallback((key: string, action: 'toggle' | 'mark') => {
    const row = act.current.every.find((item) => item.key === key);
    if (row) act.current[action](row);
  }, []);

  const line = (row: Row) => {
    const { file, inGroup, unmarked } = row;
    const isReviewed = reviewed.changeReviewed(file);
    const whole = !inGroup || (file.runs?.length ?? 0) + (file.outsideRuns ? 1 : 0) < 2;
    return detail ? (
      <FoldingFile
        key={row.key}
        observe={observe}
        initiallyNear={initialRows?.has(row) ?? true}
        file={file}
        whole={whole}
        unmarked={unmarked}
        rowKey={row.key}
        reviewed={isReviewed}
        read={!isReviewed && reviewed.contentRead(file)}
        onRow={onRow}
        detail={open.has(row.key) ? detail : undefined}
        above={open.has(row.key) && above?.path === file.path ? above.node : undefined}
      />
    ) : (
      <li key={row.key}>
        <ReviewFileRow
          file={file}
          whole={whole}
          selected={selected === file.path}
          reviewed={isReviewed}
          read={!isReviewed && reviewed.contentRead(file)}
          unmarked={unmarked ?? false}
          onChoose={chooseFile}
          data-review-file={file.path}
        />
      </li>
    );
  };
  const folded = (name: string, label: string, rows: Row[]) =>
    rows.length > 0 ? (
      <details
        data-review-fold={name}
        open={rows.some(({ key }) => open.has(key)) || undefined}
        className="text-caption"
      >
        <summary
          className={cn(
            'cursor-pointer text-muted-foreground',
            detail ? 'border-b border-border px-3 py-2' : 'px-2 py-1',
          )}
        >
          {label}
        </summary>
        <ul className={cn('m-0 flex list-none flex-col p-0', !detail && 'gap-0.5')}>
          {rows.map(line)}
        </ul>
      </details>
    ) : null;
  if (files.length === 0) return null;
  return (
    <>
      {finding ? (
        <div
          data-testid="review-find"
          className="flex shrink-0 flex-col border-b border-border pt-2"
        >
          {search}
          <div className="flex items-center gap-1 px-2 pb-2 @max-[18rem]/review:flex-wrap">
            <Input
              className="@max-[18rem]/review:basis-full"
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
            {detail ? (
              <Button
                variant="ghost"
                className="shrink-0"
                onClick={() =>
                  setOpen(open.size ? [] : listed.slice(0, EXPAND_LIMIT).map(({ key }) => key))
                }
              >
                {tl(open.size ? 'collapseAll' : 'expandAll')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div
        className={cn('flex min-h-0 flex-col', !detail && 'flex-1 gap-2 overflow-auto px-2 py-2')}
      >
        {matches.length === 0 ? (
          <p className="m-0 px-3 py-2 text-caption text-muted-foreground">{t('noMatches')}</p>
        ) : null}
        {sections ? (
          sections.map(({ runId, rows }) => {
            const headId = `${listId}-${runId ?? 'outside'}`;
            return (
              <section
                key={runId ?? ''}
                data-review-group={runId ?? 'outside'}
                className={cn('flex flex-col', !detail && 'gap-0.5')}
              >
                <div
                  className={cn(
                    'flex items-center justify-between gap-2',
                    detail ? 'border-b border-border pr-1 pl-3' : 'pl-2',
                    compact ? 'min-h-7' : 'min-h-9',
                  )}
                >
                  <h4
                    id={headId}
                    className="m-0 flex min-w-0 items-center gap-2 text-caption text-muted-foreground"
                    style={semibold}
                  >
                    <span className="truncate">{runId ? runLabel(runId) : t('outsideRuns')}</span>
                    <span aria-hidden className="tabular-nums">
                      {rows.length}
                    </span>
                    <span className="sr-only">{t('files', { count: rows.length })}</span>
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
                <ul
                  aria-labelledby={headId}
                  className={cn('m-0 flex list-none flex-col p-0', !detail && 'gap-0.5')}
                >
                  {rows.map(line)}
                </ul>
              </section>
            );
          })
        ) : (
          <ul className={cn('m-0 flex list-none flex-col p-0', !detail && 'gap-0.5')}>
            {flat.map(line)}
          </ul>
        )}
        {folded('pulled_in', t('pulledIn', { count: pulledIn.length }), pulledIn)}
        {folded('generated', t('generatedGroup', { count: generated.length }), generated)}
      </div>
    </>
  );
}

const FoldingFile = memo(function FoldingFile({
  observe,
  initiallyNear,
  file,
  whole,
  unmarked = false,
  rowKey,
  reviewed,
  read,
  onRow,
  detail,
  above,
}: {
  observe: ReturnType<typeof createRowObserver> | undefined;
  initiallyNear: boolean;
  file: FileChangeView;
  whole: boolean;
  unmarked?: boolean | undefined;
  rowKey: string;
  reviewed: boolean;
  read: boolean;
  onRow(key: string, action: 'toggle' | 'mark'): void;
  detail: FileDetail | undefined;
  above: ReactNode;
}) {
  const open = detail !== undefined;
  const t = useTranslations('Files');
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const near = useRef(initiallyNear);
  const [fullRow, setFullRow] = useState(initiallyNear);
  const attach = useCallback(
    (node: HTMLLIElement | null) => {
      if (!node || !observe) return;
      return observe(node, (visible) => {
        near.current = visible;
        setFullRow(visible || node.contains(node.ownerDocument.activeElement));
      });
    },
    [observe],
  );
  const Mark = reviewed ? CircleCheck : Circle;
  return (
    <li
      ref={observe && attach}
      onFocus={observe && (() => setFullRow(true))}
      onBlur={observe && (() => setFullRow(near.current))}
      className="min-w-0"
    >
      <div
        className={cn(
          'min-w-0 border-b border-border bg-background',
          open && 'sticky top-0 z-5 @max-[18rem]/review:static',
        )}
      >
        {above}
        <div className="flex min-w-0 items-center pr-1.5 pointer-coarse:min-h-13 @max-[18rem]/review:flex-wrap">
          <FileChangeRow
            file={file}
            whole={whole}
            disclosed={open}
            offscreen={!!observe && !open && !fullRow}
            reviewed={reviewed}
            read={read}
            unmarked={unmarked}
            onChoose={() => onRow(rowKey, 'toggle')}
            data-review-file={file.path}
            className={cn('min-w-0 flex-1 rounded-none pl-1', focusRing)}
          />
          {open ? (
            <div
              ref={setTools}
              className="flex shrink-0 items-center empty:hidden @max-[18rem]/review:order-last @max-[18rem]/review:basis-full @max-[18rem]/review:flex-wrap @max-[18rem]/review:justify-end @max-[18rem]/review:[&_button]:max-h-[44px] @max-[18rem]/review:[&_button]:max-w-[44px]"
            />
          ) : null}
          <Tooltip content={t('changeReviewNote')}>
            <Button
              variant="ghost"
              size="compact"
              aria-pressed={reviewed}
              aria-label={`${t('reviewedFile')} · ${file.path}`}
              onClick={() => onRow(rowKey, 'mark')}
              className={cn('shrink-0 px-2', reviewed ? 'text-success' : 'text-muted-foreground')}
            >
              <Mark aria-hidden />
              <span
                aria-hidden
                className={
                  open ? 'hidden @min-[34rem]/review:inline' : 'hidden @min-[22rem]/review:inline'
                }
              >
                {t('reviewedFile')}
              </span>
            </Button>
          </Tooltip>
        </div>
      </div>
      {open ? (
        <div className="min-w-0 border-b border-border">{detail(file.path, tools)}</div>
      ) : null}
    </li>
  );
});

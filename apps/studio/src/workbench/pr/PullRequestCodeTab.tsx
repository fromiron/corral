import type { FileSideView } from '@corral/client';
import type { PullRequestDetail, PullRequestDiff } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { Button, ChangeOriginMark, Checkbox, Input } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { CommentsPanel, FileDiff } from '../../pages/changes/ReviewPage.tsx';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import { serverResult } from '../workspaceReading.ts';
import { type Comparison, pageQuery, samePage } from './comparison.ts';
import { TruncationNotice } from './PullRequestMetadata.tsx';
import { PullRequestPatchView } from './PullRequestPatchView.tsx';
import { ReadError } from './ReadError.tsx';

interface Props {
  session: WorkSession;
  detail: PullRequestDetail;
  context: Comparison;
  runs: RunSummary[];
  selected: string | undefined;
  select(path?: string): void;
  reload(): void;
  viewed: Set<string>;
  onViewed(value: Set<string>): void;
}
type Page = { cursor?: string; data: PullRequestDiff };

function revealSelection(row: HTMLDivElement | null) {
  const list = row?.parentElement;
  if (!row || !list) return;
  const delta = row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
  if (delta > 0) list.scrollTop += delta;
}

export function PullRequestCodeTab(props: Props) {
  const { detail, session, selected, select, reload, viewed, onViewed } = props;
  const t = useTranslations('PrPanel');
  const format = useFormatter();
  const { workspaces } = useServices();
  const [filter, setFilter] = useState('');
  const [pages, setPages] = useState<Page[]>([]);
  const cursor = pages.at(-1)?.data.nextCursor ?? undefined;
  const read = useReading('files', cursor ?? '', () =>
    serverResult(workspaces?.pullRequestDiff(session.sessionId, pageQuery(detail, cursor))),
  );
  const failed =
    read.state === 'failed' || (read.state === 'ready' && !samePage(detail, read.value));
  const back = (
    <Button
      variant="tertiary"
      onClick={() => {
        select();
        if (failed) reload();
      }}
    >
      {t('backToFiles')}
    </Button>
  );
  if (failed)
    return (
      <>
        <ReadError reload={reload} />
        {selected ? back : null}
      </>
    );
  const page = read.state === 'ready' ? read.value : null;
  const loaded: Page[] = page ? [...pages, { ...(cursor ? { cursor } : {}), data: page }] : pages;
  const current = loaded.find((item) => item.data.files.some((f) => f.path === selected));
  const next = page?.nextCursor;
  const more = !!next && Number(next) > Number(cursor ?? 1) && !!page?.files.length;
  if (selected && !current && more) setPages(loaded);
  const files = loaded
    .flatMap((p) => p.data.files)
    .filter((f) => f.path.toLowerCase().includes(filter.toLowerCase()));
  return (
    <section className="flex min-w-0 flex-col gap-2 p-3 text-caption">
      <Input
        aria-label={t('filter')}
        placeholder={t('filter')}
        value={filter}
        onChange={(e) => setFilter(e.currentTarget.value)}
      />
      <div className="max-h-52 overflow-y-auto">
        {files.map((file) => {
          const key = JSON.stringify([detail.viewer, detail.baseSha, detail.headSha, file.path]);
          return (
            <div
              ref={selected === file.path ? revealSelection : undefined}
              className="flex min-w-0 items-center gap-1 tabular-nums"
              key={key}
            >
              <Checkbox
                iconOnly
                label={t('viewed', { path: file.path })}
                checked={viewed.has(key)}
                onToggle={() => {
                  const next = new Set(viewed);
                  if (!next.delete(key)) next.add(key);
                  onViewed(next);
                }}
              />
              <Button
                variant="ghost"
                aria-label={file.path}
                aria-pressed={selected === file.path}
                className="min-w-0 flex-1 justify-start aria-pressed:bg-active"
                onClick={() => select(file.path)}
              >
                <span className="truncate font-mono">{file.path}</span>
              </Button>
              <span className={file.additions ? 'text-success' : 'text-muted-foreground'}>
                +{format.number(file.additions)}
              </span>
              <span className={file.deletions ? 'text-destructive' : 'text-muted-foreground'}>
                −{format.number(file.deletions)}
              </span>
            </div>
          );
        })}
      </div>
      {!page ? <span role="status">{t('loading')}</span> : !files.length ? t('emptyFiles') : null}
      {page?.truncated ? <TruncationNotice reason={page.reason} /> : null}
      {more ? (
        <Button variant="tertiary" onClick={() => setPages(loaded)}>
          {t('moreItems')}
        </Button>
      ) : null}
      {selected && current ? (
        <SelectedFile {...props} key={selected} path={selected} cursor={current.cursor} />
      ) : selected && page && !more ? (
        <>
          <p role="status">
            {next || page.reason === 'missing_files' ? t('incompleteFiles') : t('notChanged')}
          </p>
          {back}
        </>
      ) : null}
    </section>
  );
}
function SelectedFile(props: Props & { path: string; cursor: string | undefined }) {
  const { session, detail, path, cursor, reload, context } = props;
  const { workspaces } = useServices();
  const t = useTranslations('PrPanel');
  const read = useReading(path, cursor ?? '', () =>
    serverResult(
      workspaces?.pullRequestDiff(session.sessionId, { ...pageQuery(detail, cursor), file: path }),
    ),
  );
  if (read.state === 'loading') return <span role="status">{t('loading')}</span>;
  if (read.state === 'failed' || !samePage(detail, read.value) || read.value.file?.path !== path)
    return <ReadError reload={reload} />;
  const { file, source } = read.value;
  const side = (text: string | null, absent: boolean): FileSideView | null =>
    text !== null ? { kind: 'text', text } : absent ? { kind: 'absent' } : null;
  const before = side(file.before, file.status === 'added'),
    after = side(file.after, file.status === 'removed');
  if (file.incomplete || file.binary || !before || !after)
    return <PullRequestPatchView diff={read.value} />;
  const loadKey = JSON.stringify([
    session.sessionId,
    detail.repository,
    detail.number,
    detail.viewer,
    detail.baseSha,
    detail.headSha,
    path,
  ]);
  const diff = { path, loadKey, load: async () => ({ before, after }) };
  return source === 'local_copy' && context.matched ? (
    <LocalFile {...props} diff={diff} />
  ) : (
    <FileDiff {...diff} />
  );
}
function LocalFile({
  session,
  detail,
  context,
  runs,
  reload,
  diff,
}: {
  session: WorkSession;
  detail: PullRequestDetail;
  context: Comparison;
  runs: RunSummary[];
  reload: () => void;
  diff: {
    path: string;
    loadKey: string;
    load: () => Promise<{ before: FileSideView; after: FileSideView }>;
  };
}) {
  const { workspaces } = useServices();
  const [round, setRound] = useState(0);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const writable = !!context.identity;
  const read = useReading(diff.loadKey, String(round), async () => {
    const changes = await serverResult(
      workspaces?.changes(session.sessionId, { kind: context.review ? 'review' : 'session' }),
    );
    if (
      changes.from !== detail.comparison.remote?.baseTree ||
      changes.to !== detail.comparison.remote?.headTree
    )
      return null;
    const comments = writable ? await serverResult(workspaces?.comments(session.sessionId)) : [];
    return { changes, comments, from: changes.from, to: changes.to };
  });
  const local = read.value;
  if (!local)
    return (
      <>
        <FileDiff {...diff} />
        {read.state === 'failed' ? <ReadError reload={reload} /> : null}
      </>
    );
  const { changes, comments, from, to } = local;
  const file = changes.files.find((f) => f.path === diff.path);
  const refresh = async () => setRound((n) => n + 1);
  const mark =
    file?.provenance && file.provenance !== 'managed_agent' && file.provenance !== 'unknown' ? (
      <ChangeOriginMark provenance={file.provenance} commandWindow={file.commandWindow} />
    ) : null;
  const edit = writable && !!file;
  return (
    <>
      <FileDiff
        {...diff}
        pathMark={mark}
        comments={comments.filter((c) => c.path === diff.path && c.from === from && c.to === to)}
        {...(edit
          ? {
              keepAs: diff.loadKey,
              commentSlot: slot,
              onComment: async (comment) => {
                await serverResult(
                  workspaces?.addComment(session.sessionId, {
                    ...comment,
                    from,
                    to,
                    path: diff.path,
                  }),
                );
                await refresh();
              },
            }
          : {})}
      />
      {edit ? (
        <CommentsPanel
          session={session}
          runs={runs}
          comments={comments}
          current={changes}
          composer={<div ref={setSlot} className="empty:hidden" />}
          onChange={refresh}
        />
      ) : null}
    </>
  );
}

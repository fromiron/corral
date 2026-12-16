import type { PullRequestTimeline } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { READ_TIME } from '../PullRequestLineage.tsx';
import { useReading } from '../reading.ts';
import { serverResult } from '../workspaceReading.ts';
import { pageQuery, samePage } from './comparison.ts';
import { ReviewState, TruncationNotice } from './PullRequestMetadata.tsx';
import { type ProseProps, PullRequestProse } from './PullRequestSummaryTab.tsx';
import { ReadError } from './ReadError.tsx';

export function PullRequestTimelineTab(props: ProseProps & { reload: () => void }) {
  const { session, detail, context, reload } = props;
  const { workspaces } = useServices();
  const t = useTranslations('PrPanel'),
    p = useTranslations('PullRequests.lineage');
  const format = useFormatter();
  const [pages, setPages] = useState<PullRequestTimeline[]>([]);
  const cursor = pages.at(-1)?.nextCursor ?? undefined;
  const read = useReading('timeline', cursor ?? '', () =>
    serverResult(workspaces?.pullRequestTimeline(session.sessionId, pageQuery(detail, cursor))),
  );
  const local = useReading('decisions', '', () =>
    context.linked ? serverResult(workspaces?.decisions(session.sessionId)) : Promise.resolve([]),
  );
  const page = read.state === 'ready' ? read.value : null;
  if (read.state === 'failed' || (page && !samePage(detail, page)))
    return <ReadError reload={reload} />;
  const loaded = page ? [...pages, page] : pages;
  const threads = new Map<string, PullRequestTimeline['items']>();
  for (const item of loaded.flatMap((part) => part.items)) {
    const key = item.threadId ?? item.kind + ':' + item.id;
    const group = threads.get(key) ?? [];
    group.push(item);
    threads.set(key, group);
  }
  return (
    <div className="flex min-w-0 flex-col gap-3 p-3 text-caption [overflow-wrap:anywhere]">
      {local.state === 'failed' ? <ReadError reload={reload} /> : null}
      {local.value?.length ? (
        <section className="rounded-xl border border-border bg-surface-3 p-3">
          <strong>{t('decisions')}</strong>
          {local.value.map((d) => (
            <div key={d.decisionId}>
              {p(`decision.${d.decision}`)} · {format.dateTime(new Date(d.createdAt), READ_TIME)}{' '}
              {d.stale ? t('stale') : null}
              <p>{d.note}</p>
            </div>
          ))}
        </section>
      ) : null}
      {[...threads].map(([key, items]) => (
        <section
          key={key}
          className="divide-y divide-border rounded-xl border border-border bg-surface-3 px-3"
        >
          {items.map((item) => (
            <article className="py-2" key={item.kind + item.id}>
              <div className="mb-2 flex flex-wrap items-center gap-2 text-muted-foreground">
                <strong className="text-foreground">{item.author}</strong>
                <span>{t(item.kind)}</span>
                {item.reviewState &&
                !(
                  item.kind === 'review_comment' &&
                  item.reviewState.trim().toLowerCase() === 'commented'
                ) ? (
                  <span>
                    <ReviewState state={item.reviewState} />
                  </span>
                ) : null}
                <a
                  href={item.url.startsWith('https://') ? item.url : undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="focus-ring text-emphasis hover:underline"
                >
                  {format.dateTime(new Date(item.createdAt), READ_TIME)}
                </a>
                {item.path ? (
                  <code>
                    {item.path}
                    {item.line ? `:${item.line}` : null}
                  </code>
                ) : null}
              </div>
              <PullRequestProse {...props} text={item.body} />
            </article>
          ))}
        </section>
      ))}
      {!page ? (
        <span role="status">{t('loading')}</span>
      ) : !threads.size ? (
        t('emptyTimeline')
      ) : null}
      {page?.truncated ? <TruncationNotice reason={page.reason} /> : null}
      {page?.nextCursor ? (
        <Button variant="tertiary" onClick={() => setPages(loaded)}>
          {t('moreItems')}
        </Button>
      ) : null}
    </div>
  );
}

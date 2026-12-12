import type { CriteriaMatrixBlock, MeetingCriteriaSource } from '@corral/contracts';
import { Button, Tooltip } from '@corral/react/components';
import { MessageSquare } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';

export function MeetingCriterion({
  row,
  source,
  compact = false,
}: {
  row: CriteriaMatrixBlock['rows'][number];
  source: MeetingCriteriaSource;
  compact?: boolean;
}) {
  const t = useTranslations('ProofBrief.criteria');
  const tc = useTranslations('Criteria');
  const origin = source.items.find((item) => item.itemId === row.meetingItemId);
  if (!origin) return null;
  const dissent = row.meetingDissentCardIds?.length ?? 0;
  const firstDissent = row.meetingDissentCardIds?.[0];
  const title = source.title || tc('untitled');
  const open = t('openMeeting', { n: row.index });
  const link = (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: source.sessionId }}
      search={firstDissent ? { card: firstDissent } : { item: origin.itemId }}
    />
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {source.deleted ? (
        <span className="break-words text-caption text-muted-foreground">
          {[
            tc('decisionDeleted', { title }),
            ...(dissent ? [t('dissent', { count: dissent })] : []),
          ].join(' · ')}
        </span>
      ) : compact && !dissent ? (
        <Tooltip content={open}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={open}
            data-meeting={origin.itemId}
            render={link}
          >
            <MessageSquare aria-hidden />
          </Button>
        </Tooltip>
      ) : (
        <Button
          variant="ghost"
          className="h-auto min-w-0 max-w-full justify-start px-1 py-1 text-caption"
          data-meeting={origin.itemId}
          render={link}
        >
          <MessageSquare aria-hidden />
          <span className="sr-only">{open} </span>
          {!compact ? <span className="min-w-0 truncate">{tc('decision', { title })}</span> : null}
          {dissent ? t('dissent', { count: dissent }) : null}
        </Button>
      )}
      {origin.original !== undefined ? (
        <details className="max-w-full text-caption">
          <summary className="cursor-pointer rounded-sm py-1 text-warning">{tc('changed')}</summary>
          <p className="m-0 whitespace-normal py-1 text-left text-muted-foreground [overflow-wrap:anywhere]">
            {tc('handedOffText', { text: origin.original })}
          </p>
        </details>
      ) : null}
    </div>
  );
}

import type { PullRequestLineage, PullRequestStackLayer } from '@corral/contracts';
import {
  Badge,
  Button,
  cn,
  focusRing,
  fontWeights,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  shortTree,
  Tooltip,
} from '@corral/react/components';
import { ExternalLink } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

export const READ_TIME = { dateStyle: 'medium', timeStyle: 'short' } as const;
const NOTE = 'max-w-72 [overflow-wrap:anywhere]';
const strong = { fontVariationSettings: fontWeights.semibold };

function Unknown() {
  const t = useTranslations('PullRequests.lineage');
  return (
    <>
      <span aria-hidden>?</span>
      <span className="sr-only">{t('unknown')}</span>
    </>
  );
}

const Arrow = () => (
  <span aria-hidden className="text-muted-foreground">
    ←
  </span>
);

type OpenLayer = { onOpen?: ((number: number) => void) | undefined };
function Layer({
  layer,
  time,
  onOpen,
}: { layer: PullRequestStackLayer; time: string } & OpenLayer) {
  const t = useTranslations('PullRequests.lineage');
  const { pr, session } = layer;
  const name = pr
    ? `#${pr.number}`
    : layer.commits === null
      ? layer.branch
      : t('commits', { count: layer.commits });
  if (layer.current)
    return (
      <span
        aria-current="true"
        data-lineage-layer="current"
        className={pr || layer.commits !== null ? 'text-foreground' : 'font-mono text-foreground'}
        style={strong}
      >
        {name}
      </span>
    );
  const detail = pr
    ? t.rich('pr', {
        branch: layer.branch,
        commit: pr.headSha ? shortTree(pr.headSha) : '?',
        time,
        read: (chunks) => <span className="whitespace-nowrap">{chunks}</span>,
      })
    : layer.branch;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {pr && onOpen ? (
        <Button size="compact" variant="ghost" onClick={() => onOpen(pr.number)}>
          {name}
        </Button>
      ) : null}
      {pr ? (
        <Tooltip content={detail} className={NOTE}>
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            data-lineage-layer={pr.number}
            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            {onOpen ? <ExternalLink size={12} aria-hidden /> : name}
            <span className="sr-only"> {detail}</span>
          </a>
        </Tooltip>
      ) : (
        <span className="font-mono">{name}</span>
      )}
      {session ? (
        <>
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId: session.sessionId }}
            aria-label={t('openSession', { title: session.title })}
            data-lineage-session={session.sessionId}
            className="min-w-0 max-w-40 truncate underline-offset-2 hover:text-foreground hover:underline"
          >
            {session.title}
          </Link>
          {session.decision ? (
            <span
              data-lineage-decision={session.decision.decision}
              className={
                session.decision.stale
                  ? undefined
                  : session.decision.decision === 'approved'
                    ? 'text-success'
                    : 'text-warning'
              }
            >
              {t(`decision.${session.decision.decision}`)}
              {session.decision.stale ? ` · ${t('stale')}` : null}
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  );
}

function LineageReason({ status, reason }: { status: string; reason: string }) {
  const t = useTranslations('PullRequests.lineage');
  const described = useId();
  return (
    <>
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={200}
          aria-describedby={described}
          data-lineage-status={status}
          render={<button type="button" className={cn('shrink-0 rounded-sm', focusRing)} />}
        >
          <Badge className="border border-border" style={{ backgroundColor: 'transparent' }}>
            {t(`status.${status}`)}
          </Badge>
        </PopoverTrigger>
        <PopoverPopup
          surface="tooltip"
          side="bottom"
          align="start"
          initialFocus={false}
          finalFocus={false}
          className={NOTE}
          data-lineage-reason=""
        >
          {reason}
        </PopoverPopup>
      </Popover>
      <span id={described} hidden>
        {reason}
      </span>
    </>
  );
}

export function LineageRail({ lineage, onOpen }: { lineage: PullRequestLineage } & OpenLayer) {
  const t = useTranslations('PullRequests.lineage');
  const format = useFormatter();
  const { stack } = lineage;
  const time = format.dateTime(new Date(stack.observedAt), READ_TIME);
  const reason =
    stack.status === 'linear'
      ? null
      : t(`reason.${stack.status}`, { root: stack.root ?? t('unknown') });
  return (
    <div
      data-pull-request-lineage={stack.status}
      className="flex min-w-0 basis-full flex-wrap items-baseline gap-x-2 gap-y-1"
    >
      {stack.position !== null && stack.total !== null ? (
        <Badge data-lineage-position="" className="tabular-nums">
          <span aria-hidden>
            {stack.position}/{stack.total}
          </span>
          <span className="sr-only">
            {t('position', { position: stack.position, total: stack.total })}
          </span>
        </Badge>
      ) : reason ? (
        <LineageReason status={stack.status} reason={reason} />
      ) : null}
      <ol
        aria-label={t('label')}
        className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-x-1.5 gap-y-1 p-0"
      >
        {stack.openBelow && stack.root !== null ? (
          <li className="inline-flex items-center gap-1.5">
            <Unknown />
            <Arrow />
          </li>
        ) : null}
        <li className="min-w-0 font-mono [overflow-wrap:anywhere]">{stack.root ?? <Unknown />}</li>
        {stack.layers.map((layer) => (
          <li key={layer.branch} className="inline-flex min-w-0 items-center gap-1.5">
            <Arrow />
            <Layer layer={layer} time={time} onOpen={onOpen} />
          </li>
        ))}
        {stack.openAbove ? (
          <li className="inline-flex items-center gap-1.5">
            <Arrow />
            <Unknown />
          </li>
        ) : null}
      </ol>
    </div>
  );
}

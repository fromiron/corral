import type { CommandError } from '@corral/contracts';
import type { SessionEntry, SessionEntryDismissal } from '@corral/core';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  MetaDot,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SizeScope,
} from '@corral/react/components';
import { ArrowUpRight } from '@corral/react/icons';
import { isValidElement, type ReactNode, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { editRequest, RefusalActions, RefusalOwner } from '../RefusalHelp.tsx';
import { refusalKind } from '../refusal.ts';
import { openAdvisorControl } from './composer/AdvisorControl.tsx';
import { entryKind, type SteerMeta } from './entryMeta.ts';

// The always-shown end of a sent message's meta line: what became of it, on one line. Text
// that does not fit is cut with its whole words in the title; buttons never wrap or shrink.

const Text = ({ children, danger = false }: { children: string; danger?: boolean }) => (
  <span className={`min-w-0 truncate ${danger ? 'text-danger' : ''}`} title={children}>
    {children}
  </span>
);
/**
 * The line's buttons are the kit's smallest quiet button. Their padding is taken back by an
 * equal negative margin, so their words sit where plain words would: the same space on both
 * sides of a dot, and the line's last word at its inner edge whether it is a button or not.
 */
export const LINE_BUTTON = '-mx-1 shrink-0 px-1';
/** A line button that gives way first: its label is cut, with its whole words in the title. */
const SHRINKS = '-mx-1 min-w-0 shrink justify-start px-1 [&_span]:min-w-0 [&_span]:truncate';

export function EntryStatus({
  sessionId,
  entry,
  steer,
  sourceShown = false,
  resendDropped,
  canResend,
  onResend,
  onViewRun,
}: {
  sessionId: string;
  entry: SessionEntry;
  /** An instruction's line; null for a new or next request. */
  steer: SteerMeta | null;
  /** A carried request's source message is in the conversation and says it was carried. */
  sourceShown?: boolean;
  resendDropped?: SessionEntryDismissal | undefined;
  canResend: boolean;
  onResend: () => void;
  onViewRun?: (() => void) | undefined;
}) {
  const t = useTranslations('Sessions');
  const status = useTranslations('Status');
  const kind = entryKind(entry);
  const label = kind
    ? kind === 'scheduled'
      ? t('scheduledRequest')
      : t(`intentShort.${kind}`)
    : null;
  const parts: ReactNode[] = [];
  if (label)
    parts.push(
      <span key="kind" className="shrink-0">
        {label}
      </span>,
    );
  const refused = entry.state === 'refused' && entry.detail;
  // A request's own pencil, on this line, edits it; an instruction has none.
  if (
    entry.state === 'sent' &&
    (entry.steering?.status === 'accepted' || entry.steering?.status === 'delivered')
  ) {
    const receipt = entry.steering;
    parts.push(<Text key="queue-delivery">{status(receipt.status)}</Text>);
  } else if (refused)
    parts.push(
      <RefusalLine
        key="refusal"
        sessionId={sessionId}
        entry={entry}
        edit={entry.intent === 'steer'}
      />,
    );
  else if (entry.detail)
    parts.push(
      <Text key="detail" danger>
        {entry.detail}
      </Text>,
    );
  else if (steer) {
    const line = steerLine(steer, t, sessionId, canResend, onResend, onViewRun);
    if (line) parts.push(line);
  } else if (resendDropped)
    parts.push(
      <Text key="resend-dropped">
        {t(
          resendDropped.reason === 'removed'
            ? 'meta.resendRemoved'
            : resendDropped.reason === 'edited'
              ? 'meta.resendEdited'
              : 'meta.resendSuperseded',
        )}
      </Text>,
    );
  else if (entry.resend && entry.state === 'started')
    parts.push(<Text key="resent">{t('meta.resentStarted')}</Text>);
  else if (entry.pullRequest && entry.state === 'started')
    parts.push(<Text key="pull-request">{t('meta.pullRequestWake')}</Text>);
  else if (entry.sentFrom && entry.state === 'started')
    parts.push(<Text key="sent-from">{t('meta.sentFrom', { client: entry.sentFrom })}</Text>);
  else if (entry.carriedFrom && entry.state === 'started' && !sourceShown)
    // Carried over from an instruction sent from the run record: no source message here.
    parts.push(<Text key="carried">{t('meta.carriedStarted')}</Text>);
  return (
    <SizeScope size="compact">
      <span data-testid="entry-status" className="flex min-w-0 flex-nowrap items-center gap-1.5">
        {parts.flatMap<ReactNode>((part, index) =>
          index && isValidElement(part)
            ? [<MetaDot key={`dot-${String(part.key)}`} />, part]
            : [part],
        )}
      </span>
    </SizeScope>
  );
}

function steerLine(
  meta: SteerMeta,
  t: ReturnType<typeof useTranslations<'Sessions'>>,
  sessionId: string,
  canResend: boolean,
  onResend: () => void,
  onViewRun?: () => void,
): ReactNode {
  switch (meta.kind) {
    case 'unread':
      return null;
    case 'read':
    case 'interrupted':
      return <Text key="steer">{t(meta.kind === 'read' ? 'meta.read' : 'meta.interrupted')}</Text>;
    case 'carriedRefused':
      return <RefusalLine key="steer" sessionId={sessionId} entry={meta.carried} edit />;
    case 'unknown':
      return onViewRun ? (
        <span key="steer" className="flex min-w-0 items-center gap-1.5">
          <Text>{t('meta.unknown')}</Text>
          <MetaDot />
          <Button variant="ghost" className={LINE_BUTTON} onClick={onViewRun}>
            {t('meta.inspectDelivery')}
            <ArrowUpRight />
          </Button>
        </span>
      ) : (
        <Text key="steer">{t('meta.unknown')}</Text>
      );
    case 'notDelivered':
      return (
        <span key="steer" className="flex min-w-0 flex-nowrap items-center gap-3">
          <Text>
            {canResend
              ? t('meta.notDelivered')
              : `${t('meta.notDelivered')} · ${t('retryWhenIdle')}`}
          </Text>
          <Button
            variant="ghost"
            className={LINE_BUTTON}
            disabled={!canResend}
            aria-description={canResend ? undefined : t('retryWhenIdle')}
            onClick={onResend}
          >
            {t('meta.resend')}
          </Button>
        </span>
      );
    default:
      return <Text key="steer">{t(`meta.${meta.kind}`)}</Text>;
  }
}

/**
 * Why a request did not start, as one line: the reason in the person's words (it opens the
 * runtime's own words, code and owner) and the actions that help with that kind.
 */
function RefusalLine({
  sessionId,
  entry,
  edit,
}: {
  sessionId: string;
  entry: SessionEntry;
  /** Whether the line offers the edit; a message whose pencil edits this request does not. */
  edit: boolean;
}) {
  const t = useTranslations('Refusal');
  const message = entry.detail ?? entry.refusal?.message ?? '';
  const code = entry.refusal?.code;
  const owner: CommandError['owner'] = entry.refusal?.owner;
  const kind = refusalKind({ ...entry.refusal, message });
  const reason = t(kind);
  return (
    <span className="flex min-w-0 flex-nowrap items-center gap-3">
      <Popover>
        <PopoverTrigger
          title={reason}
          render={<Button variant="ghost" className={`${SHRINKS} text-danger hover:text-danger`} />}
        >
          <span className="block">{reason}</span>
        </PopoverTrigger>
        <PopoverPopup align="end" width="md" aria-label={t('diagnostics')}>
          <div data-testid="refusal-raw" className="flex flex-col gap-1 text-caption">
            <p className="wrap-anywhere">{message}</p>
            {code ? <code className="text-muted-foreground">{code}</code> : null}
            {owner ? <RefusalOwner owner={owner} className="text-muted-foreground" /> : null}
          </div>
        </PopoverPopup>
      </Popover>
      {entry.meetingHandoff ? null : (
        <RefusalActions
          kind={kind}
          message={message}
          owner={owner}
          sessionId={sessionId}
          quiet={LINE_BUTTON}
          // The conversation's advisor control, beside the request box under this line.
          onAdvisor={openAdvisorControl}
          // Edited as the pencil edits it: with everything it was sent with.
          onEdit={edit ? () => editRequest(entry.text, entry) : undefined}
        />
      )}
    </span>
  );
}

export function FailedStarts({ entries }: { entries: readonly SessionEntry[] }) {
  const t = useTranslations('Refusal');
  const format = useFormatter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const reasonOf = (entry: SessionEntry) =>
    t(refusalKind({ ...entry.refusal, message: entry.detail ?? entry.refusal?.message ?? '' }));
  const last = entries.at(-1);
  if (!last) return null;
  const reason = reasonOf(last);
  return (
    <div
      data-testid="failed-starts"
      className="mb-3 flex max-w-full min-w-0 flex-col items-end text-caption text-muted-foreground"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        title={reason}
        className={cn(
          'flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm hover:text-foreground',
          focusRing,
        )}
      >
        <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
        <span className="shrink-0">{t('sameNotStarted', { count: entries.length })}</span>
        <MetaDot />
        <span className="min-w-0 truncate">{reason}</span>
      </button>
      <Collapse id={id} open={open} hideWhenClosed>
        <ul className="m-0 flex list-none flex-col items-end gap-1 p-0 pt-1.5">
          {entries.map((entry) => (
            <li key={entry.entryId} className="flex min-w-0 gap-2">
              <span className="min-w-0 wrap-anywhere">{entry.detail ?? reasonOf(entry)}</span>
              <time dateTime={entry.createdAt} className="shrink-0 whitespace-nowrap">
                {format.dateTime(new Date(entry.createdAt), {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </time>
            </li>
          ))}
        </ul>
      </Collapse>
    </div>
  );
}

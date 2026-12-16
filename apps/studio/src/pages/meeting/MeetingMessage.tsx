import type { MeetingConfig, MeetingView } from '@corral/contracts';
import { ChatMessage, CopyTextButton } from '@corral/react/components';
import { useFormatter, useTranslations } from 'use-intl';
import { ImageAttachmentList } from '../../workbench/ImageAttachments.tsx';
import { MeetingRoundStatus } from '../../workbench/MeetingRoundStatus.tsx';
import { TextAttachmentList } from '../../workbench/TextAttachments.tsx';

type RoundView = MeetingView['rounds'][number];

export function MeetingMessage({
  sessionId,
  round,
  config,
  queuedBehindTeam,
}: {
  sessionId: string;
  round: RoundView;
  config: MeetingConfig;
  queuedBehindTeam?: boolean;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const format = useFormatter();
  const created = new Date(round.createdAt);
  const dated = !Number.isNaN(created.getTime());
  const day = (date: Date) => format.dateTime(date, { dateStyle: 'short' });
  const full = dated ? format.dateTime(created, { timeStyle: 'short', dateStyle: 'short' }) : '';
  const when = !dated
    ? null
    : day(created) === day(new Date())
      ? format.dateTime(created, { timeStyle: 'short' })
      : full;
  const time = when ? (
    <time dateTime={round.createdAt} title={full}>
      {when}
    </time>
  ) : undefined;
  if (round.selection?.reason === 'request_minutes')
    return (
      <p className="mb-5 flex flex-wrap items-center justify-center gap-x-2 text-caption text-muted-foreground">
        <span>{t('selection.reason.request_minutes')}</span>
        {time}
      </p>
    );
  return (
    <div className="chat-turn flex flex-col items-end gap-1">
      <ChatMessage
        from="user"
        layout={false}
        metaProps={{ 'data-chat-part': 'meta', className: 'w-max max-w-[125%]' }}
        status={
          <span className="flex min-w-0 items-center gap-2">
            {queuedBehindTeam ? (
              <span
                role="status"
                className="truncate text-muted-foreground"
                title={tb('afterCollaboration')}
              >
                {tb('afterCollaboration')}
              </span>
            ) : null}
            <MeetingRoundStatus round={round} config={config} />
          </span>
        }
        time={time}
        actions={round.message ? <CopyTextButton text={round.message} /> : undefined}
      >
        <span className="sr-only">{t('you')}</span>
        <p className="wrap-anywhere">{round.message}</p>
        {round.images?.length ? (
          <ImageAttachmentList sessionId={sessionId} images={round.images} />
        ) : null}
        {round.attachments?.length ? <TextAttachmentList attachments={round.attachments} /> : null}
      </ChatMessage>
    </div>
  );
}

import type { ImageAttachment, TextAttachment } from '@corral/contracts';
import { requestMode } from '@corral/core';
import { ChatMessage, MessageBody, Spinner } from '@corral/react/components';
import { type RefObject, useState } from 'react';
import { useTranslations } from 'use-intl';
import { ImageAttachmentList } from '../ImageAttachments.tsx';
import { reenterComposerDraft } from '../sessionDraft.ts';
import { TextAttachmentList } from '../TextAttachments.tsx';

interface OutgoingMessage {
  commandId: string;
  text: string;
  attachments?: TextAttachment[];
  images?: ImageAttachment[];
  kind: 'next' | 'steer' | 'meeting';
}

export type OnSent = (message?: OutgoingMessage) => (() => void) | undefined;

export function useOutgoingMessage(sessionId: string, recorded: (commandId: string) => boolean) {
  const [sent, setSent] = useState(0);
  const [last, setLast] = useState<{
    sessionId: string;
    commandId: string;
    message: OutgoingMessage | null;
  }>();
  const onSent: OnSent = (message) => {
    setSent((count) => count + 1);
    if (!message) return undefined;
    const outgoing = { sessionId, commandId: message.commandId, message };
    setLast(outgoing);
    return () =>
      setLast((current) => (current === outgoing ? { ...current, message: null } : current));
  };
  const here = last?.sessionId === sessionId ? last : null;
  const outgoing = here?.message && !recorded(here.commandId) ? here.message : null;
  if (here?.message && !outgoing) setLast({ ...here, message: null });
  return { sent, onSent, outgoing, commandId: here?.commandId };
}

export function useSendPreview(
  sessionId: string,
  text: string,
  revision: RefObject<number>,
  onSent?: OnSent,
) {
  const [hidden, setHidden] = useState<string>();
  if (hidden !== undefined && hidden !== text) setHidden(undefined);
  const onEdit = (value: string) => {
    if (hidden !== value) return;
    revision.current = reenterComposerDraft(sessionId, revision.current);
    setHidden(undefined);
  };
  const preview = (message?: OutgoingMessage) => {
    const retract = onSent?.(message);
    if (message && retract) setHidden(text);
    return (accepted: boolean) => {
      if (!accepted) retract?.();
      setHidden(undefined);
    };
  };
  return { preview, onEdit, visibleText: hidden === text ? '' : text };
}

export function OutgoingBubble({
  sessionId,
  message,
  label,
}: {
  sessionId?: string;
  message: Omit<OutgoingMessage, 'commandId'>;
  label?: string;
}) {
  const t = useTranslations('Composer');
  const { text, images, attachments, kind } = message;
  const mode = kind === 'next' && requestMode(text);
  const status = label ?? t('sendingMessage');
  return (
    <div className="chat-turn flex flex-col items-end">
      <ChatMessage
        from="user"
        layout={false}
        status={
          <span role="status" className="inline-flex items-center gap-1.5 text-emphasis">
            <Spinner />
            {status}
          </span>
        }
        metaProps={{ 'data-chat-part': 'meta', className: 'min-h-7' }}
      >
        {kind === 'meeting' ? (
          <p className="wrap-anywhere">{text}</p>
        ) : (
          <MessageBody text={mode ? text.slice(mode.length + 1).trimStart() : text} copy={false} />
        )}
        {sessionId && images?.length ? (
          <ImageAttachmentList sessionId={sessionId} images={images} />
        ) : null}
        {attachments?.length ? <TextAttachmentList attachments={attachments} /> : null}
      </ChatMessage>
    </div>
  );
}

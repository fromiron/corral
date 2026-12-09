import type { BranchDraftTurn, ConversationBranchDraft } from '@corral/contracts';
import { Button, ChatMessage, CopyTextButton, MessageBody } from '@corral/react/components';
import { GitBranch } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { BranchDraftAction } from './BranchDraftAction.tsx';
import { useBranchSource } from './branchData.ts';
import { ImageAttachmentList } from './ImageAttachments.tsx';
import { TextAttachmentList } from './TextAttachments.tsx';

export function BranchDraftOrigin({ draft }: { draft: ConversationBranchDraft }) {
  const t = useTranslations('ConversationBranch');
  const shared = useTranslations('MessageBranch');
  const source = useBranchSource(draft.sourceSessionId, draft.anchor.runId).value;
  const number = source?.number;
  const point =
    draft.anchor.kind === 'request'
      ? number
        ? t('beforeNumber', { number })
        : t('before')
      : number
        ? t('throughNumber', { number })
        : t('through');
  return (
    <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
      <GitBranch aria-hidden="true" className="size-4" />
      {source?.title ? (
        <Button
          size="compact"
          variant="ghost"
          render={<Link to="/sessions/$sessionId" params={{ sessionId: draft.sourceSessionId }} />}
        >
          {source.title}
        </Button>
      ) : null}
      <span>{point}</span>
      <span aria-hidden="true">·</span>
      <span>
        {draft.files.source === 'none'
          ? t('noFiles')
          : shared(draft.files.kind === 'checkpoint' ? 'then.label' : 'now.label')}
      </span>
    </div>
  );
}

export function BranchHistoryTurn({
  turn,
  sessionId,
}: {
  turn: BranchDraftTurn;
  sessionId: string;
}) {
  const attachments = turn.references.filter((ref) => ref.kind === 'text_attachment');
  const images = turn.references.filter((ref) => ref.kind === 'image_attachment');
  return (
    <article className="chat-turn flex flex-col gap-2">
      <ChatMessage
        from="user"
        layout={false}
        actions={
          <>
            <CopyTextButton text={turn.request} />
            <BranchDraftAction
              sessionId={sessionId}
              anchor={{ kind: 'request', runId: turn.runId }}
            />
          </>
        }
      >
        <MessageBody text={turn.request} copy={false} />
        {attachments.length ? <TextAttachmentList attachments={attachments} /> : null}
        {images.length ? <ImageAttachmentList sessionId={sessionId} images={images} /> : null}
      </ChatMessage>
      {turn.answer !== null ? (
        <ChatMessage
          from="assistant"
          layout={false}
          actions={
            <>
              <CopyTextButton text={turn.answer} />
              {turn.artifactVersionId ? (
                <BranchDraftAction
                  sessionId={sessionId}
                  anchor={{
                    kind: 'answer',
                    runId: turn.runId,
                    artifactVersionId: turn.artifactVersionId,
                  }}
                />
              ) : null}
            </>
          }
        >
          <MessageBody text={turn.answer} markdown size="chat" copy={false} />
        </ChatMessage>
      ) : null}
    </article>
  );
}

import { type TextAttachment, textAttachmentKey } from '@corral/contracts';
import type { SessionIntent } from '@corral/core';
import { Button } from '@corral/react/components';
import { X } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import type { ReactNode, RefObject } from 'react';
import { useTranslations } from 'use-intl';
import { rememberDemoOrigin } from '../../../demo/navigation.ts';
import { NoteChips } from '../../browser/NoteChips.tsx';
import { isNote, noteImages } from '../../browser/noteChips.ts';
import { ComposerSurface } from '../../ComposerSurface.tsx';
import { type MentionItem, mentionLabel } from '../../composerMenu.ts';
import { SourceAttachments } from '../../context/SourceAttachments.tsx';
import type { Intake } from '../../fileDrop.ts';
import { useSettingsNavigation } from '../../navigation.ts';
import { RefusalHelp } from '../../RefusalHelp.tsx';
import { refusalKind } from '../../refusal.ts';
import { TerminalWriterNotice } from '../../TerminalWriterNotice.tsx';
import { requestTextCount, START_ITEMS_MAX, startItemsOver } from './availability.ts';
import { ComposerAttachments } from './ComposerAttachments.tsx';
import type { Refusal } from './send.ts';
import type { ComposerDraftState } from './useComposerDraft.ts';

// What sits inside the input surface above the text: why sending is held, the references and
// attachments the request carries, and where it goes.

/** Connect the models, or try the demo instead. */
function ConnectModels({
  testId,
  title,
  connectRef,
}: {
  testId: string;
  title: string;
  connectRef?: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const navigation = useSettingsNavigation();
  return (
    <ComposerSurface.Notice data-testid={testId} status="warning" contrast="high" title={title}>
      <Button ref={connectRef} render={<Link {...navigation.link('models')} />}>
        {tc('models.connect')}
      </Button>
      <Button
        variant="tertiary"
        render={<a href="/demo" />}
        onClick={(event) => {
          if (
            !event.defaultPrevented &&
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          )
            rememberDemoOrigin();
        }}
      >
        {t('tryDemo')}
      </Button>
    </ComposerSurface.Notice>
  );
}

export function ComposerNotices({
  sessionId,
  intent,
  blockedModel,
  modelRead,
  connectRef,
  refusal,
  prepareActions,
  onRetry,
  onAdvisor,
  missingChipCount,
  chips,
  missing,
  onRemoveChip,
  draft,
  imageFiles,
  textFiles,
  intake,
  dropping,
  busy,
  destinationId,
  destination,
  advice,
}: {
  sessionId: string;
  intent: SessionIntent;
  /** The auto model that is not connected; null when it is. */
  blockedModel: string | null;
  modelRead?: ReactNode;
  connectRef?: RefObject<HTMLButtonElement | null>;
  refusal: Refusal | null;
  prepareActions?: ReactNode;
  onRetry: () => void;
  /** Opens the advisor control, after a refusal of the advisor's model. */
  onAdvisor?: () => void;
  missingChipCount: number;
  /** The references the text names; a gone one is struck through. */
  chips: MentionItem[];
  missing: Set<string>;
  onRemoveChip: (item: MentionItem) => void;
  /** The draft's images and text attachments. */
  draft: Pick<
    ComposerDraftState,
    | 'attachmentEpoch'
    | 'images'
    | 'setImages'
    | 'setImagesBusy'
    | 'attachments'
    | 'setAttachments'
    | 'setAttachmentsBusy'
    | 'attachmentsBusy'
    | 'imagesBusy'
    | 'references'
    | 'skill'
    | 'setSkill'
    | 'text'
  >;
  imageFiles: RefObject<HTMLInputElement | null>;
  textFiles: RefObject<HTMLInputElement | null>;
  intake: RefObject<Intake | null>;
  dropping: boolean;
  busy: boolean;
  destinationId: string;
  destination: string;
  advice?: ReactNode;
}) {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const tr = useTranslations('Refusal');
  const { attachmentEpoch, images, attachments, attachmentsBusy } = draft;
  // Collected page notes are chips of their own, each holding its screenshot: the plain rows
  // show the rest, and a change there keeps them.
  const shots = noteImages(attachments, images);
  const plainImages = images.filter((image) => !shots.includes(image));
  const isCapture = (item: TextAttachment) => !isNote(item) && Boolean(item.provenance);
  const captures = attachments.filter(isCapture);
  const files = attachments.filter((item) => !isNote(item) && !item.provenance);
  const changeCaptures = (next: TextAttachment[]) => {
    let at = 0;
    const kept = new Set(next.map(textAttachmentKey));
    draft.setAttachments(
      next.length === captures.length
        ? attachments.map((item) => (isCapture(item) ? (next[at++] ?? item) : item))
        : attachments.filter((item) => !isCapture(item) || kept.has(textAttachmentKey(item))),
    );
  };
  const overLimit = startItemsOver(intent, draft);
  const count = requestTextCount(intent, draft.text);
  return (
    <>
      {intent !== 'steer' ? <TerminalWriterNotice sessionId={sessionId} /> : null}
      {modelRead}
      {blockedModel !== null ? (
        <ConnectModels
          testId="models-not-ready"
          connectRef={connectRef}
          title={t('modelNotReady', { model: blockedModel })}
        />
      ) : null}
      {refusal?.withdrawal || refusal?.network ? (
        <ComposerSurface.Notice
          status="warning"
          contrast="high"
          role="alert"
          data-testid="refusal"
          data-kind={refusal.withdrawal ? 'withdrawal' : 'network'}
          title={t(refusal.withdrawal ? 'queueCancelUnknown' : 'requestUnknown')}
          details={
            <>
              {refusal.volatile ? <p>{t('recoveryUnavailable')}</p> : null}
              {refusal.message ? (
                <details className="text-caption">
                  <summary>{tr('diagnostics')}</summary>
                  <p>{refusal.message}</p>
                </details>
              ) : null}
            </>
          }
        >
          <Button
            size="row"
            className="min-h-7 max-w-full justify-center px-3 wrap-anywhere @max-sm/banner:px-2"
            disabled={busy}
            onClick={onRetry}
          >
            {t(refusal.withdrawal ? 'checkCancellation' : 'checkRequest')}
          </Button>
        </ComposerSurface.Notice>
      ) : refusal?.field === 'advisor' ? (
        <RefusalHelp
          sessionId={sessionId}
          message={refusal.message}
          code={refusal.code}
          reason="advisor_model"
          onAdvisor={onAdvisor}
        />
      ) : refusal?.field ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {refusal.field === 'reviewer' || refusal.field === 'model' ? (
            <ConnectModels testId="connect-required-model" title={refusal.message} />
          ) : (
            <p role="alert" className="text-caption text-warning">
              {refusal.message}
            </p>
          )}
          {prepareActions}
        </div>
      ) : refusal?.recorded ? (
        // Said once, on the refused message's meta line; told here to assistive tech alone.
        <p role="alert" data-testid="refusal-said" className="sr-only">
          {tr(refusalKind(refusal))}
        </p>
      ) : refusal ? (
        <RefusalHelp
          sessionId={sessionId}
          message={refusal.message}
          code={refusal.code}
          owner={refusal.owner}
          reason={refusal.reason}
          onRetry={onRetry}
          onAdvisor={onAdvisor}
        />
      ) : null}
      {overLimit > 0 ? (
        <p role="alert" data-testid="start-items-limit" className="text-caption text-destructive">
          {tc('tooManyItems', { max: START_ITEMS_MAX, over: overLimit })}
        </p>
      ) : null}
      {count ? (
        <p
          data-testid="request-text-count"
          {...(count.over ? { role: 'status' } : {})}
          className={`text-caption tabular-nums ${count.over ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {count.over ? tc('textOver', count) : tc('textCount', count)}
        </p>
      ) : null}
      {missingChipCount ? (
        <p role="alert" className="text-caption text-destructive">
          {tc('missingReferences', { count: missingChipCount })}
        </p>
      ) : null}
      {chips.length || draft.skill ? (
        <ul aria-label={tc('references')} className="flex flex-wrap gap-1">
          {[
            ...(draft.skill ? [{ id: 'skill', label: draft.skill.name, reference: null }] : []),
            ...chips.map((item) => ({ id: item.id, label: mentionLabel(item), reference: item })),
          ].map(({ id, label, reference }) => (
            <li
              key={id}
              data-missing={missing.has(id) || undefined}
              className={`flex max-w-full items-center gap-1 rounded-lg py-0.5 pr-0.5 pl-2 text-caption ${missing.has(id) ? 'bg-destructive/10 text-destructive line-through' : 'bg-hover'}`}
            >
              <span className="truncate font-mono" title={label}>
                {label}
              </span>
              {missing.has(id) ? <span className="sr-only">{tc('referenceGone')}</span> : null}
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={
                  reference ? tc('removeReference', { label }) : tc('removeSkill', { name: label })
                }
                onClick={() => (reference ? onRemoveChip(reference) : draft.setSkill(undefined))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <NoteChips
        sessionId={sessionId}
        attachments={attachments}
        images={images}
        // While an image uploads its row holds the draft's images: a removal waits for it.
        disabled={busy || attachmentsBusy || draft.imagesBusy}
        onChange={(next) => {
          draft.setAttachments(next.attachments);
          draft.setImages(next.images);
        }}
      />
      <ComposerAttachments
        epoch={attachmentEpoch}
        sessionId={sessionId}
        images={plainImages}
        heldImages={shots.length}
        attachments={attachments}
        files={files}
        disabled={busy}
        dropping={dropping}
        intake={intake}
        imageFiles={imageFiles}
        textFiles={textFiles}
        onImages={(next) => draft.setImages([...next, ...shots])}
        onAttachments={draft.setAttachments}
        onImagesBusy={draft.setImagesBusy}
        onAttachmentsBusy={draft.setAttachmentsBusy}
        advice={
          refusal ||
          blockedModel !== null ||
          modelRead ||
          overLimit ||
          count?.over ||
          missingChipCount
            ? null
            : advice
        }
      >
        <SourceAttachments
          sessionId={sessionId}
          value={captures}
          onChange={changeCaptures}
          disabled={busy || attachmentsBusy}
        />
      </ComposerAttachments>
      {/* Where Send goes, for assistive tech: the tool line's target and keys show it. */}
      <p id={destinationId} data-testid="composer-destination" className="sr-only">
        {destination}
      </p>
    </>
  );
}

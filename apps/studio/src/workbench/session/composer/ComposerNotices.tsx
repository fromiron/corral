import type { SessionIntent } from '@corral/core';
import { Banner, BannerActions, BannerTitle, Button } from '@corral/react/components';
import { X } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import type { RefObject } from 'react';
import { useTranslations } from 'use-intl';
import { NoteChips } from '../../browser/NoteChips.tsx';
import { isNote, noteImages } from '../../browser/noteChips.ts';
import type { Blocked, SendChoice } from '../../composerIntent.ts';
import { type MentionItem, mentionLabel } from '../../composerMenu.ts';
import { SourceAttachments } from '../../context/SourceAttachments.tsx';
import { ImageAttachmentPicker } from '../../ImageAttachments.tsx';
import { useSettingsNavigation } from '../../navigation.ts';
import { RefusalHelp } from '../../RefusalHelp.tsx';
import { refusalKind } from '../../refusal.ts';
import { TerminalWriterNotice } from '../../TerminalWriterNotice.tsx';
import { TextAttachmentPicker } from '../../TextAttachments.tsx';
import type { RoleModel } from '../../useModels.ts';
import { requestTextCount, START_ITEMS_MAX, startItemsOver } from './availability.ts';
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
    <Banner data-testid={testId} status="warning" contrast="high">
      <BannerTitle>{title}</BannerTitle>
      <BannerActions>
        <Button ref={connectRef} render={<Link {...navigation.link('models')} />}>
          {tc('models.connect')}
        </Button>
        <Button variant="tertiary" render={<a href="/demo" target="_blank" rel="noreferrer" />}>
          {t('tryDemo')}
        </Button>
      </BannerActions>
    </Banner>
  );
}

export function ComposerNotices({
  sessionId,
  intent,
  blocked,
  onChooseIntent,
  notReady,
  autoBlockedModel,
  connectRef,
  missingTeam,
  refusal,
  onRetry,
  onAdvisor,
  missingChipCount,
  chips,
  missing,
  onRemoveChip,
  draft,
  imageFiles,
  textFiles,
  busy,
  destinationId,
  destination,
}: {
  sessionId: string;
  intent: SessionIntent;
  blocked: Blocked;
  onChooseIntent: (value: SendChoice) => void;
  notReady: RoleModel[];
  /** The auto model that is not connected; null when it is. */
  autoBlockedModel: string | null;
  /** The banner's Connect a model, where a send held for a model takes the focus. */
  connectRef?: RefObject<HTMLButtonElement | null>;
  missingTeam: boolean;
  refusal: Refusal | null;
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
    | 'text'
  >;
  imageFiles: RefObject<HTMLInputElement | null>;
  textFiles: RefObject<HTMLInputElement | null>;
  busy: boolean;
  destinationId: string;
  destination: string;
}) {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const tr = useTranslations('Refusal');
  const { attachmentEpoch, images, attachments, attachmentsBusy } = draft;
  // Collected page notes are chips of their own, each holding its screenshot: the plain rows
  // show the rest, and a change there keeps them.
  const notes = attachments.filter(isNote);
  const shots = noteImages(attachments, images);
  const plainImages = images.filter((image) => !shots.includes(image));
  const plainAttachments = attachments.filter((item) => !isNote(item));
  const overLimit = startItemsOver(intent, draft);
  const count = requestTextCount(intent, draft.text);
  return (
    <>
      {intent !== 'steer' ? <TerminalWriterNotice sessionId={sessionId} /> : null}
      {blocked ? (
        // A fixed target that cannot take its instruction: the person picks another target in
        // the tool line, or sends this as a next request; it never goes elsewhere by itself.
        <Banner data-testid="intent-blocked" status="warning" contrast="high">
          <BannerTitle>{tc(`blocked.${blocked}`)}</BannerTitle>
          <BannerActions>
            <Button variant="secondary" onClick={() => onChooseIntent('queue')}>
              {tc('switchTo.next')}
            </Button>
          </BannerActions>
        </Banner>
      ) : null}
      {notReady.length ? (
        <ConnectModels
          testId="models-not-ready"
          connectRef={connectRef}
          title={tc('models.notReady', {
            roles: notReady.map((r) => `${r.name} (${r.profileId})`).join(', '),
          })}
        />
      ) : null}
      {autoBlockedModel !== null ? (
        <ConnectModels
          testId="models-not-ready"
          connectRef={connectRef}
          title={t('autoNotReady', { model: autoBlockedModel })}
        />
      ) : null}
      {missingTeam && intent === 'next' ? (
        <p role="alert" data-testid="selected-team-missing" className="text-caption text-warning">
          {t('selectedTeamMissing')}
        </p>
      ) : null}
      {refusal?.recorded ? (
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
          network={refusal.network}
          onRetry={onRetry}
          onAdvisor={onAdvisor}
        />
      ) : null}
      {overLimit > 0 ? (
        <p role="alert" data-testid="start-items-limit" className="text-caption text-danger">
          {tc('tooManyItems', { max: START_ITEMS_MAX, over: overLimit })}
        </p>
      ) : null}
      {count ? (
        <p
          data-testid="request-text-count"
          {...(count.over ? { role: 'status' } : {})}
          className={`text-caption tabular-nums ${count.over ? 'text-danger' : 'text-muted-foreground'}`}
        >
          {count.over ? tc('textOver', count) : tc('textCount', count)}
        </p>
      ) : null}
      {missingChipCount ? (
        <p role="alert" className="text-caption text-danger">
          {tc('missingReferences', { count: missingChipCount })}
        </p>
      ) : null}
      {chips.length ? (
        <ul aria-label={tc('references')} className="flex flex-wrap gap-1">
          {chips.map((item) => (
            <li
              key={item.id}
              data-missing={missing.has(item.id) || undefined}
              className={`flex max-w-full items-center gap-1 rounded-lg py-0.5 pr-0.5 pl-2 text-caption ${missing.has(item.id) ? 'bg-danger/10 text-danger line-through' : 'bg-subtle'}`}
            >
              <span className="truncate font-mono" title={mentionLabel(item)}>
                {mentionLabel(item)}
              </span>
              {missing.has(item.id) ? <span className="sr-only">{tc('referenceGone')}</span> : null}
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={tc('removeReference', { label: mentionLabel(item) })}
                onClick={() => onRemoveChip(item)}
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
      <ImageAttachmentPicker
        key={`images:${attachmentEpoch}`}
        inputRef={imageFiles}
        // Images can be added while a run goes: a next request takes them, a join leaves them
        // in the box (features/composer-flow.md "합류 대상").
        sessionId={sessionId}
        value={plainImages}
        held={shots.length}
        onChange={(next) => draft.setImages([...next, ...shots])}
        onBusyChange={draft.setImagesBusy}
        disabled={busy}
      />
      <TextAttachmentPicker
        key={`text:${attachmentEpoch}`}
        inputRef={textFiles}
        value={attachments}
        onChange={draft.setAttachments}
        onLoading={draft.setAttachmentsBusy}
        disabled={busy}
        // Text attachments ride every send (features/composer-flow.md "합류 대상").
        enabled
        hideList
      />
      <SourceAttachments
        value={plainAttachments}
        onChange={(next) => draft.setAttachments([...next, ...notes])}
        disabled={busy || attachmentsBusy}
      />
      {/* Where Send goes, for assistive tech: the tool line's target and keys show it. */}
      <p id={destinationId} data-testid="composer-destination" className="sr-only">
        {destination}
      </p>
    </>
  );
}

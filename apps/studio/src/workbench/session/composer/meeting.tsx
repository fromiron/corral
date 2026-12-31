import {
  IMAGE_MAX_COUNT,
  type MeetingConfig,
  type MeetingRoundRequest,
  type MeetingView,
  type QueuedMeetingMessage,
  SECRETARY_ID,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import {
  type MeetingResult,
  REQUEST_TEXT_MAX,
  typedMentions,
  withoutTypedMentions,
} from '@corral/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Textarea,
  Tooltip,
} from '@corral/react/components';
import { FileText, History, ImageIcon, Pin, Plus, X } from '@corral/react/icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { ComposerSurface } from '../../ComposerSurface.tsx';
import { pickedReferences } from '../../composerMenu.ts';
import { EarlierPinsDialog, EarlierPinsOffer } from '../../EarlierPins.tsx';
import type { FileReference } from '../../FilePanel.tsx';
import { useComposerDrop } from '../../fileDrop.ts';
import { MeetingActivity } from '../../MeetingActivity.tsx';
import { MeetingEvidencePicker } from '../../MeetingEvidence.tsx';
import { useMeetingModelLabel } from '../../MeetingParticipants.tsx';
import { activeMeetingRound } from '../../meetingActivity.ts';
import { useMeetingPeople } from '../../meetingPeople.ts';
import { usePreferences } from '../../preferences.ts';
import { usePromptSuggestion } from '../../promptSuggestion.ts';
import {
  CARRY_ANSWER,
  COMPOSER_DRAFT_SENT,
  joinCarriedAnswer,
  readComposerDraft,
  writeComposerDraft,
} from '../../sessionDraft.ts';
import { isQuote, QuoteChip, TextAttachmentPicker } from '../../TextAttachments.tsx';
import { ComposerQueue } from '../ComposerQueue.tsx';
import { type OnSent, useSendPreview } from '../OutgoingMessage.tsx';
import { ComposerAttachments } from './ComposerAttachments.tsx';
import { ComposerCard, type ComposerStop, type SendTarget } from './ComposerCard.tsx';
import { backToInput, menuOpenChange } from './focus.ts';
import { MeetingPets, usePetRoom } from './MeetingPets.tsx';
import { type MeetingMessage, useMeetingRecovery } from './meetingRecovery.ts';
import {
  type AnswerMethod,
  RecipientMenu,
  type Recipients,
  toggleRecipient,
} from './RecipientMenu.tsx';
import { useSendAdvice } from './SendAdvice.tsx';
import { useFileReference } from './useComposerDraft.ts';
import { useComposerPaste } from './useComposerPaste.tsx';

// A meeting's send target (features/composer-flow.md, the send table's meeting row): every key
// sends to the meeting, and the menu in the tool line chooses the recipients — whoever
// the meeting picks, or the chosen participants (workbench.md "회의"). The input keeps one Stop
// beside Send. The activity bar also holds the waiting message. `/` and `@` are text here;
// `@name` in the text is a mention the meeting reads.

/** An answer that is not a reply. */
export const FAILED_ANSWER = new Set(['failed', 'refused', 'interrupted', 'not_started']);

export interface MeetingComposerProps {
  projectId: string;
  view: MeetingView;
  mode: 'mock' | 'live';
  error: string;
  onReadStage?: ((roundId: string) => void) | undefined;
  reference?: FileReference | null;
  onReferenceUsed?: () => void;
  /** Stops the replies running and waiting; absent while nothing runs. */
  onStop?: (() => Promise<unknown> | undefined) | undefined;
  recoveryScope: string | null;
  checkReceipt(): Promise<MeetingView | null>;
  send(request: MeetingRoundRequest): Promise<MeetingResult | null>;
  /** The person sent. The conversation follows the end again. */
  onSent?: OnSent;
  requestMinutes(): Promise<void>;
  minutesDisabled: boolean;
  sendQueued(): Promise<MeetingResult | null>;
  dropQueued(): Promise<MeetingResult | null>;
  editQueued(message: QueuedMeetingMessage): Promise<MeetingResult | null>;
}

/** The people a message can be for: the participants, then the secretary on its own. */
function recipientsOf(
  config: MeetingConfig,
  { nameOf, faceOf }: ReturnType<typeof useMeetingPeople>,
  model?: ReturnType<typeof useMeetingModelLabel>,
) {
  const secretary = nameOf(SECRETARY_ID);
  return [
    ...config.participants.map((participant) => ({
      id: participant.participantId,
      name: participant.name,
      detail: [participant.role, model?.(participant, participant.name, true)]
        .filter(Boolean)
        .join(' · '),
      face: faceOf(participant.participantId),
    })),
    {
      id: SECRETARY_ID,
      name: secretary,
      detail: model?.(config.secretary, secretary, true) ?? undefined,
      face: faceOf(SECRETARY_ID),
    },
  ];
}

const isAlone = (config: MeetingConfig) => config.participants.length === 1;

function recipientsFor(
  config: MeetingConfig,
  value: Recipients,
  onChange: (next: Recipients) => void,
) {
  if (!isAlone(config)) return { auto: true, value, onChange };
  const only = config.participants.map((participant) => participant.participantId);
  return {
    auto: false,
    value: value === 'auto' ? only : value,
    onChange: (next: Recipients) => onChange(next.includes(SECRETARY_ID) ? next : 'auto'),
  };
}

/** A kept draft's recipients; names the meeting no longer has are dropped. */
function restoredRecipients(
  draft: ReturnType<typeof readComposerDraft>,
  config: MeetingConfig,
): Recipients {
  const known = new Set([
    ...config.participants.map((person) => person.participantId),
    SECRETARY_ID,
  ]);
  const kept = (draft.meetingMentions ?? []).filter((id) => known.has(id));
  return kept.length ? kept : 'auto';
}

/** A meeting's composer: the conversation's card with the recipients as its send target. */
export function MeetingSend({
  projectId,
  view,
  mode,
  error,
  onReadStage,
  reference = null,
  onReferenceUsed,
  onStop,
  recoveryScope,
  checkReceipt,
  send,
  onSent,
  requestMinutes,
  minutesDisabled,
  sendQueued,
  dropQueued,
  editQueued,
}: MeetingComposerProps) {
  const t = useTranslations('Meetings');
  const ts = useTranslations('Sessions');
  const tb = useTranslations('MeetingBoard');
  const tc = useTranslations('Composer');
  const serverMode = useServices().mode === 'server';
  const model = useMeetingModelLabel(mode);
  const { sendKey, promptSuggestions } = usePreferences();
  const [restored] = useState(() => readComposerDraft(view.sessionId));
  const [method, setMethod] = useState<AnswerMethod>(
    isAlone(view.config) ? 'chat' : (restored.meetingMethod ?? 'chat'),
  );
  const [verify, setVerify] = useState(!isAlone(view.config) && !!restored.meetingVerify);
  const collaboration = method !== 'together' ? null : verify ? 'verify' : 'synthesize';
  const people = useMeetingPeople(view.config);
  const [text, setText] = useState(restored.text);
  const [picked, setPicked] = useState(restored.references);
  const [recipients, setRecipients] = useState<Recipients>(() =>
    restoredRecipients(restored, view.config),
  );
  const [participantsChanged, setParticipantsChanged] = useState(
    () =>
      (restored.meetingMentions?.length ?? 0) !== (recipients === 'auto' ? 0 : recipients.length) ||
      (!!restored.meetingMethod && method === 'chat'),
  );
  const [attachments, setAttachments] = useState(restored.attachments ?? []);
  const [images, setImages] = useState(restored.images ?? []);
  const draft = useMemo(
    () => ({
      text,
      meetingMentions: recipients === 'auto' ? [] : [...recipients],
      ...(method === 'chat' ? {} : { meetingMethod: method }),
      ...(verify ? { meetingVerify: true as const } : {}),
      attachments,
      images,
      references: picked.filter((item) => pickedReferences(text, [item]).length > 0),
    }),
    [text, recipients, method, verify, attachments, images, picked],
  );
  const input = useRef<HTMLTextAreaElement>(null);
  useFileReference({ reference, input, text, write: setText, setPicked, onReferenceUsed });
  const untouched = view.rounds.length === 0;
  useEffect(() => {
    if (untouched && document.activeElement === document.body) input.current?.focus();
  }, [untouched]);
  const draftRevision = useRef(0);
  const clearingSent = useRef(false);
  useEffect(() => {
    draftRevision.current = writeComposerDraft(
      view.sessionId,
      draft,
      clearingSent.current ? { onChanged: null } : undefined,
    );
    clearingSent.current = false;
  }, [view.sessionId, draft]);
  useEffect(() => {
    const sent = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; revision: number }>).detail;
      if (detail.sessionId !== view.sessionId || detail.revision !== draftRevision.current) return;
      clearingSent.current = true;
      setText('');
      setPicked([]);
      setRecipients('auto');
      setMethod('chat');
      setVerify(false);
      setAttachments([]);
      setImages([]);
    };
    const carry = (event: Event) => {
      const answer = (event as CustomEvent<{ sessionId?: unknown; text?: unknown }>).detail;
      if (answer?.sessionId !== view.sessionId || typeof answer.text !== 'string') return;
      const carried = answer.text;
      event.preventDefault();
      setText((current) => joinCarriedAnswer(current, carried));
      requestAnimationFrame(() => {
        const box = input.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    };
    window.addEventListener(COMPOSER_DRAFT_SENT, sent);
    window.addEventListener(CARRY_ANSWER, carry);
    return () => {
      window.removeEventListener(COMPOSER_DRAFT_SENT, sent);
      window.removeEventListener(CARRY_ANSWER, carry);
    };
  }, [view.sessionId]);
  const [attachmentLoading, setAttachmentLoading] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [imagesBusy, setImagesBusy] = useState(false);
  const preparing = attachmentLoading || filesLoading || imagesBusy;
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const { preview, onEdit, visibleText } = useSendPreview(
    view.sessionId,
    text,
    draftRevision,
    onSent,
  );
  const request = useMemo<MeetingMessage>(
    () => ({
      kind: 'message',
      mode,
      text: text.trim(),
      ...(collaboration
        ? { collaboration }
        : method === 'apart'
          ? { blind: true }
          : recipients === 'auto'
            ? {}
            : { mentions: [...recipients] }),
      ...(attachments.length ? { attachments } : {}),
      ...(images.length ? { images } : {}),
    }),
    [mode, text, collaboration, method, recipients, attachments, images],
  );
  const recovery = useMeetingRecovery({
    scope: recoveryScope,
    view,
    request,
    draftRevision,
    checkReceipt,
  });
  const { notice, edited } = recovery;
  const checking = notice?.phase === 'checking';
  const missing = notice?.phase === 'missing';
  const retry = missing && !edited;
  const active = view.rounds.some((round) => round.active);
  const [sentRevision, setSentRevision] = useState<number | null>(null);
  const over = text.length - REQUEST_TEXT_MAX;
  const submit = async () => {
    if (!request.text || over > 0 || inFlight.current || preparing || checking) return;
    if (notice?.phase === 'unknown' && !edited) return recovery.check();
    const message = recovery.begin();
    inFlight.current = true;
    setSending(true);
    setParticipantsChanged(false);
    const finish = preview({ ...request, commandId: message.commandId, kind: 'meeting' });
    let accepted = false;
    try {
      const result = await send({ ...request, commandId: message.commandId });
      accepted = result?.ok === true;
      if (accepted && active && draftRevision.current === message.revision)
        setSentRevision(message.revision);
      recovery.finish(message, result);
    } finally {
      finish(accepted);
      inFlight.current = false;
      setSending(false);
    }
  };
  const latestMinutes = view.minutes?.at(-1);
  const latestSecretary = view.rounds
    .findLast((round) => round.kind === 'secretary')
    ?.answers.find((answer) => answer.participantId === SECRETARY_ID);
  const summaryFailed = Boolean(
    latestMinutes?.error || (latestSecretary && FAILED_ANSWER.has(latestSecretary.status)),
  );
  // Evidence is chosen in a dialog the add menu opens; what is chosen stays in the composer.
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const showEvidence = (open: boolean) => {
    setEvidenceOpen(open);
    // Closing ends the picker and drops its pending read, so nothing is loading any more.
    if (!open) setAttachmentLoading(false);
  };
  const held = sending || preparing;
  const cannotRequestMinutes = held || minutesDisabled;
  const { drop, dropProps } = useComposerDrop();
  const textAttachable = attachments.length < TEXT_ATTACHMENT_MAX_COUNT;
  const paste = useComposerPaste({
    intake: drop.intake,
    limit: REQUEST_TEXT_MAX,
    textAttachable,
    attachBusy: held,
    addAttachment(item) {
      if (!textAttachable) return false;
      const key = textAttachmentKey(item);
      setAttachments((items) =>
        items.length >= TEXT_ATTACHMENT_MAX_COUNT ||
        items.some((entry) => textAttachmentKey(entry) === key)
          ? items
          : [...items, item],
      );
      return true;
    },
  });
  const sources = attachments.filter((item) => item.provenance);
  const advice = useSendAdvice({ attachments });
  const imageFiles = useRef<HTMLInputElement>(null);
  const textFiles = useRef<HTMLInputElement>(null);
  // One stop at a time: pressed again while it is on its way, it sends nothing.
  const [stopping, setStopping] = useState(false);
  const stoppingNow = useRef(false);
  const stop = onStop
    ? () => {
        if (stoppingNow.current) return;
        stoppingNow.current = true;
        setStopping(true);
        const pressed = document.activeElement;
        void Promise.resolve(onStop()).finally(() => {
          stoppingNow.current = false;
          setStopping(false);
          // Stopped: the focus goes to the message box, unless the person moved it meanwhile.
          const now = document.activeElement;
          if (!now || now === document.body || now === pressed) input.current?.focus();
        });
      }
    : undefined;
  const sendStop: ComposerStop | null = stop
    ? {
        label: t('stopRound'),
        targetId: activeMeetingRound(view)?.roundId ?? view.sessionId,
        sentRevision,
        disabled: stopping,
        onStop: stop,
      }
    : null;
  const [editing, setEditing] = useState<string | null>(null);
  const queued = view.queued;
  const editingQueued = queued && editing === queued.commandId;
  const names = queued?.mentions.map((id) => people.nameOf(id)).join(', ');
  const toInput = () => backToInput(input);
  const typed = new Set(
    typedMentions(text, view.config).flatMap(({ participantId }) => participantId ?? []),
  );
  const here = new Set(recipientsOf(view.config, people, model).map(({ id }) => id));
  const called = [...new Set([...(recipients === 'auto' ? [] : recipients), ...typed])].filter(
    (id) => here.has(id),
  );
  const addressed: Recipients = called.length ? called : 'auto';
  const address = (next: Recipients) => {
    setParticipantsChanged(false);
    const kept = next === 'auto' ? [] : next;
    setText(withoutTypedMentions(text, view.config, (id) => !kept.includes(id)));
    const picked = kept.filter((id) => !typed.has(id));
    setRecipients(picked.length ? picked : 'auto');
  };
  const [docked, measured] = usePetRoom(view.config.participants.length + 1);
  const activity = (
    <MeetingActivity
      view={view}
      onReadStage={onReadStage}
      name={people.nameOf}
      stopping={stopping}
      docked={docked}
    />
  );
  const suggestion = usePromptSuggestion(
    { view },
    {
      text,
      predict: promptSuggestions && mode === 'live',
      available:
        !active &&
        !held &&
        !notice &&
        !error &&
        !attachments.length &&
        !images.length &&
        !picked.length,
    },
  );
  const meeting: SendTarget = {
    badge: null,
    meaning: t('send'),
    menu: null,
    sendDisabled: held || checking || over > 0 || !text.trim(),
    send: () => {
      void submit();
    },
  };
  return (
    <ComposerSurface.Shell>
      <MeetingPets
        ref={measured}
        view={view}
        chosen={method === 'chat' && addressed !== 'auto' ? addressed : []}
        greet={untouched}
        disabled={sending}
        activity={docked ? activity : null}
        onPress={(id) => {
          setMethod('chat');
          address(
            toggleRecipient(
              method === 'chat' && addressed !== 'auto' ? addressed : [],
              id,
              SECRETARY_ID,
            ),
          );
        }}
      />
      <div className="relative z-10">
        <ComposerCard
          label={t('message')}
          placeholder={t('placeholder')}
          suggestion={suggestion}
          inputRef={input}
          text={visibleText}
          onText={(value) => {
            onEdit(value);
            paste.onEdit();
            setText(value);
          }}
          onKeyDown={paste.onKeyDown}
          onPaste={paste.onPaste}
          {...dropProps}
          sendKey={sendKey}
          sendLabel={t('send')}
          target={meeting}
          menus={null}
          above={
            editingQueued && queued ? (
              <QueuedMessageEditor
                key={queued.commandId}
                queued={queued}
                config={view.config}
                projectId={projectId}
                edit={editQueued}
                onDone={() => setEditing(null)}
              />
            ) : queued ? (
              <ComposerQueue
                queue={{
                  message: queued,
                  recipients: names ? t('to', { names }) : '',
                  onSend: active ? undefined : () => void sendQueued(),
                  onEdit: () => setEditing(queued.commandId),
                  onRemove: () => void dropQueued(),
                }}
              />
            ) : null
          }
          settings={docked ? null : activity}
          stop={sendStop}
          notices={
            <>
              <span role="status" className="sr-only">
                {recovery.confirmed ? t('receiptConfirmed') : ''}
              </span>
              {notice ? (
                <ComposerSurface.Notice
                  role={checking ? 'status' : 'alert'}
                  status="warning"
                  contrast="high"
                  title={t(
                    checking
                      ? 'receiptChecking'
                      : missing
                        ? edited
                          ? 'receiptMissingEdited'
                          : 'receiptMissing'
                        : edited
                          ? 'receiptEdited'
                          : 'receiptUnknown',
                  )}
                  details={notice.volatile && !missing ? <p>{ts('recoveryUnavailable')}</p> : null}
                >
                  {checking || (missing && edited) ? null : (
                    <Button
                      variant="tertiary"
                      disabled={held}
                      onClick={() => {
                        toInput();
                        if (retry) void submit();
                        else recovery.check();
                      }}
                    >
                      {t(retry ? 'sendAgain' : 'checkReceipt')}
                    </Button>
                  )}
                </ComposerSurface.Notice>
              ) : null}
              {participantsChanged ? (
                <p role="status" className="text-caption text-warning">
                  {t('draftParticipantsChanged')}
                </p>
              ) : null}
              {collaboration ? (
                <div className="flex flex-wrap items-center gap-2 px-2 py-1 text-caption">
                  <span className="min-w-0 flex-1 basis-48 text-muted-foreground">
                    {tb('collaborationEstimate', {
                      count: view.config.participants.length * 2 + 1,
                    })}
                  </span>
                  <Button
                    variant="ghost"
                    active={verify}
                    aria-pressed={verify}
                    disabled={sending}
                    onClick={() => setVerify(!verify)}
                  >
                    {tb('verifyAnswer')}
                  </Button>
                </div>
              ) : null}
              {summaryFailed ? (
                <ComposerSurface.Notice
                  role="alert"
                  status="error"
                  contrast="high"
                  title={t('summaryFailed')}
                >
                  <Button
                    variant="tertiary"
                    disabled={cannotRequestMinutes}
                    onClick={requestMinutes}
                  >
                    {t('retrySummary')}
                  </Button>
                </ComposerSurface.Notice>
              ) : null}
              {paste.notice}
              {text.length >= REQUEST_TEXT_MAX * 0.9 ? (
                <p
                  role="status"
                  className={
                    over > 0
                      ? 'text-caption text-destructive'
                      : 'text-caption text-muted-foreground'
                  }
                >
                  {tc(over > 0 ? 'textOver' : 'textCount', {
                    length: text.length,
                    max: REQUEST_TEXT_MAX,
                    over,
                  })}
                </p>
              ) : null}
              {sources.length ? (
                <EvidenceChips
                  value={sources}
                  onChange={(kept) =>
                    setAttachments(
                      attachments.filter((item) => !item.provenance || kept.includes(item)),
                    )
                  }
                  disabled={held}
                />
              ) : null}
              <ComposerAttachments
                sessionId={view.sessionId}
                images={images}
                heldImages={0}
                attachments={attachments}
                files={attachments.filter((item) => !item.provenance)}
                disabled={sending || attachmentLoading}
                dropping={drop.dragging}
                intake={drop.intake}
                imageFiles={imageFiles}
                textFiles={textFiles}
                onImages={setImages}
                onAttachments={setAttachments}
                onImagesBusy={setImagesBusy}
                onAttachmentsBusy={setFilesLoading}
                advice={notice || error || paste.refused || over > 0 ? null : advice}
              />
            </>
          }
          attach={
            <>
              <Menu onOpenChange={menuOpenChange(toInput)}>
                <Tooltip content={t('attachmentActions')}>
                  <MenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-compact"
                        aria-label={t('attachmentActions')}
                      />
                    }
                  >
                    <Plus />
                  </MenuTrigger>
                </Tooltip>
                <MenuPopup align="start">
                  {serverMode ? (
                    <MenuItem
                      icon={ImageIcon}
                      disabled={held || images.length >= IMAGE_MAX_COUNT}
                      onClick={() => imageFiles.current?.click()}
                    >
                      {tc('attachImages')}
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    icon={FileText}
                    disabled={held || !textAttachable}
                    onClick={() => textFiles.current?.click()}
                  >
                    {tc('attachText')}
                  </MenuItem>
                  <MenuItem onClick={paste.inline}>{tc('paste.inlineAction')}</MenuItem>
                  <MenuItem
                    icon={History}
                    disabled={held || !textAttachable}
                    onClick={() => showEvidence(true)}
                  >
                    {t('evidenceResults')}
                  </MenuItem>
                  <MenuItem icon={Pin} disabled={held} onClick={() => setPinsOpen(true)}>
                    {t('earlierPins')}
                  </MenuItem>
                </MenuPopup>
              </Menu>
              <RecipientMenu
                {...recipientsFor(view.config, addressed, address)}
                people={recipientsOf(view.config, people, model)}
                alone={SECRETARY_ID}
                disabled={sending}
                method={method}
                onMethod={
                  isAlone(view.config)
                    ? undefined
                    : (next) => {
                        setParticipantsChanged(false);
                        setMethod(next);
                      }
                }
                toInput={toInput}
              />
            </>
          }
        />
      </div>
      {error ? (
        <p role="alert" className="px-4 pt-1 text-caption text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
      {untouched ? (
        <EarlierPinsOffer
          projectId={projectId}
          sessionId={view.sessionId}
          onOpen={() => setPinsOpen(true)}
        />
      ) : null}
      {pinsOpen ? (
        <EarlierPinsDialog
          projectId={projectId}
          sessionId={view.sessionId}
          value={attachments}
          onChange={setAttachments}
          onClose={() => setPinsOpen(false)}
        />
      ) : null}
      <Dialog open={evidenceOpen} onOpenChange={showEvidence}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('evidenceResults')}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            {evidenceOpen ? (
              <MeetingEvidencePicker
                projectId={projectId}
                value={attachments}
                onChange={(next) => {
                  setAttachments(next);
                  // A new item is the choice made; the composer shows it from here.
                  if (next.length > attachments.length) showEvidence(false);
                }}
                onLoading={setAttachmentLoading}
                disabled={sending}
              />
            ) : null}
          </DialogPanel>
        </DialogContent>
      </Dialog>
    </ComposerSurface.Shell>
  );
}

/** The evidence chosen for the next message, each removable before it is sent. */
function EvidenceChips({
  value,
  onChange,
  disabled,
}: {
  value: TextAttachment[];
  onChange(next: TextAttachment[]): void;
  disabled: boolean;
}) {
  const t = useTranslations('Meetings');
  const remove = (item: TextAttachment) =>
    onChange(value.filter((entry) => textAttachmentKey(entry) !== textAttachmentKey(item)));
  return (
    <ul
      aria-label={t('evidenceSelected', { count: value.length })}
      className="flex flex-wrap gap-1"
    >
      {value.map((item) =>
        isQuote(item) ? (
          <QuoteChip
            key={textAttachmentKey(item)}
            item={item}
            disabled={disabled}
            onRemove={() => remove(item)}
          />
        ) : (
          <li
            key={textAttachmentKey(item)}
            className="flex max-w-full items-center gap-1 rounded-lg bg-hover py-0.5 pr-0.5 pl-2 text-caption"
          >
            <FileText size={12} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="truncate" title={item.name}>
              {item.name}
            </span>
            <Button
              variant="ghost"
              size="icon-compact"
              disabled={disabled}
              aria-label={t('removeEvidence', { name: item.name })}
              onClick={() => remove(item)}
            >
              <X />
            </Button>
          </li>
        ),
      )}
    </ul>
  );
}

/** The waiting message, edited where it stands: its recipients, words and evidence. */
function QueuedMessageEditor({
  queued,
  config,
  projectId,
  edit,
  onDone,
}: {
  queued: QueuedMeetingMessage;
  config: MeetingConfig;
  projectId: string;
  edit(message: QueuedMeetingMessage): Promise<MeetingResult | null>;
  onDone(): void;
}) {
  const t = useTranslations('Meetings');
  const people = useMeetingPeople(config);
  const [text, setText] = useState(queued.text);
  const [mentions, setMentions] = useState(queued.mentions);
  const [attachments, setAttachments] = useState(queued.attachments ?? []);
  const [attachmentLoading, setAttachmentLoading] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [results, showResults] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <div className="mx-auto mb-2 flex w-full max-w-(--chat-content-max-width) flex-col gap-2 rounded-lg fill-control p-2">
      <div>
        <RecipientMenu
          {...recipientsFor(config, mentions.length ? mentions : 'auto', (next) =>
            setMentions(next === 'auto' ? [] : [...next]),
          )}
          people={recipientsOf(config, people)}
          alone={SECRETARY_ID}
          disabled={saving}
        />
      </div>
      <Textarea
        aria-label={t('queued')}
        value={text}
        maxLength={20000}
        rows={2}
        disabled={saving}
        className="w-full"
        onChange={(event) => setText(event.target.value)}
      />
      {attachments.length ? (
        <EvidenceChips
          value={attachments}
          onChange={setAttachments}
          disabled={saving || attachmentLoading || filesLoading}
        />
      ) : null}
      <TextAttachmentPicker
        value={attachments}
        onChange={setAttachments}
        onLoading={setFilesLoading}
        disabled={saving || attachmentLoading}
        enabled
        hideList
      />
      {results ? (
        <MeetingEvidencePicker
          projectId={projectId}
          value={attachments}
          onChange={(next) => {
            setAttachments(next);
            showResults(false);
          }}
          onLoading={setAttachmentLoading}
          disabled={saving || filesLoading}
        />
      ) : (
        <div>
          <Button
            variant="ghost"
            disabled={saving || filesLoading || attachments.length >= TEXT_ATTACHMENT_MAX_COUNT}
            onClick={() => showResults(true)}
          >
            {t('evidenceResults')}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={saving || attachmentLoading || filesLoading || !text.trim()}
          onClick={async () => {
            setSaving(true);
            try {
              const result = await edit({
                ...queued,
                text: text.trim(),
                mentions,
                ...(attachments.length || queued.attachments ? { attachments } : {}),
              });
              if (result?.ok) onDone();
            } finally {
              setSaving(false);
            }
          }}
        >
          {t('saveQueued')}
        </Button>
        <Button variant="tertiary" disabled={saving} onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}

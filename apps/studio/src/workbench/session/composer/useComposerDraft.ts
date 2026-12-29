import type { ConversationBranchDraft, RunReference, TextAttachment } from '@corral/contracts';
import {
  type ImageAttachment,
  ImageAttachments,
  RunReferences,
  TEXT_ATTACHMENT_MAX_COUNT,
  textAttachmentKey,
} from '@corral/contracts';
import type { RunSummary, SessionEntry, WorkSession } from '@corral/core';
import { validTextAttachments } from '@corral/core';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import {
  type MentionItem,
  type MentionNames,
  mentionToken,
  pickedReferences,
  restoredMentions,
} from '../../composerMenu.ts';
import {
  type AttachmentRequest,
  COMPOSER_ATTACH,
  mergeComposerCapture,
} from '../../context/bridge.ts';
import type { FileReference } from '../../FilePanel.tsx';
import { EDIT_REQUEST } from '../../RefusalHelp.tsx';
import {
  CARRY_ANSWER,
  COMPOSER_DRAFT_SENT,
  type ComposerDraft,
  composerDraftSnapshot,
  joinCarriedAnswer,
  mergeTakenBack,
  requestTools,
  serializeComposerDraft,
  storeComposerDraft,
  trackDraftSelection,
  writeComposerDraft,
} from '../../sessionDraft.ts';
import { queueEditLimit } from './queue.ts';

// The composer's draft: its text, intent lock, references and attachments, kept in the
// session's stored draft and filled by captures, "edit the request again" and a sent draft.

/** What a request brings back into the box: the same from every way back. */
export type TakenBackRequest = Pick<SessionEntry, 'text' | 'attachments' | 'images' | 'references'>;

/** References a request may bring back: none of its attachments, and a valid start list. */
const validReferences = (value: unknown): value is RunReference[] =>
  Array.isArray(value) &&
  value.every(
    (reference) => reference?.kind !== 'text_attachment' && reference?.kind !== 'image_attachment',
  ) &&
  RunReferences.safeParse(value).success;

export function useComposerDraft({
  session,
  runs = [],
  restored,
  pendingCommandId,
  protectDraft,
  branchDraft,
  busy,
  input,
  onEditRequest,
}: {
  session: WorkSession;
  /** The session's runs in list order; a run's `@` name is its number among them. */
  runs?: readonly RunSummary[];
  /** The stored draft read when the composer mounted. */
  restored: ComposerDraft;
  pendingCommandId: string | undefined;
  protectDraft: boolean;
  branchDraft?: ConversationBranchDraft | undefined;
  busy: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  /** A refused turn's text came back to be edited. */
  onEditRequest: () => void;
}) {
  const services = useServices();
  const { transport } = services;
  const [text, setText] = useState(restored.text);
  const [tools, setTools] = useState(() => requestTools(restored));
  const [skill, setSkill] = useState(restored.skill);
  const [attachments, setAttachmentsState] = useState<TextAttachment[]>(restored.attachments ?? []);
  const [delivery, setDelivery] = useState(() => {
    const held = restored.steeringFiles;
    return held && held.commandId === pendingCommandId
      ? {
          commandId: held.commandId,
          files: attachments.filter((_, index) => held.indexes.includes(index)),
        }
      : null;
  });
  const attachmentsRef = useRef<TextAttachment[]>(restored.attachments ?? []);
  const [pinTokens, setPinTokensState] = useState<Record<string, string>>(restored.pinTokens ?? {});
  const pinTokensRef = useRef<Record<string, string>>(restored.pinTokens ?? {});
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const [images, setImages] = useState<ImageAttachment[]>(restored.images ?? []);
  const [imagesBusy, setImagesBusy] = useState(false);
  const [attachmentEpoch, setAttachmentEpoch] = useState(0);
  // A send picked for the next send only.
  const [queued, setQueued] = useState(!!restored.queue);
  const [steering, setSteering] = useState(restored.steering);
  const [picked, setPicked] = useState<MentionItem[]>(restored.references);
  const [unavailable, setMissing] = useState<Set<string>>(new Set());
  const tw = useTranslations('Workbench');
  const sessions = useTranslations('Sessions');
  const shared = useTranslations();
  const names: MentionNames = {
    run: (runId) => {
      const number = runs.findIndex((run) => run.runId === runId) + 1;
      return number ? tw('runNumber', { number }) : null;
    },
  };
  const restoredChips = (value: string, references: RunReference[], kept: MentionItem[] = []) => {
    const inline = restoredMentions(value, references, names);
    const items = references
      .filter((ref) => ref.kind !== 'text_attachment' && ref.kind !== 'image_attachment')
      .map((ref): MentionItem => {
        const key = JSON.stringify(ref);
        const matched = inline.find((item) => JSON.stringify(item.reference) === key);
        if (matched) return matched;
        const label =
          ref.kind === 'file' || ref.kind === 'folder'
            ? ref.path
            : ref.kind === 'run'
              ? (names.run(ref.runId) ?? shared('Composer.groupRun'))
              : shared('Desktop.result');
        return { id: `${ref.kind}:${key}`, kind: ref.kind, reference: ref, inline: false, label };
      });
    const held = new Set(kept.flatMap((item) => [item.id, JSON.stringify(item.reference)]));
    return [
      ...kept,
      ...items.filter((item) => !held.has(item.id) && !held.has(JSON.stringify(item.reference))),
    ];
  };

  /** A new set of attachment pickers: nothing is loading any more. */
  const resetAttachments = () => {
    setAttachmentEpoch((epoch) => epoch + 1);
    setAttachmentsBusy(false);
    setImagesBusy(false);
  };

  const inputDraft = useMemo(() => {
    const activeKeys = new Set(attachments.map(textAttachmentKey));
    const activePinTokens = Object.fromEntries(
      Object.entries(pinTokens).filter(([key]) => activeKeys.has(key)),
    );
    const indexes = attachments.flatMap((item, index) =>
      delivery?.files.includes(item) ? [index] : [],
    );
    return {
      text,
      ...(steering ? { steering } : {}),
      ...(queued && text.trim() ? { queue: true as const } : {}),
      references: [],
      ...(skill ? { skill } : {}),
      ...tools,
      ...(attachments.length ? { attachments } : {}),
      ...(Object.keys(activePinTokens).length ? { pinTokens: activePinTokens } : {}),
      ...(images.length ? { images } : {}),
      ...(delivery && indexes.length
        ? { steeringFiles: { commandId: delivery.commandId, indexes } }
        : {}),
    };
  }, [text, steering, queued, attachments, delivery, pinTokens, images, skill, tools]);
  const composerDraft = useMemo(
    () => ({
      ...inputDraft,
      references: picked.filter((item) => pickedReferences(inputDraft.text, [item]).length > 0),
    }),
    [inputDraft, picked],
  );
  const draftRevision = useRef(0);
  const currentDraft = useRef({ draft: composerDraft, busy: false, protectDraft });
  currentDraft.current = {
    draft: composerDraft,
    busy: busy || attachmentsBusy || imagesBusy,
    protectDraft,
  };
  const setAttachments = (
    next: TextAttachment[] | ((items: TextAttachment[]) => TextAttachment[]),
  ) => {
    const prev = attachmentsRef.current;
    const resolved = typeof next === 'function' ? next(prev) : next;
    const prevThreads = prev.filter((item) => item.provenance?.kind === 'thread');
    const nextThreads = resolved.filter((item) => item.provenance?.kind === 'thread');
    const nextKeys = new Set(resolved.map(textAttachmentKey));
    const nextTokens = { ...pinTokensRef.current };
    let tokensChanged = false;
    if (prevThreads.length === nextThreads.length) {
      for (let i = 0; i < prevThreads.length; i += 1) {
        const before = prevThreads[i];
        const after = nextThreads[i];
        if (
          before?.provenance?.kind === 'thread' &&
          after?.provenance?.kind === 'thread' &&
          before.provenance.sessionId === after.provenance.sessionId
        ) {
          const oldKey = textAttachmentKey(before);
          const newKey = textAttachmentKey(after);
          if (oldKey !== newKey && nextTokens[oldKey] && !nextTokens[newKey]) {
            nextTokens[newKey] = nextTokens[oldKey];
            delete nextTokens[oldKey];
            tokensChanged = true;
          }
        }
      }
    }
    for (const key of Object.keys(nextTokens)) {
      if (!nextKeys.has(key)) {
        delete nextTokens[key];
        tokensChanged = true;
      }
    }
    if (tokensChanged) {
      pinTokensRef.current = nextTokens;
      setPinTokensState(nextTokens);
    }
    attachmentsRef.current = resolved;
    currentDraft.current = {
      ...currentDraft.current,
      draft: {
        ...currentDraft.current.draft,
        ...(resolved.length ? { attachments: resolved } : { attachments: undefined }),
      },
    };
    setAttachmentsState(resolved);
  };
  const addAttachment = (attachment: TextAttachment) => {
    const key = textAttachmentKey(attachment);
    const items = attachmentsRef.current;
    if (items.some((item) => textAttachmentKey(item) === key)) return true;
    if (items.length >= TEXT_ATTACHMENT_MAX_COUNT) return false;
    setAttachments([...items, attachment]);
    return true;
  };
  const recordPinToken = (attachmentKey: string, token: string) => {
    if (pinTokensRef.current[attachmentKey]) return;
    const next = { ...pinTokensRef.current, [attachmentKey]: token };
    pinTokensRef.current = next;
    setPinTokensState(next);
  };
  useEffect(() => {
    const attach = (event: Event) => {
      const request = (event as CustomEvent<AttachmentRequest>).detail;
      const destination = request.capture.target;
      if (
        destination.hostId !== services.workspaceId ||
        destination.projectId !== session.projectId ||
        destination.sessionId !== session.sessionId
      )
        return;
      if (currentDraft.current.busy) {
        request.result = { ok: false, reason: 'busy' };
        return;
      }
      const draft = mergeComposerCapture(currentDraft.current.draft, request);
      if ('ok' in draft) {
        request.result = draft;
        return;
      }
      currentDraft.current.draft = draft;
      attachmentsRef.current = draft.attachments ?? [];
      draftRevision.current = writeComposerDraft(
        session.sessionId,
        draft,
        currentDraft.current.protectDraft ? { onChanged: null } : undefined,
      );
      setAttachmentsState(draft.attachments ?? []);
      if (request.image !== undefined) setImages(draft.images ?? []);
      request.result = { ok: true };
      if (!request.quiet) requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener(COMPOSER_ATTACH, attach);
    return () => window.removeEventListener(COMPOSER_ATTACH, attach);
  }, [services.workspaceId, session.projectId, session.sessionId, input]);
  const lastInputDraft = useRef<typeof inputDraft | null>(null);
  const nextWrite = useRef<{ onChanged: (() => void) | null } | undefined>(undefined);
  const bindSteering = (commandId: string, revision: number) => {
    if (
      draftRevision.current !== revision ||
      (!composerDraft.references.length && !attachments.length)
    )
      return revision;
    const references = composerDraft.references.map((item) => ({
      ...item,
      inline: false as const,
    }));
    const snapshot = {
      ...composerDraft,
      references,
      ...(attachments.length
        ? { steeringFiles: { commandId, indexes: attachments.map((_, i) => i) } }
        : {}),
    };
    currentDraft.current.draft = snapshot;
    nextWrite.current = { onChanged: null };
    draftRevision.current = writeComposerDraft(session.sessionId, snapshot, nextWrite.current);
    setPicked(references);
    setDelivery(attachments.length ? { commandId, files: attachments } : null);
    return draftRevision.current;
  };
  useEffect(() => {
    const guard = nextWrite.current;
    nextWrite.current = undefined;
    const guarded =
      lastInputDraft.current &&
      (lastInputDraft.current === inputDraft || currentDraft.current.protectDraft);
    lastInputDraft.current = inputDraft;
    draftRevision.current = writeComposerDraft(
      session.sessionId,
      composerDraft,
      guard ?? (guarded ? { onChanged: null } : undefined),
    );
  }, [session.sessionId, composerDraft, inputDraft]);
  useEffect(() => {
    const sent = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          sessionId: string;
          revision: number;
          preserveAttachments?: boolean;
          preserveForNext?: boolean;
          references: MentionItem[];
          remaining?: TextAttachment[];
          pinTokens?: Record<string, string>;
        }>
      ).detail;
      if (detail.sessionId !== session.sessionId || detail.revision !== draftRevision.current)
        return;
      nextWrite.current = { onChanged: null };
      setDelivery(null);
      if (detail.remaining) {
        attachmentsRef.current = detail.remaining;
        setAttachmentsState(detail.remaining);
        pinTokensRef.current = detail.pinTokens ?? {};
        setPinTokensState(pinTokensRef.current);
        return;
      }
      setPicked(detail.references);
      if (!detail.preserveAttachments) {
        attachmentsRef.current = [];
        setAttachmentsState([]);
        pinTokensRef.current = {};
        setPinTokensState({});
      }
      if (!detail.preserveForNext) {
        setImages([]);
        setTools(undefined);
      }
      setAttachmentEpoch((epoch) => epoch + 1);
      setAttachmentsBusy(false);
      setImagesBusy(false);
      setSkill(undefined);
      setQueued(false);
      setSteering(undefined);
      setText('');
    };
    const remember = trackDraftSelection(
      session.sessionId,
      input.current,
      () => draftRevision.current,
    );
    window.addEventListener(COMPOSER_DRAFT_SENT, sent);
    return () => {
      remember();
      window.removeEventListener(COMPOSER_DRAFT_SENT, sent);
    };
  }, [session.sessionId, input]);

  // References restored from a draft are checked once: a result version or run that is
  // gone is marked, never swapped for another with the same name.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the restored references
  useEffect(() => {
    if (!restored.references.length) return;
    let live = true;
    void (async () => {
      const gone = new Set<string>();
      for (const item of restored.references) {
        const ref = item.reference;
        try {
          if (ref.kind === 'result') {
            const { projection } = await transport.getSnapshot(ref.runId);
            if (!projection.artifacts[ref.artifactVersionId]) gone.add(item.id);
          } else if (ref.kind === 'run') await transport.getSnapshot(ref.runId);
        } catch {
          gone.add(item.id);
        }
      }
      if (live) setMissing(gone);
    })();
    return () => {
      live = false;
    };
  }, []);

  // "Edit the request again" on a refused turn brings its text back here.
  const editRequested = useRef(onEditRequest);
  editRequested.current = onEditRequest;
  const sessionNow = useRef(session.sessionId);
  sessionNow.current = session.sessionId;
  useEffect(() => {
    const carry = (event: Event) => {
      const answer = (event as CustomEvent<{ sessionId?: unknown; text?: unknown }>).detail;
      if (answer?.sessionId !== sessionNow.current || typeof answer.text !== 'string') return;
      const text = answer.text;
      event.preventDefault();
      setText((current) => joinCarriedAnswer(current, text));
    };
    const take = (event: Event) => {
      const value = (event as CustomEvent<string | TakenBackRequest>).detail;
      if (
        typeof value !== 'string' &&
        (typeof value !== 'object' ||
          !value ||
          typeof value.text !== 'string' ||
          (value.attachments !== undefined && !validTextAttachments(value.attachments)) ||
          (value.images !== undefined && !ImageAttachments.safeParse(value.images).success) ||
          (value.references !== undefined && !validReferences(value.references)))
      )
        return;
      const request = typeof value === 'string' ? { text: value } : value;
      bringBackNow.current(request);
      setQueued(false);
      setSteering(undefined);
      editRequested.current();
      requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener(EDIT_REQUEST, take);
    window.addEventListener(CARRY_ANSWER, carry);
    return () => {
      window.removeEventListener(EDIT_REQUEST, take);
      window.removeEventListener(CARRY_ANSWER, carry);
    };
  }, [input]);

  /**
   * What every way back into the box brings with the text (features/composer-flow.md "대기
   * 요청과 넘겨받기"): its text attachments, images, and its references as chips
   * on their own tokens. The text itself is written by the caller.
   */
  const restore = (request: TakenBackRequest) => {
    setSkill(undefined);
    setAttachments(request.attachments ?? []);
    setImages(request.images ?? []);
    setPicked(restoredChips(request.text, request.references ?? []));
  };
  const restoreInputs = (seed: NonNullable<ConversationBranchDraft['composer']>) => {
    setText(seed.text);
    setAttachments(seed.references.filter((ref) => ref.kind === 'text_attachment'));
    setImages(seed.references.filter((ref) => ref.kind === 'image_attachment'));
    setPicked(restoredChips(seed.text, seed.references));
  };
  const bringBack = (
    request: TakenBackRequest & Pick<SessionEntry, 'start'>,
    mode?: 'move' | 'restore',
  ) => {
    const latest =
      mode === 'restore' && !serializeComposerDraft(composerDraft) && !queued && !steering
        ? composerDraftSnapshot(session.sessionId)
        : null;
    if (latest?.draft.steeringFiles) return sessions('queueHeldDraftChanged');
    const base = latest?.draft ?? composerDraft;
    const merged = mergeTakenBack(
      { text: base.text, attachments: base.attachments ?? [], images: base.images ?? [] },
      request,
    );
    const references = restoredChips(request.text, request.references ?? [], base.references);
    if (mode) {
      const limit = queueEditLimit(merged, sessions, true);
      if (limit) return limit;
      const nextTools = requestTools(base) ?? requestTools(request.start);
      const next: ComposerDraft = {
        text: merged.text,
        queue: true,
        references,
        ...(base.skill ? { skill: base.skill } : {}),
        ...nextTools,
        ...(merged.attachments.length ? { attachments: merged.attachments } : {}),
        ...(base.pinTokens ? { pinTokens: base.pinTokens } : {}),
        ...(merged.images.length ? { images: merged.images } : {}),
      };
      const saved = storeComposerDraft(session.sessionId, next, latest?.stamp);
      if (saved === 'unavailable') return sessions('queueHeldStorage');
      if (saved === 'changed')
        return sessions(
          mode === 'restore' && !latest ? 'queueHeldDraftBlocked' : 'queueHeldDraftChanged',
        );
      nextWrite.current = { onChanged: null };
      if (latest) {
        setSkill(base.skill);
        pinTokensRef.current = base.pinTokens ?? {};
        setPinTokensState(pinTokensRef.current);
      }
      setTools(nextTools);
      setQueued(true);
      setSteering(undefined);
    }
    resetAttachments();
    setText(merged.text);
    setAttachments(merged.attachments);
    setImages(merged.images);
    setPicked(references);
    return null;
  };
  const applyRestored = (restored: {
    text: string;
    attachments: TextAttachment[];
    images: ImageAttachment[];
    pinTokens: Record<string, string>;
  }) => {
    resetAttachments();
    pinTokensRef.current = restored.pinTokens;
    setPinTokensState(restored.pinTokens);
    setText(restored.text);
    setAttachments(restored.attachments);
    setImages(restored.images);
  };
  const bringBackNow = useRef(bringBack);
  bringBackNow.current = bringBack;

  /** Editing a queued task takes it back into the box; sending again records a new version. */
  const takeBack = useCallback(
    (entry: SessionEntry, retry = false) => bringBackNow.current(entry, retry ? 'restore' : 'move'),
    [],
  );

  const references = pickedReferences(text, picked);
  const chips = picked.filter(
    (item, index) =>
      picked.findIndex((x) => x.id === item.id) === index &&
      pickedReferences(text, [item]).length > 0,
  );
  const keptReferences = branchDraft?.composer?.references.filter(
    (ref) => ref.kind === 'result' || ref.kind === 'run',
  );
  const missingChips = chips.filter(
    (item) =>
      unavailable.has(item.id) &&
      !keptReferences?.some((ref) => JSON.stringify(ref) === JSON.stringify(item.reference)),
  );
  const missing = new Set(missingChips.map((item) => item.id));

  return {
    takeBack,
    tools,
    setTools,
    restoreInputs,
    skill,
    setSkill,
    restore,
    applyRestored,
    guardStashWrite: (onConflict: () => void) => {
      nextWrite.current = { onChanged: onConflict };
    },
    currentDraft,
    references,
    chips,
    missingChips,
    text,
    setText,
    bindSteering,
    attachments,
    attachmentsRef,
    setAttachments,
    addAttachment,
    pinTokens,
    pinTokensRef,
    recordPinToken,
    attachmentsBusy,
    setAttachmentsBusy,
    images,
    setImages,
    imagesBusy,
    setImagesBusy,
    attachmentEpoch,
    resetAttachments,
    queued,
    setQueued,
    steering,
    setSteering,
    picked,
    setPicked,
    missing,
    draftRevision,
    revision: () => draftRevision.current,
  };
}

export type ComposerDraftState = ReturnType<typeof useComposerDraft>;

/** A line range chosen in the file panel arrives as a reference at the caret. */
export function useFileReference({
  reference,
  input,
  text,
  write,
  setPicked,
  onReferenceUsed,
}: {
  reference: FileReference | null;
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  write: (value: string) => void;
  setPicked: (update: (list: MentionItem[]) => MentionItem[]) => void;
  onReferenceUsed: (() => void) | undefined;
}) {
  const used = useRef<FileReference | null>(null);
  useEffect(() => {
    if (!reference || used.current === reference) return;
    used.current = reference;
    const item: MentionItem = {
      id: `file:${reference.path}:${reference.start}-${reference.end}`,
      kind: 'file',
      label: reference.path,
      lines: { start: reference.start, end: reference.end },
      reference: {
        kind: 'file',
        path: reference.path,
        lines: { start: reference.start, end: reference.end },
      },
    };
    setPicked((list) => (list.some((other) => other.id === item.id) ? list : [...list, item]));
    const box = input.current;
    const at = box?.selectionStart ?? text.length;
    const before = text.slice(0, at);
    const token = mentionToken(item);
    const next = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${token} ${text.slice(at)}`;
    write(next);
    onReferenceUsed?.();
    const caret = next.length - (text.length - at);
    requestAnimationFrame(() => {
      if (!box?.isConnected || box.value !== next) return;
      box.focus();
      box.setSelectionRange(caret, caret);
    });
  });
}

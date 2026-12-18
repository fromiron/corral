import {
  canonicalJson,
  type ImageAttachment,
  ImageAttachments,
  PlaybookPreference,
  SkillRef,
  type TextAttachment,
  textAttachmentKey,
  WorkOptions,
} from '@corral/contracts';
import type { SessionIntent } from '@corral/core';
import { validTextAttachments } from '@corral/core';
import { onUnsentAnswer } from '@corral/react';
import { useSyncExternalStore } from 'react';
import type { SendChoice } from './composerIntent.ts';
import type { ComposerSkill, MentionItem } from './composerMenu.ts';

// A session's unsent request, kept in this browser: the text, what it is for (intent
// and instruction target), and the exact references it carries. Older drafts were text only.

const draftPrefix = 'corral:session-draft:';
const key = (sessionId: string) => draftPrefix + sessionId;
const revisionKey = (sessionId: string) => `corral:session-draft-revision:${sessionId}`;
const INTENTS: readonly SessionIntent[] = ['next', 'queue', 'steer', 'explain'];
const KINDS = ['file', 'folder', 'result', 'run'];
export const COMPOSER_DRAFT_SENT = 'corral:composer-draft-sent';
export const CARRY_ANSWER = 'corral:carry-answer';
type DraftRevision = {
  value: string | null;
  stored: string | null | undefined;
  revision: number;
  selection?: { start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] };
};
const revisions = new Map<string, DraftRevision>();
const consumed = new Map<string, number>();
const derived = new Map<string, string | null>();

const ToolSettings = WorkOptions.pick({
  mcpTools: true,
  harness: true,
  editingMode: true,
  imageProfile: true,
}).strip();
export type ToolSettings = Pick<
  import('@corral/contracts').WorkOptions,
  'harness' | 'editingMode' | 'imageProfile' | 'mcpTools'
>;
export function requestTools(value: unknown): ToolSettings | undefined {
  const result = ToolSettings.safeParse(value);
  return result.success && Object.values(result.data).some(Boolean) ? result.data : undefined;
}

export interface ComposerDraft extends ToolSettings {
  playbook?: PlaybookPreference | null;
  skill?: ComposerSkill;
  meetingMentions?: string[];
  images?: ImageAttachment[];
  taskScope?: 'review_only';
  verificationScope?: 'release';
  attachments?: TextAttachment[];
  pinTokens?: Record<string, string>;
  text: string;
  intent: SessionIntent | null;
  joinRunId?: string;
  sendChoice?: SendChoice;
  target: string | null;
  /** The target's name when it was chosen ("Research · #1"), shown even after it ends. */
  targetLabel: string | null;
  references: MentionItem[];
}

const empty = (text = ''): ComposerDraft => ({
  text,
  intent: null,
  target: null,
  targetLabel: null,
  references: [],
});

const isMention = (value: unknown): value is MentionItem => {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<MentionItem>;
  return (
    typeof item.id === 'string' &&
    typeof item.label === 'string' &&
    (item.token === undefined || typeof item.token === 'string') &&
    typeof item.kind === 'string' &&
    KINDS.includes(item.kind) &&
    !!item.reference &&
    typeof item.reference === 'object' &&
    item.reference.kind === item.kind
  );
};

const migratePinTokens = (
  attachments: readonly TextAttachment[] | undefined,
  raw: Record<string, string>,
): Record<string, string> => {
  if (!attachments?.length) return {};
  const out: Record<string, string> = { ...raw };
  for (const item of attachments) {
    const attachmentKey = textAttachmentKey(item);
    if (out[attachmentKey]) continue;
    const legacy = item.provenance?.kind === 'thread' ? out[item.provenance.sessionId] : undefined;
    if (legacy) out[attachmentKey] = legacy;
  }
  const activeKeys = new Set(attachments.map(textAttachmentKey));
  for (const entryKey of Object.keys(out)) {
    if (!activeKeys.has(entryKey)) delete out[entryKey];
  }
  return out;
};

export function parseComposerDraft(raw: string | null): ComposerDraft {
  if (!raw) return empty();
  if (!raw.startsWith('{"v":2')) return empty(raw);
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const playbook = PlaybookPreference.nullable().safeParse(value.playbook);
    const selected = value.skill as Partial<ComposerSkill> | null | undefined;
    const skill = SkillRef.safeParse({
      resourceHash: selected?.resourceHash,
      entry: selected?.entry,
    });
    const attachments = Array.isArray(value.attachments)
      ? validTextAttachments(value.attachments)
        ? value.attachments
        : []
      : undefined;
    const rawPinTokens =
      value.pinTokens && typeof value.pinTokens === 'object' && !Array.isArray(value.pinTokens)
        ? Object.fromEntries(
            Object.entries(value.pinTokens as Record<string, unknown>).filter(
              (entry): entry is [string, string] =>
                entry[0].length > 0 && typeof entry[1] === 'string' && entry[1].length > 0,
            ),
          )
        : undefined;
    const pinTokens = rawPinTokens ? migratePinTokens(attachments, rawPinTokens) : undefined;
    return {
      ...(playbook.success ? { playbook: playbook.data } : {}),
      ...(skill.success && typeof selected?.name === 'string'
        ? { skill: { ...skill.data, name: selected.name } }
        : {}),
      ...requestTools(value),
      ...(value.images !== undefined
        ? { images: ImageAttachments.safeParse(value.images).data ?? [] }
        : {}),
      ...(Array.isArray(value.meetingMentions)
        ? {
            meetingMentions: value.meetingMentions.filter(
              (id): id is string => typeof id === 'string',
            ),
          }
        : {}),
      text: typeof value.text === 'string' ? value.text : '',
      ...(value.taskScope === 'review_only' ? { taskScope: 'review_only' as const } : {}),
      ...(value.verificationScope === 'release' ? { verificationScope: 'release' as const } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
      ...(pinTokens && Object.keys(pinTokens).length ? { pinTokens } : {}),
      intent: INTENTS.includes(value.intent as SessionIntent)
        ? (value.intent as SessionIntent)
        : null,
      ...(value.sendChoice === 'join' ||
      value.sendChoice === 'interrupt' ||
      value.sendChoice === 'queue'
        ? { sendChoice: value.sendChoice }
        : {}),
      ...(typeof value.joinRunId === 'string' && value.joinRunId
        ? { joinRunId: value.joinRunId }
        : {}),
      target: typeof value.target === 'string' ? value.target : null,
      targetLabel: typeof value.targetLabel === 'string' ? value.targetLabel : null,
      references: Array.isArray(value.references) ? value.references.filter(isMention) : [],
    };
  } catch {
    return empty(raw);
  }
}

export function serializeComposerDraft(draft: ComposerDraft): string | null {
  if (
    !draft.text &&
    !draft.meetingMentions?.length &&
    !draft.references.length &&
    !draft.attachments?.length &&
    !draft.images?.length &&
    draft.playbook === undefined &&
    !draft.skill &&
    !draft.imageProfile &&
    !draft.editingMode &&
    !draft.harness &&
    !draft.mcpTools?.length &&
    !draft.taskScope &&
    !draft.verificationScope
  )
    return null;
  return JSON.stringify({ v: 2, ...draft });
}

export function hasComposerDraftHistory(sessionId: string) {
  try {
    return (
      window.localStorage.getItem(key(sessionId)) !== null ||
      window.localStorage.getItem(revisionKey(sessionId)) !== null
    );
  } catch {
    return revisions.get(sessionId)?.value != null;
  }
}

export function readComposerDraft(sessionId: string): ComposerDraft {
  try {
    return parseComposerDraft(window.localStorage.getItem(key(sessionId)));
  } catch {
    return empty();
  }
}

export function initializeComposerDraft(sessionId: string, draft: ComposerDraft) {
  const identity = (value: ComposerDraft) => {
    const serialized = serializeComposerDraft(value);
    return serialized && canonicalJson(JSON.parse(serialized));
  };
  const snapshot = identity(draft);
  const matches = () => identity(readComposerDraft(sessionId)) === snapshot;
  if (hasComposerDraftHistory(sessionId) && !matches()) return false;
  writeComposerDraft(sessionId, draft);
  return matches();
}

export function hasDraftContent(draft: ComposerDraft) {
  return Boolean(
    draft.playbook !== undefined ||
      draft.imageProfile ||
      draft.harness ||
      draft.mcpTools?.length ||
      draft.editingMode ||
      draft.text ||
      draft.attachments?.length ||
      draft.images?.length ||
      draft.references.length,
  );
}

const listeners = new Set<() => void>();
let draftSessions: ReadonlySet<string> | null = null;

function readDraftSessions() {
  if (draftSessions) return draftSessions;
  const ids = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name?.startsWith(draftPrefix)) continue;
      const id = name.slice(draftPrefix.length);
      if (hasDraftContent(readComposerDraft(id))) ids.add(id);
    }
  } catch {}
  draftSessions = ids;
  return ids;
}

function markDraft(id: string, present: boolean) {
  if (!draftSessions || draftSessions.has(id) === present) return;
  const next = new Set(draftSessions);
  if (present) next.add(id);
  else next.delete(id);
  draftSessions = next;
  for (const listener of listeners) listener();
}

function syncDraft(event: StorageEvent) {
  if (event.key === null) {
    draftSessions = null;
    for (const listener of listeners) listener();
  } else if (event.key.startsWith(draftPrefix)) {
    const id = event.key.slice(draftPrefix.length);
    markDraft(id, hasDraftContent(readComposerDraft(id)));
  }
}

function subscribeDrafts(listener: () => void) {
  if (!listeners.size) window.addEventListener('storage', syncDraft);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('storage', syncDraft);
      draftSessions = null;
    }
  };
}

export function useDraftSessions() {
  return useSyncExternalStore(subscribeDrafts, readDraftSessions);
}

function recordRevision(sessionId: string, value: string | null) {
  const previous = revisions.get(sessionId);
  const stored = derived.get(sessionId);
  if (previous?.value === value && previous.stored === stored) return previous.revision;
  const revision = (previous?.revision ?? 0) + 1;
  revisions.set(sessionId, { value, stored, revision });
  return revision;
}

const writtenElsewhere = (sessionId: string) =>
  !derived.has(sessionId) ||
  window.localStorage.getItem(revisionKey(sessionId)) !== derived.get(sessionId);

function persistDraft(sessionId: string, value: string | null, checkRevision: boolean) {
  if (checkRevision && writtenElsewhere(sessionId)) return 'changed';
  const storage = window.localStorage;
  if (storage.getItem(key(sessionId)) !== value) {
    try {
      storage.setItem(revisionKey(sessionId), crypto.randomUUID());
    } catch {
      storage.removeItem(revisionKey(sessionId));
    }
    if (value) storage.setItem(key(sessionId), value);
    else storage.removeItem(key(sessionId));
  }
  derived.set(sessionId, storage.getItem(revisionKey(sessionId)));
  return 'stored';
}

export function writeComposerDraft(
  sessionId: string,
  draft: ComposerDraft,
  guard?: { onChanged: (() => void) | null },
) {
  const value = serializeComposerDraft(draft);
  try {
    if (persistDraft(sessionId, value, guard !== undefined) === 'changed') guard?.onChanged?.();
    else markDraft(sessionId, hasDraftContent(draft));
  } catch {
    // The draft remains usable in the current page when storage is unavailable.
  }
  return recordRevision(sessionId, value);
}

export type StoredDraft = 'stored' | 'changed' | 'unavailable';

export function isComposerDraftChangedElsewhere(sessionId: string) {
  try {
    return writtenElsewhere(sessionId);
  } catch {
    return false;
  }
}

export function storeComposerDraft(sessionId: string, draft: ComposerDraft): StoredDraft {
  const value = serializeComposerDraft(draft);
  try {
    if (persistDraft(sessionId, value, true) === 'changed') return 'changed';
  } catch {
    return 'unavailable';
  }
  recordRevision(sessionId, value);
  markDraft(sessionId, hasDraftContent(draft));
  return 'stored';
}

export function trackDraftSelection(
  sessionId: string,
  box: HTMLTextAreaElement | null,
  version: () => number,
) {
  const current = revisions.get(sessionId);
  if (box && current?.selection && current.revision === version()) {
    const { start, end, direction } = current.selection;
    box.setSelectionRange(start, end, direction);
  }
  return () => {
    const held = revisions.get(sessionId);
    if (!box?.value || !held?.value || held.revision !== version()) return;
    held.selection = {
      start: box.selectionStart,
      end: box.selectionEnd,
      direction: box.selectionDirection,
    };
  };
}

export function composerDraftRevision(sessionId: string) {
  return (
    revisions.get(sessionId)?.revision ??
    recordRevision(sessionId, serializeComposerDraft(readComposerDraft(sessionId)))
  );
}

export function isComposerCaptureCurrent(sessionId: string, revision: number) {
  return revision > (consumed.get(sessionId) ?? -1);
}

/** Completion may arrive in settings or in a new Composer; only consume the sent draft. */
export function clearSentComposerDraft(
  sessionId: string,
  revision: number,
  preserveAttachments = false,
  preserveImages = preserveAttachments,
) {
  consumed.set(sessionId, Math.max(consumed.get(sessionId) ?? -1, revision));
  const current = revisions.get(sessionId);
  if (current?.revision !== revision) return;
  try {
    if (
      !writtenElsewhere(sessionId) &&
      window.localStorage.getItem(key(sessionId)) !== current.value
    )
      return;
  } catch {
    // Without storage the mounted Composer still owns its in-memory draft revision.
  }
  const previous = parseComposerDraft(current.value);
  writeComposerDraft(
    sessionId,
    {
      ...empty(),
      ...(preserveAttachments ? { attachments: previous.attachments } : {}),
      ...(preserveAttachments && previous.pinTokens ? { pinTokens: previous.pinTokens } : {}),
      ...(preserveImages
        ? { images: previous.images, playbook: previous.playbook, ...requestTools(previous) }
        : {}),
    },
    { onChanged: null },
  );
  window.dispatchEvent(
    new CustomEvent(COMPOSER_DRAFT_SENT, {
      detail: { sessionId, revision, preserveAttachments, preserveImages },
    }),
  );
}

/** Drop this session's unsent composer text, including the copy kept in memory. */
export function clearSessionDraft(sessionId: string) {
  revisions.delete(sessionId);
  consumed.delete(sessionId);
  derived.delete(sessionId);
  try {
    window.localStorage.removeItem(key(sessionId));
    markDraft(sessionId, false);
    window.localStorage.removeItem(revisionKey(sessionId));
  } catch {
    // Storage can be refused; the in-memory revision is already gone.
  }
}

/** The text of a draft (older callers and the new-session purpose). */
export function readDraft(sessionId: string) {
  return readComposerDraft(sessionId).text;
}

export function writeDraft(sessionId: string, text: string) {
  writeComposerDraft(sessionId, empty(text));
}

export const joinCarriedAnswer = (draft: string, answer: string) =>
  draft.trim() ? `${draft.trimEnd()}\n\n${answer}` : answer;

export function mergeTakenBack(
  current: {
    text: string;
    attachments: readonly TextAttachment[];
    images: readonly ImageAttachment[];
  },
  incoming: {
    text: string;
    attachments?: readonly TextAttachment[];
    images?: readonly ImageAttachment[];
  },
) {
  const fresh = !current.text.trim() && !current.attachments.length && !current.images.length;
  if (fresh)
    return {
      fresh,
      text: incoming.text,
      attachments: [...(incoming.attachments ?? [])],
      images: [...(incoming.images ?? [])],
    };
  const held = new Set(current.attachments.map(textAttachmentKey));
  const heldImages = new Set(current.images.map((image) => image.imageId));
  return {
    fresh,
    text: incoming.text ? joinCarriedAnswer(current.text, incoming.text) : current.text,
    attachments: [
      ...current.attachments,
      ...(incoming.attachments ?? []).filter((item) => !held.has(textAttachmentKey(item))),
    ],
    images: [
      ...current.images,
      ...(incoming.images ?? []).filter((image) => !heldImages.has(image.imageId)),
    ],
  };
}

export function carryAnswerToDraft(sessionId: string, text: string) {
  const event = new CustomEvent(CARRY_ANSWER, { detail: { sessionId, text }, cancelable: true });
  if (!window.dispatchEvent(event)) return;
  const draft = readComposerDraft(sessionId);
  writeComposerDraft(sessionId, { ...draft, text: joinCarriedAnswer(draft.text, text) });
}

onUnsentAnswer(({ sessionId, text }) => carryAnswerToDraft(sessionId, text));

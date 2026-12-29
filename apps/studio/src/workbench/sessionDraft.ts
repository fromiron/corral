import {
  canonicalJson,
  type ImageAttachment,
  ImageAttachments,
  SkillRef,
  type TextAttachment,
  textAttachmentKey,
  WorkOptions,
} from '@corral/contracts';
import { validTextAttachments } from '@corral/core';
import { onUnsentAnswer } from '@corral/react';
import { useSyncExternalStore } from 'react';
import type { SteeringDraft } from './composerIntent.ts';
import type { ComposerSkill, MentionItem } from './composerMenu.ts';

const draftPrefix = 'corral:session-draft:';
const key = (sessionId: string) => draftPrefix + sessionId;
const revisionKey = (sessionId: string) => `corral:session-draft-revision:${sessionId}`;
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
  skill?: ComposerSkill;
  meetingMentions?: string[];
  meetingMethod?: 'apart' | 'together';
  meetingVerify?: true;
  images?: ImageAttachment[];
  taskScope?: 'review_only';
  verificationScope?: 'release';
  attachments?: TextAttachment[];
  steeringFiles?: { commandId: string; indexes: number[] };
  pinTokens?: Record<string, string>;
  text: string;
  steering?: SteeringDraft;
  queue?: true;
  references: MentionItem[];
}

const empty = (text = ''): ComposerDraft => ({
  text,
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
    const steeringFiles = value.steeringFiles as Partial<ComposerDraft['steeringFiles']> | null;
    return {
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
      ...(value.meetingMethod === 'apart' || value.meetingMethod === 'together'
        ? { meetingMethod: value.meetingMethod }
        : {}),
      ...(value.meetingVerify === true ? { meetingVerify: true } : {}),
      text: typeof value.text === 'string' ? value.text : '',
      ...(value.taskScope === 'review_only' ? { taskScope: 'review_only' as const } : {}),
      ...(value.verificationScope === 'release' ? { verificationScope: 'release' as const } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
      ...(attachments?.length &&
      typeof steeringFiles?.commandId === 'string' &&
      Array.isArray(steeringFiles.indexes) &&
      steeringFiles.indexes.every(Number.isInteger)
        ? { steeringFiles: { commandId: steeringFiles.commandId, indexes: steeringFiles.indexes } }
        : {}),
      ...(pinTokens && Object.keys(pinTokens).length ? { pinTokens } : {}),
      ...(value.queue === true ? { queue: true as const } : {}),
      ...(value.steering &&
      typeof value.steering === 'object' &&
      'runId' in value.steering &&
      typeof value.steering.runId === 'string' &&
      'executionId' in value.steering &&
      (value.steering.executionId === null || typeof value.steering.executionId === 'string')
        ? { steering: { runId: value.steering.runId, executionId: value.steering.executionId } }
        : {}),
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
    !draft.meetingMethod &&
    !draft.meetingVerify &&
    !draft.references.length &&
    !draft.attachments?.length &&
    !draft.images?.length &&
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

export function composerDraftSnapshot(sessionId: string) {
  try {
    const stamp = window.localStorage.getItem(revisionKey(sessionId));
    const draft = parseComposerDraft(window.localStorage.getItem(key(sessionId)));
    return { draft, stamp };
  } catch {
    return null;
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

const writtenElsewhere = (sessionId: string, stamp = derived.get(sessionId)) =>
  stamp === undefined || window.localStorage.getItem(revisionKey(sessionId)) !== stamp;

export function reenterComposerDraft(sessionId: string, revision: number) {
  const previous = revisions.get(sessionId);
  if (previous?.revision !== revision) return revision;
  const next = { ...previous, revision: revision + 1 };
  try {
    if (!writtenElsewhere(sessionId, previous.stored)) {
      const stamp = crypto.randomUUID();
      window.localStorage.setItem(revisionKey(sessionId), stamp);
      derived.set(sessionId, stamp);
      next.stored = stamp;
    }
  } catch {}
  revisions.set(sessionId, next);
  return next.revision;
}

function persistDraft(
  sessionId: string,
  value: string | null,
  checkRevision: boolean,
  stamp?: string | null,
) {
  if (checkRevision && writtenElsewhere(sessionId, stamp)) return 'changed';
  const storage = window.localStorage;
  if (storage.getItem(key(sessionId)) !== value) {
    if (value) storage.setItem(key(sessionId), value);
    else storage.removeItem(key(sessionId));
    try {
      storage.setItem(revisionKey(sessionId), crypto.randomUUID());
    } catch {
      storage.removeItem(revisionKey(sessionId));
    }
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

export function storeComposerDraft(
  sessionId: string,
  draft: ComposerDraft,
  stamp?: string | null,
): StoredDraft {
  const value = serializeComposerDraft(draft);
  try {
    if (persistDraft(sessionId, value, true, stamp) === 'changed') return 'changed';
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

export function composerDraftStamp(sessionId: string, revision: number) {
  const current = revisions.get(sessionId);
  return current?.revision === revision ? (current.stored ?? null) : null;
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
  preserveForNext = preserveAttachments,
  steering?: { commandId: string; attachments: TextAttachment[] },
) {
  consumed.set(sessionId, Math.max(consumed.get(sessionId) ?? -1, revision));
  const current = revisions.get(sessionId);
  if (!current || (current.revision !== revision && !steering)) return;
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
  if (current.revision !== revision) {
    const { steeringFiles, attachments, ...rest } = previous;
    if (!steering || steeringFiles?.commandId !== steering.commandId || !attachments) return;
    const delivered = new Set(steering.attachments.map(textAttachmentKey));
    const remaining = attachments.filter(
      (item, index) =>
        !steeringFiles.indexes.includes(index) || !delivered.has(textAttachmentKey(item)),
    );
    const pinTokens = migratePinTokens(remaining, rest.pinTokens ?? {});
    writeComposerDraft(
      sessionId,
      {
        ...rest,
        attachments: remaining,
        pinTokens,
      },
      { onChanged: null },
    );
    window.dispatchEvent(
      new CustomEvent(COMPOSER_DRAFT_SENT, {
        detail: { sessionId, revision: current.revision, remaining, pinTokens },
      }),
    );
    return;
  }
  const references = preserveForNext
    ? previous.references.map((item) => ({ ...item, inline: false as const }))
    : [];
  writeComposerDraft(
    sessionId,
    {
      text: '',
      references,
      ...(preserveAttachments ? { attachments: previous.attachments } : {}),
      ...(preserveAttachments && previous.pinTokens ? { pinTokens: previous.pinTokens } : {}),
      ...(preserveForNext ? { images: previous.images, ...requestTools(previous) } : {}),
    },
    { onChanged: null },
  );
  window.dispatchEvent(
    new CustomEvent(COMPOSER_DRAFT_SENT, {
      detail: { sessionId, revision, preserveAttachments, preserveForNext, references },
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

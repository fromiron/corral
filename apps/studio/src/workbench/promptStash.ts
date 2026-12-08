import {
  IMAGE_MAX_BYTES,
  IMAGE_MAX_COUNT,
  type ImageAttachment,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import { validTextAttachments } from '@corral/core';
import { useSyncExternalStore } from 'react';
import { mergeTakenBack } from './sessionDraft.ts';

export const PROMPT_STASH_MAX_ENTRIES = 20;
export const PROMPT_STASH_MAX_TEXT_BYTES = 32 * 1024;
export const PROMPT_STASH_MAX_SESSION_BYTES = 32 * 1024 * 1024;
const IMAGE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const LEGACY_PREFIX = 'corral:prompt-stash:v1:';
const HANDOFF_PREFIX = 'corral:prompt-stash-handoff:';
const LEGACY_DATABASE = 'corral-prompt-stash-v2';
const DATABASE = 'corral-prompt-stash-v3';
const ENTRIES = 'entries';

export interface StashImage {
  name: string;
  sha256: string;
  mime: 'image/png';
  blob: Blob | null;
  expiresAt: string;
}

export type HeldImage = StashImage & { blob: Blob };

export interface StashEntry {
  sessionId: string;
  id: string;
  text: string;
  textAttachments: TextAttachment[];
  pinTokens: Record<string, string>;
  images: StashImage[];
  createdAt: string;
}

export interface StashDraft {
  text: string;
  textAttachments: readonly TextAttachment[];
  pinTokens: Readonly<Record<string, string>>;
  images: readonly { name: string; sha256: string; blob: Blob }[];
}

export type StashRefusal = 'empty' | 'full' | 'overTotal' | 'tooLarge' | 'unavailable';
export type StashResult = { ok: true; entry: StashEntry } | { ok: false; reason: StashRefusal };

export interface StashChange<T> {
  result: T;
  put?: readonly StashEntry[];
  remove?: readonly string[];
}

export interface StashStore {
  all(): Promise<StashEntry[]>;
  change<T>(sessionId: string, decide: (entries: StashEntry[]) => StashChange<T>): Promise<T>;
}

export interface RestoredDraft {
  text: string;
  attachments: TextAttachment[];
  images: ImageAttachment[];
  pinTokens: Record<string, string>;
}

export interface RestoreHost {
  current(): RestoredDraft & { sessionId: string; revision: number };
  upload(image: HeldImage): Promise<ImageAttachment>;
  commit(draft: RestoredDraft): 'committed' | 'changed' | 'failed';
}

export type RestoreResult =
  | { ok: true; expired: number; removed: boolean }
  | { ok: false; reason: 'attachments' | 'images' | 'changed' | 'failed' };

export interface StashInventory {
  live: ReadonlySet<string>;
  since: number;
  gone(sessionId: string): Promise<boolean>;
}

export interface PromptStashDeps {
  namespace: string;
  open(): Promise<StashStore>;
  now(): number;
  newId(): string;
  storage?: () => Storage;
}

const NONE: StashEntry[] = [];
const utf8 = (text: string) => new TextEncoder().encode(text).length;

const isHeld = (image: StashImage, now: number): image is HeldImage =>
  image.blob !== null && Date.parse(image.expiresAt) > now;

const entryBytes = (entry: StashEntry, now: number) =>
  utf8(entry.text) +
  utf8(JSON.stringify(entry.textAttachments)) +
  utf8(JSON.stringify(entry.pinTokens)) +
  entry.images.reduce((sum, image) => sum + (isHeld(image, now) ? image.blob.size : 0), 0);

const pruned = (entry: StashEntry, now: number): StashEntry =>
  entry.images.some((image) => image.blob && !isHeld(image, now))
    ? {
        ...entry,
        images: entry.images.map((image) =>
          isHeld(image, now) ? image : { ...image, blob: null },
        ),
      }
    : entry;

const validDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

const isImage = (value: unknown): value is StashImage => {
  const image = value as Partial<StashImage> | null;
  return (
    typeof image === 'object' &&
    image !== null &&
    typeof image.name === 'string' &&
    typeof image.sha256 === 'string' &&
    image.mime === 'image/png' &&
    (image.blob instanceof Blob || image.blob === null) &&
    validDate(image.expiresAt)
  );
};

const isEntry = (value: unknown): value is StashEntry => {
  const entry = value as Partial<StashEntry> | null;
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.sessionId === 'string' &&
    typeof entry.id === 'string' &&
    entry.id.length > 0 &&
    typeof entry.text === 'string' &&
    Array.isArray(entry.textAttachments) &&
    validTextAttachments(entry.textAttachments) &&
    typeof entry.pinTokens === 'object' &&
    entry.pinTokens !== null &&
    Object.values(entry.pinTokens).every((token) => typeof token === 'string') &&
    Array.isArray(entry.images) &&
    entry.images.length <= IMAGE_MAX_COUNT &&
    entry.images.every(isImage) &&
    validDate(entry.createdAt) &&
    Boolean(entry.text.trim() || entry.textAttachments.length || entry.images.length)
  );
};

const newestFirst = (entries: StashEntry[]) =>
  entries
    .filter(isEntry)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

const imageId = (sha256: string) => `image_${sha256}`;

function dropLegacy(legacy: (() => Storage) | undefined) {
  if (!legacy) return;
  try {
    const storage = legacy();
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(LEGACY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    return;
  }
}

export function createPromptStash(deps: PromptStashDeps) {
  const listeners = new Set<() => void>();
  let snapshot = new Map<string, StashEntry[]>();
  let version = 0;
  let loaded = false;
  let loading: Promise<void> | null = null;
  let opened: Promise<StashStore> | null = null;
  const restoring = new Set<string>();
  const handedInMemory = new Map<string, Set<string>>();
  const handoffKey = (sessionId: string) => `${HANDOFF_PREFIX}${deps.namespace}:${sessionId}`;
  const handedOff = (sessionId: string) => {
    const ids = new Set(handedInMemory.get(sessionId));
    try {
      const saved: unknown = JSON.parse(deps.storage?.().getItem(handoffKey(sessionId)) ?? '[]');
      if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') ids.add(id);
    } catch {
      return ids;
    }
    return ids;
  };
  const saveHandedOff = (sessionId: string, ids: ReadonlySet<string>) => {
    if (ids.size) handedInMemory.set(sessionId, new Set(ids));
    else handedInMemory.delete(sessionId);
    try {
      const storage = deps.storage?.();
      if (ids.size) storage?.setItem(handoffKey(sessionId), JSON.stringify([...ids]));
      else storage?.removeItem(handoffKey(sessionId));
    } catch {
      return;
    }
  };

  const storeOf = () => {
    opened ??= deps.open().then(
      (store) => {
        dropLegacy(deps.storage);
        return store;
      },
      (error: unknown) => {
        opened = null;
        throw error;
      },
    );
    return opened;
  };
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const publish = (sessionId: string, entries: StashEntry[]) => {
    const next = new Map(snapshot);
    const handed = handedOff(sessionId);
    const sorted = newestFirst(entries.filter((entry) => !handed.has(entry.id)));
    if (sorted.length) next.set(sessionId, sorted);
    else next.delete(sessionId);
    snapshot = next;
    version += 1;
    emit();
  };
  const load = () => {
    const started = version;
    loading ??= storeOf()
      .then((store) => store.all())
      .then(
        (all) => {
          const now = deps.now();
          for (const sessionId of new Set(
            all
              .filter(
                (entry) => pruned(entry, now) !== entry || handedOff(entry.sessionId).has(entry.id),
              )
              .map((entry) => entry.sessionId),
          ))
            void change(sessionId, () => ({ result: undefined })).catch(() => undefined);
          if (version !== started) return;
          const grouped = new Map<string, StashEntry[]>();
          for (const entry of all)
            grouped.set(entry.sessionId, [...(grouped.get(entry.sessionId) ?? []), entry]);
          snapshot = new Map(
            [...grouped]
              .map(([sessionId, entries]) => {
                const handed = handedOff(sessionId);
                return [
                  sessionId,
                  newestFirst(entries.filter((entry) => !handed.has(entry.id))),
                ] as const;
              })
              .filter(([, entries]) => entries.length > 0),
          );
          emit();
        },
        () => undefined,
      )
      .finally(() => {
        loaded = true;
        loading = null;
        emit();
      });
    return loading;
  };
  const change = async <T>(
    sessionId: string,
    decide: (entries: StashEntry[]) => StashChange<T>,
  ): Promise<T> => {
    const store = await storeOf();
    const now = deps.now();
    const handed = handedOff(sessionId);
    let after: StashEntry[] = [];
    let changed = false;
    const result = await store.change(sessionId, (stored) => {
      const entries = stored
        .map((entry) => pruned(entry, now))
        .filter((entry) => !handed.has(entry.id));
      const decision = decide(entries);
      const removed = new Set([
        ...(decision.remove ?? []),
        ...stored.filter((entry) => handed.has(entry.id)).map((entry) => entry.id),
      ]);
      const put = decision.put ?? [];
      const replaced = new Set([...removed, ...put.map((entry) => entry.id)]);
      const kept = entries.filter((entry) => !replaced.has(entry.id));
      const writes = [...put, ...kept.filter((entry) => !stored.includes(entry))];
      changed = Boolean(writes.length || removed.size);
      after = [...put, ...kept];
      return { result: decision.result, put: writes, remove: [...removed] };
    });
    if (handed.size) {
      const still = handedOff(sessionId);
      for (const id of handed) still.delete(id);
      saveHandedOff(sessionId, still);
    }
    if (changed) publish(sessionId, after);
    return result;
  };
  const remove = async (sessionId: string, id: string) => {
    try {
      await change(sessionId, () => ({ result: undefined, remove: [id] }));
      return true;
    } catch {
      return false;
    }
  };
  const removeSession = async (sessionId: string) => {
    try {
      await change(sessionId, (entries) => ({
        result: undefined,
        remove: entries.map((entry) => entry.id),
      }));
    } catch {
      return;
    }
  };
  const restorable = (entry: StashEntry, now = deps.now()) => {
    const kept = entry.images.filter((image) => isHeld(image, now)).length;
    return {
      attachments: entry.textAttachments.length + kept,
      expired: entry.images.length - kept,
    };
  };

  return {
    now: deps.now,
    loaded: () => loaded,
    entries: (sessionId: string) => snapshot.get(sessionId) ?? NONE,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!loaded) void load();
      return () => {
        listeners.delete(listener);
      };
    },
    restorable,
    remove,
    removeSession,
    async refresh(sessionId: string): Promise<StashEntry[]> {
      try {
        const store = await storeOf();
        const all = await store.all();
        publish(
          sessionId,
          all.filter((entry) => entry.sessionId === sessionId),
        );
      } catch {}
      return snapshot.get(sessionId) ?? NONE;
    },
    async pruneExpired(sessionId: string) {
      const now = deps.now();
      const current = snapshot.get(sessionId);
      if (!current?.some((entry) => entry.images.some((img) => img.blob && !isHeld(img, now))))
        return;
      try {
        await change(sessionId, () => ({ result: undefined }));
      } catch {}
    },

    async stash(sessionId: string, draft: StashDraft): Promise<StashResult> {
      if (!draft.text.trim() && !draft.textAttachments.length && !draft.images.length)
        return { ok: false, reason: 'empty' };
      const now = deps.now();
      const images: HeldImage[] = draft.images.map((image) => ({
        name: image.name,
        sha256: image.sha256,
        mime: 'image/png',
        blob: image.blob,
        expiresAt: new Date(now + IMAGE_LIFETIME_MS).toISOString(),
      }));
      const entry: StashEntry = {
        sessionId,
        id: deps.newId(),
        text: draft.text,
        textAttachments: [...draft.textAttachments],
        pinTokens: { ...draft.pinTokens },
        images,
        createdAt: new Date(now).toISOString(),
      };
      if (
        utf8(entry.text) > PROMPT_STASH_MAX_TEXT_BYTES ||
        entry.textAttachments.length > TEXT_ATTACHMENT_MAX_COUNT ||
        !validTextAttachments(entry.textAttachments) ||
        images.length > IMAGE_MAX_COUNT ||
        images.some((image) => image.blob.size > IMAGE_MAX_BYTES)
      )
        return { ok: false, reason: 'tooLarge' };
      try {
        const refused = await change(sessionId, (entries) => {
          if (entries.length >= PROMPT_STASH_MAX_ENTRIES) return { result: 'full' as const };
          const total = entries.reduce((sum, item) => sum + entryBytes(item, now), 0);
          if (total + entryBytes(entry, now) > PROMPT_STASH_MAX_SESSION_BYTES)
            return { result: 'overTotal' as const };
          return { result: null, put: [entry] };
        });
        return refused ? { ok: false, reason: refused } : { ok: true, entry };
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    },

    async restore(sessionId: string, entryId: string, host: RestoreHost): Promise<RestoreResult> {
      const start = host.current();
      const key = `${sessionId}\u0000${entryId}`;
      if (start.sessionId !== sessionId || restoring.has(key))
        return { ok: false, reason: 'failed' };
      restoring.add(key);
      try {
        let entry: StashEntry | undefined;
        try {
          entry = await change(sessionId, (entries) => ({
            result: entries.find((item) => item.id === entryId && isEntry(item)),
          }));
        } catch {
          return { ok: false, reason: 'failed' };
        }
        if (!entry) return { ok: false, reason: 'failed' };
        const now = deps.now();
        const kept = entry.images.filter((image) => isHeld(image, now));
        const held = new Set(start.attachments.map(textAttachmentKey));
        const attachments =
          start.attachments.length +
          entry.textAttachments.filter((item) => !held.has(textAttachmentKey(item))).length;
        if (attachments > TEXT_ATTACHMENT_MAX_COUNT) return { ok: false, reason: 'attachments' };
        const heldImages = new Set(start.images.map((image) => image.imageId));
        const images =
          start.images.length +
          kept.filter((image) => !heldImages.has(imageId(image.sha256))).length;
        if (images > IMAGE_MAX_COUNT) return { ok: false, reason: 'images' };
        let uploaded: ImageAttachment[];
        try {
          uploaded = await Promise.all(kept.map((image) => host.upload(image)));
        } catch {
          return { ok: false, reason: 'failed' };
        }
        if (
          uploaded.some(
            (image, index) =>
              image.imageId !== imageId(kept[index]?.sha256 ?? '') ||
              image.sha256 !== kept[index]?.sha256,
          )
        )
          return { ok: false, reason: 'failed' };
        const current = host.current();
        if (
          current.sessionId !== sessionId ||
          current.revision !== start.revision ||
          JSON.stringify(current) !== JSON.stringify(start)
        )
          return { ok: false, reason: 'failed' };
        const merged = mergeTakenBack(current, {
          text: entry.text,
          attachments: entry.textAttachments,
          images: uploaded,
        });
        const keys = new Set(merged.attachments.map(textAttachmentKey));
        const pinTokens = Object.fromEntries(
          Object.entries({ ...entry.pinTokens, ...current.pinTokens }).filter(([attachment]) =>
            keys.has(attachment),
          ),
        );
        const committed = host.commit({
          text: merged.text,
          attachments: merged.attachments,
          images: merged.images,
          pinTokens,
        });
        if (committed !== 'committed') return { ok: false, reason: committed };
        saveHandedOff(sessionId, new Set([...handedOff(sessionId), entryId]));
        publish(sessionId, snapshot.get(sessionId) ?? NONE);
        const removed = await remove(sessionId, entryId);
        return { ok: true, expired: entry.images.length - kept.length, removed };
      } finally {
        restoring.delete(key);
      }
    },

    async sweep({ live, since, gone }: StashInventory) {
      let all: StashEntry[];
      try {
        all = await (await storeOf()).all();
      } catch {
        return;
      }
      for (const sessionId of new Set(all.map((entry) => entry.sessionId))) {
        if (live.has(sessionId) || !(await gone(sessionId).catch(() => false))) continue;
        await change(sessionId, (entries) => ({
          result: undefined,
          remove: entries
            .filter((entry) => !(Date.parse(entry.createdAt) >= since))
            .map((entry) => entry.id),
        })).catch(() => undefined);
      }
    },
  };
}

export type PromptStash = ReturnType<typeof createPromptStash>;

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function openIndexedDbStash(
  factory: IDBFactory | undefined,
  keyRange: typeof IDBKeyRange | undefined,
  namespace: string,
): Promise<StashStore> {
  if (!factory || !keyRange) throw new Error('IndexedDB is unavailable in this browser.');
  factory.deleteDatabase(LEGACY_DATABASE);
  const opening = factory.open(DATABASE, 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore(ENTRIES, { keyPath: ['namespace', 'sessionId', 'id'] });
  };
  const database = await done(opening);
  const finished = (transaction: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('The stash write was aborted.'));
    });
  return {
    async all() {
      const transaction = database.transaction(ENTRIES, 'readonly');
      const read = done(
        transaction.objectStore(ENTRIES).getAll(keyRange.bound([namespace], [namespace, []])),
      );
      await finished(transaction);
      return (await read) as StashEntry[];
    },
    async change(sessionId, decide) {
      const transaction = database.transaction(ENTRIES, 'readwrite');
      const store = transaction.objectStore(ENTRIES);
      const committed = finished(transaction);
      const read = store.getAll(keyRange.bound([namespace, sessionId], [namespace, sessionId, []]));
      const decided = new Promise<ReturnType<typeof decide>>((resolve, reject) => {
        read.onsuccess = () => {
          try {
            const decision = decide(read.result as StashEntry[]);
            for (const id of decision.remove ?? []) store.delete([namespace, sessionId, id]);
            for (const entry of decision.put ?? []) store.put({ ...entry, namespace });
            resolve(decision);
          } catch (error) {
            transaction.abort();
            reject(error);
          }
        };
        read.onerror = () => reject(read.error);
      });
      const [decision] = await Promise.all([decided, committed]);
      return decision.result;
    },
  };
}

export const createBrowserPromptStash = (namespace: string) =>
  createPromptStash({
    namespace,
    open: () => openIndexedDbStash(globalThis.indexedDB, globalThis.IDBKeyRange, namespace),
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    storage: () => localStorage,
  });

export function usePromptStash(stash: PromptStash, sessionId: string): StashEntry[] {
  return useSyncExternalStore(
    stash.subscribe,
    () => stash.entries(sessionId),
    () => NONE,
  );
}

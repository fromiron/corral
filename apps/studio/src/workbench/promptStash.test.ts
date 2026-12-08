// @vitest-environment jsdom
import {
  IMAGE_MAX_BYTES,
  type ImageAttachment,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStashStore } from './promptStash.testing.ts';
import {
  createPromptStash,
  type HeldImage,
  PROMPT_STASH_MAX_ENTRIES,
  type RestoreHost,
} from './promptStash.ts';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 8, 9, 0, 0);

afterEach(() => localStorage.clear());

function setup(seed = memoryStashStore()) {
  const clock = { now: START };
  let next = 0;
  const stash = createPromptStash({
    namespace: 'test',
    open: async () => seed.store,
    now: () => clock.now,
    newId: () => `stash-${++next}`,
    storage: () => localStorage,
  });
  return { stash, clock, ...seed };
}

const thread = createTextAttachment('Other.md', 'text/markdown', 'the other turns', {
  kind: 'thread',
  projectId: 'project',
  sessionId: 'other',
  revision: 3,
  throughEntryId: null,
  throughRunId: 'run_other',
  turns: 2,
  snapshotAt: '2026-12-01T00:00:00.000Z',
  truncated: false,
});
const file = (index: number) =>
  createTextAttachment(`note-${index}.txt`, 'text/plain', `note ${index}`);
const sha = (index: number) => index.toString(16).padStart(64, '0');
const png = (index: number, size = 8) => ({
  name: `shot-${index}.png`,
  sha256: sha(index),
  blob: new Blob([new Uint8Array(size)], { type: 'image/png' }),
});
const uploaded = (image: HeldImage): ImageAttachment => ({
  kind: 'image_attachment',
  imageId: `image_${image.sha256}`,
  name: image.name,
  mime: 'image/png',
  bytes: image.blob.size,
  sha256: image.sha256,
  width: 1,
  height: 1,
});

interface Draft {
  sessionId: string;
  revision: number;
  text: string;
  attachments: TextAttachment[];
  images: ImageAttachment[];
  pinTokens: Record<string, string>;
}
const draft = (patch: Partial<Draft> = {}): Draft => ({
  sessionId: 'session-a',
  revision: 1,
  text: '',
  attachments: [],
  images: [],
  pinTokens: {},
  ...patch,
});
function host(current: Draft) {
  const box = { current };
  const committed: Parameters<RestoreHost['commit']>[0][] = [];
  const value: RestoreHost = {
    current: () => box.current,
    upload: vi.fn(async (image: HeldImage) => uploaded(image)),
    commit: (next) => {
      committed.push(next);
      return 'committed';
    },
  };
  return { host: value, box, committed };
}

const listed = async (stash: ReturnType<typeof setup>['stash'], sessionId: string) => {
  const stop = stash.subscribe(() => {});
  await vi.waitFor(() => expect(stash.loaded()).toBe(true));
  stop();
  return stash.entries(sessionId);
};

describe('prompt stash', () => {
  it('keeps an attachment-only draft with its pin tokens and brings it back as pinned', async () => {
    const { stash, records } = setup();
    const pinTokens = { [textAttachmentKey(thread)]: '@"Other"' };
    const result = await stash.stash('session-a', {
      text: '',
      textAttachments: [thread],
      pinTokens,
      images: [png(1)],
    });
    expect(result.ok).toBe(true);
    expect((await listed(stash, 'session-b')).length).toBe(0);
    const [entry] = await listed(stash, 'session-a');
    expect(entry?.images[0]?.sha256).toBe(sha(1));
    const { host: h, committed } = host(draft());
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: true,
      expired: 0,
      removed: true,
    });
    expect(committed).toHaveLength(1);
    expect(committed[0]?.attachments).toEqual([thread]);
    expect(committed[0]?.attachments[0]?.provenance).toEqual(thread.provenance);
    expect(committed[0]?.pinTokens).toEqual(pinTokens);
    expect(committed[0]?.images.map((image) => image.sha256)).toEqual([sha(1)]);
    expect(records.size).toBe(0);
    expect(stash.entries('session-a')).toEqual([]);
  });

  it('adds to the text being written, after one blank line', async () => {
    const { stash } = setup();
    await stash.stash('session-a', {
      text: '첫 글',
      textAttachments: [],
      pinTokens: {},
      images: [],
    });
    const [entry] = await listed(stash, 'session-a');
    const { host: h, committed } = host(draft({ text: '급한 글' }));
    await stash.restore('session-a', entry?.id ?? '', h);
    expect(committed[0]?.text).toBe('급한 글\n\n첫 글');
  });

  it('refuses a restore that would pass five text attachments and changes nothing', async () => {
    const { stash, records } = setup();
    await stash.stash('session-a', {
      text: 'later',
      textAttachments: [file(5), file(6)],
      pinTokens: {},
      images: [],
    });
    const [entry] = await listed(stash, 'session-a');
    const { host: h, committed } = host(draft({ attachments: [1, 2, 3, 4].map(file) }));
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: false,
      reason: 'attachments',
    });
    expect(committed).toEqual([]);
    expect(records.size).toBe(1);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it('counts an attachment the input already holds once', async () => {
    const { stash } = setup();
    await stash.stash('session-a', {
      text: '',
      textAttachments: [file(4), file(5)],
      pinTokens: {},
      images: [],
    });
    const [entry] = await listed(stash, 'session-a');
    const { host: h, committed } = host(draft({ attachments: [1, 2, 3, 4].map(file) }));
    expect((await stash.restore('session-a', entry?.id ?? '', h)).ok).toBe(true);
    expect(committed[0]?.attachments).toHaveLength(5);
  });

  it('refuses a restore that would pass three images', async () => {
    const { stash, records } = setup();
    await stash.stash('session-a', {
      text: '',
      textAttachments: [],
      pinTokens: {},
      images: [png(7), png(8)],
    });
    const [entry] = await listed(stash, 'session-a');
    const held = [png(1), png(2)].map((image) =>
      uploaded({ ...image, mime: 'image/png', expiresAt: '' }),
    );
    const { host: h, committed } = host(draft({ images: held }));
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: false,
      reason: 'images',
    });
    expect(committed).toEqual([]);
    expect(records.size).toBe(1);
  });

  it('keeps the draft and lists nothing when the store refuses the write', async () => {
    const { stash, control } = setup();
    control.refuse = true;
    expect(
      await stash.stash('session-a', {
        text: 'keep me',
        textAttachments: [],
        pinTokens: {},
        images: [],
      }),
    ).toEqual({ ok: false, reason: 'unavailable' });
    expect(await listed(stash, 'session-a')).toEqual([]);
  });

  it('leaves the entry in the stash when the conversation changes while images upload', async () => {
    const { stash, records } = setup();
    await stash.stash('session-a', {
      text: 'x',
      textAttachments: [],
      pinTokens: {},
      images: [png(1)],
    });
    const [entry] = await listed(stash, 'session-a');
    const { host: h, box, committed } = host(draft());
    h.upload = async (image) => {
      box.current = draft({ sessionId: 'session-b' });
      return uploaded(image);
    };
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(committed).toEqual([]);
    expect(records.size).toBe(1);
  });

  it('leaves the entry in the stash when the input changes while images upload', async () => {
    const { stash, records } = setup();
    await stash.stash('session-a', {
      text: 'x',
      textAttachments: [],
      pinTokens: {},
      images: [png(1)],
    });
    const [entry] = await listed(stash, 'session-a');
    const { host: h, box, committed } = host(draft());
    h.upload = async (image) => {
      box.current = draft({ revision: 2, text: 'typed meanwhile' });
      return uploaded(image);
    };
    expect((await stash.restore('session-a', entry?.id ?? '', h)).ok).toBe(false);
    expect(committed).toEqual([]);
    expect(records.size).toBe(1);
  });

  it('keeps the entry when the input could not be written', async () => {
    const { stash, records } = setup();
    await stash.stash('session-a', { text: 'x', textAttachments: [], pinTokens: {}, images: [] });
    const [entry] = await listed(stash, 'session-a');
    const { host: h } = host(draft());
    h.commit = () => 'failed';
    expect((await stash.restore('session-a', entry?.id ?? '', h)).ok).toBe(false);
    expect(records.size).toBe(1);
  });

  it('hands an entry over once when its removal fails, and removes it on a later access', async () => {
    const seed = memoryStashStore();
    const { stash, records, control } = setup(seed);
    await stash.stash('session-a', {
      text: 'once',
      textAttachments: [],
      pinTokens: {},
      images: [],
    });
    const [entry] = await listed(stash, 'session-a');
    control.refuseRemove = true;
    const { host: h, committed } = host(draft());
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: true,
      expired: 0,
      removed: false,
    });
    expect(committed.map((next) => next.text)).toEqual(['once']);
    expect(stash.entries('session-a')).toEqual([]);
    expect(records.size).toBe(1);
    expect((await stash.restore('session-a', entry?.id ?? '', h)).ok).toBe(false);
    expect(committed).toHaveLength(1);

    const reloaded = setup(seed);
    expect(await listed(reloaded.stash, 'session-a')).toEqual([]);
    const again = host(draft());
    expect((await reloaded.stash.restore('session-a', entry?.id ?? '', again.host)).ok).toBe(false);
    expect(again.committed).toEqual([]);
    control.refuseRemove = false;
    await reloaded.stash.stash('session-a', {
      text: 'next',
      textAttachments: [],
      pinTokens: {},
      images: [],
    });
    expect([...records.values()].map((item) => item.text)).toEqual(['next']);
    expect(localStorage.getItem('corral:prompt-stash-handoff:test:session-a')).toBeNull();
  });

  it('refuses the 21st entry without deleting an older one', async () => {
    const { stash, records } = setup();
    for (let index = 0; index < PROMPT_STASH_MAX_ENTRIES; index += 1)
      expect(
        (
          await stash.stash('session-a', {
            text: `글 ${index}`,
            textAttachments: [],
            pinTokens: {},
            images: [],
          })
        ).ok,
      ).toBe(true);
    expect(
      await stash.stash('session-a', {
        text: 'one more',
        textAttachments: [],
        pinTokens: {},
        images: [],
      }),
    ).toEqual({ ok: false, reason: 'full' });
    expect(records.size).toBe(PROMPT_STASH_MAX_ENTRIES);
  });

  it('refuses an entry that would pass 32 MiB for the conversation without deleting one', async () => {
    const { stash, records } = setup();
    const heavy = (index: number) => ({
      text: `heavy ${index}`,
      textAttachments: [],
      pinTokens: {},
      images: [0, 1, 2].map((n) => png(index * 3 + n, IMAGE_MAX_BYTES)),
    });
    for (let index = 0; index < 10; index += 1)
      expect((await stash.stash('session-a', heavy(index))).ok).toBe(true);
    expect(await stash.stash('session-a', heavy(10))).toEqual({ ok: false, reason: 'overTotal' });
    expect(records.size).toBe(10);
    expect((await stash.stash('session-b', heavy(11))).ok).toBe(true);
  });

  it('leaves out images older than seven days and restores the rest', async () => {
    const { stash, clock } = setup();
    await stash.stash('session-a', {
      text: 'old note',
      textAttachments: [file(1)],
      pinTokens: {},
      images: [png(1)],
    });
    clock.now = START + 8 * DAY;
    const [entry] = await listed(stash, 'session-a');
    expect(entry && stash.restorable(entry)).toEqual({ attachments: 1, expired: 1 });
    const { host: h, committed } = host(draft());
    expect(await stash.restore('session-a', entry?.id ?? '', h)).toEqual({
      ok: true,
      expired: 1,
      removed: true,
    });
    expect(h.upload).not.toHaveBeenCalled();
    expect(committed[0]?.text).toBe('old note');
    expect(committed[0]?.attachments).toEqual([file(1)]);
    expect(committed[0]?.images).toEqual([]);
  });

  it('drops the bytes of expired images on the next read, keeping their names and count', async () => {
    const { stash, clock, records } = setup();
    const heavy = (index: number) => ({
      text: '',
      textAttachments: [],
      pinTokens: {},
      images: [0, 1, 2].map((n) => png(index * 3 + n, IMAGE_MAX_BYTES)),
    });
    for (let index = 0; index < 10; index += 1)
      expect((await stash.stash('session-a', heavy(index))).ok).toBe(true);
    clock.now = START + 8 * DAY;
    await listed(stash, 'session-a');
    await vi.waitFor(() =>
      expect(
        [...records.values()].flatMap((entry) => entry.images).every((image) => !image.blob),
      ).toBe(true),
    );
    expect((await stash.stash('session-a', heavy(10))).ok).toBe(true);
    const first = stash
      .entries('session-a')
      .find((entry) => entry.images[0]?.name === 'shot-0.png');
    expect(first && stash.restorable(first)).toEqual({ attachments: 0, expired: 3 });
    expect(first?.images.map((image) => [image.name, image.sha256])).toEqual(
      [0, 1, 2].map((n) => [`shot-${n}.png`, sha(n)]),
    );
  });

  it('removes the old browser-storage stash the first time it opens', async () => {
    localStorage.setItem('corral:prompt-stash:v1:session-a', '[]');
    localStorage.setItem('corral:session-draft:session-a', 'draft');
    const { stash } = setup();
    await listed(stash, 'session-a');
    expect(localStorage.getItem('corral:prompt-stash:v1:session-a')).toBeNull();
    expect(localStorage.getItem('corral:session-draft:session-a')).toBe('draft');
  });

  it('goes with a deleted conversation, and the sweep takes stashes of conversations that are gone', async () => {
    const { stash, records } = setup();
    for (const sessionId of ['session-a', 'session-b', 'session-c'])
      await stash.stash(sessionId, {
        text: sessionId,
        textAttachments: [],
        pinTokens: {},
        images: [],
      });
    await stash.removeSession('session-a');
    expect([...records.values()].map((entry) => entry.sessionId).sort()).toEqual([
      'session-b',
      'session-c',
    ]);
    const asked: string[] = [];
    await stash.sweep({
      live: new Set(['session-b']),
      since: START + 1,
      gone: async (sessionId) => {
        asked.push(sessionId);
        return true;
      },
    });
    expect(asked).toEqual(['session-c']);
    expect([...records.values()].map((entry) => entry.sessionId)).toEqual(['session-b']);
    expect(stash.entries('session-c')).toEqual([]);
  });

  describe('the sweep of conversations that are gone', () => {
    const note = (text: string) => ({ text, textAttachments: [], pinTokens: {}, images: [] });
    function owners() {
      const memory = memoryStashStore();
      const clock = { now: START };
      let next = 0;
      const of = (namespace: string) =>
        createPromptStash({
          namespace,
          open: async () => memory.scoped(namespace),
          now: () => clock.now,
          newId: () => `stash-${++next}`,
        });
      return { memory, clock, demo: of('demo'), server: of('server:workspace') };
    }
    const sessionsOf = (memory: ReturnType<typeof memoryStashStore>, namespace: string) =>
      [...memory.records.values()]
        .filter((entry) => entry.namespace === namespace)
        .map((entry) => entry.sessionId)
        .sort();

    it('in the demo never sees or takes the server stashes, nor the reverse', async () => {
      const { memory, demo, server } = owners();
      await server.stash('session-real', note('real'));
      await demo.stash('session-demo', note('demo'));
      expect(await listed(demo, 'session-real')).toEqual([]);
      const everything = { live: new Set<string>(), since: START + 1, gone: async () => true };
      await demo.sweep(everything);
      expect(sessionsOf(memory, 'server:workspace')).toEqual(['session-real']);
      expect(sessionsOf(memory, 'demo')).toEqual([]);
      await demo.stash('session-demo', note('demo again'));
      await server.sweep(everything);
      expect(sessionsOf(memory, 'demo')).toEqual(['session-demo']);
      expect(sessionsOf(memory, 'server:workspace')).toEqual([]);
    });

    it('keeps what was stashed at or after the inventory started', async () => {
      const { memory, clock, server } = owners();
      await server.stash('session-old', note('old'));
      clock.now = START + 5;
      await server.stash('session-new', note('new'));
      await server.sweep({ live: new Set(), since: START + 5, gone: async () => true });
      expect(sessionsOf(memory, 'server:workspace')).toEqual(['session-new']);
    });

    it('keeps the stash when the conversation is not confirmed gone', async () => {
      const { memory, server } = owners();
      await server.stash('session-failed', note('failed'));
      await server.stash('session-there', note('there'));
      await server.sweep({
        live: new Set(),
        since: START + 1,
        gone: async (sessionId) => {
          if (sessionId === 'session-failed') throw new Error('offline');
          return false;
        },
      });
      expect(sessionsOf(memory, 'server:workspace')).toEqual(['session-failed', 'session-there']);
    });
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROMPT_STASH_MAX_BYTES,
  PROMPT_STASH_MAX_ENTRIES,
  readStash,
  stashPrompt,
  takeStashed,
  withRestored,
} from './promptStash.ts';
import { clearDeletedSessionLocal } from './sessionLocal.ts';

const at = (index: number) => ({
  id: `stash-${index}`,
  createdAt: new Date(Date.UTC(2026, 11, 7, 9, 0, index)).toISOString(),
});

afterEach(() => localStorage.clear());

describe('prompt stash', () => {
  it('keeps each conversation apart and survives a reload of the page', () => {
    expect(stashPrompt('session-a', '첫 글', at(1)).ok).toBe(true);
    expect(readStash('session-b')).toEqual([]);
    const stored = localStorage.getItem('corral:prompt-stash:v1:session-a');
    localStorage.clear();
    expect(readStash('session-a')).toEqual([]);
    localStorage.setItem('corral:prompt-stash:v1:session-a', stored ?? '');
    expect(readStash('session-a').map((entry) => entry.text)).toEqual(['첫 글']);
  });

  it('restores without losing the text being written and takes the entry out', () => {
    stashPrompt('session-a', '첫 글', at(1));
    const entry = takeStashed('session-a', 'stash-1');
    expect(entry?.text).toBe('첫 글');
    expect(withRestored('급한 글', entry?.text ?? '')).toBe('급한 글\n\n첫 글');
    expect(withRestored('  \n', '첫 글')).toBe('첫 글');
    expect(readStash('session-a')).toEqual([]);
  });

  it('refuses past the limits instead of dropping older entries', () => {
    for (let index = 0; index < PROMPT_STASH_MAX_ENTRIES; index += 1)
      expect(stashPrompt('session-a', `글 ${index}`, at(index)).ok).toBe(true);
    expect(stashPrompt('session-a', 'one more', at(99))).toEqual({ ok: false, reason: 'full' });
    expect(readStash('session-a')).toHaveLength(PROMPT_STASH_MAX_ENTRIES);
    expect(readStash('session-a').at(-1)?.text).toBe('글 0');
    const wide = '가'.repeat(Math.floor(PROMPT_STASH_MAX_BYTES / 3) + 1);
    expect(stashPrompt('session-b', wide, at(1))).toEqual({ ok: false, reason: 'tooLarge' });
    expect(stashPrompt('session-b', '   ', at(2))).toEqual({ ok: false, reason: 'empty' });
  });

  it('drops malformed stored entries and goes with the deleted conversation', () => {
    localStorage.setItem(
      'corral:prompt-stash:v1:session-a',
      JSON.stringify([
        { id: 'ok', text: 'kept', createdAt: '2026-12-07T09:00:00.000Z' },
        { id: 'no-date', text: 'dropped' },
        { id: '', text: 'dropped', createdAt: '2026-12-07T09:00:00.000Z' },
        { id: 'image', text: { src: 'x' }, createdAt: '2026-12-07T09:00:00.000Z' },
      ]),
    );
    expect(readStash('session-a').map((entry) => entry.id)).toEqual(['ok']);
    clearDeletedSessionLocal('session-a');
    expect(localStorage.getItem('corral:prompt-stash:v1:session-a')).toBeNull();
    expect(readStash('session-a')).toEqual([]);
  });
});

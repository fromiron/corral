import { describe, expect, it } from 'vitest';
import { FAILURE_CODES, FAILURE_REASONS, failureSentence } from '../src/failure-text.ts';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

const CATALOGS = { en: en.Errors, ko: ko.Errors } as unknown as Record<
  string,
  Record<string, string>
>;

function sentences(failure: unknown): string[] {
  const key = failureSentence(failure);
  return Object.values(CATALOGS).map((catalog) => catalog[key] as string);
}

describe('what a refused or failed request says', () => {
  it.each(FAILURE_CODES)('%s has a sentence in both languages', (code) => {
    expect(failureSentence({ code, status: 409 })).not.toBe('other');
    for (const text of sentences({ code, status: 409 })) {
      expect(text).toBeTruthy();
      expect(text).not.toContain(code);
    }
  });

  it.each(FAILURE_REASONS)('the reason %s has a sentence in both languages', (reason) => {
    expect(failureSentence({ code: 'CAPABILITY_DENIED', reason })).not.toBe('denied');
    for (const text of sentences({ code: 'CAPABILITY_DENIED', reason })) {
      expect(text).toBeTruthy();
      expect(text).not.toContain(reason);
    }
  });

  it.each([
    [{ code: 'SOMETHING_ADDED_LATER', status: 409, message: 'lease lease_9 is held' }, 'other'],
    [{ code: 'UNKNOWN', status: 502, message: 'Bad Gateway' }, 'unreachable'],
    [{ code: 'UNKNOWN', status: 0, message: '' }, 'unreachable'],
    [new TypeError('Failed to fetch'), 'unreachable'],
    [{ code: 'LIMIT_REACHED', status: 429 }, 'rate'],
    [{ code: 'LIMIT_REACHED', status: 413 }, 'limit'],
    [{ code: 'RUN_ALREADY_ACTIVE', reason: 'terminal_active' }, 'terminalActive'],
    [{ code: 'RUN_ALREADY_ACTIVE', reason: 'not_a_known_reason' }, 'busy'],
    [{ ok: false, error: 'revision_conflict', message: 'revision 4 is stale' }, 'changed'],
    [{ ok: false, error: 'storage_unavailable', message: 'Could not save: TypeError' }, 'storage'],
    [new Error('ENOENT: /home/someone/project'), 'other'],
    ['a string', 'other'],
    [null, 'other'],
  ] as const)('%j reads as %s, never as its own words', (failure, sentence) => {
    expect(failureSentence(failure)).toBe(sentence);
    for (const text of sentences(failure)) expect(text).toBeTruthy();
  });

  it('the two languages hold the same sentences', () => {
    expect(Object.keys(CATALOGS.ko as object).sort()).toEqual(
      Object.keys(CATALOGS.en as object).sort(),
    );
  });
});

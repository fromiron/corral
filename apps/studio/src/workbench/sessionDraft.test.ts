// @vitest-environment jsdom
import { createTextAttachment } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { parseComposerDraft, serializeComposerDraft } from './sessionDraft.ts';

// UX-02: a draft keeps its text, what it is for, and the exact things it references.

const result = {
  id: 'result:av_1',
  kind: 'result' as const,
  label: 'draft v1',
  reference: { kind: 'result' as const, runId: 'run_1', artifactVersionId: 'av_1' },
};

describe('composer draft (UX-02)', () => {
  it('keeps text, intent, target and references through storage', () => {
    const draft = {
      text: 'Compare with @"draft v1"',
      intent: 'steer' as const,
      target: 'exec_1',
      targetLabel: 'Research · #1',
      references: [result],
      attachments: [createTextAttachment('notes.txt', 'text/plain', 'Private body 한국어')],
      images: [
        {
          kind: 'image_attachment' as const,
          imageId: 'image_pixel',
          name: 'pixel.png',
          mime: 'image/png' as const,
          bytes: 70,
          sha256: 'a'.repeat(64),
          width: 1,
          height: 1,
        },
      ],
      taskScope: 'review_only' as const,
      verificationScope: 'release' as const,
    };
    expect(parseComposerDraft(serializeComposerDraft(draft))).toEqual(draft);
  });

  it('reads a draft saved with an Ultra choice without it', () => {
    const saved = JSON.stringify({
      v: 2,
      text: 'Hello',
      intent: 'next',
      references: [],
      qualityPreset: 'ultra',
      ultra: { version: 2, modelProfiles: ['model-a', 'model-b'], verifierProfile: 'model-b' },
    });
    const draft = parseComposerDraft(saved);
    expect(draft.text).toBe('Hello');
    expect(draft).not.toHaveProperty('qualityPreset');
    expect(draft).not.toHaveProperty('ultra');
  });

  it('reads an older text-only draft as text', () => {
    expect(parseComposerDraft('Keep this purpose')).toEqual({
      text: 'Keep this purpose',
      intent: null,
      target: null,
      targetLabel: null,
      references: [],
    });
    expect(parseComposerDraft(null).text).toBe('');
    // A request that merely starts with a brace is text, not a broken draft.
    expect(parseComposerDraft('{ not json').text).toBe('{ not json');
  });

  it('drops references and intents it cannot trust', () => {
    const stored = JSON.stringify({
      v: 2,
      text: 'x',
      intent: 'delete-everything',
      target: 7,
      references: [result, { id: 'x', kind: 'file' }, null, 'nope'],
    });
    expect(parseComposerDraft(stored)).toEqual({
      text: 'x',
      intent: null,
      target: null,
      targetLabel: null,
      references: [result],
    });
  });

  it('stores nothing for an empty draft', () => {
    expect(
      serializeComposerDraft({
        text: '',
        intent: null,
        target: null,
        targetLabel: null,
        references: [],
      }),
    ).toBeNull();
  });

  it('keeps the permission choice before text is entered and ignores unknown modes', () => {
    const draft = { ...parseComposerDraft(null), permissionMode: 'ask' as const };
    expect(parseComposerDraft(serializeComposerDraft(draft))).toEqual(draft);
    for (const permissionMode of ['ask', 'accept_edits', 'accept_checks', 'auto']) {
      expect(
        parseComposerDraft(JSON.stringify({ v: 2, ...draft, permissionMode })).permissionMode,
      ).toBe(permissionMode);
    }
    expect(
      parseComposerDraft(JSON.stringify({ v: 2, ...draft, permissionMode: 'unrestricted' }))
        .permissionMode,
    ).toBeUndefined();
  });
  it('keeps a pinned Auto work style without text and drops invalid revisions', () => {
    const draft = {
      ...parseComposerDraft(null),
      harness: { profileId: 'reviewed-native', revision: 2 },
    };
    expect(parseComposerDraft(serializeComposerDraft(draft))).toEqual(draft);
    expect(
      parseComposerDraft(
        JSON.stringify({
          v: 2,
          ...draft,
          harness: { profileId: 'reviewed-native', revision: 0 },
        }),
      ).harness,
    ).toBeUndefined();
  });
});

it('stores meeting recipient choices without text and rejects malformed saved recipient values', () => {
  const draft = { ...parseComposerDraft(null), meetingMentions: ['p1', 'p2'] };
  expect(parseComposerDraft(serializeComposerDraft(draft))).toEqual(draft);
  expect(
    parseComposerDraft(JSON.stringify({ v: 2, meetingMentions: ['p1', null, 9] })).meetingMentions,
  ).toEqual(['p1']);
});

// features/composer-flow.md 대기 요청과 넘겨받기: a question's unsent text goes to the end of the
// conversation's stored draft when no request box of that conversation takes it.
describe('a carried answer', () => {
  it('becomes an empty draft, or joins a written one after a blank line, keeping the rest', async () => {
    const { carryAnswerToDraft, readComposerDraft, writeComposerDraft } = await import(
      './sessionDraft.ts'
    );
    const attachment = createTextAttachment('notes.txt', 'text/plain', 'kept');
    carryAnswerToDraft('session_empty', 'Use staging');
    expect(readComposerDraft('session_empty').text).toBe('Use staging');
    writeComposerDraft('session_full', {
      ...parseComposerDraft(null),
      text: 'Also check the docs  \n',
      attachments: [attachment],
    });
    carryAnswerToDraft('session_full', 'Use staging');
    expect(readComposerDraft('session_full')).toMatchObject({
      text: 'Also check the docs\n\nUse staging',
      attachments: [attachment],
    });
  });
});

// features/transparent-context.md 보관함: the revision other windows compare a restore against.
describe('the shared draft revision', () => {
  it('moves with every write and removal, never back to an earlier one, and not on a read', async () => {
    const {
      clearSessionDraft,
      composerDraftRevision,
      readComposerDraft,
      storeComposerDraft,
      writeComposerDraft,
    } = await import('./sessionDraft.ts');
    const revision = () => localStorage.getItem('corral:session-draft-revision:shared');
    const draft = (text: string) => ({ ...parseComposerDraft(null), text });
    composerDraftRevision('shared');
    expect(revision()).toBeNull();
    writeComposerDraft('shared', draft('one'));
    const first = revision();
    expect(first).not.toBeNull();
    writeComposerDraft('shared', draft('one'));
    readComposerDraft('shared');
    expect(revision()).toBe(first);
    writeComposerDraft('shared', draft(''));
    expect(localStorage.getItem('corral:session-draft:shared')).toBeNull();
    const cleared = revision();
    expect([null, first]).not.toContain(cleared);
    writeComposerDraft('shared', draft('one'));
    expect([null, first, cleared]).not.toContain(revision());

    localStorage.setItem('corral:session-draft-revision:shared', 'another-window');
    localStorage.setItem(
      'corral:session-draft:shared',
      serializeComposerDraft(draft('theirs')) ?? '',
    );
    expect(storeComposerDraft('shared', draft('one\n\nrestored'))).toBe('changed');
    expect(readComposerDraft('shared').text).toBe('theirs');
    expect(revision()).toBe('another-window');

    clearSessionDraft('shared');
    expect(localStorage.getItem('corral:session-draft:shared')).toBeNull();
    expect(revision()).toBeNull();
  });
});

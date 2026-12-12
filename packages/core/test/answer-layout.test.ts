import { expect, it } from 'vitest';
import {
  answerRequest,
  type NewSessionEntry,
  planSessionEntry,
  readAnswerRequest,
  type WorkSession,
} from '../src/index.ts';

it('rebuilds multiline answers without ids, descriptions, attachments or another copy of the text', () => {
  const reply = answerRequest(
    {
      key: 'internal_key',
      questions: [
        {
          id: 'hidden_id',
          kind: 'single',
          prompt: 'Which? 🐇',
          description: 'private instructions',
          options: [
            { id: 'internal_choice', label: 'Compact' },
            { id: 'another_choice', label: 'Wide' },
          ],
        },
        { id: 'another_id', kind: 'text', prompt: 'Why?\n\nDetails?' },
      ],
    },
    [
      { questionId: 'hidden_id', optionIds: ['internal_choice'] },
      { questionId: 'another_id', text: 'First.\n\nSecond.' },
    ],
  );
  expect(reply.text).toBe('Which? 🐇\nCompact\n\nWhy?\n\nDetails?\nFirst.\n\nSecond.');
  expect(reply.answerLayout).toEqual([
    [9, 7],
    [14, 15],
  ]);
  expect(readAnswerRequest(reply.text, reply.answerLayout)).toMatchObject([
    { question: 'Which? 🐇', answer: 'Compact' },
    { question: 'Why?\n\nDetails?', answer: 'First.\n\nSecond.' },
  ]);
});

it('validates the marker against the full immutable request and includes it in retry identity', () => {
  const current = { sessionId: 's1', entries: [] } as unknown as WorkSession;
  const save = (patch: Partial<NewSessionEntry>, session = current) =>
    planSessionEntry(
      session,
      's1',
      {
        text: 'Q\nA',
        intent: 'queue',
        state: 'queued',
        commandId: 'command',
        answerLayout: [[1, 1]],
        ...patch,
      },
      { now: '2026-12-12T00:00:00.000Z', entryId: 'e1' },
    );
  const first = save({});
  if (!first.ok) throw Error(first.message);
  expect(first.session.entries[0]?.answerLayout).toEqual([[1, 1]]);
  expect(save({}, first.session)).toEqual(first);
  expect(save({ answerLayout: undefined }, first.session).ok).toBe(false);
  for (const bad of [
    { text: 'QaA' },
    { text: 'Q\nAi' },
    { answerLayout: [] },
    { answerLayout: [[1, 0]] },
    { intent: 'steer' },
    { intent: 'explain' },
    { references: [] },
  ] satisfies Partial<NewSessionEntry>[])
    expect(save(bad).ok).toBe(false);
});

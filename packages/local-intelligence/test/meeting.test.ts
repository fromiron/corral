import type { MeetingSelectionInput, MeetingSelectorResult } from '@corral/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  blendedScores,
  LocalMeetingSelector,
  type MeetingEngine,
  meetingTexts,
} from '../src/meeting/selector.ts';

afterEach(() => vi.useRealTimers());

/** The highest score, the earlier participant on a tie, as the meeting policy reads it. */
const top = (result: MeetingSelectorResult | null) =>
  result?.scores.reduce((best, next) => (next.score > best.score ? next : best)).participantId;

const input: MeetingSelectionInput = {
  message: 'question',
  participants: [
    { participantId: 'a', name: 'Ann', prompt: 'role a' },
    { participantId: 'b', name: 'Bo', prompt: 'role b' },
  ],
  history: [
    { participantId: null, text: 'an earlier question' },
    { participantId: 'a', text: 'answer a' },
    { participantId: 'b', text: 'answer b' },
    { participantId: 'b', text: 'second answer b' },
  ],
};

/** An engine that embeds each text as the vector the test gave it. */
function engine(vectors: Record<string, number[]>, fallback = [0, 0, 1]) {
  const embed = vi.fn(async ({ texts }: { texts: string[] }) => [
    Float32Array.from(vectors[texts[0]!] ?? fallback),
  ]);
  return { embed, available: () => true } as unknown as MeetingEngine & { embed: typeof embed };
}

describe('meeting selector', () => {
  it('ranks note categories separately from speakers and stops work when notes are paused', async () => {
    const embeddings = engine({
      question: [1, 0, 0],
      objection: [1, 0, 0],
      greeting: [0, 1, 0],
    });
    const selector = new LocalMeetingSelector(embeddings, 'release');
    const cancellation = { aborted: false, onCancel: () => () => {} };
    const examples = { skip: 'greeting', remainingDissent: ['risk', 'objection'] };
    expect(await selector.rankNotes('question', examples, cancellation)).toEqual([
      { action: 'remainingDissent', score: 1 },
      { action: 'skip', score: 0 },
    ]);
    cancellation.aborted = true;
    expect(await selector.rankNotes('new question', examples, cancellation)).toBeNull();
    expect(embeddings.embed).toHaveBeenCalledTimes(4);
  });

  it('keeps scoring examples for an unknown encoder with the same vector size', async () => {
    const vector = Array.from({ length: 768 }, (_, i) => Number(i === 0));
    const local = new LocalMeetingSelector(engine({}, vector), 'another-release');
    const result = await local.rankNotes(
      '다음 주에 다시 얘기하면 어떨까요?',
      { defer: '한 주 미루고 더 의견을 듣죠.' },
      { aborted: false, onCancel: () => () => {} },
      { replies: [{ text: '다음 주에 다시 얘기하면 어떨까요?', speaker: 'P1' }], board: [] },
    );
    expect(result).toEqual([{ action: 'defer', score: 1 }]);
  });

  it('uses the name, the role and only the turns each participant posted', () => {
    const { message, participants } = meetingTexts(input);
    expect(message).toBe('question');
    expect(participants).toEqual([
      { participantId: 'a', role: 'Ann\nrole a', turns: ['answer a'] },
      { participantId: 'b', role: 'Bo\nrole b', turns: ['answer b', 'second answer b'] },
    ]);
  });

  it('puts aliases and the short role label into the participant text', () => {
    const { participants } = meetingTexts({
      ...input,
      participants: [
        {
          participantId: 'a',
          name: 'Ann',
          aliases: ['앤', 'Anne'],
          role: '설계',
          prompt: 'role a',
        },
        { participantId: 'b', name: 'Bo', prompt: '' },
      ],
    });
    expect(participants.map((person) => person.role)).toEqual([
      'Ann\n앤\nAnne\n설계\nrole a',
      'Bo',
    ]);
  });

  it("weighs a person's own turns above their role and stands on the role without turns", () => {
    expect(
      blendedScores([
        { participantId: 'a', role: 1, history: 0 },
        { participantId: 'b', role: 0, history: 0.5 },
        { participantId: 'c', role: 0.4, history: null },
      ]),
    ).toEqual([
      { participantId: 'a', score: 0.25 },
      { participantId: 'b', score: 0.375 },
      { participantId: 'c', score: 0.4 },
    ]);
  });

  it('scores someone without a role by their own turns alone, and 0 before they speak', () => {
    expect(
      blendedScores([
        { participantId: 'a', role: null, history: 0.6 },
        { participantId: 'b', role: null, history: null },
      ]),
    ).toEqual([
      { participantId: 'a', score: 0.6 },
      { participantId: 'b', score: 0 },
    ]);
  });

  it('returns a score for every participant and no needsReply', async () => {
    const selector = new LocalMeetingSelector(
      engine({
        question: [1, 0, 0],
        'Ann\nrole a': [1, 0, 0],
        'Bo\nrole b': [0, 1, 0],
        'answer a': [0, 1, 0],
        'answer b': [0, 1, 0],
        'second answer b': [1, 0, 0],
      }),
      'release',
    );
    const result = await selector.select(input);
    expect(result).toEqual({
      scores: [
        { participantId: 'a', score: 0.25 },
        { participantId: 'b', score: 0.75 },
      ],
    });
    expect(result).not.toHaveProperty('needsReply');
  });

  it('picks the participant whose closest turn matches the message', async () => {
    const selector = new LocalMeetingSelector(
      engine({
        question: [1, 0, 0],
        'Ann\nrole a': [1, 0, 0],
        'Bo\nrole b': [0, 1, 0],
        'answer a': [0, 1, 0],
        'answer b': [0, 1, 0],
        'second answer b': [1, 0, 0],
      }),
      'release',
    );
    expect(top(await selector.select(input))).toBe('b');
  });

  it('scores a participant with no posted turns by their role alone', async () => {
    const selector = new LocalMeetingSelector(
      engine({ question: [1, 0, 0], 'Ann\nrole a': [1, 0, 0], 'Bo\nrole b': [0, 1, 0] }),
      'release',
    );
    expect(top(await selector.select({ ...input, history: [] }))).toBe('a');
  });

  it('lets a silent participant whose role fits win against someone who already spoke', async () => {
    const selector = new LocalMeetingSelector(
      engine({
        question: [1, 0, 0],
        'Ann\nrole a': [0.6, 0.8, 0],
        'answer a': [0.6, 0.8, 0],
        'Bo\nrole b': [0.9, 0.436, 0],
      }),
      'release',
    );
    expect(
      top(await selector.select({ ...input, history: [{ participantId: 'a', text: 'answer a' }] })),
    ).toBe('b');
  });

  it('keeps the speaker when their own turn is closer than a silent role', async () => {
    const selector = new LocalMeetingSelector(
      engine({
        question: [1, 0, 0],
        'Ann\nrole a': [0.8, 0.6, 0],
        'answer a': [1, 0, 0],
        'Bo\nrole b': [0.9, 0.436, 0],
      }),
      'release',
    );
    expect(
      top(await selector.select({ ...input, history: [{ participantId: 'a', text: 'answer a' }] })),
    ).toBe('a');
  });

  it('reads nothing into the name of someone with no role and no turns', async () => {
    const selector = new LocalMeetingSelector(
      engine({
        question: [1, 0, 0],
        Bo: [1, 0, 0],
        'Ann\nrole a': [0, 1, 0],
        'answer a': [0, 1, 0],
      }),
      'release',
    );
    expect(
      top(
        await selector.select({
          ...input,
          participants: [input.participants[0]!, { participantId: 'b', name: 'Bo', prompt: '' }],
          history: [{ participantId: 'a', text: 'answer a' }],
        }),
      ),
    ).toBe('a');
  });

  it('embeds a repeated text once and keeps no meeting text', async () => {
    const fake = engine({ question: [1, 0, 0] });
    const selector = new LocalMeetingSelector(fake, 'release');
    await selector.select(input);
    const first = fake.embed.mock.calls.length;
    expect(first).toBe(6);
    await selector.select(input);
    expect(fake.embed.mock.calls.length).toBe(first);
    await selector.select({ ...input, message: 'a new question' });
    expect(fake.embed.mock.calls.length).toBe(first + 1);
    const held = JSON.stringify([
      ...(selector as unknown as { vectors: Map<string, Float32Array> }).vectors.keys(),
    ]);
    expect(held).not.toContain('answer');
    expect(held).not.toContain('question');
  });

  it('does not reuse vectors from another release', async () => {
    const fake = engine({ question: [1, 0, 0] });
    await new LocalMeetingSelector(fake, 'one').select(input);
    const first = fake.embed.mock.calls.length;
    await new LocalMeetingSelector(fake, 'two').select(input);
    expect(fake.embed.mock.calls.length).toBe(first * 2);
  });

  it('forgets the oldest vectors beyond its bound', async () => {
    const fake = engine({ question: [1, 0, 0] });
    const selector = new LocalMeetingSelector(fake, 'release');
    for (let n = 0; n < 600; n++) await selector.select({ ...input, message: `message ${n}` });
    const held = (selector as unknown as { vectors: Map<string, Float32Array> }).vectors;
    expect(held.size).toBeLessThanOrEqual(512);
  });

  it('bounds a slow local selection, aborts its pending embedding and uses no partial result', async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const selector = new LocalMeetingSelector(
      {
        available: () => true,
        embed: (_request, cancellation) =>
          new Promise((_resolve, reject) => {
            cancellation!.onCancel(() => {
              cancelled = true;
              reject(new Error('cancelled'));
            });
          }),
      },
      'release',
    );
    const pending = selector.select(input);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  it('does not start the engine if local AI is unavailable', async () => {
    const embed = vi.fn();
    const selector = new LocalMeetingSelector(
      { available: () => 'not installed', embed },
      'release',
    );
    await expect(selector.select(input)).resolves.toBeNull();
    expect(embed).not.toHaveBeenCalled();
  });

  it('scores a short role label when the longer description is empty', async () => {
    const selector = new LocalMeetingSelector(
      engine({ question: [1, 0, 0], 'Ann\n설계': [1, 0, 0], Bo: [0, 1, 0] }),
      'release',
    );
    expect(
      top(
        await selector.select({
          ...input,
          participants: [
            { participantId: 'a', name: 'Ann', role: '설계', prompt: '' },
            { participantId: 'b', name: 'Bo', prompt: '' },
          ],
          history: [],
        }),
      ),
    ).toBe('a');
  });

  it('does not let aliases alone decide who answers', async () => {
    const fake = engine({
      question: [1, 0, 0],
      'Bo\n질문': [1, 0, 0],
      Bo: [1, 0, 0],
      'Ann\nrole a': [0, 1, 0],
      'answer a': [0, 1, 0],
    });
    const selector = new LocalMeetingSelector(fake, 'release');
    expect(
      top(
        await selector.select({
          ...input,
          participants: [
            input.participants[0]!,
            { participantId: 'b', name: 'Bo', aliases: ['질문'], prompt: '' },
          ],
          history: [{ participantId: 'a', text: 'answer a' }],
        }),
      ),
    ).toBe('a');
  });

  it('abstains when no role or posted turn can tell ordinary participants apart', async () => {
    const fake = engine({});
    const selector = new LocalMeetingSelector(fake, 'release');
    const blank = {
      ...input,
      participants: input.participants.map((p) => ({ ...p, prompt: '' })),
      history: [{ participantId: null, text: 'only the person spoke' }],
    };
    await expect(selector.select(blank)).resolves.toBeNull();
    expect(fake.embed).not.toHaveBeenCalled();
  });

  it('abstains in a meeting without roles while a candidate has not spoken', async () => {
    const fake = engine({ question: [1, 0, 0], 'answer a': [1, 0, 0] });
    const selector = new LocalMeetingSelector(fake, 'release');
    await expect(
      selector.select({
        ...input,
        participants: input.participants.map((p) => ({ ...p, prompt: '' })),
        history: [{ participantId: 'a', text: 'answer a' }],
      }),
    ).resolves.toBeNull();
    expect(fake.embed).not.toHaveBeenCalled();
  });

  it('scores a meeting without roles by posted turns alone once everyone has spoken', async () => {
    const fake = engine({
      question: [1, 0, 0],
      Ann: [0, 1, 0],
      Bo: [1, 0, 0],
      'answer a': [1, 0, 0],
      'answer b': [0.6, 0.8, 0],
    });
    const selector = new LocalMeetingSelector(fake, 'release');
    const result = await selector.select({
      ...input,
      participants: input.participants.map((p) => ({ ...p, prompt: '' })),
      history: [
        { participantId: 'a', text: 'answer a' },
        { participantId: 'b', text: 'answer b' },
      ],
    });
    expect(result?.scores.map(({ participantId, score }) => [participantId, score])).toEqual([
      ['a', 1],
      ['b', expect.closeTo(0.6, 5)],
    ]);
    const embedded = fake.embed.mock.calls.map(([request]) => request.texts[0]);
    expect(embedded).not.toContain('Ann');
    expect(embedded).not.toContain('Bo');
  });

  it('in a meeting with some roles, mixes no name into the score of someone without one', async () => {
    const fake = engine({
      question: [1, 0, 0],
      'Ann\nrole a': [0, 1, 0],
      'answer a': [1, 0, 0],
      Bo: [0, 1, 0],
      'answer b': [1, 0, 0],
    });
    const selector = new LocalMeetingSelector(fake, 'release');
    const result = await selector.select({
      ...input,
      participants: [input.participants[0]!, { participantId: 'b', name: 'Bo', prompt: '' }],
      history: [
        { participantId: 'a', text: 'answer a' },
        { participantId: 'b', text: 'answer b' },
      ],
    });
    expect(result?.scores).toEqual([
      { participantId: 'a', score: 0.75 },
      { participantId: 'b', score: 1 },
    ]);
    expect(fake.embed.mock.calls.map(([request]) => request.texts[0])).not.toContain('Bo');
  });

  it('has nothing to choose with one candidate', async () => {
    const fake = engine({});
    const selector = new LocalMeetingSelector(fake, 'release');
    await expect(
      selector.select({ ...input, participants: input.participants.slice(0, 1) }),
    ).resolves.toBeNull();
    expect(fake.embed).not.toHaveBeenCalled();
  });

  it('treats a nonfinite embedding as no judgment', async () => {
    const selector = new LocalMeetingSelector(engine({ question: [Number.NaN, 0, 0] }), 'release');
    await expect(selector.select(input)).resolves.toBeNull();
  });

  it('bounds uncached turn embeddings on a cold six-participant call so it stays within budget', async () => {
    const fake = engine({ question: [1, 0, 0] });
    const selector = new LocalMeetingSelector(fake, 'release');
    const participants = Array.from({ length: 6 }, (_, i) => ({
      participantId: `p${i + 1}`,
      name: `P${i + 1}`,
      prompt: `role ${i + 1}`,
    }));
    const history = participants.flatMap((p) => [
      { participantId: p.participantId, text: `old turn ${p.participantId}` },
      { participantId: p.participantId, text: `latest turn ${p.participantId}` },
    ]);
    await selector.select({ message: 'question', participants, history });
    expect(fake.embed.mock.calls.length).toBe(13);
  });
});

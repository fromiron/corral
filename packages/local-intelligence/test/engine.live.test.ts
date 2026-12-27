// Runs the real helper and model. Opt-in only: CORRAL_LOCAL_AI_LIVE=1 and CORRAL_LOCAL_AI_DIR
// set to a folder where `corral local-ai install` (or installBundle) has installed this release.
// Build the helper first: pnpm --filter @corral/local-intelligence build:helper
import { availableParallelism } from 'node:os';
import type { DecisionCancellation } from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import { bundledManifest } from '../src/bundle.ts';
import { LocalEmbeddingEngine } from '../src/engine/engine.ts';
import { builtHelperPath, type HelperLauncher, spawnHelper } from '../src/engine/helper.ts';
import { LocalMeetingSelector } from '../src/meeting/selector.ts';
import { cpuThreads, runtimeTarget } from '../src/platform.ts';

const live = process.env.CORRAL_LOCAL_AI_LIVE === '1' && !!process.env.CORRAL_LOCAL_AI_DIR;

describe.skipIf(!live)('local embedding engine with the real model', () => {
  function engine() {
    let launches = 0;
    const launch: HelperLauncher = (command) => {
      launches++;
      return spawnHelper(command);
    };
    const bundle = bundledManifest();
    const instance = new LocalEmbeddingEngine({
      root: process.env.CORRAL_LOCAL_AI_DIR!,
      bundle,
      target: runtimeTarget(bundle, process.platform, process.arch),
      helperPath: builtHelperPath(),
      launch,
      threads: cpuThreads(process.arch, availableParallelism()),
    });
    return { instance, launches: () => launches };
  }

  const cosine = (a: Float32Array, b: Float32Array) =>
    a.reduce((sum, value, i) => sum + value * b[i]!, 0);

  it('loads once and embeds Korean, Japanese, English and code requests', async () => {
    const { instance, launches } = engine();
    try {
      expect(instance.status().state).toBe('idle');
      await instance.warmUp();
      const texts = [
        'request: 로그인 후 세션이 가끔 풀리는 원인을 찾아서 고쳐 줘.',
        'request: ログイン後にセッションが時々切れる原因を調べて直してください。',
        'request: Find out why the session sometimes drops after login and fix it.',
        'request: fix `TypeError: Cannot read properties of undefined` in src/list.tsx:42',
        'request: thanks!',
      ];
      const vectors: Float32Array[][] = [];
      for (const text of texts)
        vectors.push(
          await instance.embed({
            texts: [text],
            task: 'classification',
            overflow: 'truncate',
          }),
        );
      expect(launches()).toBe(1);
      for (const [vector] of vectors) {
        expect(vector).toHaveLength(768);
        expect(Math.hypot(...vector!)).toBeCloseTo(1, 3);
      }
      const [ko, ja, en, , thanks] = vectors.map(([vector]) => vector!);
      // The same request in three languages lands closer together than an unrelated one.
      expect(cosine(ko!, en!)).toBeGreaterThan(cosine(ko!, thanks!));
      expect(cosine(ja!, en!)).toBeGreaterThan(cosine(ja!, thanks!));
      const long = await instance.embed({
        texts: ['long meeting answer '.repeat(400)],
        task: 'clustering',
        overflow: 'chunk_average',
      });
      expect(long[0]).toHaveLength(768);
      expect(instance.status()).toMatchObject({ state: 'ready', actualDevice: 'cpu' });
    } finally {
      await instance.close();
    }
  }, 60_000);

  it('changes the selected participant when the last speaker changes on a request for another view', async () => {
    const { instance } = engine();
    try {
      await instance.warmUp();
      const selector = new LocalMeetingSelector(instance, bundledManifest().release);
      const participants = [
        { participantId: 'a', name: 'Sol', role: '현장 운영', prompt: '' },
        { participantId: 'b', name: 'Bo', role: '진행 계획', prompt: '' },
      ];
      const turns = [
        { participantId: 'a', text: '입구에서 대기 번호를 나눠 줍시다.' },
        { participantId: 'b', text: '출구 안내는 눈에 잘 띄게 붙이죠.' },
      ];
      const answers = [];
      for (const history of [turns, turns.toReversed()]) {
        const result = await selector.select({
          participants,
          message: '방금 답한 분 말고 나머지 한 분이 검토해 주시겠어요?',
          history,
        });
        answers.push(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId);
        expect(result).not.toHaveProperty('needsReply');
      }
      expect(answers).toEqual(['a', 'b']);
      for (const history of [turns, turns.toReversed()]) {
        const result = await selector.select({
          participants,
          message: '직전에 말씀 주신 분, 다른 예시도 드실 수 있을까요?',
          history,
        });
        expect(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId).toBe(
          history.at(-1)?.participantId,
        );
      }
      // Nested clause mentioning other speaker's opinion while addressing lastSpeaker
      for (const history of [turns, turns.toReversed()]) {
        const result = await selector.select({
          participants,
          message: '마지막 분이 상대 의견 중에서 하나를 대신 골라주실래요?',
          history,
        });
        expect(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId).toBe(
          history.at(-1)?.participantId,
        );
      }
      // Negated lastSpeaker ("바로 전에 발언을 맡지 않은 분") routes to the other speaker
      for (const history of [turns, turns.toReversed()]) {
        const result = await selector.select({
          participants,
          message: '바로 전에 발언을 맡지 않은 분은 이게 맞다고 생각하세요?',
          history,
        });
        expect(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId).toBe(
          history[0]?.participantId,
        );
      }
      // Explicit first-speaker referent ("처음 제안한 방식") routes to firstSpeaker
      for (const history of [turns, turns.toReversed()]) {
        const result = await selector.select({
          participants,
          message: '처음 제안한 방식이 더 나은 이유를 얘기해 줘.',
          history,
        });
        expect(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId).toBe(
          history[0]?.participantId,
        );
      }
      // Long multi-sentence closing vs thanks+request trap
      const longClosing = await selector.select({
        participants,
        message:
          '두 분 설명이 정말 명쾌했네요. 오늘 정리된 내용으로 바로 작업 들어가겠습니다. 수고 많으셨어요.',
        history: turns,
      });
      expect(longClosing?.needsReply).toBe(0);
      for (const message of [
        '이제 충분해. 이만 나갈게.',
        '나머지는 제가 정리해 둘게요. 고맙습니다.',
      ]) {
        expect(
          (await selector.select({ participants, message, history: turns }))?.needsReply,
          message,
        ).toBe(0);
      }
      const trap = await selector.select({
        participants,
        message: '수고하셨어요. 이 안을 적용했을 때 기존 사용자한테 생길 위험도 짚어 주세요.',
        history: turns,
      });
      expect(trap?.needsReply).not.toBe(0);
      for (const message of [
        '남은 이견을 한 줄로 정리해. 고마워요.',
        '감사합니다. 리스크만 따로 알려줘.',
        '변경된 비용 설명 바랍니다. 수고하셨어요.',
        'Thank you. Please outline the risks. 감사합니다.',
      ]) {
        const result = await selector.select({ participants, history: turns, message });
        expect(result, message).not.toBeNull();
        expect(result?.needsReply, message).not.toBe(0);
      }
      const english = [
        { participantId: 'a', text: 'Hand out tickets at the entrance.' },
        { participantId: 'b', text: 'Put clear signs by the exit.' },
      ];
      for (const history of [english, english.toReversed()]) {
        for (const [message, expected] of [
          ['Could the other participant respond to the last speaker?', history[0]],
          ['I would like to hear from someone else.', history[0]],
          ['I’d like a rebuttal from the one who didn’t just speak.', history[0]],
          ['Last speaker, suggest another option. Thanks.', history[1]],
          ['Last speaker, please sit this one out. What does someone else think?', history[0]],
          ['마지막에 말씀하신 분이 다른 쪽의 반론을 설명해 주세요.', history[1]],
          ['Could you explain what the other speaker meant?', history[1]],
        ] as const) {
          const result = await selector.select({ participants, message, history });
          expect
            .soft(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId, message)
            .toBe(expected?.participantId);
        }
      }
      for (const [message, expected] of [
        ['How do we position the subs to cut down on booming bass?', 'audio'],
        ['Last speaker, can you explain the proposed speaker setup?', 'food'],
      ] as const) {
        const result = await selector.select({
          message,
          participants: [
            {
              participantId: 'audio',
              name: 'Val',
              role: 'Stage sound and equipment setup',
              prompt: '',
            },
            {
              participantId: 'food',
              name: 'Robin',
              role: 'Catering and food allergies',
              prompt: '',
            },
          ],
          history: [
            {
              participantId: 'audio',
              text: 'I suggest adding a satellite speaker in front of the stage before rehearsal.',
            },
            { participantId: 'food', text: 'I can print allergy warnings on the meal tickets.' },
          ],
        });
        expect
          .soft(result?.scores.toSorted((a, b) => b.score - a.score)[0]?.participantId)
          .toBe(expected);
      }
    } finally {
      await instance.close();
    }
  }, 30_000);

  it('drops a cancelled caller and stops the helper on close', async () => {
    const { instance } = engine();
    await instance.warmUp();
    let cancel = () => {};
    const signal: DecisionCancellation = {
      aborted: false,
      onCancel(fn) {
        cancel = fn;
        return () => {};
      },
    };
    const slow = instance.embed(
      {
        texts: ['x '.repeat(3000)],
        task: 'clustering',
        overflow: 'chunk_average',
      },
      signal,
    );
    cancel();
    await expect(slow).rejects.toThrow(/cancelled/);
    const next = await instance.embed({
      texts: ['request: run the tests'],
      task: 'classification',
      overflow: 'truncate',
    });
    expect(next[0]).toHaveLength(768);
    const started = performance.now();
    await instance.close();
    expect(performance.now() - started).toBeLessThan(5_000);
    await expect(
      instance.embed({
        texts: ['x'],
        task: 'classification',
        overflow: 'truncate',
      }),
    ).rejects.toThrow(/closed/);
  }, 60_000);
});

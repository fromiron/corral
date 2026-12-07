import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { type ReviewResult, runReview } from '../src/reviewer.ts';

it('confines the ACP worker to the pinned files and records only its reported turn usage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-private-'));
  try {
    const hidden = join(root, 'outside');
    await writeFile(hidden, 'host-only');
    const observations: ReviewResult[] = [];
    const review = await runReview({
      command: process.execPath,
      args: [
        '--input-type=module',
        '-e',
        readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'),
      ],
      files: [{ path: 'target.txt', data: Buffer.from('pinned') }],
      mode: 'read-only',
      prompt: hidden,
      observe: (result) => {
        observations.push(result);
      },
    });
    expect(await review.result).toBe('pinned');
    expect(observations.at(-1)).toMatchObject({ inputTokens: 7, outputTokens: null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('refuses writes before starting a process', async () => {
  await expect(
    runReview({
      command: '/missing',
      mode: 'write',
      files: [],
      args: [],
      prompt: '',
      observe: () => {},
    }),
  ).rejects.toThrow('CAPABILITY_DENIED');
});

it('settles cancellation after worker termination and keeps late usage on that turn', async () => {
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const usage: ReviewResult[] = [];
  const worker = await runReview({
    command: process.execPath,
    args: [
      '--input-type=module',
      '-e',
      readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'),
    ],
    files: [],
    mode: 'read-only',
    prompt: 'wait',
    onText: ready,
    observe: (result) => {
      usage.push(result);
    },
  });
  const result = worker.result.catch((error) => error.message);
  await started;
  await worker.cancel();
  expect(await result).toMatch(/cancel/i);
  expect(usage.at(-1)).toMatchObject({ inputTokens: 2, outputTokens: null });
});

type Setting = { configId: string; value: string };
const settingsReview = ([model, reasoning]: [Setting, Setting?]) => {
  const applied: { configId: string; value: string }[] = [];
  const usage: ReviewResult[] = [];
  return {
    applied,
    usage,
    start: () =>
      runReview({
        command: process.execPath,
        args: [
          '--input-type=module',
          '-e',
          readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8'),
        ],
        files: [],
        mode: 'read-only',
        prompt: 'settings',
        agentConfig: { model, ...(reasoning && { reasoning }) },
        onApplied: (setting) => {
          applied.push(setting);
        },
        observe: (result) => {
          usage.push(result);
        },
      }),
  };
};

it('sends the chosen model before the reasoning value and records each one the agent confirmed', async () => {
  const model = { configId: 'model', value: 'gemini-pro' };
  const reasoning = { configId: 'thinking', value: 'high' };
  const review = settingsReview([model, reasoning]);
  const worker = await review.start();
  expect(await worker.result).toBe('model=gemini-pro,thinking=high');
  expect(review.applied).toEqual([model, reasoning]);
  expect(review.usage.at(-1)).toEqual({ inputTokens: null, outputTokens: null, totalTokens: null });
});

it('does not prompt when the agent does not confirm the chosen setting', async () => {
  const review = settingsReview([
    { configId: 'model', value: 'gemini-pro' },
    { configId: 'thinking', value: 'unconfirmed' },
  ]);
  const worker = await review.start();
  await expect(worker.result).rejects.toThrow(/not confirmed/);
  expect(review.applied).toEqual([{ configId: 'model', value: 'gemini-pro' }]);
  expect(review.usage).toEqual([]);
});

it.each([
  [[{ configId: 'thinking', value: 'high' }], /model option not offered/, []],
  [
    [
      { configId: 'model', value: 'gemini-pro' },
      { configId: 'model', value: 'gemini-flash' },
    ],
    /reasoning option not offered/,
    [{ configId: 'model', value: 'gemini-pro' }],
  ],
  [
    [
      { configId: 'model', value: 'gemini-pro' },
      { configId: 'thinking', value: 'drift' },
    ],
    /model changed/,
    [{ configId: 'model', value: 'gemini-pro' }],
  ],
  [
    [
      { configId: 'model', value: 'gemini-pro' },
      { configId: 'thinking', value: 'shift' },
    ],
    /model changed/,
    [{ configId: 'model', value: 'gemini-pro' }],
  ],
] as [[Setting, Setting?], RegExp, Setting[]][])(
  'does not prompt when %j names the wrong option or loses the chosen model',
  async (settings, error, applied) => {
    const review = settingsReview(settings);
    const worker = await review.start();
    await expect(worker.result).rejects.toThrow(error);
    expect(review.applied).toEqual(applied);
    expect(review.usage).toEqual([]);
  },
);

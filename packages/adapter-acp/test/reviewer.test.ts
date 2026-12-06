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

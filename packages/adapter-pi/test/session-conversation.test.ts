import type { RunProjection } from '@corral/core';
import { createTextAttachment, resolveProfileContext, waitForProjection } from '@corral/core';
import { type Context, type FauxResponseStep, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { measureContext } from '../src/ported/dsh/context.ts';
import { liveRuntime } from './harness.ts';

// session turns reach the model as user/assistant messages between the stable system
// prefix and the current assignment, so each follow-up's request extends the previous one.

const LONG_ANSWER = `Fibonacci: ${'each number is the sum of the two before it. '.repeat(20)}`;

const textOf = (message: Context['messages'][number]) =>
  typeof message.content === 'string'
    ? message.content
    : message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');

it('retains an oversized explicitly pinned body and stops before any provider request', async () => {
  const contextPolicy = resolveProfileContext(
    { contextWindow: 16_000 },
    { contextWindow: 16_000, source: 'catalog' },
    'pinned',
    1024,
  ).policy!;
  let calls = 0;
  const { transport } = liveRuntime(
    [
      () => {
        calls++;
        return fauxAssistantMessage('Unexpected call');
      },
    ],
    { contextPolicy },
  );
  const attachment = createTextAttachment('issue.md', 'text/markdown', '관측한 내용'.repeat(1500), {
    kind: 'issue',
    repository: 'fixture/local',
    number: 4,
    state: 'OPEN',
    truncated: false,
    observedAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  });
  const { runId } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'too_many_pins',
    sessionId: 'session_pins',
    choice: { modelProfile: 'model-a' },
    brief: 'Read the issue.',
    references: [attachment],
    mode: 'live',
  });
  if (!runId) throw new Error('missing Run');
  const result = await waitForProjection(transport, runId, (p) =>
    ['succeeded', 'failed', 'interrupted'].includes(p.status),
  );
  expect(result.status).toBe('failed');
  expect(calls).toBe(0);
  expect((await transport.getConversationTurn(runId))?.request).toContain(attachment.text);
  expect(
    Object.values(result.executions).some(
      (e) => e.error === 'required input exceeds the model input limit',
    ),
  ).toBe(true);
});

it('budgets a 16K conversation across runs and reuses its verified summary with the file ledger', async () => {
  const policy = resolveProfileContext(
    { contextWindow: 16_000 },
    { contextWindow: 16_000, source: 'catalog' },
    'window-regression',
    1024,
  ).policy;
  if (!policy) throw new Error('missing context policy');
  const summaries: { turn: number; input: number; containsInitial: boolean; prior: boolean }[] = [];
  const prompts: { turn: number; input: number; text: string }[] = [];
  const source = 'completed a change and checked the working copy. '.repeat(75);
  let turn = 0;
  let refuseSummary = false;
  const respond: FauxResponseStep = (context) => {
    const text = context.messages.map(textOf).join('\n');
    const input = measureContext(context);
    if (text.includes('Condense the conversation above')) {
      summaries.push({
        turn,
        input,
        containsInitial: text.includes('INITIAL_SOURCE_TURN'),
        prior: text.includes('VERIFIED_CHECKPOINT_'),
      });
      if (refuseSummary) return fauxAssistantMessage('');
      return fauxAssistantMessage(`VERIFIED_CHECKPOINT_${turn}. Continue the recorded work.`);
    }
    prompts.push({ turn, input, text });
    return fauxAssistantMessage(`Result ${turn}. ${source}`);
  };
  const { transport } = liveRuntime(
    Array.from({ length: 160 }, () => respond),
    { contextPolicy: policy, maxArtifactBytes: 12_000 },
  );
  let throughRunId: string | undefined;
  const next = async () => {
    const brief =
      turn === 1 ? 'INITIAL_SOURCE_TURN. Maintain the release notes.' : `Continue step ${turn}.`;
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: `history_${turn}`,
      sessionId: 'session_history',
      mode: 'live',
      choice: { modelProfile: 'model-a' },
      brief,
      ...(turn === 2
        ? { references: [{ kind: 'file', path: 'docs/release.md', lines: { start: 2, end: 4 } }] }
        : {}),
      ...(throughRunId ? { conversation: { throughRunId } } : {}),
    });
    if (!runId) throw new Error('continuation was refused');
    const projection = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(p.status),
    );
    throughRunId = runId;
    return projection;
  };
  for (turn = 1; turn <= 17; turn++) {
    expect((await next()).status).toBe('succeeded');
  }
  expect(summaries.filter((s) => s.containsInitial)).toHaveLength(1);
  expect(summaries.slice(1).every((s) => s.prior)).toBe(true);
  expect(summaries.length).toBeGreaterThan(1);
  expect(summaries.length).toBeLessThan(10);
  expect(
    [...prompts, ...summaries].every((s) => s.input <= policy.contextWindow - policy.reserveTokens),
  ).toBe(true);
  const first = summaries[0]!.turn;
  const reused = `VERIFIED_CHECKPOINT_${first}`;
  expect(prompts.find((p) => p.turn === first + 1)?.text).toContain(reused);
  expect(prompts.at(-1)?.text).toContain('docs/release.md');
  refuseSummary = true;
  for (; turn <= 28; turn++) {
    const result = await next();
    if (result.status === 'succeeded') continue;
    expect(
      Object.values(result.executions).some(
        (e) => e.error === 'the conversation summary could not be prepared',
      ),
    ).toBe(true);
    expect(Object.values(result.compactions ?? {}).some((entry) => entry.phase === 'failed')).toBe(
      true,
    );
    return;
  }
  throw new Error('a refused summary did not surface');
});

it('folds a long conversation once when the request asks for it, and goes on uncompacted when that fails', async () => {
  const contextPolicy = resolveProfileContext(
    { contextWindow: 200_000 },
    { contextWindow: 200_000, source: 'catalog' },
    'return-compaction',
    8192,
  ).policy!;
  let refuseSummary = true;
  let summaries = 0;
  const prompts: string[] = [];
  const respond: FauxResponseStep = (context) => {
    const text = context.messages.map(textOf).join('\n');
    if (text.includes('Condense the conversation above')) {
      summaries++;
      return fauxAssistantMessage(refuseSummary ? '' : 'CHOSEN_CHECKPOINT. Continue the work.');
    }
    prompts.push(text);
    return fauxAssistantMessage('checked the working copy again. '.repeat(2600));
  };
  const { transport, coordinator } = liveRuntime(
    Array.from({ length: 60 }, () => respond),
    { contextPolicy },
  );
  let throughRunId: string | undefined;
  const next = async (brief: string, compact = false) => {
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: `return_${brief}`,
      sessionId: 'session_return',
      mode: 'live',
      choice: { modelProfile: 'model-a' },
      brief,
      ...(throughRunId
        ? { conversation: { throughRunId, ...(compact ? { compact: true as const } : {}) } }
        : {}),
    });
    if (!runId) throw new Error('continuation was refused');
    const result = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'interrupted'].includes(p.status),
    );
    expect(result.status).toBe('succeeded');
    throughRunId = runId;
    return result;
  };
  await next('OLDEST_REQUEST');
  expect(coordinator.returnCompaction('session_return')).toBeNull();
  for (const brief of ['second', 'third', 'fourth']) await next(brief);
  const latest = await next('fifth');
  expect(coordinator.returnCompaction('session_return')).toEqual({
    throughRunId,
    availableAt: new Date(Date.parse(latest.endedAt!) + 3_600_000).toISOString(),
  });
  expect(summaries).toBe(0);

  const failed = await next('sixth', true);
  expect(Object.values(failed.compactions ?? {}).map((entry) => entry.phase)).toEqual(['failed']);
  expect(prompts.at(-1)).toContain('OLDEST_REQUEST');

  refuseSummary = false;
  const before = prompts.at(-1)!.length;
  const folded = await next('seventh', true);
  expect(Object.values(folded.compactions ?? {}).map((entry) => entry.phase)).toEqual([
    'completed',
  ]);
  expect(prompts.at(-1)).toContain('CHOSEN_CHECKPOINT');
  expect(prompts.at(-1)!.length).toBeLessThan(before / 2);
  expect(coordinator.returnCompaction('session_return')).toBeNull();

  const after = summaries;
  await next('eighth');
  expect(prompts.at(-1)).toContain('CHOSEN_CHECKPOINT');
  expect(summaries).toBe(after);
});

it('turns precede the assignment and later follow-ups reuse them as a cached prefix', async () => {
  const firstRequests: Context['messages'][] = [];
  const respond: FauxResponseStep = (context) => {
    const assignment = context.messages.find(
      (message) =>
        message.role === 'user' && textOf(message).includes('[Corral assignment metadata]'),
    );
    const brief = /## brief\n\n([\s\S]*?)(?:\n\n## |$)/.exec(textOf(assignment!))?.[1] ?? '';
    firstRequests.push(structuredClone(context.messages));
    return fauxAssistantMessage(
      brief === '피보나치 수열 설명해봐' ? LONG_ANSWER : `Reply to ${brief}`,
    );
  };
  const { transport } = liveRuntime(Array.from({ length: 30 }, () => respond));
  const run = async (commandId: string, brief: string, throughRunId?: string) => {
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      choice: { modelProfile: 'model-a' },
      brief,
      mode: 'live',
      sessionId: 'session_chat',
      ...(throughRunId ? { conversation: { throughRunId } } : {}),
    });
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    const final = await waitForProjection(transport, runId, (state) =>
      ['succeeded', 'failed', 'cancelled'].includes(state.status),
    );
    expect(final.status).toBe('succeeded');
    return { runId, final };
  };
  const firstCached = (final: RunProjection) =>
    Object.values(final.modelCalls)[0]?.usage?.cachedInputTokens ?? 0;

  const first = await run('cmd_first', '피보나치 수열 설명해봐');
  const second = await run('cmd_second', '하이', first.runId);
  const third = await run('cmd_third', '고마워', second.runId);

  const request = firstRequests[1]!;
  expect(request.map((message) => message.role)).toEqual([
    'system',
    'user',
    'assistant',
    'user',
    'user',
  ]);
  expect(textOf(request[1]!)).toBe('피보나치 수열 설명해봐');
  expect(textOf(request[2]!)).toBe(LONG_ANSWER);
  const assignment = textOf(request[3]!);
  expect(assignment).toContain('## brief\n\n하이');
  expect(assignment).toContain('earlier messages are prior requests and answers');
  expect(assignment).not.toContain('Start from this earlier version');
  expect(assignment).not.toContain(LONG_ANSWER);
  expect(textOf(request[4]!).startsWith('[Corral current state]\n')).toBe(true);

  // The third request starts with the second's turns, so the long first answer is cached.
  expect(textOf(firstRequests[2]![2]!)).toBe(LONG_ANSWER);
  expect(textOf(firstRequests[2]![3]!)).toBe('하이');
  expect(firstCached(third.final) - firstCached(second.final)).toBeGreaterThanOrEqual(
    Math.floor(LONG_ANSWER.length / 4),
  );
});

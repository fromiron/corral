import { createHash } from 'node:crypto';
import { canonicalJson } from '@corral/contracts';
import { type Context, fauxAssistantMessage } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import {
  ContextMeter,
  measureContext,
  pruneToolResults,
  selectCompactableRange,
  summarizeRegion,
} from '../src/ported/dsh/context.ts';
import { presentQuestionIds } from '../src/present-questions.ts';
import { requestOutputCap } from '../src/reasoning.ts';
import { withProtectedContext } from '../src/request-record.ts';

it('an internal summary suspends the normal output contract without changing the retained prefix', async () => {
  const system = {
    role: 'system' as const,
    content: 'Complete work with write_artifact then submit_result.',
    timestamp: 0,
  };
  const context: Context = {
    messages: [system, { role: 'user', content: 'Keep this task. '.repeat(1000), timestamp: 1 }],
  };
  const compacted = await summarizeRegion(
    context,
    { start: 1, end: 1 },
    async (request) => {
      expect(request.messages[0]).toEqual(system);
      expect(
        request.messages.filter((message) => message.role === 'system').at(-1)?.content,
      ).toContain('internal context-compaction');
      return fauxAssistantMessage('Keep this task.');
    },
    () => 2,
  );
  expect(compacted.context.messages.filter((message) => message.role === 'system')).toEqual([
    system,
  ]);
  expect(JSON.stringify(compacted.context)).not.toContain('internal context-compaction');
});

it.each([40, 400])(
  'calibrates an unchanged prefix to reported usage (%s), then estimates only its growth',
  (tokens) => {
    const meter = new ContextMeter();
    const model = { id: 'fixture', provider: 'fixture', api: 'fixture' };
    const context: Context = {
      messages: [{ role: 'user', content: 'text '.repeat(100), timestamp: 1 }],
    };
    const message = fauxAssistantMessage('answer');
    message.usage.input = tokens;
    meter.observe(context, model, message);
    expect(meter.measure(context, model)).toEqual({ tokens, source: 'usage_anchor' });
    const next: Context = { messages: [...context.messages, message] };
    expect(meter.measure(next, model)).toEqual({
      tokens: tokens + measureContext(next) - measureContext(context),
      source: 'usage_anchor',
    });
    expect(meter.measure(next, { ...model, id: 'other' })).toEqual({
      tokens: measureContext(next),
      source: 'estimated',
    });
    const replaced: Context = { messages: [{ role: 'user', content: 'different', timestamp: 1 }] };
    expect(meter.measure(replaced, model).source).toBe('estimated');
  },
);

it('preserves fresh tool evidence and compacts an oversized first input', () => {
  const result = {
    role: 'toolResult' as const,
    toolCallId: 'read_1',
    toolName: 'read_file',
    content: [{ type: 'text' as const, text: 'x'.repeat(30000) }],
    isError: false,
    timestamp: 1,
  };
  const context: Context = {
    messages: [
      {
        ...fauxAssistantMessage(''),
        content: [{ type: 'toolCall', id: 'read_1', name: 'read_file', arguments: {} }],
      },
      result,
    ],
  };
  expect(pruneToolResults(context).messages[1]).toBe(result);
  context.messages.push(fauxAssistantMessage('seen'));
  expect(pruneToolResults(context).messages[1]).toBe(result);
  Object.assign(result, { details: { contextSource: { toolCallId: 'read_1' } } });
  expect(JSON.stringify(pruneToolResults(context)).length).toBeLessThan(10000);
  expect(JSON.stringify(pruneToolResults(context))).toContain('read_artifact');
  expect(
    selectCompactableRange([{ role: 'user', content: 'x'.repeat(91000), timestamp: 1 }], 8000),
  ).toEqual({ start: 0, end: 0 });
});

it('retains middle failures and unresolved command or check evidence after another turn', () => {
  const text = 'a'.repeat(5000) + 'ONLY_DIAGNOSTIC' + 'b'.repeat(5500);
  for (const [toolName, isError, details] of [
    ['run_command', false, { state: 'failed', exitCode: 2 }],
    ['run_command', false, { state: 'uncertain', exitCode: null }],
    ['run_check', false, { state: 'completed', exitCode: 0, verdict: 'fail' }],
    ['run_check', false, { state: 'completed', exitCode: 0, verdict: 'pass', stale: true }],
    ['read_file', true, {}],
  ] as const) {
    const result = {
      role: 'toolResult' as const,
      toolCallId: 'session_tool',
      toolName,
      isError,
      timestamp: 1,
      content: [{ type: 'text' as const, text }],
      details: { ...details, contextSource: { toolCallId: 'host_tool' } },
    };
    const ctx: Context = { messages: [result, fauxAssistantMessage('Continue.')] };
    expect(pruneToolResults(ctx).messages[0]).toBe(result);
  }
});

it('only folds another complete observation of the exact same read range and attempt', () => {
  const text = '😀'.repeat(1800);
  const first = {
    path: 'source.ts',
    sha256: 'a'.repeat(64),
    offset: 125,
    nextOffset: 1925,
    totalCharacters: 4050,
    complete: false,
    text,
    contextSource: { toolCallId: 'host_1', scope: 'same' },
  };
  const read = (details: typeof first, toolCallId: string) => ({
    role: 'toolResult' as const,
    toolName: 'read_file',
    toolCallId,
    isError: false,
    timestamp: 1,
    content: [{ type: 'text' as const, text: JSON.stringify(details) }],
    details,
  });
  const prior = read(first, 'pi_1');
  const next = { ...first, contextSource: { toolCallId: 'host_2', scope: 'same' } };
  const turn = fauxAssistantMessage('Read again.');
  for (const change of [
    { path: 'other.ts' },
    { offset: 10 },
    { nextOffset: 155 },
    { sha256: 'b'.repeat(64) },
    { text: '?' + text },
    { contextSource: { toolCallId: 'host_2', scope: 'other' } },
  ]) {
    const ctx: Context = { messages: [prior, turn, read({ ...next, ...change }, 'pi_2')] };
    expect(pruneToolResults(ctx).messages[0]).toBe(prior);
  }
  const newest = read(next, 'pi_2');
  const ctx: Context = { messages: [prior, turn, newest] };
  const reduced = pruneToolResults(ctx);
  expect(reduced.messages[2]).toBe(newest);
  expect(reduced.messages[1]).toBe(turn);
  expect(reduced.messages[0]).toMatchObject({
    toolCallId: 'pi_1',
    content: [{ type: 'text', text: expect.stringContaining('host_1') }],
  });
  expect(measureContext(reduced)).toBeLessThan(measureContext(ctx));
  expect(pruneToolResults(reduced)).toEqual(reduced);
  expect(ctx.messages[0]).toBe(prior);
});

it('reports parent questions already present in current host state', () => {
  const question = {
    questionId: 'question_1',
    senderExecutionId: 'child',
    body: '새 질문',
    artifactRefs: ['artifact_1'],
    deadline: '2026-10-24T00:00:00Z',
  };
  const sections = [
    {
      name: 'corral_state',
      text: JSON.stringify({ questions: [question] }),
      version: 1,
      reason: 'coordinator_state',
    },
  ];
  // The worker names what its context holds; the host appends only the rest (P05).
  expect(presentQuestionIds(sections[0]!.text)).toEqual(['question_1']);
  expect(presentQuestionIds(undefined)).toEqual([]);
});

it('keeps only current host state and leaves model output space', () => {
  const state = (text: string) => ({
    version: 1 as const,
    revision: 1,
    hash: createHash('sha256').update(canonicalJson(text)).digest('hex'),
    text,
  });
  const first = withProtectedContext({ messages: [] }, state('old'));
  const next = withProtectedContext(first.context, state('current'));
  expect(next.context.messages).toHaveLength(1);
  expect(JSON.stringify(next.context)).not.toContain('old');
  expect(requestOutputCap({ maxTokens: 4096, contextWindow: 8192 }, 4096, 8000)).toBe(192);
  expect(() => requestOutputCap({ maxTokens: 4096, contextWindow: 8192 }, 4096, 8192)).toThrow(
    /context/,
  );
});

it('folds only older matching Hashline observations, retaining the original source and freshest text', () => {
  const details = {
    version: 1,
    path: 'a.ts',
    tag: 'ABC123',
    sha256: 'a'.repeat(64),
    startLine: 4,
    endLine: 6,
    totalLines: 8,
    truncated: true,
    nextOffset: 7,
    text: '[a.ts#ABC123]\n4:' + 'x'.repeat(1600) + '\n5:b\n6:c',
    contextSource: { scope: 'scope', toolCallId: 'host_2' },
  };
  const read = (id: string, data: typeof details) => ({
    role: 'toolResult' as const,
    toolName: 'read_hashline',
    toolCallId: id,
    isError: false,
    timestamp: 1,
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    details: data,
  });
  const prior = read('pi_1', {
    ...details,
    contextSource: { scope: 'scope', toolCallId: 'host_1' },
  });
  const turn = fauxAssistantMessage('Read again.');
  const latest = read('pi_2', details);
  const project = (next: typeof latest, first = prior) =>
    pruneToolResults({ messages: [first, turn, next] });
  for (const change of [
    { path: 'b.ts' },
    { tag: 'DEF456' },
    { sha256: 'b'.repeat(64) },
    { startLine: 3 },
    { endLine: 7 },
    { totalLines: 10 },
    { nextOffset: 8 },
    { text: details.text + '?' },
    { contextSource: { scope: 'other', toolCallId: 'host_2' } },
    { contextSource: { scope: 'scope', toolCallId: '' } },
  ])
    expect(project(read('pi_2', { ...details, ...change })).messages[0]).toBe(prior);
  expect(project({ ...latest, isError: true }).messages[0]).toBe(prior);
  const failed = { ...prior, isError: true };
  expect(project(latest, failed).messages[0]).toBe(failed);
  const reduced = project(latest);
  expect(reduced.messages[2]).toBe(latest);
  expect(reduced.messages[0]).toMatchObject({
    toolCallId: 'pi_1',
    content: [{ text: expect.stringContaining('"toolCallId":"host_1"') }],
  });
  expect(measureContext(reduced)).toBeLessThan(measureContext({ messages: [prior, turn, latest] }));
  expect(pruneToolResults(reduced)).toEqual(reduced);
});

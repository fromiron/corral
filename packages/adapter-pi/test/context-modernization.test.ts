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
import { checkpointContext, withProtectedContext } from '../src/request-record.ts';
import { SessionHistory } from '../src/session-history.ts';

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

it('offloads only reopenable oversized successes in the current turn and retains the source', () => {
  const text = 'start ' + '문🙂'.repeat(18000) + ' end';
  const ok = {
    role: 'toolResult' as const,
    toolCallId: 'pi',
    toolName: 'list_files',
    isError: false,
    timestamp: 1,
    content: [{ type: 'text' as const, text }],
    details: { contextSource: { toolCallId: 'host' } },
  };
  const turn = fauxAssistantMessage('list');
  const context = { messages: [turn, ok] };
  const projected = pruneToolResults(context);
  const shown = projected.messages[1]?.content[0];
  if (shown?.type !== 'text') throw Error('missing preview');
  expect(shown.text.length).toBeLessThan(2500);
  expect(shown.text.startsWith('start ')).toBe(true);
  expect(shown.text.endsWith(' end')).toBe(true);
  expect(shown.text).toContain('read_artifact');
  expect(shown.text).toContain('host');
  expect(Buffer.from(shown.text).toString('utf8')).toBe(shown.text);
  expect(pruneToolResults(projected)).toEqual(projected);
  expect(context.messages[1]).toBe(ok);
  expect(ok.content[0]?.text).toBe(text);
  for (const other of [
    { ...ok, isError: true },
    { ...ok, toolName: 'read' },
    { ...ok, toolName: 'read_file' },
    { ...ok, toolName: 'read_hashline' },
    { ...ok, details: {} },
    {
      ...ok,
      toolName: 'run_command',
      details: { ...ok.details, state: 'running', exitCode: null },
    },
    {
      ...ok,
      toolName: 'run_check',
      details: { ...ok.details, state: 'completed', exitCode: 0, verdict: 'fail' },
    },
    {
      ...ok,
      content: [...ok.content, { type: 'image' as const, mimeType: 'image/png', data: 'AQID' }],
    },
    { ...ok, content: [{ type: 'text' as const, text: 'x'.repeat(50000) }] },
  ])
    expect(pruneToolResults({ messages: [turn, other] }).messages[1]).toBe(other);
});

it('folds successful shell noise only in the projection and preserves diagnostics', () => {
  const text =
    'build 10%\rbuild 75%\rbuild 100%\n' +
    'unchanged\n'.repeat(300) +
    Array.from({ length: 60 }, (_, i) => 'PASS tests/suite' + i + '.test.ts').join('\n') +
    '\nTests 60 passed\nend';
  const project = (value: string, changes: Record<string, unknown> = {}, truncated = false) => {
    const report = {
      operationId: 'cmd',
      state: 'completed',
      exitCode: 0,
      timedOut: false,
      signal: null,
      cleanupConfirmed: true,
      output: { text: value, truncated, bytes: Buffer.byteLength(value) },
      ...changes,
    };
    const result = {
      role: 'toolResult' as const,
      toolName: 'run_command',
      toolCallId: 'pi',
      timestamp: 1,
      isError: false,
      content: [{ type: 'text' as const, text: JSON.stringify(report) }],
      details: { ...report, contextSource: { toolCallId: 'host' } },
    };
    const context = { messages: [fauxAssistantMessage('run'), result] };
    const projected = pruneToolResults(context);
    const block = projected.messages[1]?.content[0];
    if (block?.type !== 'text') throw Error('missing block');
    expect(result.details.output.text).toBe(value);
    expect(pruneToolResults(projected)).toEqual(projected);
    return { raw: JSON.stringify(report), sent: block.text };
  };
  const { sent, raw } = project(text);
  expect(sent.length).toBeLessThan(raw.length / 2);
  expect(sent).toContain('build 100%');
  expect(sent).not.toContain('10%');
  expect(sent).toContain('60 passed');
  expect(sent).toContain('end');
  expect(sent).toContain('read_artifact');
  for (const unchanged of [
    project('short'),
    project(text + '\nError: bad input\n    at entry'),
    project(text + '\nFAIL test'),
    project(text, { exitCode: 1 }),
    project(text, { state: 'running' }),
    project(text, {}, true),
    project(text, { cleanupConfirmed: false }),
    project('normal '.repeat(700) + '\n' + 'x\n'.repeat(40)),
  ])
    expect(unchanged.sent).toBe(unchanged.raw);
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

it('folds only an identical Pi page and never prunes its newest displayed lines', () => {
  const text = '한글'.repeat(6200);
  const turn = fauxAssistantMessage('continue');
  const read = (id: string, change: Record<string, unknown> = {}, display = text) => ({
    role: 'toolResult' as const,
    toolName: 'read',
    toolCallId: id,
    isError: false,
    timestamp: 1,
    content: [{ type: 'text' as const, text: display }],
    details: {
      path: 'notes.md',
      sha256: 'a'.repeat(64),
      startLine: 2,
      endLine: 4,
      truncated: true,
      totalLines: 11,
      nextOffset: 5,
      text: display,
      contextSource: { toolCallId: 'host_' + id, scope: 'same' },
      ...change,
    },
  });
  const first = read('one');
  const latest = read('two');
  const original = { messages: [first, turn, latest, turn] };
  const folded = pruneToolResults(original);
  expect(folded.messages[2]).toBe(latest);
  expect(folded.messages[0]).toMatchObject({
    content: [{ text: expect.stringContaining('"toolCallId":"host_one"') }],
  });
  expect(measureContext(folded)).toBeLessThan(measureContext(original));
  for (const other of [
    read('two', { startLine: 1 }),
    read('two', { nextOffset: 6 }),
    read('two', { sha256: 'b'.repeat(64) }),
    read('two', { contextSource: { toolCallId: 'host_2', scope: 'other' } }),
    read('two', {}, text + '!'),
    read('two', { truncated: false }),
  ])
    expect(pruneToolResults({ messages: [first, turn, other] }).messages[0]).toBe(first);
  expect(pruneToolResults(folded)).toEqual(folded);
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

it('restores only superseding authorized read pointers actually removed by compaction', async () => {
  const history = new SessionHistory();
  const page = (id: string, path: string, sha256 = 'a'.repeat(64)) => ({
    path,
    sha256,
    text: 'data '.repeat(900),
    offset: 0,
    nextOffset: null,
    totalCharacters: 4500,
    contextSource: { scope: 'scope', toolCallId: id },
  });
  const read = (d: ReturnType<typeof page>) => ({
    role: 'toolResult' as const,
    toolName: 'read_file',
    toolCallId: d.contextSource.toolCallId,
    isError: false,
    timestamp: 1,
    details: d,
    content: [{ type: 'text' as const, text: d.text }],
  });
  const old = page('old', 'a.txt'),
    current = page('current', 'a.txt', 'b'.repeat(64)),
    retained = page('kept', 'b.txt');
  for (const entry of [old, current, retained]) history.observeResult('read_file', entry);
  const context = {
    messages: [read(old), read(current), read(page('forged', 'c.txt')), read(retained)],
  };
  const compact = () =>
    summarizeRegion(
      context,
      { start: 0, end: 2 },
      async () => fauxAssistantMessage('Continue.'),
      () => 0,
      history.readPointers(12000),
    );
  const restored = await compact();
  expect(restored.summary).toContain('read_artifact');
  expect(restored.summary).toContain('"toolCallId":"current"');
  expect(restored.summary).toContain(current.sha256);
  expect(restored.summary).not.toMatch(/forged|old|kept|data data/);
  expect(measureContext(restored.context)).toBeLessThan(measureContext(context));
  history.observeResult('write_file', { path: 'a.txt' });
  expect((await compact()).summary).toBe('Continue.');
});

it.each(['pi-sdk', 'pi-core'] as const)(
  'keeps recall arguments and excerpts out of %s checkpoints without changing the live request',
  (runtime) => {
    const query = 'hiddenQuery',
      excerpt = 'privateDetail';
    const observed = {
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'c1', name: 'recall', arguments: { query } },
            { type: 'toolCall', name: 'read_file', id: 'c2', arguments: { path: 'src.ts' } },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'c1',
          toolName: 'recall',
          details: { hits: [{ excerpt }] },
          content: [{ type: 'text', text: excerpt }],
          isError: false,
          timestamp: 1,
        },
        {
          role: 'toolResult',
          toolCallId: 'c2',
          toolName: 'read_file',
          content: [{ type: 'text', text: 'src.ts' }],
          timestamp: 2,
        },
      ],
    };
    const original = structuredClone(observed);
    const { value, bytes } = checkpointContext(observed, runtime);
    const text = canonicalJson(value.context);
    expect(text).not.toContain(query);
    expect(text).not.toContain(excerpt);
    expect(text).toContain('src.ts');
    expect(value.context.messages[1]).toMatchObject({
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'recall',
      content: [{ type: 'text', text: expect.stringMatching(/private/i) }],
    });
    expect(value.context.messages[2]).toEqual(original.messages[2]);
    expect(value.contextHash).toBe(createHash('sha256').update(text).digest('hex'));
    expect(bytes).toBe(Buffer.byteLength(text));
    expect(observed).toEqual(original);
  },
);

it('does not persist private preview text or screenshots in the checkpoint after handoff', () => {
  const observation = {
    role: 'toolResult',
    toolName: 'preview_action',
    toolCallId: 'private_preview',
    content: [{ type: 'text', text: 'human form contents' }],
    details: { private: true, result: { text: 'human form contents' } },
  };
  const normal = {
    ...observation,
    toolCallId: 'before',
    details: { result: { text: 'anonymous' } },
    content: [{ type: 'text', text: 'anonymous' }],
  };
  const { value } = checkpointContext({ messages: [normal, observation] }, 'pi-sdk');
  expect(value.context.messages[0]).toEqual(normal);
  expect(JSON.stringify(value)).not.toContain('human form contents');
  expect(value.context.messages[1]).toMatchObject({
    toolCallId: 'private_preview',
    content: [{ type: 'text', text: expect.stringMatching(/private/i) }],
  });
});

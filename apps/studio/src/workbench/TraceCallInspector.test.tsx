// @vitest-environment jsdom
import type { RunEvent } from '@corral/contracts';
import { emptyProjection, type RunProjection } from '@corral/core';
import type { TraceCall } from '@corral/react';
import { runSnapshot } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { TraceCallInspector, traceProgressRef } from './TraceCallInspector.tsx';

const call: TraceCall = {
  callId: 'a',
  executionId: 'e',
  kind: 'tool',
  name: 'read_file',
  status: 'succeeded',
  failed: false,
  startMs: 1000,
  endMs: 1250,
  durationMs: 250,
  eventId: 'end',
};
const event = (seq: number, executionId: string, filepath: string): RunEvent =>
  ({
    runId: 'run',
    runSeq: seq,
    eventId: `evt${seq}`,
    type: 'tool.requested',
    recordedAt: new Date(1000 + seq).toISOString(),
    payload: { executionId, toolCallId: 'a', name: 'read_file', validatedArgs: { path: filepath } },
  }) as unknown as RunEvent;
const proj = (props: object = {}) => ({ ...emptyProjection('run'), ...props }) as RunProjection;
const tools = proj({
  toolCalls: {
    a: {
      toolCallId: 'a',
      executionId: 'e',
      name: 'read_file',
      phase: 'finished',
      resultRef: 'result_a',
    },
  },
});
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});
function show(
  data: {
    projection?: RunProjection;
    call?: TraceCall;
    events?: RunEvent[];
    progressText?: string;
    inline?: boolean;
    exitCode?: number;
    output?: { readable: boolean; text?: string; open: () => void };
  } = {},
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TraceCallInspector
          call={data.call ?? call}
          inline={data.inline ?? false}
          exitCode={data.exitCode}
          projection={data.projection ?? tools}
          snapshot={runSnapshot()}
          events={data.events ?? []}
          output={data.output ?? null}
          progressText={data.progressText}
          onOpenExecution={() => {}}
          onOpenRecord={() => {}}
          changes={null}
        />
      </IntlProvider>,
    ),
  );
  cleanup.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}
it('shows only the matched recorded arguments and the retained result of this call', () => {
  const open = vi.fn();
  const el = show({
    events: [event(1, 'not-selected', 'wrong.txt'), event(2, 'e', 'src/selected.ts')],
    output: { readable: true, text: 'matched output', open },
  });
  expect(el.querySelector('[data-trace-input]')?.textContent).toContain('src/selected.ts');
  expect(el.textContent).not.toContain('wrong.txt');
  expect(el.querySelector('[data-trace-output]')?.textContent).toContain('matched output');
  act(() => el.querySelector<HTMLButtonElement>('[data-trace-open-output]')?.click());
  expect(open).toHaveBeenCalledOnce();
});
it('distinguishes a retained truncated report from suppressed command output', () => {
  const trace = (output: unknown) =>
    show({
      call: { ...call, name: 'run_command' },
      output: {
        readable: true,
        text: JSON.stringify({
          operationId: 'run',
          state: 'completed',
          exitCode: 0,
          cleanupConfirmed: true,
          output,
        }),
        open: () => {},
      },
    }).querySelector('[data-trace-output]')?.textContent;
  const clipped = trace({ text: 'original diagnostic', truncated: true });
  expect(clipped).toContain('original diagnostic');
  expect(clipped).toContain('The command output was truncated.');
  expect(trace(undefined)).toContain('Command output was not retained.');
  expect(trace({ text: 'complete', truncated: false })).not.toContain('was truncated');
  expect(trace({ text: '결과', truncated: true, bytes: 45000 })).toContain(
    '45,000 bytes captured · 6 bytes retained',
  );
});

it('links the actual shortened model input to the retained result, without treating other input as evidence', () => {
  const projection = proj({
    toolCalls: tools.toolCalls,
    modelCalls: { m: { executionId: 'e', modelCallId: 'm' } },
  });
  const events = [
    { type: 'execution.created', payload: { executionId: 'e', purpose: 'main', attemptNo: 1 } },
    {
      type: 'model.request_recorded',
      executionId: 'e',
      payload: {
        modelCallId: 'm',
        purpose: 'turn',
        sections: [
          {
            name: 'corral_project_instructions',
            source: 'corral',
            projectInstructions: {
              source: 'AGENTS.md',
              hash: 'a'.repeat(64),
              bytes: 350,
            },
          },
        ],
        directiveIds: [],
      },
    },
    {
      type: 'model.request_prepared',
      payload: {
        executionId: 'e',
        modelCallId: 'm',
        profile: 'p',
        directiveIds: [],
        inputArtifactVersionIds: ['result_a'],
      },
    },
    {
      type: 'model.payload_recorded',
      executionId: 'e',
      payload: {
        modelCallId: 'm',
        toolOutputs: [
          { toolCallId: 'a', kind: 'duplicate', originalBytes: 4000, projectedBytes: 220 },
          { toolCallId: 'other_call', kind: 'excerpt', originalBytes: 90000, projectedBytes: 500 },
        ],
      },
    },
  ] as unknown as RunEvent[];
  const model = show({ projection, call: { ...call, kind: 'model', callId: 'm' }, events });
  expect(model.textContent).toContain('Trusted project file');
  expect(model.textContent).toContain('AGENTS.md');
  expect(model.textContent).not.toContain('Estimated section size');
  expect(model.textContent).toContain('Repeated read');
  expect(model.textContent).toContain('4,000 B → 220 B');
  expect(model.textContent).not.toContain('other_call');
  const open = vi.fn();
  const tool = show({ projection, events, output: { readable: true, text: 'retained', open } });
  expect(tool.textContent).toContain('Request 1');
  expect(tool.textContent).toContain('read_artifact');
  expect(tool.textContent).toContain('result_a');
  act(() => tool.querySelector<HTMLButtonElement>('[data-trace-open-output]')?.click());
  expect(open).toHaveBeenCalledOnce();
  const past = show({ projection, events: events.slice(0, -1), output: { readable: true, open } });
  expect(past.textContent).not.toContain('read_artifact');
  const repeats = events.slice(1).map((item) => ({
    ...item,
    payload: { ...item.payload, modelCallId: 'later' },
  })) as RunEvent[];
  const again = show({
    projection,
    events: [...events, ...repeats],
    output: { readable: true, open },
  });
  expect(again.textContent).toContain('Request 1');
  expect(again.textContent).not.toContain('Request 2');
  const more = [...again.querySelectorAll('button')].find((button) =>
    button.textContent.includes('1 more request'),
  );
  expect(more?.getAttribute('aria-expanded')).toBe('false');
  act(() => more?.click());
  expect(again.textContent).toContain('Request 2');
  expect(again.textContent).toContain('4,000 B → 220 B');
});

it('keeps retained progress separate from the confirmed output of its own model call', () => {
  const model = proj({
    modelCalls: {
      a: { executionId: 'e', progressRef: 'progress_a', responseRef: 'response_a' },
    },
  });
  const selected = { ...call, kind: 'model' as const };
  expect(traceProgressRef(model, selected)).toBe('progress_a');
  expect(traceProgressRef(model, { ...selected, executionId: 'different-attempt' })).toBeNull();
  expect(traceProgressRef(model, call)).toBeNull();
  const el = show({
    call: selected,
    projection: model,
    output: { readable: true, text: 'All checks passed.', open: vi.fn() },
    progressText: 'Checked the files.',
  });
  const disclosure = el.querySelector<HTMLButtonElement>('[data-trace-progress] button');
  expect(disclosure?.textContent).toContain('Progress messages');
  expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
  act(() => disclosure?.click());
  expect(disclosure?.getAttribute('aria-expanded')).toBe('true');
  expect(el.querySelector('[data-trace-progress]')?.textContent).toContain('Checked the files.');
  expect(el.querySelector('[data-trace-output]')?.textContent).not.toContain('Checked the files.');
  expect(el.querySelector('[data-trace-output]')?.textContent).toContain('All checks passed.');
});

it('does not reveal cached text when the result is no longer readable', () => {
  const el = show({ output: { readable: false, text: 'old retained bytes', open: vi.fn() } });
  expect(el.textContent).not.toContain('old retained bytes');
  expect(el.querySelector('[data-trace-open-output]')).toBeNull();
});
it('does not turn estimated model token counts into reported numbers', () => {
  const model = proj({
    modelCalls: {
      a: {
        modelCallId: 'a',
        executionId: 'e',
        certainty: 'estimated',
        usage: { inputTokens: 19823, outputTokens: 65, cachedInputTokens: 0 },
        inputArtifactVersionIds: [],
      },
    },
  });
  const el = show({ projection: model, call: { ...call, kind: 'model', name: null } });
  expect(el.querySelector('[data-trace-tokens]')?.textContent).not.toContain('19,823');
  expect(el.querySelector('[data-trace-tokens]')?.textContent).toContain('Not reported');
});
it('reports a measured token zero distinctly from an unreported model field', () => {
  const model = proj({
    modelCalls: {
      a: {
        modelCallId: 'a',
        executionId: 'e',
        certainty: 'reported',
        usage: { inputTokens: 9, outputTokens: 0 },
        inputArtifactVersionIds: [],
      },
    },
  });
  const el = show({ projection: model, call: { ...call, kind: 'model', name: null } });
  expect(el.querySelector('[data-trace-tokens]')?.textContent).toMatch(
    /Input9CachedNot reportedOutput0/,
  );
});

it('says when a call started and how long it took, and leaves both to the row it unfolds under', () => {
  const short = { ...call, startMs: 5995, endMs: 6005, durationMs: 10 };
  expect(show({ call: short }).querySelector('[data-trace-timing]')?.textContent).toBe(
    'Started at 0:05 · 10ms',
  );
  expect(show({ call: short, inline: true }).querySelector('[data-trace-timing]')).toBeNull();
});

it('reads a command by its exit code and its output, not by the report that carries them', () => {
  const el = show({
    call: { ...call, name: 'run_command' },
    exitCode: 1,
    output: {
      readable: true,
      text: JSON.stringify({ exitCode: 1, output: { text: '\nnot ok 1', truncated: false } }),
      open: () => {},
    },
  });
  expect(el.textContent).toContain('Exit code 1');
  expect(el.textContent).not.toContain('Completed');
  expect(el.querySelector('[data-trace-output]')?.textContent).toContain('not ok 1');
  expect(el.querySelector('[data-trace-output]')?.textContent).not.toContain('truncated');
});

it('leaves out arguments the record kept only as a hash', () => {
  const withheld = event(1, 'e', 'x');
  (withheld.payload as { validatedArgs: unknown }).validatedArgs = { hash: 'abc', bytes: 12 };
  expect(show({ events: [withheld] }).querySelector('[data-trace-input]')).toBeNull();
});

it('does not label a tool cancelled with its execution as completed', () => {
  const cancelled = proj({
    toolCalls: { a: { ...tools.toolCalls.a, phase: 'failed', effectId: 'effect_a' } },
    effects: { effect_a: { outcome: 'cancelled' } },
  });
  const el = show({ projection: cancelled, call: { ...call, status: 'cancelled' } });
  expect(el.textContent).toContain('Cancelled');
  expect(el.textContent).not.toContain('Completed');
});

it('does not label an interrupted model response as completed', () => {
  const interrupted = proj({
    modelCalls: { a: { modelCallId: 'a', executionId: 'e', interrupted: true } },
  });
  const el = show({
    projection: interrupted,
    call: { ...call, kind: 'model', status: 'interrupted' },
  });
  expect(el.textContent).toContain('Interrupted');
  expect(el.textContent).not.toContain('Completed');
});

it('a model failure explains the missing reason without attributing a later execution or same-ID tool error', () => {
  const projection = proj({
    executions: {
      e: {
        executionId: 'e',
        name: 'lead',
        purpose: 'main',
        taskId: 't',
        error: 'later execution failure',
      },
    },
    toolCalls: { a: { executionId: 'e', reason: 'other tool failure' } },
    modelCalls: { a: { executionId: 'e', failed: true } },
  });
  const selected = { ...call, kind: 'model' as const, status: 'failed' as const, failed: true };
  const failed = show({ projection, call: selected }).textContent;
  expect(failed).toContain('No failure reason was recorded for this call.');
  expect(failed).not.toMatch(/other tool failure|later execution failure/);
  const replay = show({
    projection: proj(),
    call: { ...selected, status: 'running', failed: false },
  });
  expect(replay.textContent).not.toMatch(/failure reason|later execution failure/);
});
it('only shows the recorded tool diagnostic on the exact failed call', () => {
  const selected = { ...call, status: 'failed' as const, failed: true };
  const projection = proj({
    toolCalls: { a: { executionId: 'e', reason: 'recorded diagnostic' } },
  });
  expect(show({ projection, call: selected }).textContent).toContain('recorded diagnostic');
  const other = show({ projection, call: { ...selected, executionId: 'other' } }).textContent;
  expect(other).not.toContain('recorded diagnostic');
  expect(other).toContain('No failure reason was recorded for this call.');
});

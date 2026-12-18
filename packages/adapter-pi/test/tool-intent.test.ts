import type { RunEvent } from '@corral/contracts';
import { waitForProjection } from '@corral/core';
import { agentConfig, runRequest } from '@corral/testkit';
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
} from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { liveRuntime } from './harness.ts';

// llm-runtime.md: a call's `i` is its intent, for display only. It leaves the arguments before the
// Coordinator sees them, so calls differing only in `i` stay the same call.

it('takes each call’s intent out of its arguments, so sentences that differ never make calls differ', async () => {
  let declared: unknown;
  let calls = 0;
  const respond: FauxResponseStep = (context) => {
    const tools = getCurrentTools(context.messages);
    declared ??= tools.find((tool) => tool.name === 'list_files')?.parameters;
    calls += 1;
    if (calls <= 3)
      return fauxAssistantMessage(
        [
          fauxToolCall('list_files', {
            query: 'fixture',
            i: `Find the file, try ${calls}`,
          } as never),
        ],
        { stopReason: 'toolUse' },
      );
    return fauxAssistantMessage('Done.');
  };
  const { transport } = liveRuntime(
    Array.from({ length: 8 }, () => respond),
    { files: { available: () => true, execute: async () => ({ files: [] }) } },
  );
  const { runId, receipt } = await transport.startRun({
    ...runRequest({
      commandId: 'cmd_tool_intent',
      mode: 'live',
      main: agentConfig({ allowedCollaborationTools: [], allowedWorkTools: ['list_files'] }),
    }),
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (event) => events.push(event), onFrame: () => {} });
  await waitForProjection(transport, runId, (state) =>
    ['succeeded', 'failed', 'cancelled'].includes(state.status),
  );
  expect(declared).toMatchObject({ properties: { i: { type: 'string' } } });
  const requested = events.filter(
    (event): event is Extract<RunEvent, { type: 'tool.requested' }> =>
      event.type === 'tool.requested' && event.payload.name === 'list_files',
  );
  expect(requested).toHaveLength(3);
  for (const [index, event] of requested.entries()) {
    expect(event.payload.validatedArgs).not.toHaveProperty('i');
    expect(event.payload.intent).toBe(`Find the file, try ${index + 1}`);
  }
  const args = requested.map((event) => JSON.stringify(event.payload.validatedArgs));
  expect(new Set(args).size).toBe(1);
});

it('gives Hashline only to an agent using the model-driven editor on a Hashline family', async () => {
  const offered: string[][] = [];
  const respond: FauxResponseStep = (context) => {
    offered.push(getCurrentTools(context.messages).map((tool) => tool.name));
    return fauxAssistantMessage('Done.');
  };
  for (const mode of ['model', undefined] as const) {
    const { transport } = liveRuntime([
      (context) => {
        const loader = getCurrentTools(context.messages).find((tool) => tool.name === 'load_tools');
        const names = JSON.stringify(loader?.parameters);
        for (const name of ['read_hashline', 'edit_hashline'])
          expect(names.includes(name)).toBe(mode === 'model');
        return fauxAssistantMessage(
          [
            fauxToolCall('load_tools', {
              names: mode ? ['read_hashline', 'edit_hashline'] : ['write_file'],
            }),
          ],
          { stopReason: 'toolUse' },
        );
      },
      respond,
    ]);
    const main = agentConfig({
      allowedWorkTools: ['read_file', 'write_file'],
      allowedCollaborationTools: [],
      ...(mode ? { editingMode: mode } : {}),
    });
    const { runId } = await transport.startRun(
      runRequest({ commandId: `cmd_mode_${mode ?? 'unset'}`, main, mode: 'live' }),
    );
    if (!runId) throw new Error('the run did not start');
    await waitForProjection(transport, runId, (state) =>
      ['succeeded', 'failed', 'cancelled'].includes(state.status),
    );
  }
  expect(offered[0]).toEqual(expect.arrayContaining(['read_hashline', 'edit_hashline']));
  expect(offered.at(-1)).not.toContain('read_hashline');
});

it('declares no intent field to a model whose context window is small', async () => {
  let declared: unknown;
  const respond: FauxResponseStep = (context) => {
    declared ??= getCurrentTools(context.messages).find(
      (tool) => tool.name === 'report_claims',
    )?.parameters;
    return fauxAssistantMessage('Done.');
  };
  const { resolveProfileContext } = await import('@corral/core');
  const policy = resolveProfileContext(
    { contextWindow: 8_000, compaction: { reserveTokens: 0, keepRecentTokens: 1_000 } },
    { contextWindow: 8_000, source: 'catalog' },
    'small-window',
    256,
  ).policy;
  if (!policy) throw new Error('no context policy');
  const { transport } = liveRuntime([respond, respond], { contextPolicy: policy });
  const { runId } = await transport.startRun({
    ...runRequest({
      commandId: 'cmd_small_window',
      mode: 'live',
      main: agentConfig({ allowedCollaborationTools: [] }),
    }),
  });
  if (!runId) throw new Error('the run did not start');
  await waitForProjection(transport, runId, (state) =>
    ['succeeded', 'failed', 'cancelled'].includes(state.status),
  );
  expect(declared).toBeDefined();
  expect((declared as { properties: Record<string, unknown> }).properties).not.toHaveProperty('i');
});

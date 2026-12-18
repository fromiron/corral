import type { AgentStartInput, RequestPermit } from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import {
  Coordinator,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  waitForProjection,
} from '../src/index.ts';
import { investigationRequest } from './request-fixtures.ts';

it('atomic model/effort patch applies to future executions and survives history replay', async () => {
  const first = new Gate(),
    release = new Gate();
  const inputs: AgentStartInput[] = [],
    permits: RequestPermit[] = [];
  const store = new InMemoryRunStore();
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    store,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      script: async (input, host) => {
        inputs.push(input);
        const permit = await host.prepareModelRequest();
        permits.push(permit);
        await host.modelRequestDispatched!(permit.modelCallId);
        if (input.purpose === 'main') {
          first.open();
          await release.wait();
        }
        await host.observe({
          kind: 'model_completed',
          modelCallId: permit.modelCallId,
          text: 'done',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        if (input.purpose === 'main') {
          const spawn = await host.invokeTool({
            name: 'spawn_subagents',
            args: { tasks: [{ brief: 'Check the evidence' }] },
          });
          if (!spawn.ok) throw new Error(spawn.error.message);
          const waited = await host.invokeTool({
            name: 'await_tasks',
            args: { taskIds: spawn.result.taskIds },
          });
          if (!waited.ok) throw new Error(waited.error.message);
          return null;
        }
        return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
      },
    }),
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: {
          profile,
          provider: 'openai-codex',
          modelId: profile === 'model-a' ? 'gpt-6-luna' : 'gpt-6.1-sol',
          auth: 'oauth',
          reasoning: { levels: ['low', 'medium', 'high'], providerDefault: true },
        },
      }),
    },
  });
  const result = coordinator.startRun(
    investigationRequest({
      mode: 'live',
      choice: { modelProfile: 'model-a', reasoning: { mode: 'fixed', level: 'low' } },
    }),
  );
  if (!result.runId) throw new Error('start failed');
  await first.wait();
  for (const [index, purpose] of (['main', 'inspect'] as const).entries()) {
    expect(
      coordinator.submit({
        schemaVersion: '0.1',
        commandId: `patch-${purpose}`,
        runId: result.runId,
        type: 'patch',
        expectedControlRevision: index,
        payload: {
          kind: 'execution_future',
          purpose,
          modelProfile: 'model-b',
          reasoning: { mode: 'fixed', level: 'high' },
        },
      }).status,
    ).toBe('applied');
  }
  expect(
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'unsupported',
      runId: result.runId,
      type: 'patch',
      expectedControlRevision: 2,
      payload: {
        kind: 'execution_future',
        purpose: 'inspect',
        reasoning: { mode: 'fixed', level: 'max' },
      },
    }).error?.message,
  ).toContain('not supported');
  release.open();
  await waitForProjection(
    new InProcessTransport(coordinator),
    result.runId,
    (p) => p.status === 'succeeded',
  );
  expect(inputs.map((i) => i.modelProfile)).toEqual(['model-a', 'model-b']);
  expect(permits.map((p) => p.reasoning?.resolved)).toEqual(['low', 'high']);
  const archive = openRunArchive(
    exportRunArchive(store, result.runId, { privateTranscript: true }),
  );
  expect(archive.visibility).toBe('private');
  expect(JSON.stringify(archive)).toContain('"resolved":"high"');
});

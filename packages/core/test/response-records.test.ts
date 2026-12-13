import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  Coordinator,
  InMemoryRunStore,
  InProcessTransport,
  waitForProjection,
} from '../src/index.ts';

describe('model and document response lifetimes', () => {
  it('keeps completed response text during execution and after the final result settles', async () => {
    const store = new InMemoryRunStore();
    const secondRequest = new Gate();
    const finish = new Gate();
    const transport = new InProcessTransport(
      new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 2,
          beforeReply: async (turn) => {
            if (turn === 2) {
              secondRequest.open();
              await finish.wait();
            }
          },
        }),
      }),
    );
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'start',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    if (!runId) throw new Error('run start failed');
    await secondRequest.wait();
    const finished = store.readEvents(runId, 0).find((e) => e.type === 'model.finished');
    const ref = finished?.type === 'model.finished' ? finished.payload.responseRef : null;
    expect(ref).toBeTruthy();
    if (!ref) throw new Error('missing recorded response');
    expect(await transport.getArtifactText(runId, ref)).toContain('turn 1');
    finish.open();
    await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    const { projection: final } = await transport.getSnapshot(runId);
    expect(Object.values(final.modelCalls)[0]?.responseRef).toBe(ref);
    expect(await transport.getArtifactText(runId, ref)).toContain('turn 1');
    expect(store.getArtifactText(runId, ref)).toContain('turn 1');
    expect(
      await transport.getArtifactText(runId, final.output?.artifactVersionIds[0] ?? ''),
    ).toContain('turn 2');
  });

  it('binds each broker input estimate to its own call without filling in absent usage', async () => {
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        script: async (input, host) => {
          for (const tokens of [123, 456]) {
            const { modelCallId } = await host.prepareModelRequest();
            const slot = coordinator.adoptModelSlot({
              requestId: modelCallId,
              purpose: 'turn',
              revision: input.attemptNo,
              owner: {
                kind: 'execution',
                id: input.executionId,
                runId: input.runId,
                executionId: input.executionId,
                modelCallId,
              },
            });
            await host.modelRequestDispatched?.(modelCallId);
            slot.prepared?.({ estimatedInputTokens: tokens, measurement: 'usage-anchor-v2' });
            slot.release();
            await host.observe({
              kind: 'model_completed',
              modelCallId,
              text: '',
              usage: { inputTokens: null, outputTokens: null },
            });
          }
          return { outcome: 'failed', error: 'finished fixture' };
        },
      }),
    });
    const transport = new InProcessTransport(coordinator);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'estimated-input',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    if (!runId) throw new Error('run start failed');
    const p = await waitForProjection(transport, runId, (v) => v.status === 'failed');
    expect(
      Object.values(p.modelCalls).map((c) => [
        c.preparedInput?.estimatedInputTokens,
        c.usage?.inputTokens,
      ]),
    ).toEqual([
      [123, null],
      [456, null],
    ]);
  });

  it('records adapter-observed failure without publishing a partial reply as success', async () => {
    const store = new InMemoryRunStore();
    const transport = new InProcessTransport(
      new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 1,
          script: async (_input, host) => {
            const { modelCallId } = await host.prepareModelRequest();
            await host.modelRequestDispatched?.(modelCallId);
            await host.observe({
              kind: 'model_completed',
              modelCallId,
              failed: true,
              text: 'partial',
              usage: { inputTokens: null, outputTokens: null },
            });
            return { outcome: 'failed', error: 'scripted provider failure' };
          },
        }),
      }),
    );
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'failed-model-call',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    if (!runId) throw new Error('run start failed');
    await waitForProjection(transport, runId, (p) => p.status === 'failed');
    const finished = store.readEvents(runId, 0).find((e) => e.type === 'model.finished');
    expect(finished?.payload).toMatchObject({ failed: true, responseRef: null });
    expect(
      Object.values((await transport.getSnapshot(runId)).projection.modelCalls)[0],
    ).toMatchObject({ failed: true, finished: true, responseRef: null });
  });

  it('freezes the fetched response and links only subsequent requests to it', async () => {
    const definition = linearCorral(['writer']);
    const role = definition.roles[0];
    if (!role) throw new Error('missing writer');
    role.allowedWorkTools.push('read_document');
    const store = new InMemoryRunStore();
    const responsesReady = new Gate();
    const finish = new Gate();
    const agents = new ScriptedAgentAdapter({
      turns: 1,
      script: async (_input, host) => {
        const first = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(first.modelCallId);
        await host.observe({
          kind: 'model_completed',
          modelCallId: first.modelCallId,
          text: 'Reading.',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        const read = await host.invokeTool({
          name: 'read_document',
          args: { documentId: 'doc_1' },
        });
        expect(read.ok).toBe(true);
        const second = await host.prepareModelRequest();
        await host.modelRequestDispatched?.(second.modelCallId);
        await host.observe({
          kind: 'model_completed',
          modelCallId: second.modelCallId,
          text: 'Read.',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
        responsesReady.open();
        await finish.wait();
        return { outcome: 'failed', error: 'no output submitted' };
      },
    });
    const transport = new InProcessTransport(
      new Coordinator({
        store,
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents,
        tools: {
          execute: async () => ({
            documentId: 'doc_1',
            title: 'Source',
            mimeType: 'text/plain',
            text: 'Immutable source text.',
          }),
        },
      }),
    );
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'start',
      definition,
      mode: 'mock',
    });
    if (!runId) throw new Error('run start failed');
    await responsesReady.wait();
    const { projection: active } = await transport.getSnapshot(runId);
    const finished = store.readEvents(runId, 0).find((e) => e.type === 'tool.finished');
    const ref = finished?.type === 'tool.finished' ? finished.payload.resultRef : null;
    expect(ref).toBeTruthy();
    if (!ref) throw new Error('missing recorded response');
    const body = await transport.getArtifactText(runId, ref);
    if (body === null) throw new Error('missing response body');
    expect(JSON.parse(body)).toMatchObject({
      documentId: 'doc_1',
      text: 'Immutable source text.',
    });
    const calls = Object.values(active.modelCalls);
    expect(calls[0]?.inputArtifactVersionIds).not.toContain(ref);
    expect(calls[1]?.inputArtifactVersionIds).toContain(ref);
    finish.open();
    await waitForProjection(transport, runId, (p) => p.status === 'failed');
    expect(await transport.getArtifactText(runId, ref)).toBeNull();
    expect(store.getArtifactText(runId, ref)).toBeNull();
    expect(
      (await transport.getSnapshot(runId)).projection.modelCalls[calls[1]?.modelCallId ?? '']
        ?.inputArtifactVersionIds,
    ).toContain(ref);
  });
});

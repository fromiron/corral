import type {
  CreateRunRequest,
  EffectiveHarnessSnapshot,
  RunEvent,
  StartRunRequest,
} from '@corral/contracts';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { describe, expect, it, vi } from 'vitest';
import {
  applyProgressEvent,
  buildRunRequest,
  Coordinator,
  createWorkStarter,
  emptyProgress,
  explainRun,
  InMemoryRunStore,
  InProcessTransport,
  NO_PROGRESS_TURNS,
  type SessionFiles,
  waitForProjection,
} from '../src/index.ts';
import { finishReply, investigationRequest, request } from './request-fixtures.ts';

const binding = { profileId: 'session-default', revision: 1 };
function preview(workspace: SessionFiles, overrides: Partial<CreateRunRequest> = {}) {
  const sessionHarness = vi.fn(() => binding);
  const modelProfiles: string[][] = [];
  const prepared: StartRunRequest[] = [];
  const starter = createWorkStarter({
    sessionHarness,
    fileTools: () => workspace,
    prepareModels: (profiles) => {
      modelProfiles.push(profiles);
      return {
        ok: true,
        models: Object.fromEntries(
          profiles.map((profile) => [
            profile,
            { profile, provider: 'fixture', auth: 'api_key', modelId: profile },
          ]),
        ),
      };
    },
    preview: (body) => {
      prepared.push(body);
      return null;
    },
    startRun: () => {
      throw new Error('Preview started a run');
    },
  });
  const input = request({
    sessionId: 'session_tools',
    brief: 'Run the tests and fix them.',
    mode: 'live',
    ...overrides,
  });
  return { sessionHarness, modelProfiles, prepared, ready: starter.prepare(input) };
}

describe('conversation agent', () => {
  it('answers directly without delegation or worker publication tools by default', async () => {
    const body = request({ sessionId: 'session_chat', brief: '하이' });
    const { main } = buildRunRequest(body);
    expect(main.allowedWorkTools).toEqual([]);
    expect(main.allowedCollaborationTools).toEqual(
      expect.arrayContaining(['ask_user', 'update_plan', 'spawn_subagents', 'await_tasks']),
    );
    for (const tool of ['write_artifact', 'submit_result']) {
      expect(main.allowedCollaborationTools).not.toContain(tool);
    }
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1, reply: () => '안녕하세요.' }),
    });
    const transport = new InProcessTransport(coordinator);
    const result = await transport.startRun(body);
    const final = await waitForProjection(transport, result.runId!, (p) =>
      ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    expect(Object.values(final.executions).map((e) => e.purpose)).toEqual(['main']);
    expect(coordinator.getConversationTurn(result.runId!)?.answer).toBe('안녕하세요.');
  });

  it('prepares an external agent with its selected configuration and uses session policy without a managed model or native harness', async () => {
    const config = { model: { configId: 'model', value: 'gpt-5-codex' } };
    const check = preview(
      { mode: 'direct' },
      { choice: { modelProfile: 'model-a', externalAgent: { agentId: 'codex-acp', config } } },
    );
    expect(await check.ready).toEqual({ ready: true, problems: [] });
    expect(check.modelProfiles).toEqual([]);
    expect(check.sessionHarness).toHaveBeenCalledOnce();
    const main = check.prepared[0]!.main;
    expect(main).toMatchObject({
      externalAgentId: 'codex-acp',
      externalAgentConfig: config,
      allowedCollaborationTools: [],
    });
    expect(main.harness).toBeUndefined();
    expect(main.allowedWorkTools).toContain('run_command');
    expect(check.prepared[0]!.advisor).toBeUndefined();
  });

  it('explains an earlier result without access to tools or a session harness', () => {
    const body = explainRun(request({ brief: 'Why?', harness: binding }));
    expect(body.main).toMatchObject({
      allowedWorkTools: [],
      allowedCollaborationTools: [],
      outputContract: 'text',
    });
    expect(body.main.harness).toBeUndefined();
  });

  it('returns a completed request on resend and rejects a different brief under the same command', async () => {
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const starter = createWorkStarter({
      startRun: (body) => coordinator.startRun(body),
      previousStart: (commandId, hash, session) =>
        coordinator.startResult(commandId, hash, session),
    });
    const body = request({ sessionId: 'session_replay' });
    const first = await starter.start(body);
    await waitForProjection(
      new InProcessTransport(coordinator),
      first.runId!,
      (p) => p.status === 'succeeded',
    );
    expect(await starter.start(body)).toEqual(first);
    const changed = await starter.start({ ...body, brief: 'Other' });
    expect(changed.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(coordinator.listRuns()).toHaveLength(1);
  });
});

describe('progress guard', () => {
  const version = (
    seq: number,
    artifactId: string,
    contentHash: string,
    executionId = 'exec',
  ): RunEvent =>
    ({
      type: 'artifact.version_created',
      seq,
      executionId,
      payload: {
        artifactId,
        artifactVersionId: `v${seq}`,
        contentHash,
        authorExecutionId: executionId,
      },
    }) as unknown as RunEvent;
  const reply = (seq: number): RunEvent =>
    ({
      type: 'model.finished',
      seq,
      payload: { modelCallId: `call_${seq}` },
    }) as unknown as RunEvent;
  const projection = { artifacts: {}, questions: {}, executions: {} } as Parameters<
    typeof applyProgressEvent
  >[2];

  it('rewriting the same unsubmitted artifact is not progress', () => {
    let state = emptyProgress();
    state = applyProgressEvent(state, reply(1), projection);
    state = applyProgressEvent(state, version(2, 'art_answer', 'hash_1'), projection);
    expect(state.turns).toBe(0);
    for (let n = 0; n < NO_PROGRESS_TURNS; n++) {
      state = applyProgressEvent(state, reply(10 + n * 2), projection);
      state = applyProgressEvent(
        state,
        version(11 + n * 2, 'art_answer', `hash_${n + 2}`),
        projection,
      );
    }
    expect(state.turns).toBe(NO_PROGRESS_TURNS);
    // A different artifact is still new work.
    state = applyProgressEvent(state, version(99, 'art_other', 'hash_other'), projection);
    expect(state.turns).toBe(0);
  });

  it('after a submission, the next version of the artifact is progress again', () => {
    let state = applyProgressEvent(emptyProgress(), version(1, 'art_answer', 'hash_1'), projection);
    state = applyProgressEvent(state, reply(2), projection);
    state = applyProgressEvent(
      state,
      {
        type: 'task.submitted',
        seq: 3,
        payload: { artifactVersionIds: ['v1'] },
      } as unknown as RunEvent,
      { artifacts: { v1: { contentHash: 'hash_1' } }, questions: {} } as unknown as Parameters<
        typeof applyProgressEvent
      >[2],
    );
    state = applyProgressEvent(state, reply(4), projection);
    state = applyProgressEvent(state, version(5, 'art_answer', 'hash_2'), projection);
    expect(state.turns).toBe(0);
  });
});

describe('on-demand investigation', () => {
  it('returns both read-only findings to the main agent', async () => {
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ collaborate: true, turns: 1 }),
    });
    const started = coordinator.startRun(investigationRequest());
    const final = await waitForProjection(
      new InProcessTransport(coordinator),
      started.runId!,
      (p) => ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    const children = final.executionOrder.slice(1).map((id) => final.executions[id]);
    expect(children.map((child) => child?.purpose)).toEqual(['inspect', 'inspect']);
    expect(children.every((child) => child?.status === 'succeeded')).toBe(true);
    // Nobody called write_artifact or submit_result as a model: the Coordinator published.
    expect(Object.values(final.toolCalls).map((call) => call.name)).toEqual(
      expect.arrayContaining(['spawn_subagents', 'await_tasks']),
    );
  });
});

describe('session tools', () => {
  it('offers command and preview tools in a linked copy using the session harness', async () => {
    const check = preview({ mode: 'copy' });
    expect(await check.ready).toEqual({ ready: true, problems: [] });
    expect(check.modelProfiles).toEqual([['model-a']]);
    const main = check.prepared[0]!.main;
    expect(main.harness).toEqual(binding);
    expect(main.allowedWorkTools).toEqual(
      expect.arrayContaining([
        'read_file',
        'write_file',
        'run_command',
        'preview_app',
        'preview_action',
        'preview_file',
      ]),
    );
  });

  it('keeps unlinked, explicit, simulated and review-only permissions separate', async () => {
    const explicit = { profileId: 'chosen', revision: 3 };
    const unlinked = preview({ mode: 'none', reason: 'unlinked' });
    const selected = preview({ mode: 'copy' }, { harness: explicit });
    const simulated = preview({ mode: 'copy' }, { mode: 'mock' });
    const review = preview({ mode: 'copy' }, { taskScope: 'review_only' });
    for (const check of [unlinked, selected, simulated, review]) {
      expect((await check.ready).ready).toBe(true);
      expect(check.sessionHarness).not.toHaveBeenCalled();
    }
    expect(unlinked.prepared[0]!.main.allowedWorkTools).toEqual([]);
    expect(unlinked.prepared[0]!.main.harness).toBeUndefined();
    expect(selected.prepared[0]!.main.harness).toEqual(explicit);
    expect(simulated.prepared[0]!.main.harness).toBeUndefined();
    expect(simulated.prepared[0]!.main.allowedWorkTools).toContain('write_file');
    expect(review.prepared[0]!.main.allowedWorkTools).toEqual(['list_files', 'read_file']);
    expect(review.prepared[0]!.main.harness).toBeUndefined();
  });

  it('a final reply is published even when the loaded work style lists no output tools', async () => {
    const snapshot: EffectiveHarnessSnapshot = {
      binding,
      snapshotHash: 'a'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'strict',
      resources: [],
      allowedTools: ['read_file', 'ask_user', 'update_plan'],
      tools: [],
      diagnostics: [],
    };
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      store,
      harnesses: {
        resolve: () => JSON.parse(JSON.stringify(snapshot)) as EffectiveHarnessSnapshot,
        readSkill: () => ({ text: '', sha256: 'e'.repeat(64) }),
      },
      agents: new ScriptedAgentAdapter({
        turns: 1,
        script: async (_input, host) => {
          await host.reportHarness?.({
            ok: true,
            snapshotHash: snapshot.snapshotHash,
            tools: [],
            diagnostics: [],
          });
          return finishReply(host, 'The tests pass now.', {
            purpose: 'turn',
            directiveIds: [],
            contextHash: 'd'.repeat(64),
            contextBytes: 250,
            sections: [],
          });
        },
      }),
    });
    const started = coordinator.startRun(
      buildRunRequest(request({ commandId: 'start_harness', harness: binding })),
    );
    expect(started.receipt.error ?? null).toBeNull();
    const final = await waitForProjection(
      new InProcessTransport(coordinator),
      started.runId!,
      (p) => ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    const [output] = final.output?.artifactVersionIds ?? [];
    expect(output && store.getArtifactText(started.runId!, output)).toBe('The tests pass now.');
  });
});

describe('cancelling a delegating turn', () => {
  it('cancelling the run settles the lead’s wait as cancelled, not failed', async () => {
    const childStarted = new Gate();
    const release = new Gate();
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        collaborate: true,
        turns: 1,
        beforeReply: async (_turn, input) => {
          if (input.assignment.kind !== 'delegated') return;
          childStarted.open();
          await release.wait();
        },
      }),
    });
    const transport = new InProcessTransport(coordinator);
    const started = coordinator.startRun(investigationRequest({ commandId: 'start_cancel' }));
    await childStarted.wait();
    await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cancel_turn',
      runId: started.runId!,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'The person stopped this turn' },
    });
    release.open();
    const final = await waitForProjection(transport, started.runId!, (p) =>
      ['cancelled', 'failed', 'succeeded'].includes(p.status),
    );
    expect(final.status).toBe('cancelled');
    const failed = Object.values(final.effects).filter((effect) => effect.outcome === 'failed');
    const diagnostics = failed.map((effect) =>
      Object.values(final.toolCalls).find((tool) => tool.effectId === effect.effectId),
    );
    expect(failed, JSON.stringify(diagnostics)).toEqual([]);
  });
});

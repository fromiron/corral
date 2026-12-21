import { type AgentHost, type AgentStartInput, canonicalJson } from '@corral/contracts';
import { FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { expect, it, vi } from 'vitest';
import {
  Coordinator,
  DEFAULT_GATES,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  waitForProjection,
} from '../src/index.ts';
import { finishReply } from './request-fixtures.ts';

const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));

it('names the source worker when a live request ended without a confirmed settlement', async () => {
  const dependencies = {
    store: new InMemoryRunStore(),
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    runtimeRecovery: { confirm: vi.fn(async () => {}) },
    models: {
      resolve: (profile: string) => ({
        ok: true as const,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' as const },
      }),
    },
    agents: {
      start: async () => ({
        cancel: async () => {},
        waitForSettlement: async () => ({
          outcome: 'failed' as const,
          terminationMode: 'unconfirmed' as const,
        }),
      }),
    },
  };
  const coordinator = new Coordinator(dependencies);
  const { runId } = coordinator.startRun(
    runRequest({ commandId: 'original', sessionId: 'source', mode: 'live' }),
  );
  await waitForProjection(
    new InProcessTransport(coordinator),
    runId!,
    (p) => p.status === 'failed',
  );
  const point = { sourceRunId: runId!, requestStart: true as const };
  const error = {
    code: 'RUN_ALREADY_ACTIVE',
    owner: { kind: 'run', id: runId, sessionId: 'source', state: 'uncertain' },
  };
  for (const host of [coordinator, new Coordinator(dependencies)]) {
    expect(() => host.branchPreview(point)).toThrowError(expect.objectContaining(error));
    const prepare = vi.fn(async () => ({ sessionId: 'child' }));
    expect(
      await host.branchRun({ ...point, commandId: 'again', expectedHash: '0'.repeat(64) }, prepare),
    ).toMatchObject({ runId: null, receipt: { error } });
    expect(prepare).not.toHaveBeenCalled();
  }
  expect(dependencies.runtimeRecovery.confirm).not.toHaveBeenCalled();
});

it('refuses retired message checkpoints while original-request reruns remain explicit and idempotent', async () => {
  const store = new InMemoryRunStore();
  const clock = new FakeClock(),
    started = new Gate(),
    finished = new Gate(),
    branchStarted = new Gate();
  let agentStarts = 0;
  let captured: ReturnType<Coordinator['branchPreview']> | undefined;
  let host!: AgentHost, branchInput!: AgentStartInput;
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    runtimeRecovery: { confirm: async () => {} },
    admission: {
      gates: {
        'tool.execute': [
          ...DEFAULT_GATES['tool.execute'],
          {
            id: 'refuse_publication',
            version: 1,
            check: ({ proposal }) =>
              proposal.name === 'submit_result'
                ? { kind: 'refuse', code: 'CAPABILITY_DENIED', message: 'Publication blocked' }
                : { kind: 'allow' },
          },
        ],
      },
      observers: [
        {
          id: 'branch_preview',
          version: 1,
          on: 'tool.finished',
          handle: ({ projection }, { runId }) => {
            const [artifactVersionId] = Object.keys(projection.artifacts);
            if (artifactVersionId && !captured)
              captured = coordinator.branchPreview({ sourceRunId: runId, artifactVersionId });
          },
        },
      ],
    },
    models: {
      resolve: (profile) => ({
        ok: true,
        snapshot: { profile, provider: 'fixture', modelId: 'fixture', auth: 'api_key' },
      }),
    },
    agents: {
      start: async (input, h) => {
        agentStarts++;
        if (agentStarts === 1) {
          host = h;
          started.open();
          return {
            cancel: async () => finished.open(),
            waitForSettlement: async () => {
              await finished.wait();
              return finishReply(host, 'Selected result.');
            },
          };
        }
        branchInput = input;
        branchStarted.open();
        return { cancel: async () => {}, waitForSettlement: async () => ({ outcome: 'failed' }) };
      },
    },
  });
  const meetingHandoff = {
    sourceSessionId: 'meeting',
    targetSessionId: 'session_source',
    commandId: 'handoff',
    decisionVersionId: 'decision',
    criteriaItemMap: [{ position: 1, itemId: 'criterion' }],
  };
  const source = coordinator.startRun(
    runRequest({ commandId: 'source_branch', mode: 'live', sessionId: 'session_source' }),
    undefined,
    { meetingHandoff },
  );
  expect(source.receipt.status).toBe('applied');
  await started.wait();
  const context = {
    messages: [{ role: 'user', content: 'Before the selected message.', timestamp: 1 }],
  };
  const checkpoint = await host.checkpointContext!({
    version: 1,
    piVersion: '1.3.0',
    runtime: 'pi-core',
    context,
    contextHash: hash(context),
  });
  finished.open();
  await waitForProjection(
    new InProcessTransport(coordinator),
    source.runId!,
    (projection) => projection.status === 'failed',
  );
  const preview = captured;
  if (!preview?.artifactVersionId) throw new Error('The checkpoint preview was never available');
  const point = { sourceRunId: source.runId!, artifactVersionId: preview.artifactVersionId };
  expect(preview.checkpointId).toBe(checkpoint!.checkpointId);
  expect(store.getArtifactText(source.runId!, point.artifactVersionId)).toBeNull();
  expect(store.getArtifactText(source.runId!, checkpoint!.contextRef)).toBeNull();
  expect(
    coordinator.getSnapshot(source.runId!).projection.artifacts[point.artifactVersionId],
  ).toMatchObject({
    artifactVersionId: point.artifactVersionId,
    bodyAvailable: false,
  });
  expect(() => coordinator.branchPreview(point)).toThrow(/body is unavailable/);
  const prepare = vi.fn(async () => ({ sessionId: 'session_branch' }));
  const request = { ...point, commandId: 'branch_selected', expectedHash: preview.hash };
  const refused = await coordinator.branchRun(request, prepare);
  expect(refused.runId).toBeNull();
  expect(refused.receipt.error?.code).toBe('STORAGE_UNAVAILABLE');
  expect(prepare).not.toHaveBeenCalled();
  expect(agentStarts).toBe(1);
  const bundle = openRunArchive(
    exportRunArchive(store, source.runId!, { privateTranscript: true }),
  );
  expect(bundle.visibility).toBe('private');
  if (bundle.visibility === 'private') {
    expect(bundle.artifacts).not.toHaveProperty(point.artifactVersionId);
    expect(bundle.unavailableBodyRefs).toContain(point.artifactVersionId);
  }
  const initialPoint = { sourceRunId: source.runId!, requestStart: true as const };
  const initialPreview = coordinator.branchPreview(initialPoint);
  expect(initialPreview.sourceSeq).toBe(1);
  expect(
    (
      await coordinator.branchRun(
        { ...initialPoint, commandId: 'wrong_hash', expectedHash: '0'.repeat(64) },
        prepare,
      )
    ).receipt.status,
  ).toBe('rejected');
  expect(prepare).not.toHaveBeenCalled();
  const initialRequest = {
    ...initialPoint,
    commandId: 'branch_original_request',
    expectedHash: initialPreview.hash,
  };
  const initialBranch = await coordinator.branchRun(initialRequest, prepare);
  expect(initialBranch.runId).not.toBeNull();
  await branchStarted.wait();
  expect(coordinator.getRunSnapshot(initialBranch.runId!)?.meetingHandoff).toEqual(meetingHandoff);
  expect(branchInput.resumeContext).toBeUndefined();
  expect(JSON.stringify(branchInput)).not.toContain('Selected result.');
  expect(JSON.stringify(branchInput)).not.toContain('Before the selected message.');
  expect(await coordinator.branchRun(initialRequest, prepare)).toEqual(initialBranch);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(agentStarts).toBe(2);
  expect(coordinator.getRunSnapshot(initialBranch.runId!)?.input.brief).toBe(
    runRequest().input.brief,
  );
  expect(
    coordinator.getRunSnapshot(initialBranch.runId!)?.branchedFrom?.artifactVersionId,
  ).toBeNull();
});

import {
  type AgentHost,
  type AgentSettlement,
  type AgentStartInput,
  type CommandExecution,
  type CommandPlan,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  type ModelRequestRecord,
  type RunEvent,
  type Scheduler,
  type SecretRequest,
  TERMINAL_EXECUTION_STATUSES,
  type ToolDescriptor,
  type ToolOutcome,
  UserAnswerFile,
} from '@corral/contracts';
import { agentConfig, FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import {
  applyEvent,
  Coordinator,
  commandGrantFingerprint,
  emptyProjection,
  type FileTools,
  grantPolicyIdentity,
  InMemoryRunStore,
  type RunProjection,
  ToolRefusal,
  toolGrantKey,
  validToolPermissionPlan,
} from '../src/index.ts';
import { NO_PROGRESS_APPROVAL } from './no-progress-gate.ts';
import { finishReply } from './request-fixtures.ts';

const recordedApproval = (projection: RunProjection, key: string) =>
  Object.values(projection.approvals).find(
    (a) =>
      a.status === 'approved' &&
      a.scope === 'conversation' &&
      a.tool &&
      toolGrantKey(a.tool) === key,
  ) ?? null;

const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
const corral = (name: string, sideEffect: ToolDescriptor['sideEffect']): ToolDescriptor => ({
  name,
  source: 'corral',
  schemaHash: hash({ name }),
  exposure: 'direct',
  sideEffect,
});
const writeFile = corral('write_file', 'workspace');
const runCommand = corral('run_command', 'external');
const lspQuery = corral('lsp_query', 'external');
const record: ModelRequestRecord = {
  purpose: 'turn',
  directiveIds: [],
  contextHash: 'd'.repeat(64),
  contextBytes: 250,
  sections: [],
};
const harness = (policyRevision = 1, snapshotHash = 'a'.repeat(64)): EffectiveHarnessSnapshot => ({
  binding: { profileId: 'writing', revision: 1 },
  snapshotHash,
  piVersion: '1.3.0',
  policyRevision,
  policy: 'trusted-native',
  resources: [],
  allowedTools: ['read_file', 'write_file', 'run_command', 'lsp_query'],
  tools: [],
  diagnostics: [],
  // The language server asks when it launches.
  permissionPolicies: [
    {
      default: 'ask',
      rules: [lspQuery].map((descriptor) => ({
        tool: descriptor.name,
        action: 'allow' as const,
        descriptorHash: hash(descriptor),
      })),
    },
  ],
  projectTools: {
    projectId: 'default',
    revision: 1,
    hash: 'c'.repeat(64),
    checkIds: [],
    lspServerIds: ['typescript'],
  },
});

interface Started {
  input: AgentStartInput;
  host: AgentHost;
  settle: (settlement: AgentSettlement) => void;
}

function setup(
  options: {
    permissionMode?: 'accept_checks' | 'auto';
    files?: Partial<FileTools>;
    resolve?: () => EffectiveHarnessSnapshot;
    progressGate?: true;
    screenProposals?: boolean;
    /** Deadlines, when they should not fire as the clock moves. */
    timers?: Scheduler;
  } = {},
) {
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  const started: Started[] = [];
  const written: Record<string, unknown>[] = [];
  const coordinator = new Coordinator({
    clock,
    timers: options.timers ?? clock,
    ...(options.progressGate ? { admission: NO_PROGRESS_APPROVAL } : {}),
    screenProposals: options.screenProposals ?? false,
    ids: new SequentialIdFactory(),
    store,
    files: {
      grantTargetIdentity: () => 'worktree_fixture',
      available: () => true,
      execute: async (value, _cancellation, dispatch) => {
        dispatch?.();
        written.push(value.args);
        return { path: value.args.path, created: true };
      },
      ...options.files,
    } as FileTools,
    harnesses: {
      currentGrantPolicy: (agent) => grantPolicyIdentity(options.resolve?.() ?? harness(), agent),
      resolve: () =>
        JSON.parse(JSON.stringify(options.resolve?.() ?? harness())) as EffectiveHarnessSnapshot,
    },
    agents: {
      start: async (input, host) => {
        let settle!: (settlement: AgentSettlement) => void;
        const settled = new Promise<AgentSettlement>((resolve) => (settle = resolve));
        started.push({ input, host, settle });
        return {
          cancel: async () => settle({ outcome: 'cancelled' }),
          waitForSettlement: () => settled,
        };
      },
    },
  });
  const start = (commandId = 'start', sessionId = 'session_one', reviewOnly = false) => {
    const result = coordinator.startRun(
      runRequest({
        commandId,
        sessionId,
        ...(reviewOnly
          ? {
              input: {
                brief: 'Read the document',
                criteria: ['Report findings'],
                taskScope: 'review_only' as const,
              },
            }
          : {}),
        main: agentConfig({
          harness: harness().binding,
          allowedWorkTools: ['read_file', 'write_file', 'run_command'],
        }),
        ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      }),
    );
    if (!result.runId) throw new Error(result.receipt.error?.message ?? 'run did not start');
    return result.runId;
  };
  /** The next execution to start, with its harness loaded. */
  const next = async (index: number): Promise<Started> => {
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(index));
    const execution = started[index]!;
    await execution.host.reportHarness!({
      ok: true,
      snapshotHash: execution.input.harness!.snapshotHash,
      tools: [
        corral('read_file', 'none'),
        writeFile,
        runCommand,
        lspQuery,
        ...(options.screenProposals ? [corral('show_screens', 'none')] : []),
      ],
      diagnostics: [],
    });
    return execution;
  };
  const events = (runId: string) => store.readEvents(runId, 0);
  const approvals = (runId: string) =>
    events(runId).filter(
      (event): event is Extract<RunEvent, { type: 'approval.requested' }> =>
        event.type === 'approval.requested',
    );
  const resolve = (
    runId: string,
    approvalId: string,
    decision: 'approve' | 'reject',
    scope?: 'once' | 'conversation',
  ) => {
    const approval = coordinator.getSnapshot(runId).projection.approvals[approvalId]!;
    return coordinator.submit({
      schemaVersion: '0.1',
      commandId: `resolve_${approvalId}_${decision}_${scope ?? 'none'}`,
      runId,
      type: 'resolve_approval',
      expectedControlRevision: coordinator.getSnapshot(runId).projection.controlRevision,
      payload: {
        approvalId,
        decision,
        subjectVersionId: approval.subjectVersionIds[0]!,
        ...(scope ? { scope } : {}),
      },
    });
  };
  /** Proposes and executes one call; resolves the approval it asks for, if any, as told. */
  const call = async (
    runId: string,
    execution: Started,
    proposal: { name: string; args: Record<string, unknown> },
    answer?: 'once' | 'conversation' | 'reject',
  ) => {
    const before = approvals(runId).length;
    const auth = await execution.host.authorizeTool(proposal);
    if (!auth.ok) throw new Error(auth.error.message);
    const pending = execution.host.executeTool(auth.toolCallId);
    let asked: string | null = null;
    if (answer) {
      await vi.waitFor(() => expect(approvals(runId).length).toBe(before + 1));
      asked = approvals(runId).at(-1)!.payload.approvalId;
      expect(
        resolve(
          runId,
          asked,
          answer === 'reject' ? 'reject' : 'approve',
          answer === 'reject' ? undefined : answer,
        ).status,
      ).toBe('applied');
    }
    // A call expected to pass on a grant fails fast if it asks instead.
    let outcome: ToolOutcome;
    if (answer) outcome = await pending;
    else {
      let settled: { value: ToolOutcome } | { error: unknown } | null = null;
      pending.then(
        (value) => (settled = { value }),
        (error: unknown) => (settled = { error }),
      );
      await vi.waitFor(() => {
        if (!settled && approvals(runId).length === before) throw new Error('still running');
      });
      if (approvals(runId).length > before) throw new Error('the call asked for approval');
      const result = settled as unknown as { value: ToolOutcome } | { error: unknown };
      if ('error' in result) throw result.error;
      outcome = result.value;
    }
    const grants = events(runId).filter(
      (e) => e.type === 'tool.authorized' && e.payload.toolCallId === auth.toolCallId,
    );
    if (outcome.ok) {
      expect(grants).toHaveLength(1);
      if (asked)
        expect(grants[0]!.payload).toMatchObject({
          approvalId: asked,
          basis: { kind: 'approval' },
        });
    } else if (answer === 'reject') expect(grants).toHaveLength(0);
    return {
      outcome,
      asked,
      toolCallId: auth.toolCallId,
      newApprovals: approvals(runId).length - before,
    };
  };
  const finish = async (execution: Started) => {
    execution.settle(await finishReply(execution.host, 'Result', record));
    await vi.waitFor(() => {
      const p = coordinator.getSnapshot(execution.input.runId).projection;
      expect(
        Object.values(p.approvals)
          .filter((a) => a.status === 'pending')
          .map((a) => ({ kind: a.kind, name: a.tool?.purpose })),
      ).toEqual([]);
      expect(p.status).toBe('succeeded');
    });
  };
  const stop = (runId: string) =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_' + runId,
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'user stopped work' },
    });
  const cancel = (runId: string, executionId: string) =>
    coordinator.submit({
      schemaVersion: '0.1',
      commandId: `cancel_${executionId}`,
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'execution', executionId }, reason: 'user stopped it' },
    });
  /** Starts one call and waits until it asks; returns its approval and the call's outcome. */
  const ask = async (
    runId: string,
    execution: Started,
    proposal: { name: string; args: Record<string, unknown> },
  ) => {
    const before = approvals(runId).length;
    const auth = await execution.host.authorizeTool(proposal);
    if (!auth.ok) throw new Error(auth.error.message);
    const outcome = execution.host.executeTool(auth.toolCallId);
    await vi.waitFor(() => expect(approvals(runId).length).toBe(before + 1));
    return { approval: approvals(runId).at(-1)!.payload, outcome, toolCallId: auth.toolCallId };
  };
  /** Starts these calls of one execution together: once one waits for approval, none can start. */
  const startAll = async (
    execution: Started,
    proposals: { name: string; args: Record<string, unknown> }[],
  ) =>
    (await Promise.all(proposals.map((proposal) => execution.host.authorizeTool(proposal)))).map(
      (auth) => {
        if (!auth.ok) throw new Error(auth.error.message);
        return {
          toolCallId: auth.toolCallId,
          outcome: execution.host.executeTool(auth.toolCallId),
        };
      },
    );
  const authorized = (runId: string) =>
    events(runId).filter(
      (event): event is Extract<RunEvent, { type: 'tool.authorized' }> =>
        event.type === 'tool.authorized',
    );
  return {
    coordinator,
    store,
    clock,
    start,
    next,
    events,
    approvals,
    resolve,
    call,
    finish,
    cancel,
    stop,
    ask,
    startAll,
    authorized,
    reusedGrants: (runId: string) =>
      authorized(runId).filter((event) => event.payload.basis.kind === 'conversation_grant'),
    written,
  };
}

/** Deadlines that fire only when the test says so, as a timer running late would. */
function lateTimers() {
  const pending: { ms: number; fn: () => void }[] = [];
  const timers: Scheduler = {
    after: (ms, fn) => {
      const timer = { ms, fn };
      pending.push(timer);
      return () => {
        const index = pending.indexOf(timer);
        if (index >= 0) pending.splice(index, 1);
      };
    },
  };
  /** Fires the oldest deadline still set for this many milliseconds. */
  const fire = (ms: number) => {
    const index = pending.findIndex((timer) => timer.ms === ms);
    if (index < 0) throw new Error(`no ${ms} ms deadline is set`);
    const [timer] = pending.splice(index, 1);
    timer!.fn();
  };
  return { timers, fire };
}

const write = (path: string, text = 'notes') => ({ name: 'write_file', args: { path, text } });

it('records the owned file edit as mode-authorized without creating a human approval', async () => {
  const s = setup({
    permissionMode: 'accept_checks',
    resolve: () => ({ ...harness(), permissionPolicies: [] }),
    files: { ownedWorktree: () => 'copy_one' },
  });
  const runId = s.start();
  const writer = await s.next(0);
  const call = await s.call(runId, writer, write('notes.md'));
  expect(call.outcome.ok).toBe(true);
  expect(s.written).toEqual([{ path: 'notes.md', text: 'notes' }]);
  expect(s.approvals(runId)).toHaveLength(0);
  expect(s.authorized(runId).map((e) => e.payload)).toMatchObject([
    {
      executionId: writer.input.executionId,
      toolCallId: call.toolCallId,
      basis: { kind: 'mode', mode: 'accept_checks', source: 'request' },
      targetLease: 'copy_one',
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
  ]);
  await s.finish(writer);
});

describe('allow for this conversation', () => {
  it('a second call with the same fingerprint runs without asking and names the approval it relied on', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    const first = await s.call(runId, writer, write('notes.md'), 'conversation');
    expect(first.outcome.ok).toBe(true);
    expect(
      s.events(runId).find((event) => event.type === 'approval.resolved')?.payload,
    ).toMatchObject({ approvalId: first.asked, decision: 'approve', scope: 'conversation' });

    const second = await s.call(runId, writer, write('notes.md'));
    expect(second.outcome.ok).toBe(true);
    expect(second.newApprovals).toBe(0);
    const fingerprint = s.approvals(runId)[0]!.payload.tool!.fingerprint;
    expect(s.reusedGrants(runId).map((event) => event.payload)).toMatchObject([
      {
        executionId: writer.input.executionId,
        toolCallId: second.toolCallId,
        approvalId: first.asked,
        fingerprint,
      },
    ]);
    // Both calls ran; the run never waited for the person for the second.
    expect(s.written).toEqual([
      { path: 'notes.md', text: 'notes' },
      { path: 'notes.md', text: 'notes' },
    ]);
    expect(
      s
        .events(runId)
        .filter(
          (event) =>
            event.type === 'execution.state_changed' && event.payload.to === 'waiting_approval',
        ),
    ).toHaveLength(1);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a call whose arguments differ asks again', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, write('notes.md'), 'conversation');
    const other = await s.call(runId, writer, write('other.md'), 'once');
    expect(other.newApprovals).toBe(1);
    const changed = await s.call(runId, writer, write('notes.md', 'changed'), 'once');
    expect(changed.newApprovals).toBe(1);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    writer.settle({ outcome: 'cancelled' });
  });

  it('an approval resolved once grants nothing to the next identical call', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, write('notes.md'), 'once');
    const again = await s.call(runId, writer, write('notes.md'), 'once');
    expect(again.newApprovals).toBe(1);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    expect(
      s
        .events(runId)
        .filter((event) => event.type === 'approval.resolved')
        .map((event) => event.payload),
    ).toEqual([
      expect.objectContaining({ decision: 'approve', scope: 'once' }),
      expect.objectContaining({ decision: 'approve', scope: 'once' }),
    ]);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a rejected call grants nothing either', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    const denied = await s.call(runId, writer, write('notes.md'), 'reject');
    expect(denied.outcome.ok).toBe(false);
    const again = await s.call(runId, writer, write('notes.md'), 'once');
    expect(again.newApprovals).toBe(1);
    writer.settle({ outcome: 'cancelled' });
  });

  it.each([
    ['pins the same policy revision passes on the grant', 1, 'a'.repeat(64), 0],
    ['pins another policy revision asks again', 2, 'a'.repeat(64), 1],
    ['pins another harness snapshot asks again', 1, 'b'.repeat(64), 1],
  ] as const)(
    'a later request in the conversation that %s',
    async (_name, editorRevision, editorSnapshot, asks) => {
      let policy = harness();
      const s = setup({ resolve: () => policy });
      const runId = s.start();
      const writer = await s.next(0);
      await s.call(runId, writer, write('notes.md'), 'conversation');
      await s.finish(writer);
      policy = harness(editorRevision, editorSnapshot);
      const nextRun = s.start('next');
      const editor = await s.next(1);
      expect(editor.input.harness?.policyRevision).toBe(editorRevision);
      expect(editor.input.harness?.snapshotHash).toBe(editorSnapshot);
      const later = await s.call(nextRun, editor, write('notes.md'), asks ? 'once' : undefined);
      expect(later.outcome.ok).toBe(true);
      expect(later.newApprovals).toBe(asks);
      expect(s.reusedGrants(nextRun)).toHaveLength(1 - asks);
      editor.settle({ outcome: 'cancelled' });
    },
  );

  it('a tool registration that changed during the Run asks again', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, write('notes.md'), 'conversation');
    await writer.host.updateHarnessTools!({
      snapshotHash: writer.input.harness!.snapshotHash,
      expectedRevision: 1,
      tools: [
        corral('read_file', 'none'),
        { ...writeFile, schemaHash: 'e'.repeat(64) },
        runCommand,
        lspQuery,
      ],
    });
    const again = await s.call(runId, writer, write('notes.md'), 'once');
    expect(again.newApprovals).toBe(1);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    writer.settle({ outcome: 'cancelled' });
  });

  it('another conversation asks again even when the original Run ended', async () => {
    const s = setup();
    const first = s.start('first');
    const writer = await s.next(0);
    await s.call(first, writer, write('notes.md'), 'conversation');
    await s.finish(writer);
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(first).projection.status).toBe('succeeded'),
    );
    const fingerprint = s.approvals(first)[0]!.payload.tool!.fingerprint;
    expect(
      recordedApproval(s.coordinator.getSnapshot(first).projection, fingerprint),
    ).not.toBeNull();

    const second = s.start('second', 'session_two');
    const next = await s.next(1);
    const again = await s.call(second, next, write('notes.md'), 'once');
    expect(again.newApprovals).toBe(1);
    expect(s.approvals(second)[0]!.payload.tool!.fingerprint).toBe(fingerprint);
    expect(s.authorized(second).map((e) => e.payload)).toMatchObject([
      { approvalId: again.asked, basis: { kind: 'approval' } },
    ]);
    next.settle({ outcome: 'cancelled' });
  });

  it('replay preserves the approval evidence for the durable conversation grant', async () => {
    const s = setup();
    const runId = s.start();
    const writer = await s.next(0);
    const granted = await s.call(runId, writer, write('notes.md'), 'conversation');
    await s.call(runId, writer, write('other.md'), 'once');
    const fingerprint = (path: string) =>
      s
        .approvals(runId)
        .find((event) =>
          s.store.getArtifactText(runId, event.payload.tool!.bodyRef)?.includes(`"path":"${path}"`),
        )!.payload.tool!.fingerprint;
    const live = s.coordinator.getSnapshot(runId).projection;
    const replayed = s.events(runId).reduce(applyEvent, emptyProjection(runId));
    expect(replayed.approvals).toEqual(live.approvals);
    expect(
      s.coordinator.listConversationGrants('session_one').map((grant) => grant.approvalId),
    ).toEqual([granted.asked]);
    expect(recordedApproval(replayed, fingerprint('notes.md'))?.approvalId).toBe(granted.asked);
    expect(recordedApproval(replayed, fingerprint('other.md'))).toBeNull();
    expect(
      recordedApproval(s.store.getRun(runId)!.projection, fingerprint('notes.md'))?.approvalId,
    ).toBe(granted.asked);
    // The live Run keeps using it.
    expect((await s.call(runId, writer, write('notes.md'))).newApprovals).toBe(0);
    writer.settle({ outcome: 'cancelled' });
  });

  it.each(['conversation', 'once'] as const)(
    'a rejection with scope %s rejects conversation scope and accepts once',
    async (scope) => {
      const s = setup();
      const runId = s.start();
      const writer = await s.next(0);
      const auth = await writer.host.authorizeTool(write('notes.md'));
      if (!auth.ok) throw new Error(auth.error.message);
      const pending = writer.host.executeTool(auth.toolCallId);
      await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(1));
      const approvalId = s.approvals(runId)[0]!.payload.approvalId;
      const receipt = s.resolve(runId, approvalId, 'reject', scope);
      if (scope === 'conversation') {
        expect(receipt.status).toBe('rejected');
        expect(receipt.error?.code).toBe('SCHEMA_INVALID');
        expect(s.coordinator.getSnapshot(runId).projection.approvals[approvalId]?.status).toBe(
          'pending',
        );
        expect(s.resolve(runId, approvalId, 'reject').status).toBe('applied');
      } else expect(receipt.status).toBe('applied');
      expect((await pending).ok).toBe(false);
      expect(
        s.events(runId).find((event) => event.type === 'approval.resolved')?.payload,
      ).not.toHaveProperty('scope');
      writer.settle({ outcome: 'cancelled' });
    },
  );

  it('conversation scope on an approval that is not a tool call is SCHEMA_INVALID', async () => {
    const s = setup({ progressGate: true });
    const runId = s.start();
    const writer = await s.next(0);
    for (let i = 0; i < 6; i++) await finishReply(writer.host, 'still working', record);
    const waiting = writer.host.prepareModelRequest(record);
    await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(1));
    const limit = s.approvals(runId)[0]!.payload;
    expect(
      s.coordinator.getSnapshot(runId).projection.approvals[limit.approvalId]?.limit?.kind,
    ).toBe('no_progress');
    const refused = s.resolve(runId, limit.approvalId, 'approve', 'conversation');
    expect(refused.error?.code).toBe('SCHEMA_INVALID');
    expect(s.resolve(runId, limit.approvalId, 'approve').status).toBe('applied');
    expect(
      s.events(runId).find((event) => event.type === 'approval.resolved')?.payload,
    ).not.toHaveProperty('scope');
    expect((await waiting).modelCallId).toBeTruthy();
    s.stop(runId);
  });

  it.each([false, true])(
    'a conversation grant covers an identical pending read in a sibling review unless cancelled (%s)',
    async (cancelled) => {
      const read = { name: 'read_file', args: { path: 'notes.md' } };
      const reads: string[] = [];
      const s = setup({
        files: {
          execute: async (value, _signal, dispatch) => {
            dispatch?.();
            reads.push(String(value.args.path));
            return { path: value.args.path, text: 'Notes' };
          },
        },
      });
      const origin = s.start('first_read', 'session_one', true);
      const first = await s.ask(origin, await s.next(0), read);
      const sibling = s.start('second_read', 'session_one', true);
      const agent = await s.next(1);
      const second = await s.ask(sibling, agent, read);
      expect(second.approval.tool!.fingerprint).toBe(first.approval.tool!.fingerprint);
      expect(second.approval.tool!.executionId).not.toBe(first.approval.tool!.executionId);
      if (cancelled) {
        expect(s.stop(sibling).status).toBe('accepted');
        expect((await second.outcome).ok).toBe(false);
      }
      expect(s.resolve(origin, first.approval.approvalId, 'approve', 'conversation').status).toBe(
        'applied',
      );
      expect((await first.outcome).ok).toBe(true);
      expect((await second.outcome).ok).toBe(!cancelled);
      expect(s.events(sibling).filter((e) => e.type === 'approval.resolved')).toMatchObject([
        {
          executionId: agent.input.executionId,
          payload: {
            approvalId: second.approval.approvalId,
            actor: 'coordinator',
            decision: cancelled ? 'reject' : 'approve',
            reason: cancelled ? 'cancelled' : 'allowed_for_conversation',
          },
        },
      ]);
      expect(s.reusedGrants(sibling).map((e) => e.payload)).toMatchObject(
        cancelled
          ? []
          : [
              {
                toolCallId: second.toolCallId,
                approvalId: first.approval.approvalId,
                basis: { kind: 'conversation_grant', originRunId: origin },
                fingerprint: first.approval.tool!.fingerprint,
              },
            ],
      );
      expect(reads).toEqual(cancelled ? ['notes.md'] : ['notes.md', 'notes.md']);
      s.stop(origin);
      if (!cancelled) s.stop(sibling);
    },
  );

  it('a cancelled request leaves no pending approval and creates no conversation grant', async () => {
    const s = setup();
    const runId = s.start();
    const a = await s.next(0);
    const call = await s.ask(runId, a, write('notes.md'));
    expect(s.stop(runId).status).toBe('accepted');
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    );
    endedClean(s.events(runId), s.coordinator.getSnapshot(runId).projection);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    expect(s.coordinator.listConversationGrants('session_one')).toEqual([]);
    expect(s.written).toEqual([]);
    expect((await call.outcome).ok).toBe(false);
    const closed = s
      .events(runId)
      .filter(
        (event) =>
          event.type === 'approval.resolved' &&
          event.payload.approvalId === call.approval.approvalId,
      );
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      executionId: a.input.executionId,
      actor: { kind: 'runtime' },
      payload: { decision: 'reject', actor: 'coordinator', reason: 'cancelled' },
    });
  });

  it('a running file edit settles before cancellation ends the request', async () => {
    const release = new Gate();
    const s = setup({
      files: {
        execute: async (value) => {
          await release.wait();
          return { path: value.args.path, created: true };
        },
      },
    });
    const runId = s.start();
    const a = await s.next(0);
    const call = await s.ask(runId, a, write('notes.md'));
    expect(s.resolve(runId, call.approval.approvalId, 'approve').status).toBe('applied');
    await vi.waitFor(() =>
      expect(
        s
          .events(runId)
          .some((event) => event.type === 'tool.started' || event.type === 'effect.admitted'),
      ).toBe(true),
    );
    expect(s.stop(runId).status).toBe('accepted');
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(runId).projection.status).toBe('cancelling'),
    );
    expect(s.coordinator.getSnapshot(runId).projection.statusReason).toBe('cancel_requested');
    release.open();
    await call.outcome.catch(() => null);
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(runId).projection.status).toBe('cancelled'),
    );
    endedClean(s.events(runId), s.coordinator.getSnapshot(runId).projection);
  });
});

/** Nothing of an execution is recorded after the run's end, and no execution is still live. */
function endedClean(events: readonly RunEvent[], projection: RunProjection) {
  const end = events.findIndex(
    (event) => event.type === 'run.state_changed' && event.payload.to === 'cancelled',
  );
  expect(end).toBeGreaterThanOrEqual(0);
  expect(events.slice(end + 1).filter((event) => event.type.startsWith('execution.'))).toEqual([]);
  expect(
    Object.values(projection.executions).filter(
      (execution) => !TERMINAL_EXECUTION_STATUSES.has(execution.status),
    ),
  ).toEqual([]);
  expect(projection.statusReason).toBe('cancel_confirmed');
  expect(
    events.flatMap((event) => (event.type === 'cancel.requested' ? [event.payload.reason] : [])),
  ).toEqual(['user stopped work']);
}

describe('allow for this conversation on a command', () => {
  const report = {
    operationId: 'command_any',
    state: 'completed' as const,
    exitCode: 0,
    signal: null,
    timedOut: false,
    cleanupConfirmed: true,
    output: { text: 'ok', bytes: 2, hash: 'a'.repeat(64), truncated: false },
  };
  /**
   * Plans the way the local server does: each call is its own operation, named after its effect,
   * on the working tree as it is now; its exact fingerprint covers both, while its launch
   * fingerprint covers only the launch (executable and content, argv, shell, cwd, environment,
   * timeout, mode, working-copy identity, source command and final arguments).
   */
  function commandSetup(options: Parameters<typeof setup>[0] = {}) {
    const runCommand = vi.fn<NonNullable<FileTools['runCommand']>>(async (...args) => {
      args[5]?.();
      return report;
    });
    const world = {
      tree: 'd'.repeat(40),
      rootIdentity: 'c'.repeat(64),
      executableHash: '1'.repeat(64),
      /** Holds the call planned in this order (from 1) until the test opens its gate. */
      hold: {} as Record<number, Gate>,
      planning: 0,
    };
    const plans: CommandPlan[] = [];
    const planCommand = async (input: CommandExecution): Promise<CommandPlan> => {
      world.planning += 1;
      await world.hold[world.planning]?.wait();
      const { request } = input;
      const shellId = request.shellId ?? 'bash';
      const launch = {
        hostId: 'local',
        sessionId: 'session_one',
        workspaceBindingId: 'workspace_one',
        worktreeId: 'worktree_one',
        rootIdentity: world.rootIdentity,
        ...(request.requiredSecretEnvVars
          ? {
              requiredSecretEnvVars: request.requiredSecretEnvVars,
              workspaceRef: { kind: 'session_paddock' as const, sessionId: 'session_one' },
              workspaceKind: 'worktree' as const,
              copyGeneration: 1,
            }
          : {}),
        shellId,
        command: request.command,
        executable: shellId,
        argv: ['-lc', request.command],
        cwd: request.cwd ?? '.',
        environmentHash: 'e'.repeat(64),
        timeoutMs: request.timeoutMs ?? 120000,
        mode: request.mode ?? 'foreground',
      };
      const call = { ...launch, operationId: `command_${input.effectId}`, tree: world.tree };
      const plan: CommandPlan = {
        ...call,
        launchFingerprint: hash({ ...launch, executableHash: world.executableHash, request }),
        fingerprint: hash({ ...call, executableHash: world.executableHash }),
      };
      plans.push(plan);
      return plan;
    };
    return {
      ...setup({
        ...options,
        files: { planCommand, runCommand, stopRunServices: async () => {}, ...options.files },
      }),
      runCommand,
      world,
      plans,
    };
  }
  const command = (args: Record<string, unknown> = {}) => ({
    name: 'run_command',
    args: { command: 'npm test', ...args },
  });

  describe('reminder to report visible changes', () => {
    const managed = { ownedWorktree: () => 'copy_one' };
    const open = { ...harness(), permissionPolicies: [] };
    const begin = async (
      options: Parameters<typeof commandSetup>[0] = {},
      offered: { screenReportOffered?: true } = { screenReportOffered: true },
    ) => {
      const s = commandSetup({
        permissionMode: 'auto',
        resolve: () => open,
        screenProposals: true,
        files: managed,
        ...options,
      });
      const runId = s.start();
      const writer = await s.next(0);
      const { modelCallId } = await writer.host.prepareModelRequest(record, offered);
      await writer.host.modelRequestDispatched?.(modelCallId);
      return { ...s, runId, writer, use: writer.host.invokeTool };
    };
    const edit = (path: string) => ({ name: 'write_file', args: { path, text: 'changed' } });
    const reminder = { result: { screenReminder: expect.stringContaining('show_screens') } };

    it('arrives once with the first real change in any language and stays out of the record', async () => {
      const refusals = [
        () => {
          throw new ToolRefusal('CAPABILITY_DENIED', 'read app.py first');
        },
        () => ({ applied: false, message: 'Nothing was changed.' }),
      ];
      const s = await begin({
        files: {
          ...managed,
          execute: async ({ args }, _cancellation, dispatch) => {
            dispatch?.();
            return refusals.shift()?.() ?? { path: args.path, created: false };
          },
        },
      });
      expect(await s.use(edit('app.py'))).toMatchObject({ ok: false });
      const unapplied = await s.use(edit('app.py'));
      expect(unapplied.ok && unapplied.result).not.toHaveProperty('screenReminder');
      const changed = await s.use(edit('app.py'));
      expect(changed).toMatchObject({
        ok: true,
        result: { path: 'app.py', created: false, ...reminder.result },
      });
      expect(s.store.getArtifactText(s.runId, `result_${changed.toolCallId}`)).toBe(
        JSON.stringify({ path: 'app.py', created: false }),
      );
      const later = await s.use(edit('src/App.java'));
      expect(later.ok && later.result).toEqual({ path: 'src/App.java', created: false });
      expect(JSON.stringify(s.events(s.runId))).not.toContain('screenReminder');
      expect(Object.keys(s.coordinator.getSnapshot(s.runId).projection.modelCalls)).toHaveLength(1);
      s.writer.settle({ outcome: 'cancelled' });
    });

    it('follows a successful command only when it changed files', async () => {
      const edited = [false, true];
      const s = await begin({
        files: { ...managed, commandEdited: () => edited.shift() ?? false },
      });
      const looked = await s.use(command());
      expect(looked.ok && looked.result).not.toHaveProperty('screenReminder');
      expect(await s.use(command({ command: 'sed -i s/a/b/ app.py' }))).toMatchObject(reminder);
      s.writer.settle({ outcome: 'cancelled' });
    });

    it('looks up the copy only after an edit and never fails a finished tool over the lookup', async () => {
      const broken = () => {
        throw new Error('database is locked');
      };
      const ownedWorktree = vi.fn(broken);
      const edited = [broken, () => false];
      const s = await begin({
        files: { ownedWorktree, commandEdited: () => edited.shift()?.() ?? true },
      });
      ownedWorktree.mockClear();
      for (const changed of [false, false, true]) {
        const outcome = await s.use(command());
        expect(outcome).toMatchObject({ ok: true, result: { exitCode: 0 } });
        expect(outcome.ok && outcome.result).not.toHaveProperty('screenReminder');
        expect(ownedWorktree).toHaveBeenCalledTimes(changed ? 1 : 0);
      }
      s.writer.settle({ outcome: 'cancelled' });
    });

    it.each([
      { noVisibleChange: 'Only a log level changed.' },
      { screens: [{ route: '/', focus: 'Title', reason: 'New text', files: ['app.py'] }] },
    ])('stays quiet after the report %j', async (args) => {
      const s = await begin();
      expect(await s.use({ name: 'show_screens', args })).toMatchObject({ ok: true });
      const changed = await s.use(edit('app.py'));
      expect(changed.ok && changed.result).toEqual({ path: 'app.py', created: true });
      s.writer.settle({ outcome: 'cancelled' });
    });

    it.each([
      ['the host turned reports off', { screenProposals: false }, undefined],
      ['the request did not offer the tool', {}, {}],
      ['the folder is not a managed copy', { files: { ownedWorktree: () => null } }, undefined],
    ] as const)('stays quiet when %s', async (_case, options, offered) => {
      const s = await begin(options, offered);
      const changed = await s.use(edit('app.py'));
      expect(changed.ok && changed.result).toEqual({ path: 'app.py', created: true });
      s.writer.settle({ outcome: 'cancelled' });
    });
  });

  it.each(['auto', 'grant'] as const)(
    'requires a dedicated one-use decision under %s',
    async (mode) => {
      const s = commandSetup(
        mode === 'auto'
          ? { permissionMode: 'auto', resolve: () => ({ ...harness(), permissionPolicies: [] }) }
          : {},
      );
      const runId = s.start();
      const writer = await s.next(0);
      if (mode === 'grant') await s.call(runId, writer, command(), 'conversation');
      const before = s.runCommand.mock.calls.length;
      const { approval, outcome } = await s.ask(
        runId,
        writer,
        command({
          requiredSecretEnvVars: ['API_TOKEN'],
          reason: 'Run other-script with OTHER_VAR',
        }),
      );
      const card = approval.secretRequest!;
      expect(card).toMatchObject({
        commandPreview: 'npm test',
        shell: 'bash',
        cwd: '.',
        envSlots: ['API_TOKEN'],
        reason: 'Run other-script with OTHER_VAR',
      });
      expect(s.resolve(runId, approval.approvalId, 'approve', 'conversation').error?.code).toBe(
        'CAPABILITY_DENIED',
      );
      const submission = {
        commandId: 'secret_answer',
        requestId: card.requestId,
        expectedRevision: card.revision,
        decision: 'decline' as const,
      };
      const receipt = await s.coordinator.submitSecretResponse(runId, submission);
      expect(receipt.secretResponse).toEqual({
        requestId: card.requestId,
        envSlots: ['API_TOKEN'],
        outcome: 'declined',
        injected: false,
      });
      expect(await s.coordinator.submitSecretResponse(runId, submission)).toEqual(receipt);
      expect((await outcome).ok).toBe(false);
      expect(s.runCommand).toHaveBeenCalledTimes(before);
      writer.settle({ outcome: 'cancelled' });
    },
  );

  it.each(['cancel', 'revision', 'expiry', 'plan', 'shutdown', 'attempt'] as const)(
    'drops the request on %s and refuses late input',
    async (change) => {
      const s = commandSetup();
      const runId = s.start();
      const writer = await s.next(0);
      const { approval, outcome } = await s.ask(
        runId,
        writer,
        command({ requiredSecretEnvVars: ['API_TOKEN'] }),
      );
      const card = approval.secretRequest!;
      if (change === 'shutdown') s.coordinator.closeSecretRequests();
      if (change === 'attempt') writer.settle({ outcome: 'failed' });
      if (change === 'cancel') s.cancel(runId, writer.input.executionId);
      if (change === 'expiry') s.clock.advance(300001);
      if (change === 'plan') s.world.rootIdentity = 'b'.repeat(64);
      const submission = {
        commandId: 'late_response',
        requestId: card.requestId,
        expectedRevision: card.revision + Number(change === 'revision'),
        decision: 'provide' as const,
        values: { API_TOKEN: 'private-fixture' },
      };
      expect((await s.coordinator.submitSecretResponse(runId, submission)).error?.code).toBe(
        'REVISION_CONFLICT',
      );
      expect((await outcome).ok).toBe(false);
      expect(s.runCommand).not.toHaveBeenCalled();
      writer.settle({ outcome: 'cancelled' });
    },
  );

  it('releases a submission when the request expires while another writer holds planning', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    const { approval, outcome } = await s.ask(
      runId,
      writer,
      command({ requiredSecretEnvVars: ['TOKEN'] }),
    );
    const gate = new Gate();
    s.world.hold[2] = gate;
    const request = approval.secretRequest!;
    const pending = s.coordinator.submitSecretResponse(runId, {
      requestId: request.requestId,
      expectedRevision: request.revision,
      commandId: 'expire_while_planning',
      decision: 'provide',
      values: { TOKEN: 'synthetic-token' },
    });
    await vi.waitFor(() => expect(gate.waiting).toBe(1));
    s.clock.advance(300001);
    try {
      expect((await pending).error?.code).toBe('REVISION_CONFLICT');
      expect((await outcome).ok).toBe(false);
      expect(s.runCommand).not.toHaveBeenCalled();
    } finally {
      gate.open();
      writer.settle({ outcome: 'cancelled' });
    }
  });

  it('rejects invalid slot declarations before approval or launch', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    for (const requiredSecretEnvVars of [
      [],
      ['A', 'A'],
      ['A', 'B', 'C', 'D', 'E'],
      ['LD_PRELOAD'],
      ['PATH'],
      ['NODE_OPTIONS'],
      ['DYLD_INSERT_LIBRARIES'],
      ['HOME'],
      ['SHELL'],
      ['bad-slot'],
    ]) {
      expect(await writer.host.authorizeTool(command({ requiredSecretEnvVars }))).toMatchObject({
        ok: false,
        error: { code: 'SCHEMA_INVALID' },
      });
    }
    for (const slots of [
      { renewSecretEnvVars: ['API_TOKEN'] },
      { requiredSecretEnvVars: ['API_TOKEN'], renewSecretEnvVars: ['DEPLOY_KEY'] },
    ])
      expect(await writer.host.authorizeTool(command(slots))).toMatchObject({
        ok: false,
        error: {
          code: 'SCHEMA_INVALID',
          message:
            'renewSecretEnvVars may only name variables also listed in requiredSecretEnvVars',
        },
      });
    expect(s.approvals(runId)).toEqual([]);
    expect(s.runCommand).not.toHaveBeenCalled();
    writer.settle({ outcome: 'cancelled' });
  });

  it('keeps a timed out secret command report limited to status while recording the interruption', async () => {
    const s = commandSetup();
    const secretReport = {
      operationId: 'secret_command',
      state: 'failed' as const,
      exitCode: null,
      cleanupConfirmed: true,
    };
    s.runCommand.mockImplementation(async (_input, _plan, _approved, _cancel, environment) => {
      environment?.take();
      environment?.injected();
      environment?.onTimeout?.();
      return secretReport;
    });
    const runId = s.start();
    const writer = await s.next(0);
    const { approval, outcome } = await s.ask(
      runId,
      writer,
      command({ requiredSecretEnvVars: ['API_TOKEN'] }),
    );
    const request = approval.secretRequest!;
    await s.coordinator.submitSecretResponse(runId, {
      commandId: 'answer_timeout',
      requestId: request.requestId,
      expectedRevision: request.revision,
      decision: 'provide',
      values: { API_TOKEN: 'private-value' },
    });
    const result = await outcome;
    expect(result).toEqual({ ok: true, toolCallId: result.toolCallId, result: secretReport });
    const end = s
      .events(runId)
      .find((e) => e.type === 'tool.finished' && e.payload.toolCallId === result.toolCallId);
    if (end?.type !== 'tool.finished' || !end.payload.resultRef)
      throw new Error('missing secret command result');
    expect(end.payload).toMatchObject({ error: 'tool_timeout', errorCode: 'TARGET_TERMINAL' });
    expect(JSON.parse(s.store.getArtifactText(runId, end.payload.resultRef) ?? 'null')).toEqual(
      secretReport,
    );
    writer.settle({ outcome: 'cancelled' });
  });
  it.each(['cancel', 'restart'] as const)(
    'refuses an accepted value at spawn after %s, and only a restart forgets it',
    async (change) => {
      const s = commandSetup();
      const gate = new Gate();
      s.runCommand.mockImplementation(async (_command, _plan, _approved, _cancel, environment) => {
        await gate.wait();
        environment!.take();
        return report;
      });
      const runId = s.start();
      const writer = await s.next(0);
      const { approval, outcome } = await s.ask(
        runId,
        writer,
        command({ requiredSecretEnvVars: ['API_TOKEN'] }),
      );
      const request = approval.secretRequest!;
      const response = {
        commandId: 'accept_secret',
        requestId: request.requestId,
        expectedRevision: request.revision,
        decision: 'provide' as const,
        values: { API_TOKEN: 'disposable-value' },
      };
      const receipt = await s.coordinator.submitSecretResponse(runId, response);
      expect(receipt.secretResponse?.injected).toBe(false);
      expect(UserAnswerFile.safeParse([response]).success).toBe(false);
      await vi.waitFor(() => expect(gate.waiting).toBe(1));
      if (change === 'cancel') s.cancel(runId, writer.input.executionId);
      else s.coordinator.closeSecretRequests();
      expect(s.coordinator['secretValues'].size).toBe(change === 'cancel' ? 1 : 0);
      gate.open();
      expect(await outcome).toMatchObject({ ok: false, error: { code: 'REVISION_CONFLICT' } });
      expect(s.events(runId).some((e) => e.type === 'secret.injected')).toBe(false);
      writer.settle({ outcome: 'cancelled' });
      if (change === 'restart') {
        await vi.waitFor(() =>
          expect(
            s.coordinator.getSnapshot(runId).projection.executions[writer.input.executionId]
              ?.status,
          ).toBe('cancelled'),
        );
        const recovered = new Coordinator({
          clock: s.clock,
          ids: new SequentialIdFactory(),
          store: s.store,
          agents: {
            start: async () => {
              throw new Error('unexpected replay');
            },
          },
        });
        expect(await recovered.submitSecretResponse(runId, response)).toEqual(receipt);
        expect(
          (await recovered.submitSecretResponse(runId, { ...response, commandId: 'late_secret' }))
            .error?.code,
        ).toBe('REVISION_CONFLICT');
      }
    },
  );

  describe('a secret value received in the conversation', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const secretReport = {
      operationId: 'secret_command',
      state: 'completed' as const,
      exitCode: 0,
      cleanupConfirmed: true,
    };
    function secretSetup(
      options: Parameters<typeof commandSetup>[0] = {
        permissionMode: 'auto',
        resolve: () => ({ ...harness(), permissionPolicies: [] }),
      },
    ) {
      const s = commandSetup(options);
      const taken: Record<string, string>[] = [];
      s.runCommand.mockImplementation(async (...args) => {
        args[5]?.();
        const environment = args[4];
        if (environment) {
          taken.push(environment.take());
          environment.injected();
        }
        return secretReport;
      });
      return { ...s, taken };
    }
    type SecretSetup = ReturnType<typeof secretSetup>;
    const answer = (
      s: SecretSetup,
      runId: string,
      request: SecretRequest,
      values?: Record<string, string>,
    ) =>
      s.coordinator.submitSecretResponse(runId, {
        commandId: `answer_${request.requestId}`,
        requestId: request.requestId,
        expectedRevision: request.revision,
        ...(values ? { decision: 'provide' as const, values } : { decision: 'decline' as const }),
      });
    const injected = (s: SecretSetup, runId: string) =>
      s.events(runId).flatMap((event) => (event.type === 'secret.injected' ? [event.payload] : []));
    const finished = async (s: SecretSetup, runId: string, execution: Started) => {
      await s.finish(execution);
      await vi.waitFor(() =>
        expect(s.coordinator.getSnapshot(runId).projection.status).toBe('succeeded'),
      );
    };
    const provided = async (s: SecretSetup, runId: string, execution: Started) => {
      const asked = await s.ask(
        runId,
        execution,
        command({ requiredSecretEnvVars: ['API_TOKEN'] }),
      );
      const request = asked.approval.secretRequest!;
      expect((await answer(s, runId, request, { API_TOKEN: 'kept-value' })).status).toBe(
        'accepted',
      );
      expect((await asked.outcome).ok).toBe(true);
      return request;
    };

    it.each(['run', 'conversation'] as const)(
      'passes it to the next command of the same %s without a card',
      async (where) => {
        const s = secretSetup();
        const runId = s.start();
        const writer = await s.next(0);
        const request = await provided(s, runId, writer);
        let target = runId;
        let execution = writer;
        if (where === 'conversation') {
          await finished(s, runId, writer);
          target = s.start('start_two');
          execution = await s.next(1);
        }
        s.clock.advance(300001);
        const second = await s.call(
          target,
          execution,
          command({ command: 'npm run deploy', requiredSecretEnvVars: ['API_TOKEN'] }),
        );
        expect(second.outcome.ok).toBe(true);
        expect(s.taken).toEqual([{ API_TOKEN: 'kept-value' }, { API_TOKEN: 'kept-value' }]);
        expect(injected(s, target).at(-1)).toEqual({
          envSlots: ['API_TOKEN'],
          outcome: 'provided',
          injected: true,
        });
        expect(
          s.coordinator.getSnapshot(runId).projection.approvals[request.requestId]?.secretResponse,
        ).toEqual({
          requestId: request.requestId,
          envSlots: ['API_TOKEN'],
          outcome: 'provided',
          injected: true,
        });
        execution.settle({ outcome: 'cancelled' });
      },
    );

    it('asks only for the variables the conversation has not received', async () => {
      const s = secretSetup();
      const runId = s.start();
      const writer = await s.next(0);
      await provided(s, runId, writer);
      const both = await s.ask(
        runId,
        writer,
        command({ command: 'npm run deploy', requiredSecretEnvVars: ['API_TOKEN', 'DEPLOY_KEY'] }),
      );
      const request = both.approval.secretRequest!;
      expect(request.envSlots).toEqual(['DEPLOY_KEY']);
      expect((await answer(s, runId, request, { DEPLOY_KEY: 'new-value' })).status).toBe(
        'accepted',
      );
      expect((await both.outcome).ok).toBe(true);
      expect(s.taken.at(-1)).toEqual({ API_TOKEN: 'kept-value', DEPLOY_KEY: 'new-value' });
      expect(injected(s, runId).at(-1)).toEqual({
        requestId: request.requestId,
        envSlots: ['API_TOKEN', 'DEPLOY_KEY'],
        outcome: 'provided',
        injected: true,
      });
      expect(
        s.coordinator.getSnapshot(runId).projection.approvals[request.requestId]?.secretResponse,
      ).toEqual({
        requestId: request.requestId,
        envSlots: ['DEPLOY_KEY'],
        outcome: 'provided',
        injected: true,
      });
      writer.settle({ outcome: 'cancelled' });
    });

    it('asks again for a kept variable the agent renews, and the new value replaces it', async () => {
      const s = secretSetup();
      const runId = s.start();
      const writer = await s.next(0);
      const slots = ['API_TOKEN', 'DEPLOY_KEY'];
      const first = await s.ask(runId, writer, command({ requiredSecretEnvVars: slots }));
      expect(
        (
          await answer(s, runId, first.approval.secretRequest!, {
            API_TOKEN: 'mistyped-value',
            DEPLOY_KEY: 'deploy-value',
          })
        ).status,
      ).toBe('accepted');
      expect((await first.outcome).ok).toBe(true);
      s.clock.advance(DAY - 1000);
      const renewed = await s.ask(
        runId,
        writer,
        command({ requiredSecretEnvVars: slots, renewSecretEnvVars: ['API_TOKEN'] }),
      );
      const request = renewed.approval.secretRequest!;
      expect(request.envSlots).toEqual(['API_TOKEN']);
      expect((await answer(s, runId, request, { API_TOKEN: 'right-value' })).status).toBe(
        'accepted',
      );
      expect((await renewed.outcome).ok).toBe(true);
      s.clock.advance(1000);
      const later = await s.call(
        runId,
        writer,
        command({ command: 'npm run deploy', requiredSecretEnvVars: ['API_TOKEN'] }),
      );
      expect(later.newApprovals).toBe(0);
      expect(later.outcome.ok).toBe(true);
      expect(s.taken).toEqual([
        { API_TOKEN: 'mistyped-value', DEPLOY_KEY: 'deploy-value' },
        { API_TOKEN: 'right-value', DEPLOY_KEY: 'deploy-value' },
        { API_TOKEN: 'right-value' },
      ]);
      const expired = await s.ask(runId, writer, command({ requiredSecretEnvVars: slots }));
      expect(expired.approval.secretRequest!.envSlots).toEqual(['DEPLOY_KEY']);
      writer.settle({ outcome: 'cancelled' });
    });

    it("still follows the person's ask rule for a command whose values are kept", async () => {
      const s = secretSetup({});
      const runId = s.start();
      const writer = await s.next(0);
      await provided(s, runId, writer);
      const second = await s.call(
        runId,
        writer,
        command({ command: 'npm run deploy', requiredSecretEnvVars: ['API_TOKEN'] }),
        'once',
      );
      expect(second.newApprovals).toBe(1);
      const approval = s.approvals(runId).at(-1)!.payload;
      expect(approval.tool?.purpose).toBe('tool');
      expect(approval.secretRequest).toBeUndefined();
      expect(second.outcome.ok).toBe(true);
      expect(s.taken.at(-1)).toEqual({ API_TOKEN: 'kept-value' });
      writer.settle({ outcome: 'cancelled' });
    });

    it('keeps it for 24 hours and only in its own conversation', async () => {
      const s = secretSetup();
      const first = s.start('first');
      const writer = await s.next(0);
      await provided(s, first, writer);
      await finished(s, first, writer);
      const other = s.start('other', 'session_two');
      const elsewhere = await s.next(1);
      const there = await s.ask(
        other,
        elsewhere,
        command({ requiredSecretEnvVars: ['API_TOKEN'] }),
      );
      expect(there.approval.secretRequest!.envSlots).toEqual(['API_TOKEN']);
      await answer(s, other, there.approval.secretRequest!);
      expect((await there.outcome).ok).toBe(false);
      await finished(s, other, elsewhere);
      s.clock.advance(DAY - 1);
      const later = s.start('later');
      const next = await s.next(2);
      expect(
        (await s.call(later, next, command({ requiredSecretEnvVars: ['API_TOKEN'] }))).outcome.ok,
      ).toBe(true);
      s.clock.advance(1);
      const expired = await s.ask(later, next, command({ requiredSecretEnvVars: ['API_TOKEN'] }));
      expect(expired.approval.secretRequest!.envSlots).toEqual(['API_TOKEN']);
      expect(s.taken).toEqual([{ API_TOKEN: 'kept-value' }, { API_TOKEN: 'kept-value' }]);
      next.settle({ outcome: 'cancelled' });
    });
  });

  it('the same command after the Run edited files passes on the grant, launched on its own exact plan', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    const first = await s.call(runId, writer, command(), 'conversation');
    expect(first.outcome.ok).toBe(true);
    const asked = s.approvals(runId)[0]!.payload.tool!;
    const body = JSON.parse(s.store.getArtifactText(runId, asked.bodyRef)!);
    expect(validToolPermissionPlan(body)).toBe(true);
    expect(asked.fingerprint).toBe(body.fingerprint);
    expect(asked.grantFingerprint).toBe(
      commandGrantFingerprint(body, s.plans[0]!.launchFingerprint),
    );
    expect(asked.grantFingerprint).not.toBe(asked.fingerprint);

    s.world.tree = '7'.repeat(40);
    const second = await s.call(runId, writer, command());
    expect(second.outcome.ok).toBe(true);
    expect(second.newApprovals).toBe(0);
    expect(s.plans[1]!.fingerprint).not.toBe(s.plans[0]!.fingerprint);
    expect(s.reusedGrants(runId).map((event) => event.payload)).toMatchObject([
      {
        executionId: writer.input.executionId,
        toolCallId: second.toolCallId,
        approvalId: first.asked,
        fingerprint: asked.grantFingerprint,
      },
    ]);
    // The server gets this call's own exact fingerprint, as after Allow once on it.
    expect(s.runCommand).toHaveBeenCalledTimes(2);
    expect(s.runCommand.mock.calls[1]?.[1]).toEqual(s.plans[1]);
    expect(s.runCommand.mock.calls[1]?.[2]).toBe(s.plans[1]!.fingerprint);
    writer.settle({ outcome: 'cancelled' });
  });

  it.each([
    ['other command text', command({ command: 'npm run lint' }), () => {}],
    ['another working directory', command({ cwd: 'src' }), () => {}],
    ['another timeout', command({ timeoutMs: 30000 }), () => {}],
    ['another shell', command({ shellId: 'sh' }), () => {}],
    ['a service instead of a foreground run', command({ mode: 'service' }), () => {}],
    [
      'a changed executable',
      command(),
      (world: { executableHash: string }) => {
        world.executableHash = '2'.repeat(64);
      },
    ],
    [
      'another working copy',
      command(),
      (world: { rootIdentity: string }) => {
        world.rootIdentity = '9'.repeat(64);
      },
    ],
  ] as const)('%s asks again', async (_name, next, change) => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, command(), 'conversation');
    change(s.world);
    const again = await s.call(runId, writer, next, 'reject');
    expect(again.newApprovals).toBe(1);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    expect(s.runCommand).toHaveBeenCalledTimes(1);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a command allowed once asks again', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, command(), 'once');
    const again = await s.call(runId, writer, command(), 'once');
    expect(again.newApprovals).toBe(1);
    expect(s.reusedGrants(runId)).toHaveLength(0);
    writer.settle({ outcome: 'cancelled' });
  });

  it('another conversation asks again for the same command', async () => {
    const s = commandSetup();
    const first = s.start('first');
    const writer = await s.next(0);
    await s.call(first, writer, command(), 'conversation');
    await s.finish(writer);
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(first).projection.status).toBe('succeeded'),
    );
    const second = s.start('second', 'session_two');
    const next = await s.next(1);
    const again = await s.call(second, next, command(), 'once');
    expect(again.newApprovals).toBe(1);
    expect(s.approvals(second)[0]!.payload.tool!.grantFingerprint).toBe(
      s.approvals(first)[0]!.payload.tool!.grantFingerprint,
    );
    expect(s.authorized(second).map((e) => e.payload)).toMatchObject([
      { approvalId: again.asked, basis: { kind: 'approval' } },
    ]);
    next.settle({ outcome: 'cancelled' });
  });

  it('a grant on another tool never covers a command, nor a command grant another tool', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    expect((await s.call(runId, writer, command(), 'conversation')).newApprovals).toBe(1);
    expect((await s.call(runId, writer, write('notes.md'), 'conversation')).newApprovals).toBe(1);
    // Each grant covers its own call only.
    expect((await s.call(runId, writer, command())).newApprovals).toBe(0);
    expect((await s.call(runId, writer, write('notes.md'))).newApprovals).toBe(0);
    const [commandGrant, writeGrant] = s.approvals(runId).map((event) => event.payload);
    expect(commandGrant!.tool!.grantFingerprint).toBeDefined();
    expect(writeGrant!.tool!.grantFingerprint).toBeUndefined();
    expect(s.reusedGrants(runId).map((event) => event.payload)).toMatchObject([
      expect.objectContaining({
        approvalId: commandGrant!.approvalId,
        fingerprint: commandGrant!.tool!.grantFingerprint,
      }),
      expect.objectContaining({
        approvalId: writeGrant!.approvalId,
        fingerprint: writeGrant!.tool!.fingerprint,
      }),
    ]);
    writer.settle({ outcome: 'cancelled' });
  });

  it('replay preserves the original approval and command reuse fingerprint', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    const granted = await s.call(runId, writer, command(), 'conversation');
    const key = s.approvals(runId)[0]!.payload.tool!.grantFingerprint!;
    const replayed = s.events(runId).reduce(applyEvent, emptyProjection(runId));
    expect(replayed.approvals).toEqual(s.coordinator.getSnapshot(runId).projection.approvals);
    expect(recordedApproval(replayed, key)?.approvalId).toBe(granted.asked);
    // The exact fingerprint the approval carries is not a key a later call can match.
    const exact = s.approvals(runId)[0]!.payload.tool!.fingerprint;
    expect(exact).not.toBe(key);
    expect(recordedApproval(replayed, exact)).toBeNull();
    writer.settle({ outcome: 'cancelled' });
  });

  it('a waiting identical command is allowed with the card the person allowed for the conversation', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    const calls = await Promise.all(
      [command(), command(), command({ cwd: 'src' })].map((proposal) =>
        writer.host.authorizeTool(proposal),
      ),
    );
    const pending = calls.map((auth) => {
      if (!auth.ok) throw new Error(auth.error.message);
      return writer.host.executeTool(auth.toolCallId);
    });
    await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(3));
    const [one, two, other] = s.approvals(runId).map((event) => event.payload);
    expect(one!.tool!.grantFingerprint).toBe(two!.tool!.grantFingerprint);
    expect(s.resolve(runId, two!.approvalId, 'approve', 'conversation').status).toBe('applied');
    expect((await pending[0])!.ok).toBe(true);
    expect((await pending[1])!.ok).toBe(true);
    expect(
      s
        .events(runId)
        .filter((event) => event.type === 'approval.resolved')
        .map((event) => event.payload),
    ).toEqual([
      expect.objectContaining({
        approvalId: two!.approvalId,
        scope: 'conversation',
        actor: 'local_user',
      }),
      expect.objectContaining({
        approvalId: one!.approvalId,
        decision: 'approve',
        reason: 'allowed_for_conversation',
      }),
    ]);
    expect(s.reusedGrants(runId).map((event) => event.payload)).toMatchObject([
      expect.objectContaining({
        toolCallId: calls[0]!.toolCallId,
        approvalId: two!.approvalId,
        fingerprint: two!.tool!.grantFingerprint,
      }),
    ]);
    // Each ran on its own exact plan; the different call still waits for the person.
    expect(s.runCommand.mock.calls.map((call) => call[2]).sort()).toEqual(
      s.plans
        .filter((plan) => plan.cwd === '.')
        .map((plan) => plan.fingerprint)
        .sort(),
    );
    expect(s.coordinator.getSnapshot(runId).projection.approvals[other!.approvalId]?.status).toBe(
      'pending',
    );
    expect(s.resolve(runId, other!.approvalId, 'reject').status).toBe('applied');
    expect((await pending[2])!.ok).toBe(false);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a waiting identical command past its deadline is left to its own deadline by the conversation approval', async () => {
    const late = lateTimers();
    const s = commandSetup({ timers: late.timers });
    const runId = s.start();
    const writer = await s.next(0);
    // The second call asks later: its planning waits until the first has waited a while.
    const later = new Gate();
    s.world.hold[2] = later;
    const calls = await s.startAll(writer, [command(), command()]);
    await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(1));
    s.clock.advance(200_000);
    later.open();
    await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(2));
    const [first, second] = s.approvals(runId).map((event) => event.payload);
    expect(second!.tool!.grantFingerprint).toBe(first!.tool!.grantFingerprint);
    // The first is past its deadline, while its timer has not fired yet.
    s.clock.advance(150_000);
    expect(s.resolve(runId, second!.approvalId, 'approve', 'conversation').status).toBe('applied');
    expect((await calls[1]!.outcome).ok).toBe(true);
    expect(s.coordinator.getSnapshot(runId).projection.approvals[first!.approvalId]?.status).toBe(
      'pending',
    );
    expect(s.reusedGrants(runId)).toHaveLength(0);
    // Its own deadline ends it as a refusal; only the allowed call launched.
    late.fire(300_000);
    expect((await calls[0]!.outcome).ok).toBe(false);
    expect(s.coordinator.getSnapshot(runId).projection.approvals[first!.approvalId]).toMatchObject({
      status: 'rejected',
      reason: 'timeout',
    });
    expect(s.runCommand).toHaveBeenCalledTimes(1);
    expect(s.runCommand.mock.calls[0]?.[2]).toBe(s.plans[1]!.fingerprint);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a decision on a waiting card the conversation approval already closed is APPROVAL_STALE and changes nothing', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    const calls = await s.startAll(writer, [command(), command()]);
    await vi.waitFor(() => expect(s.approvals(runId)).toHaveLength(2));
    const [first, second] = s.approvals(runId).map((event) => event.payload);
    expect(s.resolve(runId, second!.approvalId, 'approve', 'conversation').status).toBe('applied');
    expect((await calls[0]!.outcome).ok).toBe(true);
    expect((await calls[1]!.outcome).ok).toBe(true);
    const events = s.events(runId).length;
    const projection = s.coordinator.getSnapshot(runId).projection;
    const late = s.resolve(runId, first!.approvalId, 'reject');
    expect(late.status).toBe('rejected');
    expect(late.error?.code).toBe('APPROVAL_STALE');
    expect(s.events(runId)).toHaveLength(events);
    expect(s.coordinator.getSnapshot(runId).projection).toEqual(projection);
    expect(projection.approvals[first!.approvalId]).toMatchObject({
      status: 'approved',
      reason: 'allowed_for_conversation',
    });
    expect(s.runCommand).toHaveBeenCalledTimes(2);
    writer.settle({ outcome: 'cancelled' });
  });

  it('a granted command whose execution is cancelled before its launch does not launch', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, command(), 'conversation');
    // The next call is planning when the Run is told to pause, so once it passes on the grant it
    // waits at the boundary before its launch; there its execution is cancelled.
    const hold = new Gate();
    s.world.hold[2] = hold;
    const auth = await writer.host.authorizeTool(command());
    if (!auth.ok) throw new Error(auth.error.message);
    const pending = writer.host.executeTool(auth.toolCallId);
    await vi.waitFor(() => expect(s.world.planning).toBe(2));
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'pause_run',
        runId,
        type: 'pause',
        payload: { scope: 'run' },
      }).status,
    ).not.toBe('rejected');
    hold.open();
    await vi.waitFor(() => expect(s.plans).toHaveLength(2));
    expect(s.reusedGrants(runId)).toHaveLength(0);
    expect(s.cancel(runId, writer.input.executionId).status).not.toBe('rejected');
    expect((await pending).ok).toBe(false);
    expect(s.authorized(runId).some((e) => e.payload.toolCallId === auth.toolCallId)).toBe(false);
    expect(s.runCommand).toHaveBeenCalledTimes(1);
    expect(s.approvals(runId)).toHaveLength(1);
  });

  it.each([
    ['pins the same harness passes on the grant', 1, 'a'.repeat(64), 0],
    ['pins another policy revision asks again', 2, 'a'.repeat(64), 1],
    ['pins another harness snapshot asks again', 1, 'b'.repeat(64), 1],
  ] as const)(
    'a later request in the conversation that %s for the same command',
    async (_name, editorRevision, editorSnapshot, asks) => {
      let policy = harness();
      const s = commandSetup({ resolve: () => policy });
      const runId = s.start();
      const writer = await s.next(0);
      await s.call(runId, writer, command(), 'conversation');
      await s.finish(writer);
      policy = harness(editorRevision, editorSnapshot);
      const nextRun = s.start('next');
      const editor = await s.next(1);
      expect(editor.input.harness?.snapshotHash).toBe(editorSnapshot);
      const later = await s.call(nextRun, editor, command(), asks ? 'once' : undefined);
      expect(later.outcome.ok).toBe(true);
      expect(later.newApprovals).toBe(asks);
      expect(s.reusedGrants(nextRun)).toHaveLength(1 - asks);
      // The launch is the same; only the registration and policy around it differ.
      expect(s.plans[1]!.launchFingerprint).toBe(s.plans[0]!.launchFingerprint);
      editor.settle({ outcome: 'cancelled' });
    },
  );

  it('cancelling the Run while a granted call runs ends it as cancelling an approved call does', async () => {
    const s = commandSetup();
    const runId = s.start();
    const writer = await s.next(0);
    await s.call(runId, writer, command(), 'conversation');
    const entered = new Gate();
    s.runCommand.mockImplementation(
      async (_input, _plan, _approved, cancellation, _secret, dispatch) => {
        dispatch?.();
        entered.open();
        await new Promise<void>((resolve) => cancellation.onCancel(resolve));
        return { ...report, state: 'cancelled', exitCode: null };
      },
    );
    const auth = await writer.host.authorizeTool(command());
    if (!auth.ok) throw new Error(auth.error.message);
    const pending = writer.host.executeTool(auth.toolCallId);
    await entered.wait();
    expect(s.reusedGrants(runId)).toHaveLength(1);
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cancel_granted',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'user stopped work' },
    });
    expect((await pending).ok).toBe(false);
    const started = s
      .events(runId)
      .find(
        (event) => event.type === 'tool.started' && event.payload.toolCallId === auth.toolCallId,
      );
    if (started?.type !== 'tool.started') throw new Error('missing command effect');
    expect(
      s
        .events(runId)
        .find(
          (event) =>
            event.type === 'effect.settled' && event.payload.effectId === started.payload.effectId,
        )?.payload,
    ).toMatchObject({ outcome: 'cancelled' });
    expect(
      s
        .events(runId)
        .find(
          (event) => event.type === 'tool.finished' && event.payload.toolCallId === auth.toolCallId,
        )?.payload,
    ).toMatchObject({ error: 'tool_cancelled', errorCode: 'TARGET_TERMINAL' });
    expect(s.approvals(runId)).toHaveLength(1);
    writer.settle({ outcome: 'cancelled' });
  });
});

it('records the exact scoped rule once at dispatch and gives refused or cancelled calls no automatic grant', async () => {
  const broad = { tool: 'write_file', descriptorHash: hash(writeFile), action: 'allow' as const };
  const s = setup({
    permissionMode: 'auto',
    resolve: () => ({
      ...harness(),
      permissionPolicies: [
        {
          default: 'deny',
          rules: [
            broad,
            { ...broad, path: { argument: 'path', prefix: 'docs' } },
            { ...broad, action: 'deny', path: { argument: 'path', prefix: 'protected' } },
          ],
        },
      ],
    }),
    files: { ownedWorktree: () => 'copy_1' },
  });
  const runId = s.start();
  const writer = await s.next(0);
  const proposal = { name: 'write_file', args: { path: 'docs/new.md', text: 'private body' } };
  const allowed = await writer.host.authorizeTool(proposal);
  if (!allowed.ok) throw new Error(allowed.error.message);
  expect(s.authorized(runId)).toEqual([]);
  expect((await writer.host.executeTool(allowed.toolCallId)).ok).toBe(true);
  expect((await writer.host.executeTool(allowed.toolCallId)).ok).toBe(false);
  expect(
    (
      await writer.host.invokeTool({
        ...proposal,
        args: { ...proposal.args, path: 'protected/new.md' },
      })
    ).ok,
  ).toBe(false);
  const pending = await writer.host.authorizeTool(proposal);
  if (!pending.ok) throw new Error(pending.error.message);
  s.cancel(runId, writer.input.executionId);
  await expect(writer.host.executeTool(pending.toolCallId)).rejects.toThrow();
  const grants = s.authorized(runId);
  expect(grants).toHaveLength(1);
  expect(grants[0]?.payload).toMatchObject({
    toolCallId: allowed.toolCallId,
    basis: {
      kind: 'rule',
      mode: 'auto',
      source: 'request',
      harness: { snapshotHash: harness().snapshotHash },
      matches: [{ policyIndex: 0, ruleIndex: 1, displayText: 'write_file(path^=…)' }],
    },
    target: { tool: 'write_file', kind: 'worktree', id: 'copy_1' },
  });
  expect(JSON.stringify(grants)).not.toContain('private body');
  writer.settle({ outcome: 'cancelled' });
});

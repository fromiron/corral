import {
  type AgentHost,
  type AgentSettlement,
  type AgentStartInput,
  type CheckPlan,
  type CommandPlan,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  type LspReport,
  type ModelRequestRecord,
  type PermissionMode,
  type ToolDescriptor,
  type VerificationReport,
} from '@corral/contracts';
import { agentConfig, FakeClock, Gate, runRequest, SequentialIdFactory } from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import {
  Coordinator,
  executeOnce,
  exportRunArchive,
  type FileTools,
  InMemoryRunStore,
  InProcessTransport,
  LanguageServerMissing,
  openRunArchive,
  ToolRefusal,
  ToolTerminationUnconfirmed,
} from '../src/index.ts';
import { finishReply } from './request-fixtures.ts';

const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));
const descriptor: ToolDescriptor = {
  name: 'echo',
  source: 'extension:fixture@1.0.0',
  schemaHash: 'b'.repeat(64),
  exposure: 'direct',
  sideEffect: 'none',
  annotations: { readOnlyHint: true, openWorldHint: false },
};
const snapshot: EffectiveHarnessSnapshot = {
  binding: { profileId: 'writing', revision: 1 },
  snapshotHash: 'a'.repeat(64),
  piVersion: '1.3.0',
  policyRevision: 1,
  policy: 'trusted-native',
  resources: [
    { hash: 'c'.repeat(64), name: 'fixture', version: '1.0.0', kind: 'extension', required: true },
  ],
  allowedTools: ['echo'],
  tools: [],
  diagnostics: [],
};
const record: ModelRequestRecord = {
  purpose: 'turn',
  directiveIds: [],
  contextHash: 'd'.repeat(64),
  contextBytes: 250,
  sections: [],
};
function harnessFixture(
  resolve = true,
  selected = snapshot,
  options: {
    files?: FileTools;
    fileTools?: boolean;

    reviewOnly?: boolean;
    isolation?: boolean;
    permissionMode?: PermissionMode;
    commandTools?: boolean;
    previewTools?: ConstructorParameters<typeof Coordinator>[0]['previewTools'];

    harness?: Partial<NonNullable<ConstructorParameters<typeof Coordinator>[0]['harnesses']>>;
  } = {},
) {
  const started = new Gate();
  const done = new Gate();
  let settlement: AgentSettlement = { outcome: 'cancelled' };
  const store = new InMemoryRunStore();
  const clock = new FakeClock();
  let host!: AgentHost;
  let input!: AgentStartInput;
  const coordinator = new Coordinator({
    clock,
    timers: clock,
    ids: new SequentialIdFactory(),
    store,
    ...(options.isolation
      ? {
          models: {
            resolve: (profile: string) => ({
              ok: true as const,
              snapshot: {
                profile,
                provider: null,
                modelId: null,
                auth: 'mock' as const,
                workerIsolation: 'linux-bwrap' as const,
              },
            }),
          },
        }
      : {}),
    ...(options.files ? { files: options.files } : {}),
    previewTools: options.previewTools,
    ...(resolve
      ? {
          harnesses: {
            resolve: () => JSON.parse(JSON.stringify(selected)) as EffectiveHarnessSnapshot,
            readSkill: () => ({ text: 'first\nsecond\nthird', sha256: 'e'.repeat(64) }),
            ...options.harness,
          },
        }
      : {}),
    agents: {
      start: async (i, h) => {
        input = i;
        host = h;
        started.open();
        return {
          cancel: async () => done.open(),
          waitForSettlement: async () => {
            await done.wait();
            return settlement;
          },
        };
      },
    },
  });
  const request = runRequest({
    commandId: 'start',
    main: agentConfig({ harness: snapshot.binding }),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
  });
  if (options.reviewOnly) request.input.taskScope = 'review_only';
  if (options.fileTools) request.main.allowedWorkTools = ['read_file', 'write_file'];
  if (options.commandTools) request.main.allowedWorkTools.push('run_command');
  if (options.previewTools) request.main.allowedWorkTools.push('preview_file');
  return {
    coordinator,
    clock,
    store,
    request,
    started,
    done,
    reply: async (text: string) => {
      settlement = await finishReply(host, text, record);
      done.open();
    },
    host: () => host,
    input: () => input,
    events: () => store.readEvents(coordinator.startResult(request.commandId)?.runId ?? '', 0),
  };
}

function setup(...args: Parameters<typeof harnessFixture>) {
  const fixture = harnessFixture(...args);
  return { ...fixture, result: fixture.coordinator.startRun(fixture.request) };
}

async function loaded() {
  const s = setup();
  await s.started.wait();
  await s.host().reportHarness!({
    ok: true,
    snapshotHash: snapshot.snapshotHash,
    tools: [descriptor],
    diagnostics: [],
  });
  return s;
}

describe.each([
  { name: 'run_command', args: { command: 'private request' } },
  {
    name: 'lsp_query',
    args: { serverId: 'typescript', path: 'private/request.ts', operation: 'diagnostics' },
  },
  { name: 'preview_file', args: { path: 'private/request.html' } },
  { name: 'write_file', args: { path: 'private/request.txt', text: 'private request' } },
])('admitted $name events', (proposal) => {
  it.each([
    ['policy', 'tool_refused', 'CAPABILITY_DENIED'],
    ['stale', 'tool_target_changed', 'REVISION_CONFLICT'],
    ['capacity', 'tool_capacity', 'RESOURCE_CAPACITY'],
    ['exception', 'tool_failed', 'CAPABILITY_DENIED'],
    ['cancel', 'tool_cancelled', 'TARGET_TERMINAL'],
    ['timeout', 'tool_timeout', 'TARGET_TERMINAL'],
  ] as const)('records only the bounded %s reason', async (scenario, reason, code) => {
    const entered = new Gate();
    const detail = 'private request at /fixture/private/config and https://private.invalid/target';
    const broker = async (
      _input: unknown,
      cancellation: { onCancel(fn: () => void): () => void },
    ): Promise<never> => {
      entered.open();
      if (scenario === 'cancel' || scenario === 'timeout')
        await new Promise<void>((resolve) => cancellation.onCancel(resolve));
      if (scenario === 'exception') throw new Error(detail);
      throw new ToolRefusal(code, detail);
    };
    const s = setup(
      true,
      {
        ...snapshot,
        resources: [],
        allowedTools: [proposal.name],
        projectTools: {
          projectId: 'default',
          revision: 1,
          hash: 'c'.repeat(64),
          checkIds: [],
          lspServerIds: ['typescript'],
        },
      },
      {
        permissionMode: 'auto',
        fileTools: true,
        commandTools: true,
        files: {
          available: () => true,
          ownedWorktree: () => 'copy',
          execute: broker,
          planCommand: broker,
          planLsp: broker,
          runCommand: async () => {
            throw new Error('unexpected dispatch');
          },
          runLsp: async () => {
            throw new Error('unexpected dispatch');
          },
        },
        previewTools: { execute: broker, closeRun: async () => {}, closeExecution: async () => {} },
      },
    );
    try {
      await s.started.wait();
      await s.host().reportHarness!({
        ok: true,
        snapshotHash: snapshot.snapshotHash,
        diagnostics: [],
        tools: [{ ...descriptor, source: 'corral', name: proposal.name, sideEffect: 'external' }],
      });
      const pending = s.host().invokeTool({ name: proposal.name, args: proposal.args });
      await Promise.race([
        entered.wait(),
        pending.then((result) => {
          if (!result.ok) throw new Error(result.error.message);
        }),
      ]);
      if (scenario === 'cancel')
        s.coordinator.submit({
          schemaVersion: '0.1',
          runId: s.input().runId,
          commandId: 'cancel_call',
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'private request' },
        });
      if (scenario === 'timeout') s.clock.advance(30000);
      const result = await pending;
      expect(result.ok).toBe(false);
      if (scenario === 'stale') expect(result).toMatchObject({ error: { message: detail } });
      const errors = s
        .events()
        .flatMap((e) =>
          e.type === 'tool.finished' && e.payload.toolCallId === result.toolCallId
            ? [e.payload]
            : [],
        );
      expect(errors).toMatchObject([{ error: reason, errorCode: code, resultRef: null }]);
      expect(errors[0]?.error).not.toMatch(/private|https?:|fixture/);
    } finally {
      s.done.open();
    }
  });
});

describe('worktree command and preset Coordinator path', () => {
  const commandDescriptor: ToolDescriptor = {
    ...descriptor,
    source: 'corral',
    name: 'run_command',
    sideEffect: 'external',
  };
  const plan: CommandPlan = {
    operationId: 'operation_one',
    hostId: 'local',
    sessionId: 'session_one',
    workspaceBindingId: 'workspace_one',
    worktreeId: 'worktree_one',
    rootIdentity: 'c'.repeat(64),
    tree: 'd'.repeat(40),
    shellId: 'powershell',
    executable: 'powershell.exe',
    argv: ['-Command', 'echo hello'],
    cwd: '.',
    environmentHash: 'e'.repeat(64),
    timeoutMs: 10000,
    launchFingerprint: '1'.repeat(64),
    fingerprint: 'f'.repeat(64),
  };
  async function commandSetup(
    mode: PermissionMode,
    reviewOnly = false,
    strict = false,
    service?: { stop: () => Promise<void>; denyResolved?: boolean; askResolved?: boolean },
  ) {
    const acquireRun = vi.fn<NonNullable<FileTools['acquireRun']>>(() => {});
    const runCommand = vi.fn<NonNullable<FileTools['runCommand']>>(async (...args) => {
      args[5]?.();
      return {
        operationId: plan.operationId,
        state: service ? ('running' as const) : ('completed' as const),
        exitCode: service ? null : 0,
        signal: null,
        timedOut: false,
        cleanupConfirmed: !service,
        output: { text: 'hello', bytes: 5, hash: 'a'.repeat(64), truncated: false },
      };
    });
    const selected = {
      ...snapshot,
      policy: strict ? ('strict' as const) : ('trusted-native' as const),
      resources: [],
      ...(service?.denyResolved || service?.askResolved
        ? {
            permissionPolicies: [
              {
                default: 'ask' as const,
                rules: [
                  {
                    tool: 'run_command',
                    action: 'allow' as const,
                    descriptorHash: hash(commandDescriptor),
                  },
                  {
                    tool: 'run_command',
                    arguments: { command: 'serve' },
                    action: service.askResolved ? ('ask' as const) : ('deny' as const),
                  },
                ],
              },
            ],
          }
        : {}),
      allowedTools: ['run_command'],
    };
    const fixture = harnessFixture(true, selected, {
      permissionMode: mode,
      commandTools: true,
      reviewOnly,
      files: {
        acquireRun,
        ownedWorktree: () => 'copy_one',
        resolvePreviewService: (_runId, id) => ({
          id,
          configRevision: 3,
          request: { command: 'serve', mode: 'service' },
        }),
        runPreviewService: async (command, plan, _registration, approved, cancellation, dispatch) =>
          runCommand(command, plan, approved, cancellation, undefined, dispatch),
        available: () => true,
        execute: async () => ({}),
        planCommand: async () => ({ ...plan, mode: service ? 'service' : 'foreground' }),
        runCommand,
        ...(service ? { stopRunServices: service.stop } : {}),
      },
    });
    const result = await new InProcessTransport(fixture.coordinator).startRun(fixture.request);
    const s = { ...fixture, result };
    if (!s.result.runId) throw new Error(s.result.receipt.error?.message);
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [commandDescriptor],
      diagnostics: [],
    });
    return { ...s, runCommand, acquireRun };
  }
  it.each([false, true])(
    'registered preview service applies policy to its resolved command (deny=%s)',
    async (denyResolved) => {
      const s = await commandSetup('accept_checks', false, false, {
        stop: async () => {},
        denyResolved,
      });
      const outcome = await s
        .host()
        .invokeTool({ name: 'run_command', args: { previewServiceId: 'web' } });
      expect(outcome.ok).toBe(!denyResolved);
      expect(s.runCommand).toHaveBeenCalledTimes(denyResolved ? 0 : 1);
      if (!denyResolved)
        expect(s.events()).toContainEqual(
          expect.objectContaining({
            type: 'tool.authorized',
            payload: expect.objectContaining({
              basis: expect.objectContaining({ mode: 'accept_checks', source: 'request' }),
              configRevision: 3,
              targetLease: 'copy_one',
              fingerprint: plan.fingerprint,
            }),
          }),
        );
      s.done.open();
    },
  );

  it('cancellation does not finish before run-owned services confirm cleanup', async () => {
    const stopped = new Gate();
    const stop = vi.fn(() => stopped.wait());
    const s = await commandSetup('auto', false, false, { stop });
    expect(
      (
        await s
          .host()
          .invokeTool({ name: 'run_command', args: { command: 'serve', mode: 'service' } })
      ).ok,
    ).toBe(true);
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_service',
      runId: s.input().runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop work' },
    });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('cancelling');
    stopped.open();
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('cancelled'),
    );
  });

  it('uncertain service shutdown fails the Run instead of confirming cancellation', async () => {
    const s = await commandSetup('auto', false, false, {
      stop: async () => {
        throw new ToolTerminationUnconfirmed();
      },
    });
    expect(
      (
        await s
          .host()
          .invokeTool({ name: 'run_command', args: { command: 'serve', mode: 'service' } })
      ).ok,
    ).toBe(true);
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_uncertain',
      runId: s.input().runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop work' },
    });
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('failed'),
    );
    expect(s.events().some((event) => event.type === 'cancel.confirmed')).toBe(false);
  });
  it('pause waits for services before declaring the safe boundary', async () => {
    const stopped = new Gate();
    const stop = vi.fn(() => stopped.wait());
    const s = await commandSetup('auto', false, false, { stop });
    expect(
      (
        await s
          .host()
          .invokeTool({ name: 'run_command', args: { command: 'serve', mode: 'service' } })
      ).ok,
    ).toBe(true);
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'pause_service',
      runId: s.input().runId,
      type: 'pause',
      payload: { scope: 'run' },
    });
    const waiting = s
      .host()
      .prepareModelRequest(record)
      .catch(() => null);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('pausing');
    stopped.open();
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('paused'),
    );
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cancel_paused_service',
      runId: s.input().runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'finish test' },
    });
    await waiting;
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('cancelled'),
    );
  });
  it('output success waits until its service has actually stopped', async () => {
    const stopped = new Gate();
    const stop = vi.fn(() => stopped.wait());
    const s = await commandSetup('auto', false, false, { stop });
    expect(
      (
        await s
          .host()
          .invokeTool({ name: 'run_command', args: { command: 'serve', mode: 'service' } })
      ).ok,
    ).toBe(true);
    await s.reply('Completed work');
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(s.coordinator.getSnapshot(s.input().runId).projection.status).not.toBe('succeeded');
    stopped.open();
    await vi.waitFor(() =>
      expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('succeeded'),
    );
  });
  it.each(['ask', 'deny'] as const)(
    'honors %s on the resolved command of a registered service under auto',
    async (action) => {
      const s = await commandSetup('auto', false, false, {
        stop: async () => {},
        askResolved: action === 'ask',
        denyResolved: action === 'deny',
      });
      const pending = s
        .host()
        .invokeTool({ name: 'run_command', args: { previewServiceId: 'web' } });
      if (action === 'ask') {
        const approval = await vi.waitFor(() => {
          const event = s.events().find((e) => e.type === 'approval.requested');
          if (!event) throw new Error('Waiting for final-command approval');
          return event.payload;
        });
        expect(s.runCommand).not.toHaveBeenCalled();
        expect(
          s.coordinator.submit({
            schemaVersion: '0.1',
            runId: s.input().runId,
            commandId: 'reject_service',
            type: 'resolve_approval',
            expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
              .controlRevision,
            payload: {
              approvalId: approval.approvalId,
              decision: 'reject',
              subjectVersionId: approval.subjectVersionIds[0]!,
            },
          }).status,
        ).toBe('applied');
      }
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(s.runCommand).not.toHaveBeenCalled();
      expect(s.events().filter((e) => e.type === 'tool.authorized')).toEqual([]);
      const terminal = s
        .events()
        .filter(
          (e) =>
            (e.type === 'tool.blocked' || e.type === 'tool.finished') &&
            e.payload.toolCallId === result.toolCallId,
        );
      expect(terminal).toMatchObject([
        action === 'ask'
          ? {
              type: 'tool.blocked',
              payload: { reason: 'approval_declined', errorCode: 'CAPABILITY_DENIED' },
            }
          : {
              type: 'tool.finished',
              payload: { error: 'tool_refused', errorCode: 'CAPABILITY_DENIED' },
            },
      ]);
      s.done.open();
    },
  );
  it('asks once using resolved launch identity and duplicate execution cannot spawn twice', async () => {
    const s = await commandSetup('ask');
    const auth = await s
      .host()
      .authorizeTool({ name: 'run_command', args: { command: 'echo hello' } });
    expect(auth.ok).toBe(true);
    const pending = s.host().executeTool(auth.toolCallId);
    await vi.waitFor(() =>
      expect(s.events().filter((e) => e.type === 'approval.requested')).toHaveLength(1),
    );
    expect(s.runCommand).not.toHaveBeenCalled();
    const approval = s.events().find((e) => e.type === 'approval.requested')!;
    if (approval.type !== 'approval.requested') throw new Error('approval missing');
    const body = s.store.getArtifactText(s.input().runId, approval.payload.subjectVersionIds[0]!);
    expect(JSON.parse(body!).arguments).toEqual({
      ...plan,
      mode: 'foreground',
      request: { command: 'echo hello' },
    });
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'approve_command',
        runId: s.input().runId,
        type: 'resolve_approval',
        expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
          .controlRevision,
        payload: {
          approvalId: approval.payload.approvalId,
          decision: 'approve',
          subjectVersionId: approval.payload.subjectVersionIds[0]!,
        },
      }).status,
    ).toBe('applied');
    expect((await pending).ok).toBe(true);
    expect((await s.host().executeTool(auth.toolCallId)).ok).toBe(false);
    expect(s.runCommand).toHaveBeenCalledTimes(1);
    expect(s.runCommand.mock.calls[0]).toMatchObject([
      { request: { command: 'echo hello' }, attemptNo: 1 },
      plan,
      plan.fingerprint,
      { aborted: false, onCancel: expect.any(Function) },
      undefined,
      expect.any(Function),
    ]);
    expect(s.coordinator.getRunSnapshot(s.input().runId)?.permissionMode).toBe('ask');
    s.done.open();
  });
  it('Auto runs an admitted command without extra approval', async () => {
    const s = await commandSetup('auto');
    const auth = await s
      .host()
      .authorizeTool({ name: 'run_command', args: { command: 'echo hello' } });
    const launch = s.runCommand.getMockImplementation()!;
    s.runCommand.mockImplementationOnce((...args) => {
      const dispatch = args[5];
      args[5] = () => {
        dispatch?.();
        expect(
          s
            .events()
            .filter((e) => e.type === 'tool.authorized' && e.payload.toolCallId === auth.toolCallId)
            .map((e) => e.payload),
        ).toMatchObject([
          { attemptNo: 1, basis: { kind: 'mode', mode: 'auto', source: 'request' } },
        ]);
      };
      return launch(...args);
    });
    expect((await s.host().executeTool(auth.toolCallId)).ok).toBe(true);
    expect(s.events().filter((e) => e.type === 'approval.requested')).toHaveLength(0);
    s.done.open();
  });
  it('records an expired command approval as a timeout', async () => {
    const s = await commandSetup('ask');
    const pending = s
      .host()
      .invokeTool({ name: 'run_command', args: { command: 'private request' } });
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    s.clock.advance(300000);
    const outcome = await pending;
    expect(
      s
        .events()
        .find((e) => e.type === 'tool.finished' && e.payload.toolCallId === outcome.toolCallId)
        ?.payload,
    ).toMatchObject({ error: 'tool_timeout', errorCode: 'CAPABILITY_DENIED' });
    expect(s.runCommand).not.toHaveBeenCalled();
    s.done.open();
  });
  it.each([
    ['completed', 7, false, null],
    ['failed', null, true, 'tool_timeout'],
    ['cancelled', null, false, 'tool_cancelled'],
  ] as const)(
    'delivers a %s command report with its original output when the scope is live',
    async (state, exitCode, timedOut, reason) => {
      const s = await commandSetup('auto');
      const report = {
        operationId: plan.operationId,
        state,
        exitCode,
        timedOut,
        signal: null,
        cleanupConfirmed: true,
        output: {
          text: 'private command output',
          bytes: 22,
          hash: 'a'.repeat(64),
          truncated: false,
        },
      };
      s.runCommand.mockResolvedValue(report);
      const outcome = await s
        .host()
        .invokeTool({ name: 'run_command', args: { command: 'script' } });
      expect(outcome).toEqual({ ok: true, toolCallId: outcome.toolCallId, result: report });
      const events = s.events();
      const finished = events.find(
        (e) => e.type === 'tool.finished' && e.payload.toolCallId === outcome.toolCallId,
      );
      const started = events.find(
        (e) => e.type === 'tool.started' && e.payload.toolCallId === outcome.toolCallId,
      );
      if (
        started?.type !== 'tool.started' ||
        finished?.type !== 'tool.finished' ||
        !finished.payload.resultRef
      )
        throw new Error('missing command result');
      expect(finished.payload.error).toBe(reason);
      expect(finished.payload.errorCode).toBe(reason ? 'TARGET_TERMINAL' : undefined);
      expect(
        JSON.parse(s.store.getArtifactText(s.input().runId, finished.payload.resultRef) ?? 'null'),
      ).toEqual(report);
      expect(
        events.find(
          (e) => e.type === 'effect.settled' && e.payload.effectId === started.payload.effectId,
        )?.payload,
      ).toMatchObject({ outcome: 'succeeded' });
      s.done.open();
    },
  );
  it.each(['accept_edits', 'accept_checks'] as const)(
    'cancellation closes the pending %s launch and a late approval cannot execute it',
    async (mode) => {
      const s = await commandSetup(mode);
      const auth = await s
        .host()
        .authorizeTool({ name: 'run_command', args: { command: 'echo hello' } });
      const pending = s.host().executeTool(auth.toolCallId);
      await vi.waitFor(() =>
        expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
      );
      const event = s.events().find((e) => e.type === 'approval.requested');
      if (!event || event.type !== 'approval.requested') throw new Error('missing approval');
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'cancel_command',
        runId: s.input().runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'cancel launch' },
      });
      expect((await pending).ok).toBe(false);
      expect(
        s
          .events()
          .filter((e) => e.type === 'tool.authorized' && e.payload.toolCallId === auth.toolCallId),
      ).toEqual([]);
      expect(s.runCommand).not.toHaveBeenCalled();
      const finished = s
        .events()
        .find(
          (event) => event.type === 'tool.finished' && event.payload.toolCallId === auth.toolCallId,
        );
      expect(finished?.payload).toMatchObject({
        error: 'tool_cancelled',
        errorCode: 'TARGET_TERMINAL',
      });
      const started = s
        .events()
        .find(
          (event) => event.type === 'tool.started' && event.payload.toolCallId === auth.toolCallId,
        );
      if (!started || started.type !== 'tool.started') throw new Error('missing command effect');
      expect(
        s
          .events()
          .find(
            (event) =>
              event.type === 'effect.settled' &&
              event.payload.effectId === started.payload.effectId,
          )?.payload,
      ).toMatchObject({ outcome: 'cancelled' });
      const late = s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'late_command',
        runId: s.input().runId,
        type: 'resolve_approval',
        expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
          .controlRevision,
        payload: {
          approvalId: event.payload.approvalId,
          decision: 'approve',
          subjectVersionId: event.payload.subjectVersionIds[0]!,
        },
      });
      expect(late.status).toBe('rejected');
      expect(s.runCommand).not.toHaveBeenCalled();
      s.done.open();
    },
  );
  it.each([
    ['cancelled', true, false, 'cancelled'],
    ['failed', true, false, 'failed'],
    ['cancelled', true, true, 'failed'],
    ['uncertain', false, false, 'unknown'],
  ] as const)(
    'cancellation preserves process %s / cleanup %s / timeout %s as %s',
    async (state, cleanupConfirmed, timedOut, outcome) => {
      const s = await commandSetup('auto');
      const entered = new Gate();
      s.runCommand.mockImplementation(async (_input, _plan, _approved, cancellation) => {
        entered.open();
        await new Promise<void>((resolve) => cancellation.onCancel(resolve));
        return {
          operationId: plan.operationId,
          state,
          exitCode: state === 'failed' ? 9 : null,
          signal: null,
          timedOut,
          cleanupConfirmed,
          output: { text: '', bytes: 0, hash: 'a'.repeat(64), truncated: false },
        };
      });
      const auth = await s
        .host()
        .authorizeTool({ name: 'run_command', args: { command: 'long task' } });
      const pending = s.host().executeTool(auth.toolCallId);
      await entered.wait();
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'cancel_process',
        runId: s.input().runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'user stopped work' },
      });
      expect((await pending).ok).toBe(false);
      const started = s
        .events()
        .find(
          (event) => event.type === 'tool.started' && event.payload.toolCallId === auth.toolCallId,
        );
      if (!started || started.type !== 'tool.started') throw new Error('missing command effect');
      expect(
        s
          .events()
          .find(
            (event) =>
              event.type === 'effect.settled' &&
              event.payload.effectId === started.payload.effectId,
          )?.payload,
      ).toMatchObject({ outcome });
      expect(
        s
          .events()
          .find(
            (event) =>
              event.type === 'tool.finished' && event.payload.toolCallId === auth.toolCallId,
          )?.payload,
      ).toMatchObject({
        error: {
          cancelled: 'tool_cancelled',
          failed: timedOut ? 'tool_timeout' : 'tool_failed',
          unknown: 'termination_unconfirmed',
        }[outcome],
      });
      s.done.open();
    },
  );
  it('a Coordinator tool timeout remains failed even when process cancellation confirms cleanup', async () => {
    const s = await commandSetup('auto');
    const entered = new Gate();
    s.runCommand.mockImplementation(async (_input, _plan, _approved, cancellation) => {
      entered.open();
      await new Promise<void>((resolve) => cancellation.onCancel(resolve));
      return {
        operationId: plan.operationId,
        state: 'cancelled',
        exitCode: null,
        signal: null,
        timedOut: false,
        cleanupConfirmed: true,
        output: { text: '', bytes: 0, hash: 'a'.repeat(64), truncated: false },
      };
    });
    const auth = await s
      .host()
      .authorizeTool({ name: 'run_command', args: { command: 'long task' } });
    const pending = s.host().executeTool(auth.toolCallId);
    await entered.wait();
    s.clock.advance(plan.timeoutMs + 120000);
    expect((await pending).ok).toBe(false);
    const started = s
      .events()
      .find(
        (event) => event.type === 'tool.started' && event.payload.toolCallId === auth.toolCallId,
      );
    if (!started || started.type !== 'tool.started') throw new Error('missing command effect');
    expect(
      s
        .events()
        .find(
          (event) =>
            event.type === 'effect.settled' && event.payload.effectId === started.payload.effectId,
        )?.payload,
    ).toMatchObject({ outcome: 'failed' });
    expect(
      s
        .events()
        .find(
          (event) => event.type === 'tool.finished' && event.payload.toolCallId === auth.toolCallId,
        )?.payload,
    ).toMatchObject({ error: 'tool_timeout', errorCode: 'TARGET_TERMINAL' });
    s.done.open();
  });
  it('changed registration invalidates a pending command grant', async () => {
    const s = await commandSetup('ask');
    const auth = await s
      .host()
      .authorizeTool({ name: 'run_command', args: { command: 'echo hello' } });
    const pending = s.host().executeTool(auth.toolCallId);
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    const event = s.events().find((e) => e.type === 'approval.requested');
    if (!event || event.type !== 'approval.requested') throw new Error('missing approval');
    await s.host().updateHarnessTools!({
      snapshotHash: snapshot.snapshotHash,
      expectedRevision: 1,
      tools: [{ ...commandDescriptor, schemaHash: 'e'.repeat(64) }],
    });
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'changed_command',
      runId: s.input().runId,
      type: 'resolve_approval',
      expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
        .controlRevision,
      payload: {
        approvalId: event.payload.approvalId,
        decision: 'approve',
        subjectVersionId: event.payload.subjectVersionIds[0]!,
      },
    });
    expect(await pending).toMatchObject({
      ok: false,
      error: {
        code: 'CAPABILITY_DENIED',
        message: 'command registration changed while awaiting approval',
      },
    });
    expect(
      s.events().find((e) => e.type === 'tool.finished' && e.payload.toolCallId === auth.toolCallId)
        ?.payload,
    ).toMatchObject({ error: 'tool_target_changed', errorCode: 'CAPABILITY_DENIED' });
    expect(s.runCommand).not.toHaveBeenCalled();
    s.done.open();
  });
  it('Auto cannot turn review-only or strict into command capability', async () => {
    for (const [reviewOnly, strict] of [
      [true, false],
      [false, true],
    ]) {
      const s = await commandSetup('auto', reviewOnly, strict);
      if (reviewOnly) expect(s.acquireRun.mock.calls[0]?.[2]).toBe(false);
      const auth = await s
        .host()
        .authorizeTool({ name: 'run_command', args: { command: 'echo hello' } });
      expect(auth.ok).toBe(false);
      expect(s.runCommand).not.toHaveBeenCalled();
      s.done.open();
    }
  });
});

describe('Coordinator harness boundary (H2)', () => {
  it('isolated model profiles cannot launch native harnesses or host command recipes', () => {
    const native = setup(true, snapshot, { isolation: true });
    expect(native.result.runId).toBeNull();
    const command = setup(
      true,
      {
        ...snapshot,
        policy: 'strict',
        resources: [],
        allowedTools: ['run_check'],
        projectTools: {
          projectId: 'default',
          revision: 1,
          hash: 'c'.repeat(64),
          checkIds: ['types'],
          lspServerIds: [],
        },
      },
      { isolation: true },
    );
    command.done.open();
    expect(command.result.runId).toBeNull();
  });

  it('simulation cannot fabricate an SDK load or provider payload record', async () => {
    const s = setup();
    await s.started.wait();
    await s.host().simulateHarness!();
    await expect(
      s.host().reportHarness!({
        ok: true,
        snapshotHash: snapshot.snapshotHash,
        tools: [descriptor],
        diagnostics: [],
      }),
    ).rejects.toThrow();
    await expect(s.host().prepareModelRequest(record)).rejects.toThrow(/simulation/);
    const permit = await s.host().prepareModelRequest();
    await expect(
      s.host().recordProviderPayload!({
        modelCallId: permit.modelCallId,
        payloadHash: 'e'.repeat(64),
        payloadBytes: 10,
      }),
    ).rejects.toThrow(/simulation/);
    expect(
      s
        .events()
        .some(
          (e) =>
            e.type === 'harness.loaded' ||
            e.type === 'model.request_recorded' ||
            e.type === 'model.payload_recorded',
        ),
    ).toBe(false);
    s.done.open();
  });
  it('the worker capacity is shared by distinct executions', async () => {
    const ready = new Gate(),
      done = new Gate();
    const hosts: { input: AgentStartInput; host: AgentHost }[] = [];
    const chosen = { ...snapshot, resources: [], allowedTools: ['codemode'] };
    const clock = new FakeClock();
    const coordinator = new Coordinator({
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      harnesses: { resolve: () => chosen },
      agents: {
        start: async (input, host) => {
          hosts.push({ input, host });
          if (hosts.length === 3) ready.open();
          return {
            cancel: async () => done.open(),
            waitForSettlement: async () => {
              await done.wait();
              return { outcome: 'cancelled' };
            },
          };
        },
      },
    });
    for (const key of ['first', 'second', 'third']) {
      const result = coordinator.startRun(
        runRequest({
          commandId: 'capacity_' + key,
          sessionId: 'session_' + key,
          main: agentConfig({ harness: snapshot.binding }),
        }),
      );
      expect(result.receipt.error).toBeUndefined();
    }
    await ready.wait();
    const report = {
      ok: true as const,
      snapshotHash: snapshot.snapshotHash,
      tools: [{ ...descriptor, name: 'codemode', source: 'extension:pi-codemode@1.3.0' }],
      diagnostics: [],
    };
    const calls = [];
    for (const child of hosts) {
      await child.host.reportHarness!(report);
      calls.push({
        host: child.host,
        ...(await child.host.authorizeTool({ name: 'codemode', args: { code: 'text(1)' } })),
      });
    }
    await calls[0]!.host.beginNativeTool!(calls[0]!.toolCallId, hash({ code: 'text(1)' }));
    await calls[1]!.host.beginNativeTool!(calls[1]!.toolCallId, hash({ code: 'text(1)' }));
    await expect(
      calls[2]!.host.beginNativeTool!(calls[2]!.toolCallId, hash({ code: 'text(1)' })),
    ).rejects.toThrow(/capacity/);
    await calls[0]!.host.finishNativeTool!(calls[0]!.toolCallId, 'succeeded');
    await calls[2]!.host.beginNativeTool!(calls[2]!.toolCallId, hash({ code: 'text(1)' }));
    done.open();
  });
  it('rechecks MCP trust at dispatch and credentials only for selected owned execution', async () => {
    let trusted = true;
    const authorization = vi.fn(async () => 'fixture-token');
    const s = setup(
      true,
      {
        ...snapshot,
        resources: [],
        allowedTools: ['mcp__docs__echo'],
        projectTools: {
          projectId: 'p',
          revision: 1,
          hash: 'a'.repeat(64),
          checkIds: [],
          lspServerIds: [],
          mcpServerIds: ['docs'],
        },
      },
      {
        harness: {
          checkMcpTool: async () => {
            if (!trusted) throw new Error('revoked');
          },
          mcpAuthorization: authorization,
        },
      },
    );
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [{ ...descriptor, name: 'mcp__docs__echo', source: 'extension:pi-mcp@1.3.0' }],
      diagnostics: [],
    });
    expect(await s.host().mcpAuthorization!('docs')).toBe('fixture-token');
    await expect(s.host().mcpAuthorization!('unknown')).rejects.toThrow();
    expect(authorization).toHaveBeenCalledTimes(1);
    const call = await s.host().authorizeTool({ name: 'mcp__docs__echo', args: {} });
    expect(call.ok).toBe(true);
    trusted = false;
    await expect(s.host().beginNativeTool!(call.toolCallId, hash({}))).rejects.toThrow('revoked');
    expect(s.events().filter((e) => e.type === 'tool.authorized')).toEqual([]);
    trusted = true;
    await s.host().beginNativeTool!(call.toolCallId, hash({}));
    expect(
      s
        .events()
        .filter((e) => e.type === 'tool.authorized')
        .map((e) => e.payload),
    ).toMatchObject([
      {
        toolCallId: call.toolCallId,
        attemptNo: 1,
        basis: { kind: 'trust', mode: 'auto', source: 'builtin' },
        target: { tool: 'mcp__docs__echo', kind: 'project_tool' },
        configRevision: 1,
      },
    ]);
    await s.host().finishNativeTool!(call.toolCallId, 'succeeded');
    s.done.open();
  });
  it('grants at most two codemode capacities and frees only an owned completion', async () => {
    const s = setup(true, { ...snapshot, resources: [], allowedTools: ['codemode'] });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [{ ...descriptor, name: 'codemode', source: 'extension:pi-codemode@1.3.0' }],
      diagnostics: [],
    });
    const calls = [];
    for (let n = 0; n < 3; n++)
      calls.push(await s.host().authorizeTool({ name: 'codemode', args: { code: 'text(1)' } }));
    await s.host().beginNativeTool!(calls[0]!.toolCallId, hash({ code: 'text(1)' }));
    await s.host().beginNativeTool!(calls[1]!.toolCallId, hash({ code: 'text(1)' }));
    await expect(
      s.host().beginNativeTool!(calls[2]!.toolCallId, hash({ code: 'text(1)' })),
    ).rejects.toThrow(/capacity/i);
    expect(
      s
        .events()
        .filter((e) => e.type === 'tool.authorized')
        .map((e) => e.payload),
    ).toMatchObject(
      calls.slice(0, 2).map((call) => ({
        toolCallId: call.toolCallId,
        attemptNo: 1,
        basis: { kind: 'mode', mode: 'auto', source: 'builtin' },
        target: { kind: 'execution', tool: 'codemode' },
      })),
    );
    await s.host().finishNativeTool!(calls[0]!.toolCallId, 'succeeded');
    await expect(s.host().finishNativeTool!(calls[0]!.toolCallId, 'succeeded')).rejects.toThrow();
    await s.host().beginNativeTool!(calls[2]!.toolCallId, hash({ code: 'text(1)' }));
    s.done.open();
  });
  it('closing a parent cancels an already running nested broker call', async () => {
    const entered = new Gate();
    let cancelled = false;
    const files: FileTools = {
      available: () => true,
      execute: async (_input, signal) => {
        entered.open();
        await new Promise<void>((resolve) =>
          signal.onCancel(() => {
            cancelled = signal.aborted;
            resolve();
          }),
        );
        throw new Error('cancelled');
      },
    };
    const s = setup(
      true,
      { ...snapshot, allowedTools: ['echo', 'read_file'] },
      { files, fileTools: true },
    );
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [descriptor, { ...descriptor, name: 'read_file', source: 'corral' }],
      diagnostics: [],
    });
    const parent = await s.host().authorizeTool({ name: 'echo', args: { text: 'parent' } });
    await s.host().beginNativeTool!(parent.toolCallId, hash({ text: 'parent' }));
    const child = s.host().invokeTool({
      name: 'read_file',
      args: { path: 'a.txt' },
      parentToolCallId: parent.toolCallId,
    });
    await entered.wait();
    await s.host().finishNativeTool!(parent.toolCallId, 'succeeded');
    expect(cancelled).toBe(true);
    expect(await child).toMatchObject({ ok: false });
    s.done.open();
  });
  it('nested calls require a live native parent and cannot execute after it closes', async () => {
    const s = await loaded();
    const nested = await s
      .host()
      .authorizeTool({ name: 'echo', args: { text: 'child' }, parentToolCallId: 'unknown' });
    expect(nested).toMatchObject({
      ok: false,
      error: { code: 'CAPABILITY_DENIED', message: 'nested tool parent is closed or unknown' },
    });
    expect(
      s
        .events()
        .filter((e) => e.type === 'tool.blocked' && e.payload.toolCallId === nested.toolCallId),
    ).toMatchObject([
      { payload: { reason: 'tool_target_changed', errorCode: 'CAPABILITY_DENIED' } },
    ]);
    const parent = await s.host().authorizeTool({ name: 'echo', args: { text: 'parent' } });
    await s.host().beginNativeTool!(parent.toolCallId, hash({ text: 'parent' }));
    const child = await s.host().authorizeTool({
      name: 'echo',
      args: { text: 'child' },
      parentToolCallId: parent.toolCallId,
    });
    expect(child.ok).toBe(true);
    expect(
      s
        .events()
        .find((e) => e.type === 'tool.requested' && e.payload.toolCallId === child.toolCallId)
        ?.payload,
    ).toMatchObject({ parentToolCallId: parent.toolCallId });
    await s.host().finishNativeTool!(parent.toolCallId, 'succeeded');
    await expect(
      s.host().beginNativeTool!(child.toolCallId, hash({ text: 'child' })),
    ).rejects.toThrow();
    s.done.open();
  });
  it('revisions dynamic descriptors and refuses old approvals, duplicate updates and unbound sources', async () => {
    const s = await loaded();
    const approved = await s.host().authorizeTool({ name: 'echo', args: { text: 'hello' } });
    expect(approved.ok).toBe(true);
    const updated = { ...descriptor, schemaHash: 'f'.repeat(64) };
    const update = { snapshotHash: snapshot.snapshotHash, expectedRevision: 1, tools: [updated] };
    await s.host().updateHarnessTools!(update);
    await expect(s.host().updateHarnessTools!(update)).rejects.toThrow(/revision/i);
    await expect(
      s.host().beginNativeTool!(approved.toolCallId, hash({ text: 'hello' })),
    ).rejects.toThrow();
    const next = await s.host().authorizeTool({ name: 'echo', args: { text: 'hello' } });
    expect(next.ok).toBe(true);
    await s.host().beginNativeTool!(next.toolCallId, hash({ text: 'hello' }));
    await s.host().finishNativeTool!(next.toolCallId, 'succeeded');
    await expect(
      s.host().updateHarnessTools!({
        ...update,
        expectedRevision: 2,
        tools: [{ ...updated, source: 'extension:unbound@1.0.0' }],
      }),
    ).rejects.toThrow(/unbound/i);
    expect(s.events().filter((e) => e.type === 'harness.tools_updated')).toHaveLength(1);
    s.done.open();
  });
  it('pins the selected harness revision and rejects another revision under the same command ID', () => {
    const store = new InMemoryRunStore();
    const resolve = vi.fn(() => snapshot);
    const coordinator = new Coordinator({
      store,
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      harnesses: { resolve },
      agents: {
        start: async () => ({
          cancel: async () => {},
          waitForSettlement: async () => ({ outcome: 'cancelled' }),
        }),
      },
    });
    const submit = (commandId: string, revision: number) =>
      coordinator.startRun(
        runRequest({
          commandId,
          main: agentConfig({ harness: { profileId: snapshot.binding.profileId, revision } }),
        }),
      );
    expect(submit('other', 2).receipt.error?.code).toBe('CAPABILITY_DENIED');
    const result = submit('override', 1);
    expect(result.receipt.error).toBeUndefined();
    expect(store.getRun(result.runId!)?.snapshot.harnesses).toEqual({ main: snapshot });
    expect(submit('override', 1)).toEqual(result);
    expect(submit('override', 2).receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(store.listRuns()).toHaveLength(1);
  });
  it.for([
    'baseline',
    'missing',
    'trust',
    'read denied',
    'read ask',
    'graph denied',
    'scope changed',
    'cancelled',
  ] as const)(
    'falls back to structural reads only for a permitted missing LSP executable (%s)',
    async (reason, { signal }) => {
      const tools: ToolDescriptor[] = ['lsp_query', 'read_file', 'code_graph'].map((name) => ({
        ...descriptor,
        name,
        source: 'corral',
        sideEffect: name === 'lsp_query' ? 'external' : 'none',
      }));
      const selected: EffectiveHarnessSnapshot = {
        ...snapshot,
        resources: [],
        allowedTools: tools.map((tool) => tool.name),
        projectTools: {
          projectId: 'default',
          revision: 1,
          hash: 'c'.repeat(64),
          checkIds: [],
          lspServerIds: ['typescript'],
        },
        permissionPolicies: [
          {
            default: 'deny',
            rules: [
              ...tools.map((tool) => ({
                tool: tool.name,
                action: 'allow' as const,
                descriptorHash: hash(tool),
              })),
              ...(reason === 'graph denied'
                ? [{ tool: 'code_graph', action: 'deny' as const }]
                : reason.startsWith('read')
                  ? [
                      {
                        tool: 'read_file',
                        action: reason === 'read denied' ? ('deny' as const) : ('ask' as const),
                        descriptorHash: hash(tools[1]!),
                        path: { argument: 'path', prefix: 'private' },
                      },
                    ]
                  : []),
            ],
          },
        ],
      };
      let graphReads = 0;
      const dispatched = new Gate();
      const s = harnessFixture(true, selected, {
        fileTools: true,
        files: {
          available: () => true,
          execute: async () => {
            throw Error('unexpected read');
          },
          planLsp: async () => {
            if (reason === 'trust')
              throw new ToolRefusal('REPOSITORY_TRUST_REQUIRED', 'not trusted');
            if (reason === 'scope changed') throw new ToolRefusal('REVISION_CONFLICT', 'stale');
            throw new LanguageServerMissing({ op: 'outline', paths: ['private/source.ts'] });
          },
          runLsp: async () => {
            throw Error('no launch');
          },
          codeGraph: async (_input, cancellation, dispatch) => {
            dispatch();
            graphReads++;
            if (reason === 'cancelled') {
              dispatched.open();
              await new Promise<void>((resolve) => cancellation.onCancel(resolve));
            }
            return { provenance: 'structural', items: [{ name: 'main' }] };
          },
        },
      });
      if (reason !== 'baseline') s.request.main.allowedWorkTools.push('code_graph');
      const start = s.coordinator.startRun(s.request);
      if (!start.runId) throw Error('LSP run refused');
      const transport = new InProcessTransport(s.coordinator);
      await s.started.wait();
      try {
        await s.host().reportHarness!({
          ok: true,
          snapshotHash: selected.snapshotHash,
          tools,
          diagnostics: [],
        });
        const pending = s.host().invokeTool({
          name: 'lsp_query',
          args: { operation: 'symbols', serverId: 'typescript', path: 'private/source.ts' },
        });
        if (reason === 'cancelled') {
          await dispatched.wait();
          await transport.sendCommand({
            schemaVersion: '0.1',
            runId: start.runId,
            commandId: 'stop',
            type: 'cancel',
            payload: { scope: { kind: 'run' }, reason: 'stop' },
          });
        }
        const reply = await pending;
        if (reason === 'missing')
          expect(reply).toMatchObject({
            ok: true,
            result: {
              provenance: 'structural',
              fallback: 'server_missing',
              items: [{ name: 'main' }],
            },
          });
        else expect(reply.ok).toBe(false);
        const granted = reason === 'missing' || reason === 'cancelled';
        expect(graphReads).toBe(granted ? 1 : 0);
        if (reason === 'missing') {
          expect(
            await s.host().invokeTool({
              name: 'code_graph',
              args: { op: 'outline', paths: ['public.ts'] },
            }),
          ).toMatchObject({ ok: true });
        }
        if (reason.startsWith('read')) {
          const blocked = await s.host().invokeTool({
            name: 'code_graph',
            args: { op: 'scan', paths: ['public.ts', 'private/source.ts'] },
          });
          expect(blocked.ok).toBe(false);
          expect(graphReads).toBe(0);
        }
        const marked = s.events().filter((e) => e.type === 'tool.finished' && e.payload.fallback);
        expect(marked).toMatchObject(
          reason === 'missing'
            ? [
                {
                  payload: {
                    toolCallId: reply.toolCallId,
                    error: null,
                    fallback: 'server_missing',
                  },
                },
              ]
            : [],
        );
        s.done.open();
        const result = await executeOnce(
          transport,
          { brief: s.request.input.brief, choice: s.request.options.choice },
          'mock',
          {
            signal,
            waitForChange: async () => {},
            start: async () => start,
          },
        );
        expect(result.serverMissingFallbacks).toBe(reason === 'missing' ? 1 : 0);
        expect(result.toolStarts).toEqual({
          lsp_query: 1,
          ...(reason === 'missing' || reason.startsWith('read') ? { code_graph: 1 } : {}),
        });
        expect(result.toolDispatches).toEqual({
          ...(granted ? { lsp_query: 1 } : {}),
          ...(reason === 'missing' ? { code_graph: 1 } : {}),
        });
      } finally {
        s.done.open();
      }
    },
  );
  it('a selected LSP query runs as saved and cannot run without read permission', async () => {
    const query = {
      serverId: 'typescript',
      path: 'source.ts',
      operation: 'definition' as const,
      position: { line: 0, character: 2 },
    };
    const plan: CheckPlan = {
      purpose: 'lsp',
      query,
      commandId: query.serverId,
      name: 'TypeScript server',
      argv: ['typescript-language-server', '--stdio'],
      timeoutMs: 10000,
      configRevision: 1,
      fingerprint: 'e'.repeat(64),
      tree: 'f'.repeat(40),
    };
    const runLsp = vi.fn(
      async () =>
        ({
          serverId: query.serverId,
          operation: query.operation,
          configRevision: 1,
          fingerprint: plan.fingerprint,
          tree: plan.tree,
          source: { path: query.path, sha256: 'b'.repeat(64), version: 1 },
          result: { kind: 'locations', locations: [] },
          fallback: 'server_missing',
          durationMs: 1,
          truncated: false,
        }) as LspReport,
    );
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['lsp_query'],
      projectTools: {
        projectId: 'default',
        revision: 1,
        hash: 'c'.repeat(64),
        checkIds: [],
        lspServerIds: ['typescript'],
      },
    };
    for (const readPermission of [false, true]) {
      const s = setup(true, selected, {
        files: {
          available: () => true,
          execute: async () => ({}),
          planLsp: async () => plan,
          runLsp,
        },
        fileTools: readPermission,
      });
      await s.started.wait();
      await s.host().reportHarness!({
        ok: true,
        snapshotHash: selected.snapshotHash,
        tools: [{ ...descriptor, name: 'lsp_query', source: 'corral', sideEffect: 'external' }],
        diagnostics: [],
      });
      const authorization = await s.host().authorizeTool({ name: 'lsp_query', args: query });
      expect(authorization.ok).toBe(readPermission);
      if (!readPermission) {
        s.done.open();
        continue;
      }
      expect(
        (
          await s
            .host()
            .authorizeTool({ name: 'lsp_query', args: { ...query, serverId: 'unbound' } })
        ).ok,
      ).toBe(false);
      expect((await s.host().executeTool(authorization.toolCallId)).ok).toBe(true);
      expect(
        s.events().some((event) => event.type === 'tool.finished' && event.payload.fallback),
      ).toBe(false);
      expect(s.events().some((event) => event.type === 'approval.requested')).toBe(false);
      expect(runLsp).toHaveBeenCalledTimes(1);
      s.done.open();
    }
  });
  it('an approved check runs while another check still waits, and its deadline closes the other', async () => {
    const plan: CheckPlan = {
      commandId: 'types',
      name: 'Types',
      argv: ['node', 'check.mjs'],
      timeoutMs: 10000,
      configRevision: 1,
      fingerprint: 'e'.repeat(64),
      tree: 'f'.repeat(40),
    };
    const held = new Gate();
    const runCheck = vi.fn(async () => {
      throw new Error('fixture check failure');
    });
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['run_check'],
      projectTools: {
        projectId: 'default',
        revision: 1,
        hash: 'c'.repeat(64),
        checkIds: ['types'],
        lspServerIds: [],
      },
    };
    const s = setup(true, selected, {
      permissionMode: 'accept_checks',
      files: {
        available: () => true,
        execute: async () => ({}),
        planCheck: async () => {
          await held.wait();
          return plan;
        },
        runCheck,
      },
    });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [{ ...descriptor, name: 'run_check', source: 'corral', sideEffect: 'external' }],
      diagnostics: [],
    });
    const first = await s.host().authorizeTool({ name: 'run_check', args: { commandId: 'types' } });
    const second = await s
      .host()
      .authorizeTool({ name: 'run_check', args: { commandId: 'types' } });
    const one = s.host().executeTool(first.toolCallId),
      two = s.host().executeTool(second.toolCallId);
    held.open();
    await vi.waitFor(() =>
      expect(s.events().filter((e) => e.type === 'approval.requested')).toHaveLength(2),
    );
    const [approval, other] = s.events().filter((e) => e.type === 'approval.requested');
    if (!approval || !other) throw new Error('missing approvals');
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.input().runId,
      commandId: 'approve_first',
      type: 'resolve_approval',
      expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
        .controlRevision,
      payload: {
        approvalId: approval.payload.approvalId,
        decision: 'approve',
        subjectVersionId: approval.payload.subjectVersionIds[0] ?? '',
      },
    });
    // A wait blocks only the call that waits; the approved check goes ahead.
    expect(s.coordinator.getSnapshot(s.input().runId).projection.status).toBe('awaiting_user');
    await vi.waitFor(() => expect(runCheck).toHaveBeenCalledTimes(1));
    s.clock.advance(300001);
    await Promise.all([one, two]);
    expect(runCheck).toHaveBeenCalledTimes(1);
    expect(
      s
        .events()
        .find(
          (e) =>
            e.type === 'approval.resolved' && e.payload.approvalId === other.payload.approvalId,
        )?.payload,
    ).toMatchObject({ decision: 'reject', reason: 'timeout' });
    s.done.open();
  });
  it('a registered check without a worktree waits for an exact owned approval and executes only once; in the owned worktree it runs as saved', async () => {
    const plan: CheckPlan = {
      commandId: 'types',
      name: 'Types',
      argv: ['node', 'check.mjs'],
      timeoutMs: 10000,
      configRevision: 1,
      fingerprint: 'e'.repeat(64),
      tree: 'f'.repeat(40),
    };
    const runCheck = vi.fn<NonNullable<FileTools['runCheck']>>(
      async (input, _plan, _approved, _cancel, dispatch) => {
        dispatch?.();
        return {
          verificationId: 'verify_one',
          owner: {
            kind: 'execution',
            runId: input.runId,
            executionId: input.executionId,
            attemptNo: input.attemptNo,
            effectId: input.effectId,
          },
          sessionId: 'session_one',
          commandId: 'types',
          configRevision: 1,
          fingerprint: plan.fingerprint,
          tree: plan.tree,
          state: 'completed',
          verdict: 'pass',
          exitCode: 0,
          signal: null,
          timedOut: false,
          cleanupConfirmed: true,
          targetUnchanged: true,
          durationMs: 1,
          startedAt: '2026-10-18T00:00:00.000Z',
          endedAt: '2026-10-18T00:00:01.000Z',
          output: { text: 'ok', bytes: 2, hash: 'b'.repeat(64), truncated: false },
          stale: false,
        } as VerificationReport & { stale: boolean };
      },
    );
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['run_check', 'update_plan'],
      projectTools: {
        projectId: 'default',
        revision: 1,
        hash: 'c'.repeat(64),
        checkIds: ['types'],
        lspServerIds: [],
      },
    };
    let currentTree = plan.tree;
    let lease: string | null = null;
    const s = setup(true, selected, {
      permissionMode: 'accept_checks',
      files: {
        ownedWorktree: () => lease,
        available: () => true,
        execute: async () => ({}),
        planCheck: async () => plan,
        runCheck,
        currentTreeForRun: async () => currentTree,
      },
    });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [
        { ...descriptor, name: 'run_check', source: 'corral', sideEffect: 'external' },
        { ...descriptor, name: 'update_plan', source: 'corral' },
      ],
      diagnostics: [],
    });
    expect(
      (await s.host().authorizeTool({ name: 'run_check', args: { commandId: 'other' } })).ok,
    ).toBe(false);
    expect(
      (
        await s
          .host()
          .authorizeTool({ name: 'run_check', args: { commandId: 'types', argv: ['other'] } })
      ).ok,
    ).toBe(false);
    const auth = await s.host().authorizeTool({ name: 'run_check', args: { commandId: 'types' } });
    expect(auth.ok).toBe(true);
    const pending = s.host().executeTool(auth.toolCallId);
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    expect(runCheck).not.toHaveBeenCalled();
    const event = s.events().find((e) => e.type === 'approval.requested');
    if (!event || event.type !== 'approval.requested') throw new Error('approval missing');
    expect(event.payload.tool).toMatchObject({
      executionId: s.input().executionId,
      attemptNo: 1,
      toolCallId: auth.toolCallId,
      fingerprint: plan.fingerprint,
      targetTree: plan.tree,
    });
    expect(
      s.store.getArtifactText(s.input().runId, event.payload.subjectVersionIds[0] ?? ''),
    ).toContain('check.mjs');
    const answer = {
      schemaVersion: '0.1' as const,
      commandId: 'approve_check',
      runId: s.input().runId,
      type: 'resolve_approval' as const,
      expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
        .controlRevision,
      payload: {
        approvalId: event.payload.approvalId,
        decision: 'approve' as const,
        subjectVersionId: event.payload.subjectVersionIds[0] ?? '',
      },
    };
    expect(s.coordinator.submit(answer).status).toBe('applied');
    expect((await pending).ok).toBe(true);
    expect(s.coordinator.submit(answer).status).toBe('applied');
    expect(runCheck).toHaveBeenCalledTimes(1);
    expect(runCheck.mock.calls[0]?.[0]).toMatchObject({
      runId: s.input().runId,
      executionId: s.input().executionId,
      attemptNo: 1,
    });
    expect(
      s
        .events()
        .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === auth.toolCallId),
    ).toHaveLength(1);
    expect(() =>
      openRunArchive(exportRunArchive(s.store, s.input().runId, { privateTranscript: true })),
    ).not.toThrow();
    lease = 'copy_1';
    const trusted = await s.host().invokeTool({ name: 'run_check', args: { commandId: 'types' } });
    expect(trusted.ok).toBe(true);
    expect(s.events()).toContainEqual(
      expect.objectContaining({
        type: 'tool.authorized',
        payload: expect.objectContaining({
          toolCallId: trusted.toolCallId,
          basis: expect.objectContaining({
            kind: 'trust',
            mode: 'accept_checks',
            source: 'request',
          }),
          fingerprint: plan.fingerprint,
          configRevision: 1,
        }),
      }),
    );
    // The plan is a plain checklist: it is not checked against the check's result, and a
    // later change of the working copy does not hold it back.
    const update = {
      scope: 'execution',
      expectedRevision: 0,
      criteriaVersionId: s.input().criteriaVersionId,
      items: [{ id: 'verify', title: 'Verify current files', status: 'completed' }],
    };
    expect(await s.host().invokeTool({ name: 'update_plan', args: update })).toMatchObject({
      ok: true,
      result: { revision: 1 },
    });
    currentTree = '0'.repeat(40);
    expect(
      await s.host().invokeTool({ name: 'update_plan', args: { ...update, expectedRevision: 1 } }),
    ).toMatchObject({ ok: true, result: { revision: 2 } });
    expect(
      await s.host().invokeTool({
        name: 'update_plan',
        args: {
          ...update,
          expectedRevision: 2,
          items: [{ ...update.items[0], evidenceRefs: [`result_${auth.toolCallId}`] }],
        },
      }),
    ).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(
      s.coordinator.getSnapshot(s.input().runId).projection.tasks[s.input().taskId]?.status,
    ).not.toBe('completed');
    plan.fingerprint = '9'.repeat(64);
    const changed = await s.host().invokeTool({ name: 'run_check', args: { commandId: 'types' } });
    expect(changed.ok).toBe(true);
    expect(s.events().filter((e) => e.type === 'approval.requested')).toHaveLength(1);
    expect(s.events()).toContainEqual(
      expect.objectContaining({
        type: 'tool.authorized',
        payload: expect.objectContaining({
          toolCallId: changed.toolCallId,
          fingerprint: plan.fingerprint,
        }),
      }),
    );
    expect(runCheck).toHaveBeenCalledTimes(3);
    s.done.open();
  });

  it('cancelling a check approval owner closes the request and rejects late approval', async () => {
    const plan: CheckPlan = {
      commandId: 'types',
      name: 'Types',
      argv: ['node', 'check.mjs'],
      timeoutMs: 10000,
      configRevision: 1,
      fingerprint: 'e'.repeat(64),
      tree: 'f'.repeat(40),
    };
    const runCheck = vi.fn(async () => {
      throw new Error('must not execute');
    });
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['run_check'],
      projectTools: {
        projectId: 'default',
        revision: 1,
        hash: 'c'.repeat(64),
        checkIds: ['types'],
        lspServerIds: [],
      },
    };
    const s = setup(true, selected, {
      permissionMode: 'accept_checks',
      files: {
        available: () => true,
        execute: async () => ({}),
        planCheck: async () => plan,
        runCheck,
      },
    });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [{ ...descriptor, name: 'run_check', source: 'corral', sideEffect: 'external' }],
      diagnostics: [],
    });
    const auth = await s.host().authorizeTool({ name: 'run_check', args: { commandId: 'types' } });
    expect(auth.ok).toBe(true);
    const pending = s.host().executeTool(auth.toolCallId);
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    const event = s.events().find((e) => e.type === 'approval.requested');
    if (!event || event.type !== 'approval.requested') throw new Error('missing approval');
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.input().runId,
      commandId: 'cancel_owner',
      type: 'cancel',
      payload: { scope: { kind: 'execution', executionId: s.input().executionId }, reason: 'stop' },
    });
    expect((await pending).ok).toBe(false);
    expect(runCheck).not.toHaveBeenCalled();
    expect(
      s.coordinator.getSnapshot(s.input().runId).projection.approvals[event.payload.approvalId]
        ?.status,
    ).not.toBe('pending');
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        runId: s.input().runId,
        commandId: 'late_approve',
        type: 'resolve_approval',
        expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
          .controlRevision,
        payload: {
          approvalId: event.payload.approvalId,
          decision: 'approve',
          subjectVersionId: event.payload.subjectVersionIds[0] ?? '',
        },
      }).status,
    ).toBe('rejected');
    s.done.open();
  });
  it('an admitted native effect can finish during pause without admitting another call', async () => {
    const s = await loaded();
    const args = { text: 'approved' };
    const auth = await s.host().authorizeTool({ name: 'echo', args });
    await s.host().beginNativeTool!(auth.toolCallId, hash(args));
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.input().runId,
      commandId: 'pause_native',
      type: 'pause',
      payload: { scope: 'run' },
    });
    await expect(s.host().finishNativeTool!(auth.toolCallId, 'succeeded')).resolves.toBeUndefined();
    expect(
      s
        .events()
        .filter(
          (event) => event.type === 'tool.finished' && event.payload.toolCallId === auth.toolCallId,
        ),
    ).toHaveLength(1);
    expect(s.coordinator.getSnapshot(s.input().runId).projection.status).not.toBe('running');
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.input().runId,
      commandId: 'stop_native',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'done' },
    });
    s.done.open();
  });
  it('Pi edit/write aliases retain agent file permissions and cannot modify skill resources', async () => {
    const execute = vi.fn(async () => ({ path: 'a.txt', sha256: 'a'.repeat(64) }));
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['edit', 'write'],
    };
    const s = setup(true, selected, { files: { available: () => true, execute }, fileTools: true });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: ['edit', 'write'].map((name) => ({
        ...descriptor,
        source: 'corral',
        name,
        sideEffect: 'workspace',
      })),
      diagnostics: [],
    });
    expect(
      await s.host().invokeTool({
        name: 'edit',
        args: { path: 'a.txt', edits: [{ oldText: 'one', newText: 'two' }] },
      }),
    ).toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'edit', executionId: s.input().executionId }),
      expect.anything(),
      expect.any(Function),
    );
    expect(
      await s.host().authorizeTool({
        name: 'write',
        args: { path: 'skills/writing/SKILL.md', content: 'overwrite' },
      }),
    ).toMatchObject({ ok: false });
    expect(
      await s.host().authorizeTool({ name: 'edit', args: { path: 'a.txt', edits: [] } }),
    ).toMatchObject({ ok: false });
    const denied = setup(true, selected, { files: { available: () => true, execute } });
    await denied.started.wait();
    await denied.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [{ ...descriptor, source: 'corral', name: 'write', sideEffect: 'workspace' }],
      diagnostics: [],
    });
    expect(
      await denied
        .host()
        .authorizeTool({ name: 'write', args: { path: 'a.txt', content: 'overwrite' } }),
    ).toMatchObject({ ok: false });
    s.done.open();
    denied.done.open();
  });
  it('ending an execution closes its outstanding dialog before another attempt can answer', async () => {
    const s = await loaded();
    const answer = s.host().requestExtensionUi!({
      kind: 'input',
      title: 'Name',
      placeholder: '',
      timeoutMs: 1000,
    });
    s.done.open();
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'execution.settled')).toBe(true),
    );
    expect(s.events().filter((e) => e.type === 'extension.ui_expired')).toMatchObject([
      { payload: { reason: 'execution_ended' } },
    ]);
    expect(await answer).toEqual({ status: 'cancelled' });
  });
  it('UI answers match the execution attempt and command replay is idempotent; bodies stay in private records', async () => {
    const s = await loaded();
    const answer = s.host().requestExtensionUi!({
      kind: 'select',
      title: 'Private question',
      options: ['One', 'Two'],
      timeoutMs: 1000,
    });
    const event = s.events().find((e) => e.type === 'extension.ui_requested');
    if (!event || event.type !== 'extension.ui_requested') throw new Error('request missing');
    expect(JSON.stringify(s.events())).not.toContain('Private question');
    expect(s.store.getArtifactText(s.input().runId, event.payload.bodyRef)).toContain(
      'Private question',
    );
    const command = {
      schemaVersion: '0.1' as const,
      commandId: 'answer',
      runId: s.input().runId,
      expectedControlRevision: 0,
      type: 'answer_extension_ui' as const,
      payload: {
        requestId: event.payload.requestId,
        executionId: s.input().executionId,
        attemptNo: s.input().attemptNo,
        value: 'One',
      },
    };
    expect(
      s.coordinator.submit({
        ...command,
        commandId: 'wrong_attempt',
        payload: { ...command.payload, attemptNo: 999 },
      }).status,
    ).toBe('rejected');
    expect(
      s.coordinator.submit({
        ...command,
        commandId: 'wrong_option',
        payload: { ...command.payload, value: 'Other' },
      }).status,
    ).toBe('rejected');
    expect(
      s.coordinator.submit({ ...command, commandId: 'wrong_revision', expectedControlRevision: 99 })
        .error?.code,
    ).toBe('STALE_CONTROL_REVISION');
    const receipt = s.coordinator.submit(command);
    expect(receipt.status).toBe('applied');
    expect(await answer).toEqual({ status: 'answered', value: 'One' });
    expect(s.coordinator.submit(command)).toEqual(receipt);
    expect(s.coordinator.submit({ ...command, commandId: 'late_answer' }).status).toBe('rejected');
    expect(s.events().filter((e) => e.type === 'extension.ui_answered')).toHaveLength(1);
    expect(() =>
      openRunArchive(exportRunArchive(s.store, s.input().runId, { privateTranscript: true })),
    ).not.toThrow();
    s.done.open();
  });

  it('UI timeouts and cancellation close the exact request and reject a late reply', async () => {
    const s = await loaded();
    const timed = s.host().requestExtensionUi!({
      kind: 'confirm',
      title: 'Continue?',
      message: 'Confirm.',
      timeoutMs: 100,
    });
    s.clock.advance(101);
    expect(await timed).toEqual({ status: 'expired' });
    const waiting = s.host().requestExtensionUi!({
      kind: 'input',
      title: 'Name',
      placeholder: '',
      timeoutMs: 1000,
    });
    const event = s.events().findLast((e) => e.type === 'extension.ui_requested');
    if (!event || event.type !== 'extension.ui_requested') throw new Error('request missing');
    s.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cancel_ui_run',
      runId: s.input().runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'cancel test' },
    });
    expect(await waiting).toEqual({ status: 'cancelled' });
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'late_ui',
        runId: s.input().runId,
        expectedControlRevision: 0,
        type: 'answer_extension_ui',
        payload: {
          requestId: event.payload.requestId,
          executionId: s.input().executionId,
          attemptNo: s.input().attemptNo,
          value: 'Too late',
        },
      }).status,
    ).toBe('rejected');
    expect(s.events().filter((e) => e.type === 'extension.ui_expired')).toHaveLength(2);
  });
  it('read uses the skill broker and cannot read an unbound skill or worktree without agent permission', async () => {
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      allowedTools: ['read'],
      resources: [
        {
          hash: 'c'.repeat(64),
          name: 'fixture',
          version: '1.0.0',
          kind: 'skill',
          required: true,
          entry: 'skills/writing/SKILL.md',
          skillName: 'writing',
          skillMode: 'auto',
        },
      ],
    };
    const s = setup(true, selected);
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [{ ...descriptor, name: 'read', source: 'corral' }],
      diagnostics: [],
    });
    const result = await s
      .host()
      .invokeTool({ name: 'read', args: { path: 'skills/writing/SKILL.md', offset: 2, limit: 1 } });
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.result).toMatchObject({ text: 'first\nsecond\nthird', sha256: 'e'.repeat(64) });
    for (const path of [
      'skills/other/SKILL.md',
      'skills/writing/../other',
      'source.ts',
      '/etc/passwd',
    ])
      expect((await s.host().authorizeTool({ name: 'read', args: { path } })).ok).toBe(false);
    const outOfRange = await s
      .host()
      .invokeTool({ name: 'read', args: { path: 'skills/writing/SKILL.md', offset: 20 } });
    expect(outOfRange.ok).toBe(false);
    s.done.open();
  });
  it('read measures offsets against the whole worktree file', async () => {
    const selected: EffectiveHarnessSnapshot = {
      ...snapshot,
      policy: 'strict',
      resources: [],
      allowedTools: ['read'],
    };
    const text = Array.from({ length: 600 }, (_, n) => `line ${n}`).join('\n');
    const execute = vi.fn(async () => ({ path: 'large.ts', text, sha256: 'e'.repeat(64) }));
    const s = setup(true, selected, { files: { available: () => true, execute }, fileTools: true });
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: selected.snapshotHash,
      tools: [{ ...descriptor, name: 'read', source: 'corral' }],
      diagnostics: [],
    });
    const inside = await s
      .host()
      .invokeTool({ name: 'read', args: { path: 'large.ts', offset: 550, limit: 10 } });
    expect(inside.ok).toBe(true);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'read', args: { path: 'large.ts', offset: 550, limit: 10 } }),
      expect.anything(),
      expect.any(Function),
    );
    const beyond = await s
      .host()
      .invokeTool({ name: 'read', args: { path: 'large.ts', offset: 601 } });
    expect(beyond.ok).toBe(false);
    s.done.open();
  });
  it('rejects an unresolved profile before creating a Run', () => {
    const s = setup(false);
    expect(s.result.runId).toBeNull();
    expect(s.result.receipt.status).toBe('rejected');
    expect(s.store.listRuns()).toEqual([]);
  });

  it('pins the snapshot, requires load acknowledgement and records each request with its budget reservation', async () => {
    const s = setup();
    await s.started.wait();
    expect(s.input().harness).toEqual(snapshot);
    expect(s.events().find((event) => event.type === 'run.started')?.payload).toMatchObject({
      harnesses: { main: snapshot },
    });
    await expect(s.host().prepareModelRequest(record)).rejects.toThrow(/harness/i);
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [descriptor],
      diagnostics: [],
    });
    const permit = await s.host().prepareModelRequest(record);
    expect(s.events().filter((e) => e.type === 'model.request_recorded')).toMatchObject([
      { payload: { modelCallId: permit.modelCallId, ...record } },
    ]);
    expect(s.events().filter((e) => e.type === 'model.request_prepared')).toHaveLength(1);
    const archived = openRunArchive(
      exportRunArchive(s.store, s.input().runId, { privateTranscript: true }),
    );
    expect(archived.visibility === 'private' && archived.snapshot.harnesses).toEqual({
      main: snapshot,
    });
    await expect(s.host().prepareModelRequest()).rejects.toThrow(/record/i);
    s.done.open();
  });

  it('native calls record unmanaged ownership and settle once', async () => {
    const s = await loaded();
    const args = { text: 'private body', path: '/private/path' };
    const auth = await s.host().authorizeTool({ name: 'echo', args });
    expect(auth.ok).toBe(true);
    await s.host().beginNativeTool!(auth.toolCallId, hash(args));
    await s.host().finishNativeTool!(auth.toolCallId, 'succeeded');
    await expect(s.host().finishNativeTool!(auth.toolCallId, 'succeeded')).rejects.toThrow();
    expect(s.events().filter((e) => e.type === 'tool.allowed')).toMatchObject([
      { payload: { policyVersion: 'role-allowlist@2' } },
    ]);
    expect(s.events().filter((e) => e.type === 'tool.started')).toMatchObject([
      { payload: { management: 'unmanaged_native' } },
    ]);
    expect(s.events().filter((e) => e.type === 'tool.finished')).toHaveLength(1);
    expect(JSON.stringify(s.events())).not.toContain('private body');
    expect(JSON.stringify(s.events())).not.toContain('/private/path');
    s.done.open();
  });

  it.each(['ask', 'deny'] as const)(
    'parallel spawn cannot silently collect results when await_tasks requires %s',
    async (action) => {
      const spawn: ToolDescriptor = { ...descriptor, name: 'spawn_subagents', source: 'corral' };
      const wait: ToolDescriptor = { ...spawn, name: 'await_tasks' };
      const s = harnessFixture(true, {
        ...snapshot,
        allowedTools: [spawn.name, wait.name],
        permissionPolicies: [
          {
            default: 'deny',
            rules: [
              { tool: spawn.name, action: 'allow', descriptorHash: hash(spawn) },
              { tool: wait.name, action },
            ],
          },
        ],
      });
      s.request.main.allowedCollaborationTools.push('spawn_subagents', 'await_tasks');
      s.coordinator.startRun(s.request);
      await s.started.wait();
      await s.host().reportHarness?.({
        ok: true,
        snapshotHash: snapshot.snapshotHash,
        tools: [spawn, wait],
        diagnostics: [],
      });
      const tasks = [{ brief: 'Read notes.' }];
      const combined = await s
        .host()
        .authorizeTool({ name: spawn.name, args: { mode: 'wait', tasks } });
      const background = await s.host().authorizeTool({ name: spawn.name, args: { tasks } });
      expect(combined).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
      expect(background.ok).toBe(action === 'ask');
      const parent = s.host();
      try {
        if (!background.ok) return;
        const spawned = await parent.executeTool(background.toolCallId);
        if (!spawned.ok || !parent.awaitDelegations) throw new Error('Delegation unavailable');
        const waiting = parent.invokeTool({
          name: wait.name,
          args: { taskIds: spawned.result.taskIds },
        });
        const approvals = () => s.events().filter((event) => event.type === 'approval.requested');
        await vi.waitFor(() => expect(approvals()).toHaveLength(1));
        const approval = approvals()[0]?.payload;
        const subjectVersionId = approval?.subjectVersionIds[0];
        if (!approval || !subjectVersionId) throw new Error('Missing approval');
        expect(
          s.coordinator.submit({
            schemaVersion: '0.1',
            commandId: 'decline_wait',
            type: 'resolve_approval',
            runId: s.input().runId,
            expectedControlRevision: 0,
            payload: { approvalId: approval.approvalId, subjectVersionId, decision: 'reject' },
          }).status,
        ).toBe('applied');
        expect((await waiting).ok).toBe(false);
        const reply = await finishReply(parent, 'The person declined.', record);
        if (!reply.finalTextModelCallId) throw new Error('Missing reply');
        let refused = false;
        const attempt = parent.awaitDelegations(reply.finalTextModelCallId).catch(() => {
          refused = true;
        });
        await vi.waitFor(() => expect(refused || approvals().length > 1).toBe(true));
        expect(approvals()).toHaveLength(1);
        await attempt;
      } finally {
        s.done.open();
      }
    },
  );

  it('the harness allowlist also restricts Corral tools the agent normally allows', async () => {
    const s = setup();
    await s.started.wait();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [descriptor, { ...descriptor, name: 'read_artifact', source: 'corral' }],
      diagnostics: [],
    });
    expect(
      (
        await s.host().authorizeTool({
          name: 'read_artifact',
          args: {
            artifactVersionId: s.input().inputs.find((part) => part.name === 'brief')!.sourceRef,
          },
        })
      ).ok,
    ).toBe(false);
    s.done.open();
  });

  it('changed arguments, duplicate starts and late reports cannot execute or settle again', async () => {
    const s = await loaded();
    const args = { text: 'approved' };
    const auth = await s.host().authorizeTool({ name: 'echo', args });
    args.text = 'mutated';
    await expect(s.host().beginNativeTool!(auth.toolCallId, hash(args))).rejects.toThrow();
    await s.host().beginNativeTool!(auth.toolCallId, hash({ text: 'approved' }));
    await expect(
      s.host().beginNativeTool!(auth.toolCallId, hash({ text: 'approved' })),
    ).rejects.toThrow();
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.result.runId!,
      commandId: 'cancel',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'stop' },
    });
    await expect(s.host().finishNativeTool!(auth.toolCallId, 'succeeded')).rejects.toThrow();
    expect(s.events().filter((e) => e.type === 'tool.finished')).toHaveLength(0);
    s.done.open();
  });

  it('rejects mismatched reports and foreign directive IDs; attaches only actual queued directives', async () => {
    const s = setup();
    await s.started.wait();
    await expect(
      s.host().reportHarness!({
        ok: true,
        snapshotHash: 'f'.repeat(64),
        tools: [],
        diagnostics: [],
      }),
    ).rejects.toThrow();
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [descriptor],
      diagnostics: [],
    });
    await expect(
      s.host().prepareModelRequest({ ...record, directiveIds: ['foreign'] }),
    ).rejects.toThrow();
    s.coordinator.submit({
      schemaVersion: '0.1',
      runId: s.result.runId!,
      commandId: 'steer',
      type: 'steer',
      payload: {
        targetExecutionId: s.input().executionId,
        text: 'Keep citations.',
        delivery: 'next_request',
      },
    });
    const queued = s.host().pendingDirectives!();
    expect(queued).toHaveLength(1);
    const first = await s.host().prepareModelRequest(record);
    expect(first.directives).toEqual([]);
    await s.host().observe({
      kind: 'model_completed',
      modelCallId: first.modelCallId,
      text: '',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const second = await s
      .host()
      .prepareModelRequest({ ...record, directiveIds: queued.map((d) => d.directiveId) });
    expect(second.directives).toEqual(queued);
    s.done.open();
  });
});

it('native permissions bind the final arguments and descriptor, deny wins, and a changed registration cannot use a grant', async () => {
  const selected: EffectiveHarnessSnapshot = {
    ...snapshot,
    permissionPolicies: [
      {
        default: 'ask',
        rules: [
          {
            tool: 'echo',
            action: 'allow',
            descriptorHash: hash(descriptor),
            arguments: { operation: 'read' },
          },
          { tool: 'echo', action: 'deny', arguments: { target: 'private' } },
        ],
      },
    ],
  };
  const s = setup(true, selected);
  expect(s.result.runId).not.toBeNull();
  await s.started.wait();
  await s.host().reportHarness!({
    ok: true,
    snapshotHash: selected.snapshotHash,
    tools: [descriptor],
    diagnostics: [],
  });
  try {
    expect(
      await s
        .host()
        .authorizeTool({ name: 'echo', args: { operation: 'read', target: 'private' } }),
    ).toMatchObject({ ok: false });
    const allowed = await s.host().authorizeTool({ name: 'echo', args: { operation: 'read' } });
    expect(allowed.ok).toBe(true);
    await s.host().beginNativeTool!(allowed.toolCallId, hash({ operation: 'read' }));
    await s.host().finishNativeTool!(allowed.toolCallId, 'succeeded');
    const proposal = {
      name: 'echo',
      args: { operation: 'send', content: 'Private approved content' },
    };
    const call = await s.host().authorizeTool(proposal);
    expect(call.ok).toBe(true);
    const begin = s.host().beginNativeTool!(call.toolCallId, hash(proposal.args)).then(
      () => 'began',
      () => 'refused',
    );
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    const event = s.events().find((e) => e.type === 'approval.requested');
    if (!event || event.type !== 'approval.requested') throw new Error('missing approval');
    expect(JSON.stringify(s.events())).not.toContain('Private approved content');
    expect(s.events().filter((e) => e.type === 'tool.started')).toHaveLength(1);
    await expect(s.host().beginNativeTool!(call.toolCallId, hash(proposal.args))).rejects.toThrow();
    await s.host().updateHarnessTools!({
      snapshotHash: selected.snapshotHash,
      expectedRevision: 1,
      tools: [{ ...descriptor, schemaHash: 'f'.repeat(64) }],
    });
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'grant',
        runId: s.input().runId,
        type: 'resolve_approval',
        expectedControlRevision: 0,
        payload: {
          approvalId: event.payload.approvalId,
          decision: 'approve',
          subjectVersionId: event.payload.subjectVersionIds[0]!,
        },
      }).status,
    ).toBe('applied');
    expect(await begin).toBe('refused');
    expect(s.events().filter((e) => e.type === 'tool.started')).toHaveLength(1);
  } finally {
    s.done.open();
  }
});

it('core tools enforce path boundaries and agent caps, then execute a granted call only once', async () => {
  const read: ToolDescriptor = { ...descriptor, name: 'read_file', source: 'corral' };
  const remove: ToolDescriptor = { ...read, name: 'delete_file' };
  const paths: unknown[] = [];
  const selected: EffectiveHarnessSnapshot = {
    ...snapshot,
    policy: 'strict',
    resources: [],
    allowedTools: ['read_file', 'delete_file'],
    permissionPolicies: [
      {
        default: 'ask',
        rules: [
          {
            tool: 'read_file',
            action: 'allow',
            descriptorHash: hash(read),
            path: { argument: 'path', prefix: 'src' },
          },
          { tool: 'read_file', action: 'deny', arguments: { path: 'src/private' } },
          { tool: 'delete_file', action: 'allow', descriptorHash: hash(remove) },
        ],
      },
    ],
  };
  const s = setup(true, selected, {
    fileTools: true,
    files: {
      available: () => true,
      execute: async (value, _cancel, dispatch) => {
        dispatch?.();
        paths.push(value.args.path);
        return { text: 'fixture' };
      },
    },
  });
  await s.started.wait();
  await s.host().reportHarness!({
    ok: true,
    snapshotHash: selected.snapshotHash,
    tools: [read, remove],
    diagnostics: [],
  });
  try {
    expect(
      await s.host().authorizeTool({ name: 'read_file', args: { path: 'src/private' } }),
    ).toMatchObject({ ok: false });
    expect(
      await s.host().authorizeTool({ name: 'delete_file', args: { path: 'src/file' } }),
    ).toMatchObject({ ok: false });
    expect(
      await s.host().invokeTool({ name: 'read_file', args: { path: 'src/file' } }),
    ).toMatchObject({ ok: true });
    const call = await s
      .host()
      .authorizeTool({ name: 'read_file', args: { path: 'src-other/file' } });
    const running = s.host().executeTool(call.toolCallId);
    await vi.waitFor(() =>
      expect(s.events().some((e) => e.type === 'approval.requested')).toBe(true),
    );
    expect(await s.host().executeTool(call.toolCallId)).toMatchObject({ ok: false });
    const event = s.events().find((e) => e.type === 'approval.requested');
    if (!event || event.type !== 'approval.requested') throw new Error('missing approval');
    expect(paths).toEqual(['src/file']);
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        commandId: 'grant_read',
        runId: s.input().runId,
        type: 'resolve_approval',
        expectedControlRevision: 0,
        payload: {
          approvalId: event.payload.approvalId,
          decision: 'approve',
          subjectVersionId: event.payload.subjectVersionIds[0]!,
        },
      }).status,
    ).toBe('applied');
    expect(await running).toMatchObject({ ok: true });
    expect(await s.host().executeTool(call.toolCallId)).toMatchObject({ ok: false });
    expect(paths).toEqual(['src/file', 'src-other/file']);
  } finally {
    s.done.open();
  }
});

it('a running run loses file tools at the next admission when the folder is no longer available', async () => {
  const read: ToolDescriptor = { ...descriptor, name: 'read_file', source: 'corral' };
  let open = true;
  const selected: EffectiveHarnessSnapshot = {
    ...snapshot,
    policy: 'strict',
    resources: [],
    allowedTools: ['read_file'],
    permissionPolicies: [
      {
        default: 'deny',
        rules: [{ tool: 'read_file', action: 'allow', descriptorHash: hash(read) }],
      },
    ],
  };
  const s = setup(true, selected, {
    fileTools: true,
    files: {
      available: () => open,
      execute: async () => ({ text: 'fixture' }),
    },
  });
  await s.started.wait();
  await s.host().reportHarness!({
    ok: true,
    snapshotHash: selected.snapshotHash,
    tools: [read],
    diagnostics: [],
  });
  try {
    expect(
      await s.host().authorizeTool({ name: 'read_file', args: { path: 'a.txt' } }),
    ).toMatchObject({ ok: true });
    open = false;
    expect(
      await s.host().authorizeTool({ name: 'read_file', args: { path: 'a.txt' } }),
    ).toMatchObject({ ok: false });
  } finally {
    s.done.open();
  }
});

it('review-only scope refuses native startup before an execution exists', () => {
  const s = setup(true, snapshot, { reviewOnly: true });
  expect(s.result.runId).toBeNull();
  expect(s.result.receipt.error?.code).toBe('CAPABILITY_DENIED');
  expect(s.coordinator.listRuns()).toHaveLength(0);
});

it('records a failed native completion once and keeps the worker completion protocol', async () => {
  const s = await loaded();
  const call = await s
    .host()
    .authorizeTool({ name: 'echo', args: { text: 'private native request' } });
  try {
    await s.host().beginNativeTool!(call.toolCallId, hash({ text: 'private native request' }));
    await expect(s.host().finishNativeTool!(call.toolCallId, 'failed')).resolves.toBeUndefined();
    await expect(s.host().finishNativeTool!(call.toolCallId, 'failed')).rejects.toThrow(
      'native call is closed',
    );
    expect(
      s
        .events()
        .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === call.toolCallId),
    ).toMatchObject([{ payload: { error: 'tool_failed', errorCode: 'CAPABILITY_DENIED' } }]);
  } finally {
    s.done.open();
  }
});

it.each(['stale', 'cancel', 'timeout', 'prepared_timeout'] as const)(
  'keeps the registered-check %s dispatch diagnostic out of its terminal reason',
  async (scenario) => {
    const plan: CheckPlan = {
      commandId: 'types',
      name: 'Types',
      argv: ['node', 'private/check.mjs'],
      timeoutMs: 10000,
      ...(scenario === 'prepared_timeout'
        ? {
            preparation: {
              method: 'pnpm_frozen' as const,
              inputDigest: 'b'.repeat(64),
              timeoutMs: 300000 as const,
            },
          }
        : {}),
      configRevision: 1,
      fingerprint: 'e'.repeat(64),
      tree: 'f'.repeat(40),
    };
    let aborted = () => false;
    const entered = new Gate(),
      release = new Gate();
    const s = setup(
      true,
      {
        ...snapshot,
        allowedTools: ['run_check'],
        projectTools: {
          projectId: 'default',
          revision: 1,
          hash: 'a'.repeat(64),
          checkIds: ['types'],
          lspServerIds: [],
        },
      },
      {
        permissionMode: 'auto',
        files: {
          available: () => true,
          execute: async () => ({}),
          planCheck: async () => plan,
          runCheck: async (input, _plan, _approved, _cancel, dispatch) => {
            aborted = () => _cancel.aborted;
            dispatch!();
            entered.open();
            await release.wait();
            if (scenario === 'stale')
              throw new ToolRefusal(
                'REVISION_CONFLICT',
                'check result moved from /private/check.mjs',
              );
            return {
              verificationId: 'verify_one',
              owner: {
                kind: 'execution',
                runId: input.runId,
                executionId: input.executionId,
                attemptNo: input.attemptNo,
                effectId: input.effectId,
              },
              sessionId: 'session_one',
              commandId: 'types',
              configRevision: 1,
              fingerprint: plan.fingerprint,
              tree: plan.tree,
              state: 'completed',
              verdict: 'pass',
              exitCode: 0,
              signal: null,
              timedOut: false,
              cleanupConfirmed: true,
              targetUnchanged: true,
              durationMs: 1,
              startedAt: '2026-10-18T00:00:00.000Z',
              endedAt: '2026-10-18T00:00:01.000Z',
              output: { text: 'ok', bytes: 2, hash: 'b'.repeat(64), truncated: false },
              stale: false,
            };
          },
        },
      },
    );
    try {
      await s.started.wait();
      await s.host().reportHarness!({
        ok: true,
        snapshotHash: snapshot.snapshotHash,
        tools: [{ ...descriptor, name: 'run_check', source: 'corral', sideEffect: 'external' }],
        diagnostics: [],
      });
      const pending = s.host().invokeTool({ name: 'run_check', args: { commandId: 'types' } });
      await entered.wait();
      if (scenario === 'cancel')
        s.coordinator.submit({
          schemaVersion: '0.1',
          commandId: 'cancel_result',
          runId: s.input().runId,
          type: 'cancel',
          payload: {
            scope: { kind: 'execution', executionId: s.input().executionId },
            reason: 'stop check',
          },
        });
      if (scenario === 'timeout') s.clock.advance(plan.timeoutMs + 120001);
      if (scenario === 'prepared_timeout') {
        s.clock.advance(plan.timeoutMs + 120001);
        expect(aborted()).toBe(false);
        s.clock.advance(300000);
        expect(aborted()).toBe(true);
      }
      release.open();
      const outcome = await pending;
      const code = scenario === 'stale' ? 'REVISION_CONFLICT' : 'TARGET_TERMINAL';
      expect(outcome).toMatchObject({
        ok: false,
        error: {
          code,
          message:
            scenario === 'stale' ? 'check result moved from /private/check.mjs' : 'scope cancelled',
        },
      });
      expect(
        s
          .events()
          .filter((e) => e.type === 'tool.finished' && e.payload.toolCallId === outcome.toolCallId),
      ).toMatchObject([
        {
          payload: {
            error:
              scenario === 'stale'
                ? 'tool_target_changed'
                : scenario === 'timeout' || scenario === 'prepared_timeout'
                  ? 'tool_timeout'
                  : 'tool_cancelled',
            errorCode: code,
          },
        },
      ]);
    } finally {
      release.open();
      s.done.open();
    }
  },
);

it('records one blocked native call when the person declines its named ask', async () => {
  const s = setup(true, {
    ...snapshot,
    permissionPolicies: [{ default: 'ask', rules: [{ tool: 'echo', action: 'ask' }] }],
  });
  expect(s.result.runId).toBeTruthy();
  await s.started.wait();
  try {
    await s.host().reportHarness!({
      ok: true,
      snapshotHash: snapshot.snapshotHash,
      tools: [descriptor],
      diagnostics: [],
    });
    const args = { text: 'private native input' };
    const proposal = await s.host().authorizeTool({ name: 'echo', args });
    expect(proposal.ok).toBe(true);
    const starting = s.host().beginNativeTool!(proposal.toolCallId, hash(args));
    const refused = expect(starting).rejects.toThrow('tool permission was not granted');
    const card = await vi.waitFor(
      () => {
        const card = s.events().find((e) => e.type === 'approval.requested');
        if (!card || card.type !== 'approval.requested')
          throw new Error('waiting for native approval');
        return card.payload;
      },
      { timeout: 10_000 },
    );
    expect(
      s.coordinator.submit({
        schemaVersion: '0.1',
        runId: s.input().runId,
        commandId: 'decline_native',
        type: 'resolve_approval',
        expectedControlRevision: s.coordinator.getSnapshot(s.input().runId).projection
          .controlRevision,
        payload: {
          approvalId: card.approvalId,
          subjectVersionId: card.subjectVersionIds[0]!,
          decision: 'reject',
        },
      }).status,
    ).toBe('applied');
    await refused;

    const facts = s
      .events()
      .filter((e) => 'toolCallId' in e.payload && e.payload.toolCallId === proposal.toolCallId);
    expect(facts.filter((e) => e.type === 'tool.blocked').map((e) => e.payload)).toEqual([
      {
        executionId: s.input().executionId,
        toolCallId: proposal.toolCallId,
        reason: 'approval_declined',
        errorCode: 'CAPABILITY_DENIED',
      },
    ]);
    expect(facts.filter((e) => ['tool.started', 'tool.authorized'].includes(e.type))).toHaveLength(
      0,
    );
    await expect(s.host().beginNativeTool!(proposal.toolCallId, hash(args))).rejects.toThrow();
  } finally {
    s.done.open();
  }
});

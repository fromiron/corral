import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type {
  AgentHost,
  AgentStartInput,
  RunEvent,
  ToolOutcome,
  ToolPermissionPolicy,
} from '@corral/contracts';
import {
  exportRunArchive,
  InProcessTransport,
  openRunArchive,
  waitForProjection,
} from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';
import * as owned from '../src/processes/owned-process.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

type Approval = Extract<RunEvent, { type: 'approval.requested' }>['payload'];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  try {
    for (const close of cleanups.splice(0).reverse()) await close();
  } finally {
    vi.restoreAllMocks();
  }
});

const line = 'echo conversation-fixture';
const scopes = ['once', 'conversation'];
async function fixture(folder: 'worktree' | 'direct' = 'worktree') {
  const root = mkdtempSync(join(tmpdir(), 'corral-conversation-grants-'));
  cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  execFileSync('git', [
    '-C',
    original,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@e',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  ]);
  const clock = new FakeClock();
  const ids = new SequentialIdFactory();
  const active = new Map<string, { host: AgentHost; input: AgentStartInput; release: Gate }>();
  const token = 'conversation-grants-test-0123456789abcdef';
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const server = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    port: 0,
    clock,
    ids,
    timers: clock,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: {
      ...fake.live,
      defaultProfiles: async () => FAKE_PROFILES,
      agents: () =>
        new ScriptedAgentAdapter({
          turns: 1,
          appendNotes: false,
          script: async (input, host) => {
            if (!input.harness) throw new Error('expected the registered tool harness');
            await host.reportHarness!({
              ok: true,
              snapshotHash: input.harness.snapshotHash,
              tools: input.harness.tools,
              diagnostics: [],
            });
            const release = new Gate();
            active.set(input.runId, { host, input, release });
            await release.wait();
            const artifact = await host.invokeTool({
              name: 'write_artifact',
              args: { text: 'Fixture result' },
            });
            if (!artifact.ok) throw new Error(artifact.error.code);
            const result = await host.invokeTool({
              name: 'submit_result',
              args: { artifactVersionIds: [artifact.result.artifactVersionId] },
            });
            if (!result.ok) throw new Error(result.error.code);
            return { outcome: 'succeeded' };
          },
        }),
    },
  });
  const db = openDatabase(join(root, 'workspace', '.corral', 'corral.db'));
  const store = new SqliteRunStore(db);
  const cancel = (runId: string) =>
    server.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'stop_' + runId,
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'test ended' },
    });
  cleanups.push(async () => {
    for (const [runId, turn] of active) {
      cancel(runId);
      turn.release.open();
    }
    await server.close();
    db.close();
  });
  const login = await fetch(server.url + '/api/v1/session', {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const authenticated: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const http = (path: string, method = 'GET', body?: unknown) =>
    authenticated(server.url + '/api/v1' + path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  const json = async (path: string, method = 'GET', body?: unknown) => {
    const response = await http(path, method, body);
    if (!response.ok) {
      const problem = await response.json();
      const code = problem.error?.code ?? problem.receipt?.error?.code;
      throw new Error(`${method} ${path} returned ${response.status} ${code}`);
    }
    return response.json();
  };
  const client = { baseUrl: server.url, fetch: authenticated };
  const repository = new RestCorralRepository(client);
  const workspaces = new WorkspacesApi(client);
  await workspaces.bind('default', original);
  await workspaces.configure('default', { trusted: true });
  const created = await repository.createSession({ projectId: 'default', title: 'Origin' });
  if (!created.ok) throw new Error(created.message);
  const sessionId = created.session.sessionId;
  if (folder === 'worktree') await workspaces.createWorktree(sessionId);
  let profileRevision = 0;
  const profile = async (permissionPolicy?: ToolPermissionPolicy) => {
    await json('/harness/profiles/grant_fixture', 'PUT', {
      expectedRevision: profileRevision,
      profile: {
        name: 'Fixture',
        policy: 'trusted-native',
        resources: [],
        startupCommands: [],
        allowedTools: ['run_command', 'write_artifact', 'submit_result'],
        ...(permissionPolicy ? { permissionPolicy } : {}),
      },
    });
    const definition = linearCorral(['writer'], 'grant_team_' + ++profileRevision);
    const role = definition.roles[0]!;
    role.allowedWorkTools.push('run_command');
    role.harness = { profileId: 'grant_fixture', revision: profileRevision };
    const saved = await repository.save({ definition, expectedDefinitionRevision: null });
    if (!saved.ok) throw new Error(saved.message);
    return { corralId: saved.record.corralId, definitionRevision: saved.record.definitionRevision };
  };
  let team = await profile();
  let serial = 0;
  const start = async (id = sessionId, extra: Record<string, unknown> = {}) => {
    const result = await json('/runs', 'POST', {
      schemaVersion: '0.1',
      commandId: 'start_' + ++serial,
      ...team,
      mode: 'live',
      sessionId: id,
      permissionMode: 'ask',
      ...extra,
    });
    return result.runId as string;
  };
  const transport = new InProcessTransport(server.coordinator);
  const finish = async (runId: string) => {
    active.get(runId)?.release.open();
    const done = await waitForProjection(transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(done.status).toBe('succeeded');
  };
  const events = (runId: string) => store.readEvents(runId, 0);
  const grants = (runId: string) =>
    events(runId).filter(
      (e): e is Extract<RunEvent, { type: 'tool.authorized' }> =>
        e.type === 'tool.authorized' && e.payload.target.tool === 'run_command',
    );
  const begin = async (runId: string, args: Record<string, unknown> = { command: line }) => {
    const turn = await vi.waitFor(() => {
      const turn = active.get(runId);
      if (!turn) throw new Error('writer has not reached the tool boundary');
      return turn;
    });
    const from = store.getRun(runId)!.projection.lastSeq;
    const result = turn.host.invokeTool({ name: 'run_command', args });
    let outcome: ToolOutcome | undefined;
    void result.then((value) => {
      outcome = value;
    });
    const decision = await vi.waitFor(() => {
      const pending = store.readEvents(runId, from).find((e) => e.type === 'approval.requested');
      if (pending?.type === 'approval.requested') return pending.payload;
      if (outcome) return null;
      throw new Error('waiting for an approval or dispatch');
    });
    return { card: decision, result };
  };
  const resolve = async (
    runId: string,
    card: Approval,
    scope: 'once' | 'conversation' | 'run',
    decision = 'approve',
  ) => {
    const response = await http('/runs/' + runId + '/commands', 'POST', {
      schemaVersion: '0.1',
      commandId: [card.approvalId, scope, decision].join('_'),
      runId,
      type: 'resolve_approval',
      expectedControlRevision: store.getRun(runId)!.projection.controlRevision,
      payload: {
        approvalId: card.approvalId,
        subjectVersionId: card.subjectVersionIds[0],
        decision,
        scope,
      },
    });
    return response.json();
  };
  const allow = async (runId: string) => {
    const { card, result } = await begin(runId);
    if (!card) {
      const outcome = await result;
      throw new Error(
        'expected an approval, received ' + (outcome.ok ? 'success' : outcome.error.code),
      );
    }
    const receipt = await resolve(runId, card, 'conversation');
    expect
      .soft(receipt.error?.code ?? receipt.status, 'conversation approval decision')
      .toBe('applied');
    if (receipt.error?.code === 'SCHEMA_INVALID') {
      expect((await resolve(runId, card, 'once')).status).toBe('applied');
    }
    expect(await result).toMatchObject({ ok: true });
    expect(grants(runId).map((e) => e.payload)).toMatchObject([
      { approvalId: card.approvalId, basis: { kind: 'approval' } },
    ]);
    return card;
  };
  const path = (id: string) => '/sessions/' + id + '/permission-grants';
  return {
    sessionId,
    root,
    server,
    http,
    json,
    workspaces,
    start,
    finish,
    events,
    grants,
    begin,
    resolve,
    allow,
    cancel,
    stop: async (runId: string) => {
      cancel(runId);
      await waitForProjection(transport, runId, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      );
      await vi.waitFor(() =>
        expect(
          db
            .prepare(
              "SELECT 1 FROM workspace_access WHERE owner_id=? AND state IN ('active','uncertain')",
            )
            .get(runId),
        ).toBeUndefined(),
      );
    },
    path,
    active,
    grantsIn: (id: string) => json(path(id)),
    archive: (id: string, privateTranscript: boolean) =>
      openRunArchive(exportRunArchive(store, id, { privateTranscript })),
    setPolicy: async (policy: ToolPermissionPolicy) => {
      team = await profile(policy);
    },
  };
}

it('M2 reuses the originating approval in the next Run after a mode change', async () => {
  const s = await fixture();
  const source = await s.start();
  const card = await s.allow(source);
  await s.finish(source);
  expect(
    await s.json('/sessions/' + s.sessionId + '/permission-mode', 'POST', {
      permissionMode: 'accept_edits',
      expectedRevision: 0,
    }),
  ).toMatchObject({ permissionMode: 'accept_edits' });
  const next = await s.start(s.sessionId, { permissionMode: undefined });
  expect(s.server.coordinator.getRunSnapshot(next)).toMatchObject({
    permissionMode: 'accept_edits',
    permissionModeSource: 'conversation',
  });
  const call = await s.begin(next);
  expect(call.card).toBeNull();
  expect(await call.result).toMatchObject({ ok: true });
  expect(s.grants(next).map((e) => e.payload)).toMatchObject([
    {
      executionId: s.active.get(next)!.input.executionId,
      attemptNo: 1,
      approvalId: card.approvalId,
      basis: { kind: 'conversation_grant', originRunId: source },
    },
  ]);
  const archived = s.archive(next, true);
  expect(archived.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'tool.authorized',
        payload: expect.objectContaining({
          approvalId: card.approvalId,
          basis: { kind: 'conversation_grant', originRunId: source },
        }),
      }),
    ]),
  );
  const publicRecord = s.archive(next, false);
  expect(publicRecord.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'tool.authorized',
        payload: expect.objectContaining({
          basis: { kind: 'conversation_grant', originRunId: expect.stringMatching(/^ref_/) },
        }),
      }),
    ]),
  );
  expect(card.tool).toMatchObject({ allowScopes: scopes });
  const origin = s.grants(source)[0]!.payload;
  const listed = await s.grantsIn(s.sessionId);
  expect(listed.grants).toEqual([
    {
      originRunId: source,
      approvalId: card.approvalId,
      fingerprint: card.tool?.grantFingerprint ?? card.tool?.fingerprint,
      target: origin.target,
      grantedAt: s.grants(source)[0]!.recordedAt,
    },
  ]);
  expect(JSON.stringify(listed)).not.toContain(line);
  expect(JSON.stringify(listed)).not.toContain(s.root);
});

it.each([
  'same-session fork',
  'destination fork',
  'request branch',
  'sub-session',
  'comparison sibling',
] as const)('M2 scopes approval reuse by the actual destination of a %s', async (kind) => {
  const s = await fixture();
  let owner = s.sessionId,
    destination = owner;
  if (kind === 'comparison sibling') {
    const { sides } = await s.json('/sessions/' + owner + '/compare-launch', 'POST', {
      commandId: 'compare_grants',
      prompt: 'Inspect the report.',
      modelProfiles: ['model-a', 'model-b'],
      mode: 'mock',
      permissionMode: 'ask',
    });
    [owner, destination] = sides.map((side: { sessionId: string }) => side.sessionId);
    for (const side of sides) await s.stop(side.runId);
  }
  const source = await s.start(owner);
  const card = await s.allow(source);
  await s.finish(source);
  let next: string;
  if (kind === 'same-session fork' || kind === 'destination fork') {
    next = await s.start(owner, {
      forkFrom: {
        runId: source,
        nodeId: 'writer',
        ...(kind === 'destination fork' ? { files: 'step_start', title: 'Fork' } : {}),
      },
    });
  } else if (kind === 'request branch') {
    const point = { sourceRunId: source, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    const branch = await s.workspaces.branchMessage({
      ...point,
      expectedHash: preview.hash,
      commandId: 'branch_grants',
      title: 'Branch',
    });
    if (!branch.runId) throw new Error('the branch did not start');
    next = branch.runId;
  } else {
    if (kind === 'sub-session')
      destination = (
        await s.json('/sessions/' + owner + '/sub-sessions', 'POST', {
          commandId: 'sub_grants',
          title: 'Child',
        })
      ).sessionId;
    next = await s.start(destination);
  }
  const turn = await vi.waitFor(() => {
    const turn = s.active.get(next);
    if (!turn) throw new Error('waiting for the derived Run');
    return turn;
  });
  const same = kind === 'same-session fork';
  expect(turn.input.sessionId === owner).toBe(same);
  const call = await s.begin(next);
  if (same) {
    expect(call.card).toBeNull();
    expect(await call.result).toMatchObject({ ok: true });
    expect(s.grants(next).map((e) => e.payload)).toMatchObject([
      { approvalId: card.approvalId, basis: { kind: 'conversation_grant', originRunId: source } },
    ]);
  } else {
    expect(await s.grantsIn(turn.input.sessionId!)).toEqual({ grants: [] });
    expect(call.card?.tool).toMatchObject({ allowScopes: scopes });
    expect(s.grants(next)).toHaveLength(0);
  }
});

it.each(['final arguments', 'folder generation', 'policy revision'] as const)(
  'M2 requires a new approval after a change to %s',
  async (change) => {
    const s = await fixture();
    const source = await s.start();
    await s.allow(source);
    await s.finish(source);
    if (change === 'folder generation') {
      await s.workspaces.removeWorktree(s.sessionId);
      await s.workspaces.createWorktree(s.sessionId);
    }
    if (change === 'policy revision') await s.setPolicy({ default: 'ask', rules: [] });
    const next = await s.start();
    const call = await s.begin(next, {
      command: change === 'final arguments' ? 'echo different' : line,
    });
    expect(call.card?.tool).toMatchObject({ allowScopes: scopes });
    expect(s.grants(next)).toHaveLength(0);
    if (change !== 'final arguments') expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
  },
);

it('M2 lists and revokes only the owning conversation grant and asks again', async () => {
  const s = await fixture();
  const source = await s.start();
  const card = await s.allow(source);
  await s.finish(source);
  const other = await s.json('/sessions/' + s.sessionId + '/sub-sessions', 'POST', {
    commandId: 'other_grants',
    title: 'Other',
  });
  const key = '/' + source + '/' + card.approvalId;
  const foreign = await s.http(s.path(other.sessionId) + key, 'DELETE');
  expect([foreign.status, (await foreign.json()).error.code]).toEqual([404, 'TARGET_NOT_FOUND']);
  expect((await s.grantsIn(s.sessionId)).grants).toHaveLength(1);
  const revoke = () => s.http(s.path(s.sessionId) + key, 'DELETE');
  expect((await revoke()).status).toBe(204);
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
  const next = await s.start();
  const replacement = await s.allow(next);
  expect(replacement.approvalId).not.toBe(card.approvalId);
  expect((await revoke()).status).toBe(204);
  expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
    { originRunId: next, approvalId: replacement.approvalId },
  ]);
  expect(s.grants(source)[0]?.payload).toMatchObject({
    approvalId: card.approvalId,
    basis: { kind: 'approval' },
  });
});

it('M2 advertises once only for a named ask and rejects the conversation scope', async () => {
  const s = await fixture();
  await s.setPolicy({ default: 'ask', rules: [{ tool: 'run_command', action: 'ask' }] });
  const runId = await s.start(s.sessionId, { permissionMode: 'auto' });
  const { card } = await s.begin(runId);
  expect(card?.tool).toMatchObject({ allowScopes: ['once'] });
  expect((await s.resolve(runId, card!, 'conversation')).error.code).toBe('SCHEMA_INVALID');
  expect(s.grants(runId)).toHaveLength(0);
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
});

it('M2 keeps a secret request one-use even with a conversation grant for its command', async () => {
  const s = await fixture();
  const source = await s.start();
  await s.allow(source);
  await s.finish(source);
  const next = await s.start();
  const { card } = await s.begin(next, {
    command: line,
    requiredSecretEnvVars: ['TEST_SLOT'],
    reason: 'Fixture',
  });
  expect(card?.tool).toMatchObject({ purpose: 'secret', allowScopes: ['once'] });
  expect((await s.resolve(next, card!, 'conversation')).error.code).toBe('CAPABILITY_DENIED');
  const request = card!.secretRequest!;
  await s.json('/runs/' + next + '/secret-responses', 'POST', {
    commandId: 'no_secret',
    requestId: request.requestId,
    expectedRevision: request.revision,
    decision: 'decline',
  });
  expect(s.grants(next)).toHaveLength(0);
  expect((await s.grantsIn(s.sessionId)).grants).toHaveLength(1);
});

it.each(['mint', 'reuse'] as const)(
  'M2 a cancelled attempt cannot %s authority at dispatch',
  async (operation) => {
    const s = await fixture();
    const source = await s.start();
    if (operation === 'reuse') {
      await s.allow(source);
      await s.finish(source);
    }
    const next = operation === 'mint' ? source : await s.start();
    const release = new Gate(),
      returned = new Gate();
    const spawn = vi.spyOn(owned, 'spawnOwnedProcess');
    const launch = WorkspaceService.prototype.runCommand;
    vi.spyOn(WorkspaceService.prototype, 'runCommand').mockImplementation(async function (
      this: WorkspaceService,
      ...args
    ) {
      await release.wait();
      try {
        return await launch.apply(this, args);
      } finally {
        returned.open();
      }
    });
    try {
      await vi.waitFor(() => expect(s.active.has(next)).toBe(true));
      const turn = s.active.get(next)!;
      const result = turn.host.invokeTool({ name: 'run_command', args: { command: line } });
      if (operation === 'mint') {
        const card = await vi.waitFor(() => {
          const card = s.events(next).find((e) => e.type === 'approval.requested');
          if (!card || card.type !== 'approval.requested')
            throw new Error('waiting for the decision');
          return card.payload;
        });
        const receipt = await s.resolve(next, card, 'conversation');
        expect(receipt.error?.code ?? receipt.status, 'conversation approval decision').toBe(
          'applied',
        );
      }
      const boundary = await vi.waitFor(() => {
        if (release.waiting) return 'dispatch';
        if (operation === 'reuse' && s.events(next).some((e) => e.type === 'approval.requested'))
          return 'approval';
        throw new Error('waiting for the dispatch decision');
      });
      expect(boundary).toBe('dispatch');
      const before = await s.grantsIn(s.sessionId);
      expect(before.grants).toHaveLength(operation === 'mint' ? 0 : 1);
      s.cancel(next);
      release.open();
      expect((await result).ok).toBe(false);
      await returned.wait();
      expect(spawn).not.toHaveBeenCalled();
      expect(s.grants(next)).toHaveLength(0);
      expect(await s.grantsIn(s.sessionId)).toEqual(before);
    } finally {
      release.open();
    }
  },
);

it('M2 exposes an authenticated empty grant list and rejects the retired run decision', async () => {
  const s = await fixture();
  const runId = await s.start();
  const { card } = await s.begin(runId);
  if (!card) throw new Error('missing mode approval');
  const decision = await s.resolve(runId, card, 'run');
  expect.soft(decision.error?.code ?? decision.status).toBe('SCHEMA_INVALID');
  const listed = await s.http(s.path(s.sessionId));
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({ grants: [] });
  const missing = await s.http(s.path('absent'));
  expect([missing.status, (await missing.json()).error.code]).toEqual([404, 'TARGET_NOT_FOUND']);
});

it('M2 records a distinct restore point for a delivered request in an active direct Run', async () => {
  const s = await fixture('direct');
  const runId = await s.start(s.sessionId, { permissionMode: 'auto' });
  const first = await s.begin(runId, { command: 'echo first > result.txt' });
  expect(first.card).toBeNull();
  expect((await first.result).ok).toBe(true);
  const turn = s.active.get(runId)!;
  const command = {
    schemaVersion: '0.1',
    commandId: 'join_request',
    runId,
    type: 'steer',
    payload: {
      targetExecutionId: turn.input.executionId,
      text: 'Update the result.',
      delivery: 'next_request',
    },
  };
  const receipt = await s.json('/runs/' + runId + '/commands', 'POST', command);
  expect(receipt.status).toBe('queued');
  const accepted = s
    .events(runId)
    .find((e) => e.type === 'directive.accepted' && e.commandId === command.commandId);
  if (accepted?.type !== 'directive.accepted') throw new Error('missing accepted request');
  const directiveId = accepted.payload.directiveId;
  const permit = await turn.host.prepareModelRequest({
    purpose: 'turn',
    directiveIds: [directiveId],
    contextHash: 'a'.repeat(64),
    contextBytes: 20,
    sections: [],
  });
  await turn.host.modelRequestDispatched?.(permit.modelCallId);
  await turn.host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'Proceed.',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const event = s
    .events(runId)
    .find((e) => e.type === 'directive.dispatched' && e.payload.directiveId === directiveId);
  expect(event).toBeDefined();
  const second = await s.begin(runId, { command: 'echo second > result.txt' });
  expect(second.card).toBeNull();
  expect((await second.result).ok).toBe(true);
  await s.json('/runs/' + runId + '/commands', 'POST', command);
  const list = await s.workspaces.checkpoints(s.sessionId);
  const points = list.checkpoints.filter((c) => c.target === 'original' && c.runId === runId);
  expect(points.map((c) => [c.kind, c.runSeq, c.state]).sort()).toEqual([
    ['before_request', event!.runSeq, 'ready'],
    ['before_run', 0, 'ready'],
  ]);
  expect(new Set(points.map((c) => c.checkpointId)).size).toBe(2);
});

it('M2 rejects a late conversation decision from a closed attempt', async () => {
  const s = await fixture();
  const runId = await s.start();
  const { card, result } = await s.begin(runId);
  if (!card) throw new Error('missing approval before cancellation');
  s.cancel(runId);
  await result;
  const late = await s.resolve(runId, card, 'conversation');
  expect(late.error?.code).toBe('APPROVAL_STALE');
  expect(s.grants(runId)).toHaveLength(0);
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
});

it('M2 a later deny blocks a previously approved command without a new grant', async () => {
  const s = await fixture();
  const source = await s.start();
  await s.allow(source);
  await s.finish(source);
  await s.setPolicy({ default: 'ask', rules: [{ tool: 'run_command', action: 'deny' }] });
  const next = await s.start();
  const call = await s.begin(next);
  expect(call.card).toBeNull();
  expect(await call.result).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
  expect(s.grants(next)).toHaveLength(0);
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
});

it('M2 rechecks revocation after lookup and before the command dispatches', async () => {
  const s = await fixture();
  const source = await s.start();
  const card = await s.allow(source);
  await s.finish(source);
  const next = await s.start();
  const release = new Gate();
  const spawn = vi.spyOn(owned, 'spawnOwnedProcess');
  const launch = WorkspaceService.prototype.runCommand;
  vi.spyOn(WorkspaceService.prototype, 'runCommand').mockImplementation(async function (
    this: WorkspaceService,
    ...args
  ) {
    await release.wait();
    return launch.apply(this, args);
  });
  try {
    await vi.waitFor(() => expect(s.active.has(next)).toBe(true));
    const turn = s.active.get(next)!;
    const result = turn.host.invokeTool({ name: 'run_command', args: { command: line } });
    const boundary = await vi.waitFor(() => {
      if (release.waiting) return 'dispatch';
      if (s.events(next).some((e) => e.type === 'approval.requested')) return 'approval';
      throw new Error('waiting for the dispatch decision');
    });
    expect(boundary).toBe('dispatch');
    expect(
      (await s.http(s.path(s.sessionId) + '/' + source + '/' + card.approvalId, 'DELETE')).status,
    ).toBe(204);
    release.open();
    let outcome: ToolOutcome | undefined;
    void result.then((value) => {
      outcome = value;
    });
    await vi.waitFor(() => {
      const asked = s.events(next).some((e) => e.type === 'approval.requested');
      expect(asked || outcome?.ok === false).toBe(true);
    });
    expect(s.grants(next)).toHaveLength(0);
    expect(spawn).not.toHaveBeenCalled();
    expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
  } finally {
    release.open();
  }
});

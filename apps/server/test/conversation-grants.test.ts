import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staticToolDescriptors } from '@corral/adapter-pi';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import type {
  AgentHost,
  AgentStartInput,
  RunEvent,
  ToolOutcome,
  ToolPermissionPolicy,
} from '@corral/contracts';
import { canonicalJson } from '@corral/contracts';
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
import { describeTool } from '../../../packages/adapter-pi/src/static-tools.ts';
import { parametersOf } from '../../../packages/adapter-pi/src/worker-tools.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { startCorralServer } from '../src/index.ts';
import * as owned from '../src/processes/owned-process.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';
import { oauthFixture } from './fixtures/mcp-oauth.ts';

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
async function fixture(
  harnessPolicy: 'strict' | 'trusted-native' = 'trusted-native',
  folder: 'worktree' | 'direct' = 'worktree',
  selected?: { checkIds?: string[]; lspServerIds?: string[] },
) {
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
  const open = (port = 0) =>
    startCorralServer({
      workspace: join(root, 'workspace'),
      worktreeRoot: join(root, 'copies'),
      port,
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
              if (input.harness)
                await host.reportHarness!({
                  ok: true,
                  snapshotHash: input.harness.snapshotHash,
                  tools: [
                    ...input.harness.tools,
                    ...(input.capabilities.delegateTo.length &&
                    input.harness.allowedTools.includes('spawn_subagents')
                      ? [
                          describeTool(
                            {
                              name: 'spawn_subagents',
                              parameters: parametersOf('spawn_subagents', input.capabilities),
                            },
                            'corral',
                          ),
                        ]
                      : []),
                  ],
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
  let server = await open();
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
  const signIn = () =>
    fetch(server.url + '/api/v1/session', {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ token }),
    });
  let login = await signIn();
  const authenticated: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('connection', 'close');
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
        policy: harnessPolicy,
        resources: [],
        startupCommands: [],
        allowedTools: [
          'run_command',
          'read_file',
          'write_file',
          'write_artifact',
          'submit_result',
          ...(selected?.checkIds ? ['run_check'] : []),
          ...(selected?.lspServerIds ? ['lsp_query'] : []),
        ],
        ...selected,
        ...(permissionPolicy ? { permissionPolicy } : {}),
      },
    });
    const definition = linearCorral(['writer'], 'grant_team_' + ++profileRevision);
    const role = definition.roles[0]!;
    role.allowedWorkTools.push('run_command', 'read_file', 'write_file');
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
  const transport = () => new InProcessTransport(server.coordinator);
  const finish = async (runId: string) => {
    active.get(runId)?.release.open();
    const done = await waitForProjection(transport(), runId, (p) =>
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
  const begin = async (
    runId: string,
    args: Record<string, unknown> = { command: line },
    name = 'run_command',
  ) => {
    const turn = await vi.waitFor(() => {
      const turn = active.get(runId);
      if (!turn) throw new Error('writer has not reached the tool boundary');
      return turn;
    });
    const from = store.getRun(runId)!.projection.lastSeq;
    const result = turn.host.invokeTool({ name, args });
    let finished = false;
    const finish = () => {
      finished = true;
    };
    void result.then(finish, finish);
    const decision = await vi.waitFor(
      () => {
        const pending = store.readEvents(runId, from).find((e) => e.type === 'approval.requested');
        if (pending?.type === 'approval.requested') return pending.payload;
        if (finished) return null;
        throw new Error('waiting for an approval or dispatch');
      },
      { timeout: 10_000 },
    );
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
    expect(receipt.error?.code ?? receipt.status).toBe('applied');
    expect(await result).toMatchObject({ ok: true });
    expect(
      grants(runId)
        .filter((e) => e.payload.toolCallId === card.tool?.toolCallId)
        .map((e) => e.payload),
    ).toMatchObject([{ approvalId: card.approvalId, basis: { kind: 'approval' } }]);
    return card;
  };
  const path = (id: string) => '/sessions/' + id + '/permission-grants';
  return {
    sessionId,
    root,
    get corralId() {
      return team.corralId;
    },
    get server() {
      return server;
    },
    db,
    original,
    reopen: async () => {
      const port = Number(new URL(server.url).port);
      await server.close();
      active.clear();
      server = await open(port);
      login = await signIn();
    },
    http,
    json,
    repository,
    team,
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
      await waitForProjection(transport(), runId, (p) =>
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

it.each(['legacy', 'auto'])(
  'keeps a managed credential-file write at the one-use approval in %s mode',
  async (permissionMode) => {
    const s = await fixture();
    const run = await s.start(s.sessionId, { permissionMode });
    const dispatch = vi
      .spyOn(WorkspaceService.prototype, 'execute')
      .mockRejectedValue(new Error('unapproved dispatch'));
    const { card, result } = await s.begin(
      run,
      { path: '.env.example', text: 'fixture' },
      'write_file',
    );
    expect(card?.tool?.allowScopes).toEqual(['once']);
    if (!card) throw new Error('expected protected file approval');
    await s.resolve(run, card, 'once', 'reject');
    expect(await result).toMatchObject({ ok: false });
    expect(dispatch).not.toHaveBeenCalled();
    expect(s.events(run).filter((event) => event.type === 'tool.authorized')).toEqual([]);
    dispatch.mockRestore();
    const confirmed = await s.begin(run, { path: '.env.example', text: 'fixture' }, 'write_file');
    if (!confirmed.card) throw new Error('expected a new single-use approval');
    await s.resolve(run, confirmed.card, 'once');
    expect(await confirmed.result).toMatchObject({ ok: true });
    const copy = await s.workspaces.worktree(s.sessionId);
    if (!copy) throw new Error('expected the active copy');
    expect(
      readFileSync(join(s.root, 'copies', copy.bindingId, s.sessionId, '.env.example'), 'utf8'),
    ).toBe('fixture');
  },
);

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
      summary: line,
      grantedAt: s.grants(source)[0]!.recordedAt,
    },
  ]);
  expect(JSON.stringify(origin.target)).not.toContain(line);
  expect(JSON.stringify(publicRecord.events)).not.toContain(line);
  expect(JSON.stringify(listed)).not.toContain(s.root);
}, 90000);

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
      const plan = await s.workspaces.removalPlan(s.sessionId);
      await s.workspaces.removeWorktree(
        s.sessionId,
        plan.copyGeneration,
        plan.lossConfirmation ?? undefined,
      );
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

it('requires fresh approval even in auto for the local Git identity and keeps the ordinary shell isolated', async () => {
  const s = await fixture();
  const run = await s.start(s.sessionId, { permissionMode: 'auto' });
  const home = join(s.root, 'git-home');
  mkdirSync(home);
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n  name = Local Author\n  email = local@example.test\n',
  );
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('XDG_CONFIG_HOME', home);
  try {
    const request = { command: 'git', gitArgs: ['var', 'GIT_AUTHOR_IDENT'] };
    const first = await s.begin(run, request);
    assert(first.card);
    expect(first.card.tool).toMatchObject({ purpose: 'tool', allowScopes: ['once'] });
    expect(first.card.secretRequest).toBeUndefined();
    expect((await s.resolve(run, first.card, 'conversation')).error.code).toBe('SCHEMA_INVALID');
    expect(s.grants(run)).toHaveLength(0);
    await s.resolve(run, first.card, 'once');
    expect(await first.result).toMatchObject({
      ok: true,
      result: { exitCode: 0, output: { text: expect.stringContaining('Local Author') } },
    });
    const second = await s.begin(run, request);
    assert(second.card);
    expect(second.card.tool?.allowScopes).toEqual(['once']);
    expect(second.card.approvalId).not.toBe(first.card.approvalId);
    await s.resolve(run, second.card, 'once', 'reject');
    expect(await second.result).toMatchObject({ ok: false });
    expect(s.grants(run)).toHaveLength(1);
    expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
    const ordinary = await s.begin(run, { command: 'git config --global user.name' });
    expect(ordinary.card).toBeNull();
    expect(JSON.stringify(await ordinary.result)).not.toContain('Local Author');
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(process.platform === 'win32')(
  'uses the existing gh login for one direct invocation, with literal arguments and no token prompt',
  async () => {
    const s = await fixture();
    const run = await s.start(s.sessionId, { permissionMode: 'auto' });
    const bin = join(s.root, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'gh'),
      [
        '#!/bin/sh',
        'test "$GH_CONFIG_DIR" = "$HOME/config-gh" && test "$GH_PROMPT_DISABLED" = 1 || exit 3',
        'test -z "$OPENAI_API_KEY$GITHUB_TOKEN$GH_TOKEN" || exit 4',
        'printf "%s\\n" "$@"',
      ].join('\n'),
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', bin + ':' + process.env.PATH);
    vi.stubEnv('HOME', s.root);
    vi.stubEnv('GH_CONFIG_DIR', join(s.root, 'config-gh'));
    vi.stubEnv('OPENAI_API_KEY', 'not-a-real-key');
    vi.stubEnv('GH_TOKEN', 'not-a-real-token');
    try {
      const args = ['pr', 'create', '--base', 'develop', '--title', 'Fix $(echo changed)'];
      const call = await s.begin(run, { command: 'gh', gitArgs: args });
      assert(call.card);
      expect(call.card.tool).toMatchObject({ purpose: 'tool', allowScopes: ['once'] });
      await s.resolve(run, call.card, 'once');
      expect(await call.result).toMatchObject({
        ok: true,
        result: { exitCode: 0, output: { text: expect.stringContaining(args.join('\n')) } },
      });
      for (const gitArgs of [
        ['auth', 'status'],
        ['api', 'user', '--jq', '.login'],
      ]) {
        const inquiry = await s.begin(run, { command: 'gh', gitArgs });
        assert(inquiry.card);
        expect(inquiry.card.tool).toMatchObject({ purpose: 'tool', allowScopes: ['once'] });
        await s.resolve(run, inquiry.card, 'once');
        expect(await inquiry.result).toMatchObject({
          ok: true,
          result: { exitCode: 0, output: { text: expect.stringContaining(gitArgs.join('\n')) } },
        });
      }
      const moved = await s.begin(run, { command: 'gh', gitArgs: ['repo', 'view'] });
      assert(moved.card);
      vi.stubEnv('GH_CONFIG_DIR', join(s.root, 'different-account'));
      await s.resolve(run, moved.card, 'once');
      expect(await moved.result).toMatchObject({ ok: false });
      expect(s.grants(run)).toHaveLength(3);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it('refuses GitHub token prompts for gh and unsupported uses of the login before asking or running', async () => {
  const s = await fixture();
  const run = await s.start(s.sessionId, { permissionMode: 'auto' });
  for (const request of [
    { command: 'gh repo view && gh pr list', requiredSecretEnvVars: ['GH_TOKEN'] },
    { command: 'git push', requiredSecretEnvVars: ['GITHUB_TOKEN'] },
    { command: 'gh', gitArgs: ['auth', 'token'] },
    { command: 'gh', gitArgs: ['auth', 'status', '--show-token'] },
    { command: 'gh', gitArgs: ['api', 'user', '--jq', '.login', '--method', 'PATCH'] },
    { command: 'gh', gitArgs: ['pr', 'create', '--fill'] },
    { command: 'git', gitArgs: ['credential', 'fill'] },
    { command: 'git', gitArgs: ['push'], mode: 'service' },
    { command: 'git', gitArgs: ['push'], requiredSecretEnvVars: ['EXAMPLE'] },
    { command: 'sh', gitArgs: ['-c', 'echo wrong'] },
  ]) {
    const call = await s.begin(run, request);
    expect(call.card).toBeNull();
    expect(await call.result).toMatchObject({ ok: false });
  }
  expect(s.grants(run)).toHaveLength(0);
});

it('M2 keeps a secret request one-use even with a conversation grant for its command', async () => {
  const s = await fixture();
  const source = await s.start();
  await s.allow(source);
  await s.finish(source);
  const next = await s.start();
  const { card, result } = await s.begin(next, {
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
  expect(await result).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
  const terminal = s
    .events(next)
    .filter(
      (event) =>
        (event.type === 'tool.blocked' || event.type === 'tool.finished') &&
        event.payload.toolCallId === card?.tool?.toolCallId,
    );
  expect(terminal).toMatchObject([
    {
      type: 'tool.blocked',
      payload: { reason: 'approval_declined', errorCode: 'CAPABILITY_DENIED' },
    },
  ]);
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

it('a message branch starts with no conversation grants and asks again for the same tool', async () => {
  const s = await fixture();
  const runId = await s.start();
  const approval = await s.allow(runId);
  await s.finish(runId);
  const draft = await s.http('/sessions/' + s.sessionId + '/branch-drafts', 'POST', {
    commandId: 'draft_from_approved',
    anchor: { kind: 'request', runId },
  });
  expect(draft.status).toBe(201);
  const { sessionId } = await draft.json();
  expect(await s.grantsIn(s.sessionId)).toMatchObject({
    grants: [{ approvalId: approval.approvalId }],
  });
  expect(await s.grantsIn(sessionId)).toEqual({ grants: [] });
  const next = await s.start(sessionId, { permissionMode: 'ask' });
  const call = await s.begin(next);
  expect(call.card?.approvalId).toEqual(expect.any(String));
  await s.resolve(next, call.card!, 'once');
  await call.result;
  await s.finish(next);
});

it('M2 reuses a committed approval after reopening the server', async () => {
  const s = await fixture();
  const source = await s.start();
  const approval = await s.allow(source);
  await s.finish(source);
  await s.reopen();
  expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
    { originRunId: source, approvalId: approval.approvalId },
  ]);
  const next = await s.start();
  const call = await s.begin(next);
  expect(call.card).toBeNull();
  expect((await call.result).ok).toBe(true);
  expect(s.grants(next).map((e) => e.payload)).toMatchObject([
    { basis: { kind: 'conversation_grant', originRunId: source }, approvalId: approval.approvalId },
  ]);
});

it('M2 reuses the conversation approval after a same-session checkpoint restore', async () => {
  const s = await fixture('strict');
  const first = await s.start();
  const args = { path: 'kept.txt', text: 'approved text' };
  const initial = await s.begin(first, args, 'write_file');
  if (!initial.card) throw new Error('missing file approval');
  const origin = initial.card;
  expect((await s.resolve(first, origin, 'conversation')).status).toBe('applied');
  expect(await initial.result).toMatchObject({ ok: true });
  await s.finish(first);
  const source = await s.start();
  const turn = await vi.waitFor(() => {
    const item = s.active.get(source);
    if (!item) throw new Error('waiting for checkpoint');
    return item;
  });
  const context = {
    messages: [{ role: 'user' as const, content: 'Restore the request.', timestamp: 1 }],
  };
  const point = await turn.host.checkpointContext!({
    version: 1,
    piVersion: '1.3.0',
    runtime: 'pi-sdk',
    context,
    contextHash: createHash('sha256').update(canonicalJson(context)).digest('hex'),
  });
  if (!point) throw new Error('missing checkpoint');
  const retain = SqliteRunStore.prototype.retainArtifactBodies;
  const retained = vi
    .spyOn(SqliteRunStore.prototype, 'retainArtifactBodies')
    .mockImplementation(function (this: SqliteRunStore, runId, ids) {
      if (runId !== source) retain.call(this, runId, ids);
    });
  s.cancel(source);
  turn.release.open();
  await vi.waitFor(
    async () =>
      expect((await s.server.coordinator.runtimeCheckpoints(source))[0]?.blockers).toEqual([]),
    { timeout: 10_000 },
  );
  const [view] = await s.server.coordinator.runtimeCheckpoints(source);
  const restored = await s.server.coordinator.resumeRuntime({
    commandId: 'restore_grant',
    sourceRunId: source,
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
    expectedSourceSeq: view!.sourceSeq,
  });
  retained.mockRestore();
  if (!restored.runId) throw new Error(restored.receipt.error?.code);
  const read = await s.begin(restored.runId, { path: args.path }, 'read_file');
  if (read.card)
    expect((await s.resolve(restored.runId, read.card, 'once')).status).toBe('applied');
  expect(await read.result).toMatchObject({ ok: true });
  const call = await s.begin(restored.runId, args, 'write_file');
  expect(call.card).toBeNull();
  expect((await call.result).ok).toBe(true);
  expect(
    s
      .events(restored.runId)
      .filter((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'write_file')
      .map((e) => e.payload),
  ).toMatchObject([
    { approvalId: origin.approvalId, basis: { kind: 'conversation_grant', originRunId: first } },
  ]);
});

it('M2 keeps matching cards pending until the original grant commits', async () => {
  const s = await fixture();
  const runId = await s.start();
  const turn = await vi.waitFor(() => {
    const item = s.active.get(runId);
    if (!item) throw new Error('waiting for writer');
    return item;
  });
  const proposal = { name: 'run_command', args: { command: line } };
  const admitted = await Promise.all([
    turn.host.authorizeTool(proposal),
    turn.host.authorizeTool(proposal),
  ]);
  const calls = admitted.map((a) => {
    if (!a.ok) throw new Error(a.error.code);
    return turn.host.executeTool(a.toolCallId);
  });
  const cards = await vi.waitFor(
    () => {
      const events = s.events(runId).filter((e) => e.type === 'approval.requested');
      expect(events).toHaveLength(2);
      return events;
    },
    { timeout: 30_000 },
  );
  const first = cards[0]!.payload,
    other = cards[1]!.payload;
  s.db.exec(
    "CREATE TRIGGER reject_grant BEFORE INSERT ON run_events WHEN NEW.type='tool.authorized' BEGIN SELECT RAISE(ABORT,'injected grant failure'); END",
  );
  const spawn = vi.spyOn(owned, 'spawnOwnedProcess');
  const receipt = await s.resolve(runId, first, 'conversation');
  expect(receipt.status).toBe('applied');
  await Promise.allSettled(calls);
  expect(spawn).not.toHaveBeenCalled();
  expect(s.grants(runId)).toEqual([]);
  expect(
    s
      .events(runId)
      .filter(
        (e) =>
          e.type === 'approval.resolved' &&
          e.payload.approvalId === other.approvalId &&
          e.payload.decision === 'approve',
      ),
  ).toEqual([]);
  expect(s.db.prepare('SELECT COUNT(*) FROM conversation_grants').pluck().get()).toBe(0);
});

it('M2 replays an old approval and revocation without revoking or reminting its replacement', async () => {
  const s = await fixture();
  const runId = await s.start(),
    call = await s.begin(runId);
  if (!call.card) throw new Error('missing approval');
  const payload = {
    schemaVersion: '0.1',
    runId,
    commandId: 'approve_original',
    type: 'resolve_approval',
    expectedControlRevision: s.server.coordinator.getSnapshot(runId).projection.controlRevision,
    payload: {
      approvalId: call.card.approvalId,
      subjectVersionId: call.card.subjectVersionIds[0],
      decision: 'approve',
      scope: 'conversation',
    },
  };
  const approve = () => s.json('/runs/' + runId + '/commands', 'POST', payload);
  const receipt = await approve();
  expect(receipt.status).toBe('applied');
  expect((await call.result).ok).toBe(true);
  const revoke = () =>
    s.http(s.path(s.sessionId) + '/' + runId + '/' + call.card!.approvalId, 'DELETE');
  expect((await revoke()).status).toBe(204);
  const replacement = await s.allow(runId);
  expect(await approve()).toEqual(receipt);
  expect((await revoke()).status).toBe(204);
  expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
    { approvalId: replacement.approvalId },
  ]);
});

it.each(['mint', 'reuse'] as const)(
  'M2 replacing current policy while an older attempt waits prevents %s at dispatch',
  async (operation) => {
    const s = await fixture();
    const rules = staticToolDescriptors(['write_artifact', 'submit_result']).map((d) => ({
      tool: d.name,
      action: 'allow' as const,
      descriptorHash: createHash('sha256').update(canonicalJson(d)).digest('hex'),
    }));
    await s.setPolicy({ default: 'ask', rules });
    const first = await s.start();
    if (operation === 'reuse') {
      await s.allow(first);
      await s.finish(first);
    }
    const runId = operation === 'mint' ? first : await s.start();
    const turn = await vi.waitFor(() => {
      const item = s.active.get(runId);
      if (!item) throw new Error('waiting for writer');
      return item;
    });
    const gate = new Gate();
    const launch = WorkspaceService.prototype.runCommand;
    vi.spyOn(WorkspaceService.prototype, 'runCommand').mockImplementation(async function (
      this: WorkspaceService,
      ...args
    ) {
      await gate.wait();
      return launch.apply(this, args);
    });
    try {
      const result = turn.host.invokeTool({ name: 'run_command', args: { command: line } });
      if (operation === 'mint') {
        const card = await vi.waitFor(() => {
          const entry = s.events(runId).find((e) => e.type === 'approval.requested');
          if (entry?.type !== 'approval.requested') throw new Error('waiting for approval');
          return entry.payload;
        });
        expect((await s.resolve(runId, card, 'conversation')).status).toBe('applied');
      }
      await vi.waitFor(() => expect(gate.waiting).toBe(1));
      expect(turn.input.harness?.policyRevision).toBe(2);
      await s.setPolicy({
        default: 'ask',
        rules: [...rules, { tool: 'run_command', action: 'deny' }],
      });
      expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
      const spawn = vi.spyOn(owned, 'spawnOwnedProcess');
      gate.open();
      expect((await result).ok).toBe(false);
      expect(s.grants(runId)).toHaveLength(0);
      expect(spawn).not.toHaveBeenCalled();
      expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
    } finally {
      gate.open();
    }
  },
);

it('M2 reapplying step 0071 preserves active, revoked and superseded origins', async () => {
  const s = await fixture();
  const source = await s.start(),
    obsolete = await s.allow(source);
  await s.finish(source);
  await s.setPolicy({ default: 'ask', rules: [] });
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
  const next = await s.start(),
    revoked = await s.allow(next);
  const revoke = (runId: string, id: string) =>
    s.http(s.path(s.sessionId) + '/' + runId + '/' + id, 'DELETE');
  expect((await revoke(next, revoked.approvalId)).status).toBe(204);
  const active = await s.allow(next);
  const before = s.db
    .prepare('SELECT * FROM conversation_grants ORDER BY origin_run_id,approval_id')
    .all();
  expect(before).toHaveLength(3);
  s.db.pragma('user_version=70');
  const reopened = openDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
  try {
    expect(
      reopened
        .prepare('SELECT * FROM conversation_grants ORDER BY origin_run_id,approval_id')
        .all(),
    ).toEqual(before);
  } finally {
    reopened.close();
  }
  expect((await revoke(source, obsolete.approvalId)).status).toBe(204);
  expect((await revoke(next, revoked.approvalId)).status).toBe(204);
  expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([{ approvalId: active.approvalId }]);
});

it('exports both offered approval scopes in a public origin Run', async () => {
  const s = await fixture();
  const runId = await s.start();
  await s.allow(runId);
  await s.finish(runId);
  expect(s.archive(runId, false).events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'approval.requested',
        payload: expect.objectContaining({
          tool: expect.objectContaining({ allowScopes: ['once', 'conversation'] }),
        }),
      }),
    ]),
  );
});

it('retains a role-only file approval with stable folder and role policy', async () => {
  const s = await fixture();
  const def = linearCorral(['writer']);
  def.roles[0]!.allowedWorkTools.push('write_file', 'read_file');
  const start = (commandId: string) => {
    const result = s.server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId,
      sessionId: s.sessionId,
      mode: 'live',
      definition: def,
      permissionMode: 'ask',
    });
    if (!result.runId) throw new Error(result.receipt.error?.code);
    return result.runId;
  };
  const first = start('role_only_first'),
    args = { path: 'role-only.txt', text: 'Example' };
  const original = await s.begin(first, args, 'write_file');
  expect(original.card?.tool).toMatchObject({ allowScopes: ['once', 'conversation'] });
  expect((await s.resolve(first, original.card!, 'conversation')).status).toBe('applied');
  expect((await original.result).ok).toBe(true);
  await s.finish(first);
  const next = start('role_only_next');
  const read = await s.begin(next, { path: args.path }, 'read_file');
  if (read.card) expect((await s.resolve(next, read.card, 'once')).status).toBe('applied');
  expect((await read.result).ok).toBe(true);
  const reuse = await s.begin(next, args, 'write_file');
  expect(reuse.card).toBeNull();
  expect((await reuse.result).ok).toBe(true);
  expect(
    s
      .events(next)
      .filter((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'write_file')
      .map((e) => e.payload),
  ).toMatchObject([
    {
      approvalId: original.card!.approvalId,
      basis: { kind: 'conversation_grant', originRunId: first },
    },
  ]);
});

it('reopening a pinned old policy cannot revive a superseded approval', async () => {
  const s = await fixture();
  const original = await s.start();
  await s.allow(original);
  const pinned = s.server.coordinator.getRunSnapshot(original)!.source!;
  await s.finish(original);
  await s.setPolicy({ default: 'ask', rules: [{ tool: 'run_command', action: 'deny' }] });
  await s.reopen();
  const replay = await s.start(s.sessionId, pinned);
  const call = await s.begin(replay);
  expect(call.card?.tool).toMatchObject({ allowScopes: ['once'] });
  expect((await s.resolve(replay, call.card!, 'conversation')).error.code).toBe('SCHEMA_INVALID');
  expect(s.grants(replay)).toEqual([]);
  expect(await s.grantsIn(s.sessionId)).toEqual({ grants: [] });
});

it('reports grant lookup and revoke errors without exposing foreign approvals', async () => {
  const s = await fixture();
  const check = async (r: Response) => [r.status, (await r.json()).error.code];
  expect(await check(await fetch(s.server.url + '/api/v1' + s.path(s.sessionId)))).toEqual([
    401,
    'SESSION_INVALID',
  ]);
  expect(await check(await s.http(s.path('1invalid')))).toEqual([400, 'SCHEMA_INVALID']);
  expect(await check(await s.http(s.path(s.sessionId) + '?revision=0'))).toEqual([
    400,
    'SCHEMA_INVALID',
  ]);
  const address = s.path(s.sessionId) + '/other_run/other_approval';
  expect(await check(await s.http(address, 'DELETE', {}))).toEqual([400, 'SCHEMA_INVALID']);
  expect(await check(await s.http(address, 'DELETE'))).toEqual([404, 'TARGET_NOT_FOUND']);
});

it('M2 records a distinct restore point for several instructions delivered in one direct model request', async () => {
  const s = await fixture('trusted-native', 'direct');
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
  const directiveIds: string[] = [];
  for (const commandId of ['join_request', 'join_again']) {
    expect(
      (await s.json('/runs/' + runId + '/commands', 'POST', { ...command, commandId })).status,
    ).toBe('queued');
    const accepted = s
      .events(runId)
      .find((e) => e.type === 'directive.accepted' && e.commandId === commandId);
    if (accepted?.type !== 'directive.accepted') throw new Error('missing accepted request');
    directiveIds.push(accepted.payload.directiveId);
  }
  const permit = await turn.host.prepareModelRequest({
    purpose: 'turn',
    directiveIds,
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
    .find((e) => e.type === 'directive.dispatched' && e.payload.directiveId === directiveIds[0]);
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
  expect(points.find((p) => p.runSeq === event!.runSeq)).toMatchObject({
    direct: { request: { modelCallId: permit.modelCallId, directiveIds } },
  });
  expect(new Set(points.map((c) => c.checkpointId)).size).toBe(2);
  await s.finish(runId);
  const bundle = await s.json('/sessions/' + s.sessionId + '/runs/' + runId + '/result-bundle');
  expect(bundle).toMatchObject({
    source: 'direct',
    restorePoint: { checkpointId: points.find((p) => p.kind === 'before_run')!.checkpointId },
    requestRestorePoints: [
      {
        checkpointId: points.find((p) => p.kind === 'before_request')!.checkpointId,
        request: { modelCallId: permit.modelCallId, directiveIds },
      },
    ],
    changes: { kind: 'snapshot', files: [{ path: 'result.txt' }], partial: [] },
  });
});

it('runs a direct command past the capture limit without asking and records capture_limit on each call and the result', async () => {
  const s = await fixture('trusted-native', 'direct');
  const previous = await s.start();
  await s.allow(previous);
  await s.finish(previous);
  writeFileSync(join(s.root, 'original', 'large.bin'), Buffer.alloc(8 * 1024 * 1024 + 1));
  const reasons = (runId: string) =>
    s.grants(runId).map((e) => [e.payload.basis.kind, e.payload.restorePointUnavailable]);
  const asked = await s.start();
  const reused = await s.begin(asked);
  expect(reused.card).toBeNull();
  expect(await reused.result).toMatchObject({ ok: true });
  expect(reasons(asked)).toEqual([['conversation_grant', 'capture_limit']]);
  await s.finish(asked);
  const runId = await s.start(s.sessionId, { permissionMode: 'auto' });
  for (const command of ['echo first > result.txt', 'echo second > result.txt']) {
    const call = await s.begin(runId, { command });
    expect(call.card).toBeNull();
    expect(await call.result).toMatchObject({ ok: true });
  }
  expect(reasons(runId)).toEqual([
    ['mode', 'capture_limit'],
    ['mode', 'capture_limit'],
  ]);
  expect(readFileSync(join(s.root, 'original', 'result.txt'), 'utf8')).toBe('second\n');
  await s.finish(runId);
  expect(
    await s.json('/sessions/' + s.sessionId + '/runs/' + runId + '/result-bundle'),
  ).toMatchObject({
    source: 'direct',
    restorePoint: null,
    requestRestorePoints: [],
    changes: { kind: 'unavailable', reason: 'capture_limit' },
  });
});

it('M2 keeps a cancelled direct call and its late model response out of the next request checkpoint', async () => {
  const s = await fixture('trusted-native', 'direct');
  const old = await s.start();
  const turn = await vi.waitFor(() => {
    const active = s.active.get(old);
    expect(active).toBeDefined();
    return active!;
  });
  const permit = await turn.host.prepareModelRequest({
    purpose: 'turn',
    directiveIds: [],
    contextHash: 'a'.repeat(64),
    contextBytes: 20,
    sections: [],
  });
  await turn.host.modelRequestDispatched?.(permit.modelCallId);
  const first = await s.begin(old, { command: 'echo late > late.txt' });
  expect(first.card).toBeTruthy();
  s.cancel(old);
  turn.release.open();
  expect((await first.result).ok).toBe(false);
  const next = await s.start(s.sessionId, { permissionMode: 'auto' });
  expect((await (await s.begin(next, { command: 'echo current > current.txt' })).result).ok).toBe(
    true,
  );
  await turn.host.observe({
    kind: 'model_completed',
    modelCallId: permit.modelCallId,
    text: 'old response',
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  expect(s.grants(old)).toEqual([]);
  expect(existsSync(join(s.root, 'original', 'late.txt'))).toBe(false);
  const list = await s.workspaces.checkpoints(s.sessionId);
  const points = list.checkpoints.filter((p) => p.target === 'original');
  expect(points.map((p) => p.runId)).toEqual([next]);
  expect(readFileSync(join(s.root, 'original', 'current.txt'), 'utf8')).toMatch(/current/);
});

it('M2 restores the confirmed paths after reopening and deletes the private objects with their conversation', async () => {
  const s = await fixture('trusted-native', 'direct');
  const root = join(s.root, 'original');
  writeFileSync(join(root, 'raw.txt'), Buffer.from('original\r\n'));
  writeFileSync(join(root, '.gitattributes'), '*.txt text eol=lf\n');
  writeFileSync(join(root, '.gitignore'), 'ignored.bin\n');
  writeFileSync(join(root, 'ignored.bin'), 'excluded bytes');
  writeFileSync(join(root, '.env'), 'excluded secret');
  const runId = await s.start(s.sessionId, { permissionMode: 'auto' });
  const call = await s.begin(runId, {
    command: 'echo edited > raw.txt && echo left > .env && echo left > ignored.bin',
  });
  expect(await call.result).toMatchObject({ ok: true });
  await s.finish(runId);
  await s.reopen();
  const endpoint = '/sessions/' + s.sessionId;
  const {
    checkpoints: [point],
  } = await s.json(endpoint + '/checkpoints');
  const plan = await s.json(endpoint + '/checkpoints/plan', 'POST', {
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
  });
  expect(plan.files).toEqual([{ path: 'raw.txt', status: 'M' }]);
  const receipt = await s.json(endpoint + '/checkpoints/restore', 'POST', {
    operationId: 'restore_reopened',
    checkpointId: point.checkpointId,
    manifestHash: point.manifestHash,
    expectedTree: plan.expectedTree,
  });
  expect(receipt.state).toBe('applied');
  expect(readFileSync(join(root, 'raw.txt'), 'utf8')).toBe('original\r\n');
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe('left\n');
  expect(readFileSync(join(root, 'ignored.bin'), 'utf8')).toBe('left\n');
  const dir = join(s.root, 'copies', 'direct-checkpoints');
  expect(readdirSync(dir)).toHaveLength(1);
  const preview = await s.json(endpoint + '/deletion');
  expect(preview.sourceCheckpoints).toBe(2);
  expect((await s.http(endpoint, 'DELETE', { expectedRevision: preview.revision })).status).toBe(
    204,
  );
  expect(readdirSync(dir)).toEqual([]);
  expect(readFileSync(join(root, 'raw.txt'), 'utf8')).toBe('original\r\n');
});

it('runs a direct command without Git without asking, records git_unavailable, and a failed grant leaves the folder untouched', async () => {
  const s = await fixture('trusted-native', 'direct');
  const runId = await s.start(s.sessionId, { permissionMode: 'auto' });
  vi.stubEnv('PATH', s.root);
  try {
    const call = await s.begin(runId, { command: 'echo ran > dispatch.txt' });
    expect(call.card).toBeNull();
    expect(await call.result).toMatchObject({ ok: true });
    expect(s.grants(runId).map((e) => e.payload.restorePointUnavailable)).toEqual([
      'git_unavailable',
    ]);
    expect(readFileSync(join(s.root, 'original', 'dispatch.txt'), 'utf8')).toBe('ran\n');
    s.db.exec(
      "CREATE TRIGGER refuse_unprotected BEFORE INSERT ON run_events WHEN NEW.type='tool.authorized' BEGIN SELECT RAISE(ABORT,'no journal'); END",
    );
    const refused = await s.begin(runId, { command: 'echo unexpected > refused.txt' });
    expect(refused.card).toBeNull();
    await expect(refused.result).rejects.toThrow('facts can no longer be recorded');
    expect(s.grants(runId)).toHaveLength(1);
    expect(existsSync(join(s.root, 'original', 'refused.txt'))).toBe(false);
    expect((await s.workspaces.checkpoints(s.sessionId)).checkpoints).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('keeps a human-declined named ask on the blocked call and the diagnostic on the agent result', async () => {
  const s = await fixture();
  await s.setPolicy({ default: 'ask', rules: [{ tool: 'read_file', action: 'ask' }] });
  const id = await s.start(s.sessionId, { permissionMode: 'auto' });
  const call = await s.begin(id, { path: 'private/fixture.txt' }, 'read_file');
  if (!call.card) throw new Error('missing named-rule approval');
  expect((await s.resolve(id, call.card, 'once', 'reject')).status).toBe('applied');
  const refused = await call.result;
  expect(refused).toMatchObject({
    ok: false,
    error: { code: 'CAPABILITY_DENIED', message: 'tool permission was not granted' },
  });
  const facts = s
    .events(id)
    .filter(
      (e) =>
        (e.type === 'tool.blocked' || e.type === 'tool.finished' || e.type === 'tool.started') &&
        e.payload.toolCallId === refused.toolCallId,
    );
  expect(facts).toMatchObject([
    {
      type: 'tool.blocked',
      payload: { reason: 'approval_declined', errorCode: 'CAPABILITY_DENIED' },
    },
  ]);
});

async function addScopedMcp(
  s: Awaited<ReturnType<typeof fixture>>,
  url: string,
  commandId: string,
  roles: unknown[],
) {
  const path = '/harness/projects/default/mcp-add';
  const request = {
    commandId,
    roles,
    draft: {
      name: 'Read docs',
      transport: 'http',
      url,
      auth: { kind: 'none' },
      enabled: true,
      exposure: 'direct',
      timeoutMs: 5000,
    },
  };
  const p = await s.json(path + '/preview', 'POST', request);
  return s.json(path, 'POST', { ...request, expectedState: p.stateHash });
}

it('an MCP add retains an unselected writer grant and expires it when the writer actually receives tools', async () => {
  const s = await fixture(),
    endpoint = await oauthFixture({ requireBearer: false });
  try {
    const first = await s.start();
    const origin = await s.allow(first);
    await s.finish(first);
    const add = (commandId: string, roles: unknown[]) =>
      addScopedMcp(s, endpoint.url, commandId, roles);
    expect(
      (
        await add('add_for_lead', [
          { target: { kind: 'conversation_lead' }, allowTrustedNative: true },
        ])
      ).state,
    ).toBe('usable');
    expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
      { approvalId: origin.approvalId },
    ]);
    expect(
      (
        await add('add_for_writer', [
          {
            target: { kind: 'team_role', corralId: s.corralId, roleId: 'writer_role' },
            allowTrustedNative: false,
          },
        ])
      ).state,
    ).toBe('usable');
    expect((await s.grantsIn(s.sessionId)).grants).toEqual([]);
  } finally {
    await endpoint.close();
  }
}, 90000);

async function startBorrowedWriter(
  s: Awaited<ReturnType<typeof fixture>>,
  corralId: string,
  commandId: string,
) {
  const { runId } = await s.json('/runs/auto', 'POST', {
    schemaVersion: '0.1',
    commandId,
    sessionId: s.sessionId,
    brief: 'Delegate the report.',
    choice: { modelProfile: 'model-a' },
    mode: 'live',
    permissionMode: 'ask',
    team: { corralId },
  });
  const lead = await vi.waitFor(
    () => {
      const t = s.active.get(runId);
      if (!t) throw new Error('waiting for lead');
      return t;
    },
    { timeout: 10_000 },
  );
  const delegate = lead.input.capabilities.delegateTo.find(
    (target) => target.nodeId === 'team_writer_role',
  );
  if (!delegate) throw new Error('missing saved-team delegate');
  const spawned = await lead.host.invokeTool({
    name: 'spawn_subagents',
    args: {
      tasks: [{ targetNodeId: delegate.nodeId, title: 'Check', brief: 'Check the report' }],
    },
  });
  if (!spawned.ok) throw new Error(spawned.error.message);
  const child = await vi.waitFor(
    () => {
      const t = s.active.get(runId);
      if (t?.input.role.id !== 'team_writer_role') throw new Error('waiting for borrowed writer');
      return t;
    },
    { timeout: 10_000 },
  );
  return { runId, lead, child };
}

it.each([
  ['mint', 'remove tool'],
  ['mint', 'delete role'],
  ['reuse', 'remove tool'],
  ['reuse', 'delete role'],
  ['reuse', 'unchanged'],
] as const)(
  'checks the live saved-team delegate at dispatch for %s with %s',
  async (operation, change) => {
    const s = await fixture();
    const source = await s.repository.get(s.team.corralId);
    if (!source) throw new Error('missing team');
    const { runId, lead, child } = await startBorrowedWriter(
      s,
      source.corralId,
      'saved_team_conversation',
    );
    const gate = new Gate();
    try {
      const prior = operation === 'reuse' ? await s.allow(runId) : null;
      const previous = s.events(runId).at(-1)!.runSeq;
      const invoke = WorkspaceService.prototype.runCommand;
      vi.spyOn(WorkspaceService.prototype, 'runCommand').mockImplementation(async function (
        this: WorkspaceService,
        ...args
      ) {
        await gate.wait();
        return invoke.apply(this, args);
      });
      const pending = child.host.invokeTool({ name: 'run_command', args: { command: line } });
      if (operation === 'mint') {
        const card = await vi.waitFor(
          () => {
            const e = s
              .events(runId)
              .find((e) => e.runSeq > previous && e.type === 'approval.requested');
            if (e?.type !== 'approval.requested') throw new Error('waiting for approval');
            return e.payload;
          },
          { timeout: 10_000 },
        );
        expect((await s.resolve(runId, card, 'conversation')).status).toBe('applied');
      }
      await vi.waitFor(() => expect(gate.waiting).toBe(1), { timeout: 10_000 });
      const def =
        change === 'delete role'
          ? linearCorral(['auditor'], source.corralId)
          : structuredClone(source.definition);
      if (change === 'remove tool')
        def.roles[0]!.allowedWorkTools = def.roles[0]!.allowedWorkTools.filter(
          (tool) => tool !== 'run_command',
        );
      else if (change === 'unchanged') def.name = 'Renamed team';
      expect(
        (
          await s.repository.save({
            definition: def,
            expectedDefinitionRevision: source.definitionRevision,
          })
        ).ok,
      ).toBe(true);
      const launches = vi.spyOn(owned, 'spawnOwnedProcess');
      gate.open();
      const result = await pending;
      const facts = s.grants(runId).filter((e) => e.runSeq > previous);
      if (change === 'unchanged') {
        expect(result.ok).toBe(true);
        expect(launches).toHaveBeenCalledTimes(1);
        expect(facts.map((e) => e.payload)).toMatchObject([
          {
            approvalId: prior?.approvalId,
            basis: { kind: 'conversation_grant', originRunId: runId },
          },
        ]);
      } else {
        expect(result.ok).toBe(false);
        expect(facts).toEqual([]);
        expect(launches).not.toHaveBeenCalled();
      }
    } finally {
      gate.open();
      s.cancel(runId);
      child.release.open();
      lead.release.open();
      await s.stop(runId);
    }
    await s.reopen();
    expect((await s.grantsIn(s.sessionId)).grants).toHaveLength(change === 'unchanged' ? 1 : 0);
  },
);

it.each(['accept_checks', 'ask'] as const)(
  'requires current repository content for a registered preview under %s',
  async (mode) => {
    const s = await fixture();
    const copy = s.db
      .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
      .pluck()
      .get(s.sessionId) as string;
    const preview = { id: 'site', command: 'node page.cjs', cwd: 'site', timeoutMs: 25000 };
    for (const root of [s.original, copy]) {
      mkdirSync(join(root, 'site'), { recursive: true });
      mkdirSync(join(root, '.corral'), { recursive: true });
      writeFileSync(join(root, '.corral', 'checks.json'), '[]');
      writeFileSync(join(root, 'site', 'page.cjs'), 'setInterval(() => {},1000);\n');
    }
    await s.json('/harness/projects/default/tools', 'PUT', {
      expectedRevision: 0,
      config: { checks: [], lspServers: [], previewServices: [preview] },
    });
    const shared = '/projects/default/shared-config';
    const original = await s.json(shared);
    await s.json(shared + '/trust', 'POST', { expectedHash: original.diskHash });
    const run = await s.start(s.sessionId, { permissionMode: mode });
    const actual = owned.spawnOwnedProcess;
    const spawn = vi.spyOn(owned, 'spawnOwnedProcess');
    const invoke = async () => {
      const call = await s.begin(run, { previewServiceId: preview.id });
      if (mode === 'accept_checks') expect(call.card).toBeNull();
      if (call.card)
        expect(await s.resolve(run, call.card, 'conversation')).toMatchObject({
          status: 'applied',
        });
      return call.result;
    };
    const initial = await invoke();
    expect(initial.ok).toBe(true);
    if (!initial.ok) throw new Error(initial.error.code);
    await s.workspaces.stopCommand(s.sessionId, String(initial.result.operationId));
    const before = s.grants(run)[0]!.payload;
    const launched = spawn.mock.calls.length;
    writeFileSync(join(copy, 'site', 'page.cjs'), 'setInterval(() => {},1500);\n');
    expect(await invoke()).toMatchObject({ ok: false });
    expect(spawn).toHaveBeenCalledTimes(launched);
    expect(s.grants(run)).toHaveLength(1);
    const sessionReview = '/sessions/' + s.sessionId + '/shared-config';
    const current = await s.json(sessionReview);
    await s.json(sessionReview + '/trust', 'POST', { expectedHash: current.diskHash });
    const snapshotAtSpawn: unknown[] = [];
    spawn.mockRestore();
    vi.spyOn(owned, 'spawnOwnedProcess').mockImplementation((...args) => {
      snapshotAtSpawn.push(s.grants(run).at(-1)?.payload.contentEvidence);
      return actual(...args);
    });
    const reviewed = await invoke();
    expect(reviewed.ok).toBe(true);
    const after = s.grants(run).at(-1)!.payload;
    expect(before.contentEvidence).toMatchObject({
      source: 'repository',
      digest: expect.any(String),
    });
    expect(after.contentEvidence).toMatchObject({
      source: 'repository',
      digest: current.entries['service:site'].digest,
      reviewRef: expect.stringMatching(/^review_/),
    });
    expect(after.contentEvidence!.digest).not.toBe(before.contentEvidence!.digest);
    expect(after.basis.kind).toBe(mode === 'ask' ? 'conversation_grant' : 'mode');
    expect(snapshotAtSpawn).toContainEqual(after.contentEvidence);
    if (reviewed.ok)
      await s.workspaces.stopCommand(s.sessionId, String(reviewed.result.operationId));
    const receipts = (await s.json(sessionReview)).executions;
    expect(receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          executionTrust: expect.objectContaining({
            digest: after.contentEvidence!.digest,
            launchedCommand: preview.command,
          }),
        }),
        expect.objectContaining({
          executionTrust: expect.objectContaining({
            digest: after.contentEvidence!.digest,
            outcome: 'skipped_untrusted',
            launchedCommand: null,
          }),
        }),
      ]),
    );
    expect(s.cancel(run).status).toBe('accepted');
    s.active.get(run)!.release.open();
    await s.stop(run);
    expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('cancelled');
  },
  180000,
);

it('preserves a reusable grant across an unselected MCP registration and expires it at dispatch when a selected check changes', async () => {
  const check = { id: 'verify', name: 'Verify', argv: ['node', '--version'], timeoutMs: 3000 };
  const s = await fixture('trusted-native', 'worktree', { checkIds: [check.id] });
  const copy = s.db
    .prepare('SELECT worktree_path FROM session_worktrees WHERE session_id=?')
    .pluck()
    .get(s.sessionId) as string;
  const register = async (definition: typeof check) => {
    for (const root of [s.original, copy]) {
      mkdirSync(join(root, '.corral'), { recursive: true });
      writeFileSync(join(root, '.corral', 'checks.json'), JSON.stringify([definition]));
    }
    const path = '/projects/default/shared-config';
    const review = await s.json(path);
    await s.json(path + '/trust', 'POST', { expectedHash: review.diskHash });
  };
  await register(check);
  const first = await s.start();
  const grant = await s.allow(first);
  await s.finish(first);
  await s.json('/harness/projects/default/mcp', 'POST', {
    expectedRevision: 1,
    operationId: 'unselected_mcp',
    draft: {
      name: 'Personal',
      enabled: true,
      transport: 'http',
      url: 'http://127.0.0.1:1/mcp',
      auth: { kind: 'none' },
      exposure: 'direct',
      timeoutMs: 1000,
    },
  });
  expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([{ approvalId: grant.approvalId }]);
  const next = await s.start(),
    reuse = await s.begin(next);
  expect(reuse.card).toBeNull();
  expect((await reuse.result).ok).toBe(true);
  expect(s.grants(next).at(-1)?.payload.basis.kind).toBe('conversation_grant');
  const verification = await s.begin(next, { commandId: check.id }, 'run_check');
  if (verification.card)
    expect(await s.resolve(next, verification.card, 'once')).toMatchObject({ status: 'applied' });
  expect(await verification.result).toMatchObject({
    ok: true,
    result: { commandId: check.id, verdict: 'pass' },
  });
  await register({ ...check, timeoutMs: 6000 });
  const changed = await s.begin(next);
  if (changed.card) await s.resolve(next, changed.card, 'once', 'reject');
  expect((await changed.result).ok).toBe(false);
  expect(s.grants(next)).toHaveLength(1);
  expect((await s.grantsIn(s.sessionId)).grants).toEqual([]);
  await s.finish(next);
}, 180000);

it('restores the selected role revision after undo so a new grant can be minted and reused and the removed server has no usage', async () => {
  const s = await fixture();
  const endpoint = await oauthFixture({ requireBearer: false });
  const roles = [
    {
      target: { kind: 'team_role', corralId: s.corralId, roleId: 'writer_role' },
      allowTrustedNative: false,
    },
  ];
  try {
    const a = await addScopedMcp(s, endpoint.url, 'first_writer_server', roles);
    const b = await addScopedMcp(s, endpoint.url, 'second_writer_server', roles);
    expect([a.state, b.state]).toEqual(['usable', 'usable']);
    await s.json('/harness/defaults/project/default', 'PUT', {
      expectedRevision: b.projectDefault.revision,
      binding: a.projectDefault.binding,
    });
    const runId = await s.start();
    const policy = s.server.coordinator.getRunSnapshot(runId)!.harnesses!.writer_role!;
    expect(policy.projectTools!.mcpServerIds).toEqual([a.serverId]);
    const origin = await s.allow(runId);
    const repeat = await s.begin(runId);
    expect(repeat.card).toBeNull();
    expect((await repeat.result).ok).toBe(true);
    expect(s.grants(runId).at(-1)?.payload).toMatchObject({
      approvalId: origin.approvalId,
      basis: { kind: 'conversation_grant' },
    });
    await s.finish(runId);
    expect(await s.json('/harness/projects/default/mcp-servers/' + b.serverId + '/usages')).toEqual(
      [],
    );
    await s.json('/harness/projects/default/mcp-servers/' + b.serverId + '/remove', 'POST', {
      operationId: 'remove_unused_server',
      expectedRevision: b.registration.configRevision,
    });
    expect(
      (await s.json('/harness/projects/default/tools')).mcpServers.map(
        (server: { id: string }) => server.id,
      ),
    ).toEqual([a.serverId]);
  } finally {
    await endpoint.close();
  }
}, 120000);

it('keeps an inherited saved-team writer grant through a lead-only add, a fresh Run and a server reopen', async () => {
  const s = await fixture();
  const endpoint = await oauthFixture({ requireBearer: false });
  try {
    const team = await s.repository.get(s.corralId);
    if (!team) throw new Error('Missing saved team');
    const definition = structuredClone(team.definition);
    delete definition.roles[0]!.harness;
    expect(
      (await s.repository.save({ definition, expectedDefinitionRevision: team.definitionRevision }))
        .ok,
    ).toBe(true);
    const prior = await startBorrowedWriter(s, s.corralId, 'before_lead_add');
    const previous = await s.allow(prior.runId);
    s.cancel(prior.runId);
    prior.child.release.open();
    prior.lead.release.open();
    await s.stop(prior.runId);
    const added = await addScopedMcp(s, endpoint.url, 'lead_binding', [
      { target: { kind: 'conversation_lead' }, allowTrustedNative: true },
    ]);
    expect(added.state).toBe('usable');
    expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
      { approvalId: previous.approvalId },
    ]);
    const revoked = await s.http(
      s.path(s.sessionId) + '/' + prior.runId + '/' + previous.approvalId,
      'DELETE',
    );
    expect(revoked.status).toBe(204);
    let origin: { approvalId: string; runId: string } | undefined;
    for (const commandId of ['mint_inherited', 'fresh_inherited', 'reopened_inherited']) {
      if (commandId === 'reopened_inherited') await s.reopen();
      const { runId, lead, child } = await startBorrowedWriter(s, s.corralId, commandId);
      try {
        expect(child.input.harness!.binding.profileId).toBe('session-default');
        expect(lead.input.harness!.binding).toEqual(added.roles[0].binding);
        if (!origin) {
          const card = await s.allow(runId);
          origin = { approvalId: card.approvalId, runId };
        } else {
          const reuse = await s.begin(runId);
          expect(reuse.card).toBeNull();
          expect((await reuse.result).ok).toBe(true);
          expect(s.grants(runId).at(-1)?.payload).toMatchObject({
            approvalId: origin.approvalId,
            basis: { kind: 'conversation_grant', originRunId: origin.runId },
          });
        }
      } finally {
        s.cancel(runId);
        child.release.open();
        lead.release.open();
        await s.stop(runId);
      }
      expect((await s.grantsIn(s.sessionId)).grants).toMatchObject([
        { approvalId: origin!.approvalId },
      ]);
    }
  } finally {
    await endpoint.close();
  }
}, 180000);

it.each(['direct', 'worktree'] as const)(
  'the command approval card names its %s working location before anyone decides',
  async (folder) => {
    const s = await fixture('trusted-native', folder);
    const id = await s.start();
    const { card, result } = await s.begin(id);
    if (!card?.tool) throw new Error('Missing approval');
    const body = s.server.coordinator.getArtifactText(id, card.tool.bodyRef);
    expect(JSON.parse(body!).arguments).toMatchObject({
      cwd: '.',
      workspaceKind: folder === 'direct' ? 'project_folder' : 'worktree',
    });
    await s.resolve(id, card, 'once', 'reject');
    await result;
  },
);

it('lists a redacted command after its approval body is released and the server reopens', async () => {
  const s = await fixture();
  const id = await s.start();
  const sample = 'ghp_' + 'z'.repeat(25);
  const call = await s.begin(id, {
    command: `echo ${sample} ${s.original}/fixture.md '{"u":"https:\\/\\/grant-user:grant-marker@example.test\\/x"}' --password "private fixture value"`,
  });
  if (!call.card?.tool) throw new Error('Missing approval');
  const body = call.card.tool.bodyRef;
  await s.resolve(id, call.card, 'conversation');
  expect((await call.result).ok).toBe(true);
  await s.finish(id);
  await s.reopen();
  expect(s.server.coordinator.getArtifactText(id, body)).toBeNull();
  const grants = (await s.grantsIn(s.sessionId)).grants;
  expect(grants).toMatchObject([
    { summary: `echo [redacted] [path] '{"u":"http[path]"}' --password [redacted]` },
  ]);
  expect(JSON.stringify(grants)).not.toContain('private fixture value');
  expect(JSON.stringify(grants)).not.toContain('grant-user');
  expect(JSON.stringify(grants)).not.toContain('grant-marker');
  expect(JSON.stringify(grants)).not.toContain(sample);
  expect(JSON.stringify(grants)).not.toContain(s.original);
  expect(JSON.stringify(s.grants(id))).not.toContain('echo ');
});

it('records one blocked terminal when the person declines a planned command, without starting it', async () => {
  const s = await fixture();
  const id = await s.start();
  const call = await s.begin(id);
  if (!call.card?.tool) throw new Error('Missing approval');
  const toolCallId = call.card.tool.toolCallId;
  await s.resolve(id, call.card, 'once', 'reject');
  expect(await call.result).toMatchObject({
    ok: false,
    error: { code: 'CAPABILITY_DENIED', message: 'command launch was not approved' },
  });
  const events = s.events(id);
  expect(
    events.filter((e) => e.type === 'tool.started' && e.payload.toolCallId === toolCallId),
  ).toHaveLength(1);
  const terminals = events.filter(
    (e) =>
      (e.type === 'tool.blocked' || e.type === 'tool.finished') &&
      e.payload.toolCallId === toolCallId,
  );
  expect(terminals).toMatchObject([
    {
      type: 'tool.blocked',
      payload: { reason: 'approval_declined', errorCode: 'CAPABILITY_DENIED' },
    },
  ]);
  expect(s.grants(id)).toHaveLength(0);
  expect(
    s.db.prepare('SELECT COUNT(*) AS n FROM command_operations WHERE run_id=?').get(id),
  ).toEqual({ n: 0 });
});

it('shows what a remembered session choice falls back to without changing the chosen mode', async () => {
  const s = await fixture();
  const url = '/sessions/' + s.sessionId + '/permission-mode';
  const project = '/projects/default/permission-mode';
  await s.json(url, 'POST', {
    permissionMode: 'ask',
    expectedRevision: (await s.json(url)).revision,
  });
  const previous = await s.json(project);
  await s.json(project, 'POST', {
    permissionMode: 'accept_edits',
    expectedRevision: previous.revision,
  });
  expect(await s.json(url + '?target=worktree')).toMatchObject({
    effective: { mode: 'ask', source: 'conversation' },
    default: { mode: 'accept_edits', source: 'project' },
  });
});

it('reading the working copy does not wait for a command that is running in it', async () => {
  const s = await fixture();
  const run = await s.start(s.sessionId);
  const call = await s.begin(run, {
    command: 'node -e "setInterval(()=>{},1000)"',
    timeoutMs: 60000,
  });
  if (!call.card) throw new Error('expected the command to ask first');
  void s.resolve(run, call.card, 'once');
  const operationId = await vi.waitFor(
    () => {
      const row = s.db.prepare("SELECT id FROM command_operations WHERE state='running'").get() as
        | { id: string }
        | undefined;
      if (!row) throw new Error('the command has not started');
      return row.id;
    },
    { timeout: 10_000 },
  );
  const session = '/sessions/' + s.sessionId;
  const reads = [
    session + '/changes?scope=run&runId=' + run,
    session + '/changes?scope=session&group=run',
    session + '/decisions',
    session + '/proof-brief',
    session + '/verifications',
    session + '/integration-plan',
  ];
  const answered = await Promise.all(
    reads.map((path) =>
      Promise.race([
        s.http(path).then((response: Response) => path + ' ' + response.status),
        new Promise((done) => setTimeout(() => done(path + ' waiting'), 5_000)),
      ]),
    ),
  );
  expect(answered).toEqual(reads.map((path) => path + ' 200'));
  expect(await s.workspaces.stopCommand(s.sessionId, operationId)).toMatchObject({
    state: 'cancelled',
    cleanupConfirmed: true,
  });
}, 60_000);

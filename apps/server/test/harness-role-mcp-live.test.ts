import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunEvent } from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { Gate, linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import {
  FAKE_PROFILES,
  type FauxResponseStep,
  fakeOpenAI,
  fauxAssistantMessage,
  fauxToolCall,
} from '../src/testing.ts';
import { oauthFixture } from './fixtures/mcp-oauth.ts';
import { stdioProgram } from './fixtures/stdio-mcp.ts';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup(
  roles: string[] = ['researcher'],
  registration: 'reviewed' | 'personal' = 'reviewed',
  isolatedModel = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-role-mcp-live-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  execFileSync('git', ['init', '-q', source]);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  ]);
  const workspace = join(root, 'workspace');
  mkdirSync(join(workspace, '.corral'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProfiles: FAKE_PROFILES.map((profile) =>
        isolatedModel && profile.id === 'model-b'
          ? { ...profile, workerIsolation: 'linux-bwrap' }
          : profile,
      ),
    }),
  );
  const fixture = await oauthFixture({ requireBearer: registration === 'reviewed' });
  cleanup.push(fixture.close);
  const token = 'role-mcp-live-bootstrap-0123456789abcdef';
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'worktrees'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: fake.live,
  });
  cleanup.push(() => server.close());
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token }),
  });
  const headers = {
    'content-type': 'application/json',
    origin: server.url,
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
  };
  const raw = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${server.url}/api/v1${path}`, {
      headers,
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const call = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const result = await raw(path, body, method);
    expect(
      result.status >= 200 && result.status < 300,
      `${method} ${path}: ${JSON.stringify(result.body)}`,
    ).toBe(true);
    return result.body;
  };
  await call('/projects/default/workspace', { path: source }, 'PUT');
  const config = await call('/harness/projects/default/mcp', {
    expectedRevision: 0,
    operationId: 'add-docs',
    draft: {
      enabled: true,
      name: 'Docs',
      transport: 'http',
      url: fixture.url,
      exposure: 'direct',
      timeoutMs: 5000,
      auth: { kind: registration === 'reviewed' ? 'bearer' : 'none' },
    },
  });
  const serverId: string = config.mcpServers[0].id;
  const path = `/harness/projects/default/mcp-servers/${serverId}`;
  const { fingerprint } = await call(`${path}/launch`);
  if (registration === 'reviewed') {
    await call(`${path}/trust`, { fingerprint, trusted: true }, 'PUT');
    await call(`${path}/auth`, { action: 'bearer', fingerprint, token: 'fixture-access-0' });
  }
  const probeTools = async (operationId: string) => {
    const result = await call(`${path}/probe`, { operationId, configRevision: 1, fingerprint });
    return result.tools.map((tool: { name: string }) => tool.name).sort();
  };
  const echo = `mcp__${serverId}__echo`,
    edit = `mcp__${serverId}__edit`,
    archive = `mcp__${serverId}__archive`;
  await call(
    '/harness/profiles/docs',
    {
      expectedRevision: 0,
      profile: {
        name: 'Docs',
        policy: 'trusted-native',
        resources: [],
        startupCommands: [],
        // Include the future name: it must be the role, not the profile, that excludes it.
        allowedTools: ['write_artifact', 'submit_result', echo, edit, archive],
        mcpServerIds: [serverId],
      },
    },
    'PUT',
  );
  const definition = linearCorral(roles);
  for (const role of definition.roles) role.modelProfile = 'model-b';
  definition.roles[0]!.harness = { profileId: 'docs', revision: 1 };
  definition.roles[0]!.mcpTools = [{ serverId, name: echo }];
  const saved = await call('/corrals', { definition });
  const {
    session: { sessionId },
  } = await call('/sessions', { projectId: 'default', title: 'Role tools' });
  await call(`/sessions/${sessionId}/worktree`, {});
  const transport = new InProcessTransport(server.coordinator);
  const start = async (commandId: string) => {
    const { runId } = await call('/runs', {
      schemaVersion: '0.1',
      commandId,
      corralId: saved.record.corralId,
      definitionRevision: 1,
      sessionId,
      mode: 'live',
    });
    const events: RunEvent[] = [];
    cleanup.push(transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) }));
    const settled = () =>
      waitForProjection(
        transport,
        runId,
        (p) =>
          ['succeeded', 'failed', 'cancelled'].includes(p.status) ||
          Object.values(p.approvals).some((a) => a.status === 'pending'),
      );
    return { runId: runId as string, events, settled };
  };
  return {
    raw,
    root,
    source,
    server,
    corralId: saved.record.corralId,
    start,
    call,
    fixture,
    transport,
    fake,
    echo,
    edit,
    archive,
    probeTools,
    sessionId,
    serverId,
  };
}

function lifecycle(events: RunEvent[], name: string) {
  const request = events.find(
    (event) => event.type === 'tool.requested' && event.payload.name === name,
  );
  if (request?.type !== 'tool.requested') return [];
  return events.filter(
    (event) =>
      'toolCallId' in event.payload &&
      event.payload.toolCallId === request.payload.toolCallId &&
      event.type.startsWith('tool.'),
  );
}

it('runs a personally added MCP server without a separate launch approval', async () => {
  const s = await setup(['researcher'], 'personal');
  s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
  const run = await s.start('personally-added');
  const final = await run.settled();
  expect(final.status).toBe('succeeded');
  expect(s.fixture.mcpCalls).toBe(1);
  expect(lifecycle(run.events, s.echo).at(-1)?.type).toBe('tool.finished');
  expect(run.events.some((event) => event.type === 'approval.requested')).toBe(false);
  expect(await s.probeTools('inspect-personal')).toContain(s.echo);
  const actual = await s.call(`/runs/${run.runId}/registered-executions`);
  expect(actual.executions.map((r: { executionTrust: unknown }) => r.executionTrust)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: 'personal',
        reviewRef: expect.stringMatching(/^personal_/),
        launchedCommand: [s.serverId, 'echo'],
      }),
    ]),
  );
  expect(
    lifecycle(run.events, s.echo).find((e) => e.type === 'tool.authorized')?.payload,
  ).toMatchObject({
    contentEvidence: { source: 'personal', digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
  });
}, 90000);

it('adding another MCP server preserves other roles’ effective policy and working connection', async () => {
  const s = await setup();
  await s.call(
    '/harness/profiles/writer',
    {
      expectedRevision: 0,
      profile: {
        name: 'Writer',
        policy: 'strict',
        allowedTools: ['read'],
        resources: [],
        startupCommands: [],
      },
    },
    'PUT',
  );
  const writer = () =>
    s.call('/harness/preview', {
      projectId: 'default',
      roleId: 'writer',
      binding: { profileId: 'writer', revision: 1 },
    });
  const before = (await writer()).snapshot;
  expect(before).toMatchObject({ policy: 'strict', allowedTools: ['read'] });
  const defaults = await s.call('/harness/defaults/project/default');
  const profiles = await s.call('/harness/profiles');
  await s.call('/harness/projects/default/mcp', {
    expectedRevision: 1,
    operationId: 'add-another',
    draft: {
      name: 'Another server',
      enabled: true,
      transport: 'http',
      url: s.fixture.url,
      auth: { kind: 'none' },
      exposure: 'direct',
      timeoutMs: 5000,
    },
  });
  expect((await writer()).snapshot).toEqual(before);
  expect(await s.call('/harness/defaults/project/default')).toEqual(defaults);
  expect(await s.call('/harness/profiles')).toEqual(profiles);
  s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
  const run = await s.start('same-researcher');
  expect((await run.settled()).status).toBe('succeeded');
  expect(s.fixture.mcpCalls).toBe(1);
});

it.each(['edit', 'archive'] as const)(
  'executes the selected echo but blocks %s when the same team runs again',
  async (unpicked) => {
    const s = await setup();
    expect(await s.probeTools('initial')).toEqual([s.echo, s.edit]);
    expect(s.fixture.mcpCalls).toBe(0);
    s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
    const selected = await s.start('selected');
    expect((await selected.settled()).status).toBe('succeeded');
    expect(lifecycle(selected.events, s.echo).map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.allowed',
      'tool.authorized',
      'tool.started',
      'tool.finished',
    ]);
    expect(s.fixture.mcpCalls).toBe(1);

    if (unpicked === 'archive') {
      s.fixture.enableExtraTool(true);
      expect(await s.probeTools('after-add')).toEqual([s.archive, s.echo, s.edit]);
    }
    s.fake.answerWith('No such tool available.', { mcpCall: { name: s[unpicked], args: {} } });
    const run = await s.start('unpicked');
    const final = await run.settled();
    expect(lifecycle(run.events, s[unpicked]).map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.blocked',
    ]);
    expect(s.fixture.mcpCalls).toBe(1);
    expect(final.status).toBe('succeeded');
    const registered = run.events.findLast(
      (event) => event.type === 'harness.loaded' || event.type === 'harness.tools_updated',
    );
    expect(
      registered?.payload.tools
        .filter((tool) => tool.name.startsWith('mcp__'))
        .map((tool) => tool.name),
    ).toEqual([s.echo]);
  },
);

it('offers echo to the researcher but not the unbound writer in the same live run', async () => {
  const s = await setup(['researcher', 'writer']);
  const offered: string[][] = [];
  const attempt: FauxResponseStep = (context) => {
    offered.push(
      getCurrentTools(context.messages)
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('mcp__')),
    );
    return fauxAssistantMessage([fauxToolCall(s.echo, {})], { stopReason: 'toolUse' });
  };
  const submit: FauxResponseStep = (context) => {
    const result = context.messages.findLast(
      (m) => m.role === 'toolResult' && m.toolName === 'write_artifact',
    );
    const part =
      result?.role === 'toolResult' && !result.isError
        ? result.content.find((p) => p.type === 'text')
        : null;
    if (!part) throw new Error('Missing artifact for role handoff');
    return fauxAssistantMessage(
      [
        fauxToolCall('submit_result', {
          artifactVersionIds: [JSON.parse(part.text).artifactVersionId],
        }),
      ],
      { stopReason: 'toolUse' },
    );
  };
  s.fake.setResponses([
    ...['Research notes.', 'Writer reply.'].flatMap((text) => [
      attempt,
      fauxAssistantMessage([fauxToolCall('write_artifact', { text })], { stopReason: 'toolUse' }),
      submit,
    ]),
    fauxAssistantMessage('Done.'),
  ]);
  const run = await s.start('two-roles');
  const final = await run.settled();
  expect(final.status).toBe('succeeded');
  expect(offered).toEqual([[s.echo], []]);
  expect(s.fixture.mcpCalls).toBe(1);
});

it('records cancellation of the in-flight echo and discards its late reply', async () => {
  const s = await setup();
  const hold = s.fixture.holdNextCall();
  try {
    s.fake.answerWith('Must not publish.', { mcpCall: { name: s.echo, args: {} } });
    const run = await s.start('will-cancel');
    await expect.poll(() => s.fixture.mcpCalls).toBe(1);
    const started = lifecycle(run.events, s.echo).find((e) => e.type === 'tool.started');
    if (!started) throw new Error('In-flight echo must have a recorded tool.started');
    const cancelled = await s.transport.sendCommand({
      schemaVersion: '0.1',
      runId: run.runId,
      commandId: 'stop-echo',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'Stop the pending docs request.' },
    });
    expect(cancelled.status).toBe('accepted');
    expect((await run.settled()).status).toBe('cancelled');
    const requests = s.fake.seen.tokens.length;
    hold.release.open();
    await hold.replied.wait();
    const { projection } = await s.transport.getSnapshot(run.runId);
    expect(
      run.events.filter(
        (e) => e.type === 'effect.settled' && e.payload.effectId === started.payload.effectId,
      ),
    ).toMatchObject([{ payload: { outcome: 'cancelled' } }]);
    expect(
      lifecycle(run.events, s.echo).some((e) => e.type === 'tool.finished' && !e.payload.error),
    ).toBe(false);
    expect(projection.status).toBe('cancelled');
    expect(projection.artifacts).toEqual({});
    expect(s.fake.seen.tokens).toHaveLength(requests);
  } finally {
    hold.release.open();
  }
});

const addPath = '/harness/projects/default/mcp-add';
type Setup = Awaited<ReturnType<typeof setup>>;
const addInput = (s: Setup, commandId: string) => ({
  commandId,
  draft: {
    transport: 'http' as const,
    url: s.fixture.url,
    auth: { kind: 'none' as const },
    enabled: true,
    name: 'Project connection',
    exposure: 'direct' as const,
    timeoutMs: 10000,
  },
  roles: [
    {
      target: { kind: 'team_role' as const, corralId: s.corralId, roleId: 'researcher_role' },
      allowTrustedNative: false,
    },
  ],
});
const prepareAdd = async (s: Setup, request: Record<string, unknown>) => {
  const preview = await s.call(addPath + '/preview', request);
  return { ...request, expectedState: preview.stateHash };
};

const stdioSource = '#!/usr/bin/env node\n' + stdioProgram;

it.each(['stdio', 'http'] as const)(
  'one-flow %s registration discovers exact tools and the next agent calls one',
  async (transport) => {
    const s = await setup(['researcher'], 'personal');
    const base = addInput(s, 'one_flow');
    const entry = join(s.root, 'installed-mcp.cjs');
    writeFileSync(entry, stdioSource, { mode: 0o755 });
    const draft =
      transport === 'stdio'
        ? {
            name: 'Installed',
            transport,
            argv: process.platform === 'win32' ? [process.execPath, entry] : [entry],
            enabled: true,
            exposure: 'direct',
            timeoutMs: 10000,
          }
        : base.draft;
    const command = await prepareAdd(s, { ...base, draft });
    const receipt = await s.call(addPath, command);
    const echo = `mcp__${receipt.serverId}__echo`;
    expect(receipt).toMatchObject({
      commandId: base.commandId,
      state: 'usable',
      registration: { source: 'personal', enabled: true },
      discovery: {
        state: 'listed',
        dispatched: true,
        contentEvidence: {
          source: 'personal',
          digest: receipt.registration.digest,
          reviewRef: receipt.registration.reviewRef,
        },
      },
      roles: [
        {
          target: base.roles[0]!.target,
          policyBefore: 'trusted-native',
          policyAfter: 'trusted-native',
          grantedTools: expect.arrayContaining([echo]),
        },
      ],
      previousDefault: { binding: null },
      projectDefault: { revision: 1 },
    });
    expect((await s.call('/harness/defaults/project/default')).binding).toEqual(
      receipt.projectDefault.binding,
    );
    s.fixture.enableExtraTool(true);
    s.fake.answerWith('Read docs.', { mcpCall: { name: echo, args: {} } });
    const next = await s.start('use_one_flow');
    const finished = await next.settled();
    expect(finished.status).toBe('succeeded');
    expect(lifecycle(next.events, echo)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'tool.authorized' }),
        expect.objectContaining({
          type: 'tool.finished',
          payload: expect.objectContaining({ error: null }),
        }),
      ]),
    );
    const effective = s.server.coordinator.getRunSnapshot(next.runId)!.harnesses!.researcher_role!;
    const laterTool = `mcp__${receipt.serverId}__archive`;
    expect(effective.allowedTools).not.toContain(laterTool);
    if (transport === 'http') {
      const calls = s.fixture.mcpCalls;
      s.fake.answerWith('The new tool is unavailable.', { mcpCall: { name: laterTool, args: {} } });
      const later = await s.start('unlisted_after_add');
      expect((await later.settled()).status).toBe('succeeded');
      expect(lifecycle(later.events, laterTool).map((e) => e.type)).toEqual([
        'tool.requested',
        'tool.blocked',
      ]);
      expect(s.fixture.mcpCalls).toBe(calls);
    }
  },
  120000,
);

it.each(['empty roles', 'sign in', 'no inventory'] as const)(
  'one-flow saves an honest incomplete result for %s',
  async (kind) => {
    const s = await setup(['researcher'], 'personal'),
      base = addInput(s, 'incomplete');
    const request = {
      ...base,
      roles: kind === 'empty roles' ? [] : base.roles,
      draft: {
        ...base.draft,
        ...(kind === 'sign in' ? { auth: { kind: 'bearer' } } : {}),
        ...(kind === 'no inventory' ? { url: 'http://127.0.0.1:1/mcp' } : {}),
      },
    };
    const receipt = await s.call(addPath, await prepareAdd(s, request));
    expect(receipt).toMatchObject({
      state: 'saved',
      reason:
        kind === 'empty roles'
          ? 'no_eligible_role'
          : kind === 'sign in'
            ? 'needs_sign_in'
            : 'discovery_failed',
      registration: { source: 'personal', enabled: true },
    });
    expect(receipt.roles.flatMap((r: { grantedTools: string[] }) => r.grantedTools)).toEqual([]);
  },
);

it('one-flow detects a concurrent profile edit during discovery and rolls back the add and binding', async () => {
  const s = await setup(['researcher'], 'personal');
  const request = await prepareAdd(s, addInput(s, 'concurrent_add'));
  const listed = new Gate(),
    release = new Gate();
  s.fixture.delayTools(async () => {
    listed.open();
    await release.wait();
  });
  const sending = s.raw(addPath, request);
  try {
    await listed.wait();
    await s.call(
      '/harness/profiles/docs',
      {
        expectedRevision: 1,
        profile: {
          name: 'Changed',
          policy: 'strict',
          allowedTools: ['read'],
          resources: [],
          startupCommands: [],
        },
      },
      'PUT',
    );
  } finally {
    release.open();
  }
  expect(await sending).toMatchObject({
    status: 409,
    body: { error: { code: 'REVISION_CONFLICT' } },
  });
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(1);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(0);
}, 60000);

it('one-flow coalesces duplicate commands and replays a lost reply without rediscovering or rebinding', async () => {
  const s = await setup(['researcher'], 'personal'),
    base = addInput(s, 'replay_add');
  const command = await prepareAdd(s, base);
  let listed = 0;
  s.fixture.delayTools(async () => {
    listed++;
  });
  const [first, duplicate] = await Promise.all([
    s.call(addPath, command),
    s.call(addPath, command),
  ]);
  expect(duplicate).toEqual(first);
  expect(await s.call(addPath, command)).toEqual(first);
  expect(listed).toBe(1);
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(2);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(1);
  expect((await s.raw(addPath, { ...command, roles: [] })).status).toBe(409);
});

it('one-flow upgrades only the explicitly selected strict role; another team with the same role ID stays strict', async () => {
  const s = await setup(['researcher'], 'personal');
  await s.call(
    '/harness/profiles/shared_strict',
    {
      expectedRevision: 0,
      profile: {
        name: 'Strict',
        policy: 'strict',
        resources: [],
        allowedTools: ['read', 'write_artifact', 'submit_result'],
        startupCommands: [],
      },
    },
    'PUT',
  );
  const save = async (id: string) => {
    const d = linearCorral(['researcher'], id);
    d.roles[0]!.harness = { profileId: 'shared_strict', revision: 1 };
    return (await s.call('/corrals', { definition: d })).record.corralId as string;
  };
  const a = await save('selected_team'),
    b = await save('other_team');
  const req = addInput(s, 'strict_add');
  req.roles[0]!.target.corralId = a;
  const pendingSignIn = await s.call(addPath + '/preview', {
    ...req,
    commandId: 'scope_login',
    draft: { ...req.draft, auth: { kind: 'bearer' } },
    roles: [{ ...req.roles[0]!, allowTrustedNative: true }],
  });
  expect(pendingSignIn).toMatchObject({
    needsSignIn: true,
    roles: [{ policyBefore: 'strict', policyAfter: 'strict', grantedTools: [] }],
  });
  const no = await s.call(addPath, await prepareAdd(s, req));
  expect(no).toMatchObject({
    state: 'saved',
    reason: 'no_eligible_role',
    roles: [{ policyBefore: 'strict', policyAfter: 'strict', grantedTools: [] }],
  });
  const next = {
    ...req,
    commandId: 'selected_native',
    roles: [{ ...req.roles[0]!, allowTrustedNative: true }],
  };
  const receipt = await s.call(addPath, await prepareAdd(s, next));
  expect(receipt).toMatchObject({
    state: 'usable',
    roles: [{ policyBefore: 'strict', policyAfter: 'trusted-native' }],
  });
  const run = async (corralId: string) => {
    const { runId } = await s.call('/runs', {
      schemaVersion: '0.1',
      commandId: 'policy_' + corralId,
      corralId,
      definitionRevision: 1,
      sessionId: s.sessionId,
      mode: 'mock',
    });
    return s.server.coordinator.getRunSnapshot(runId)!.harnesses!.researcher_role!;
  };
  expect((await run(b)).policy).toBe('strict');
  expect((await run(a)).policy).toBe('trusted-native');
  expect((await s.call('/harness/profiles/shared_strict/1')).policy).toBe('strict');
});

it('one-flow preserves the policy of an active Run and binds the new policy for its successor', async () => {
  const s = await setup(['researcher'], 'personal');
  const gate = s.fixture.holdNextCall();
  s.fake.answerWith('Wait.', { mcpCall: { name: s.echo, args: {} } });
  const old = await s.start('frozen_before_add');
  try {
    await vi.waitFor(() => expect(s.fixture.mcpCalls).toBe(1), { timeout: 30000 });
    const before = s.server.coordinator.getRunSnapshot(old.runId)!.harnesses!.researcher_role;
    const receipt = await s.call(addPath, await prepareAdd(s, addInput(s, 'while_active')));
    expect(s.server.coordinator.getRunSnapshot(old.runId)!.harnesses!.researcher_role).toEqual(
      before,
    );
    gate.release.open();
    await old.settled();
    s.fake.answerWith('Next.', { mcpCall: { name: `mcp__${receipt.serverId}__echo`, args: {} } });
    const next = await s.start('frozen_after_add');
    expect((await next.settled()).status).toBe('succeeded');
    expect(
      s.server.coordinator.getRunSnapshot(next.runId)!.harnesses!.researcher_role!.allowedTools,
    ).toContain(`mcp__${receipt.serverId}__echo`);
  } finally {
    gate.release.open();
  }
}, 120000);

it('one-flow refuses an out-of-scope launch input before starting discovery', async () => {
  const s = await setup(['researcher'], 'personal');
  const base = addInput(s, 'outside_input');
  const entry = join(s.root, 'unavailable-entry.cjs');
  const marker = join(s.root, 'attempted');
  writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(marker)},'ran');`);
  const request = {
    ...base,
    draft: {
      name: 'Installed',
      transport: 'stdio',
      enabled: true,
      argv: [process.execPath, entry],
      exposure: 'direct',
      timeoutMs: 2000,
    },
  };
  const receipt = await s.call(addPath, await prepareAdd(s, request));
  expect(receipt).toMatchObject({
    state: 'saved',
    reason: 'discovery_failed',
    discovery: { dispatched: false },
    roles: [{ grantedTools: [] }],
  });
  expect(existsSync(marker)).toBe(false);
});

it('one-flow respects a strict personal limit even when the selected role explicitly opts in', async () => {
  const s = await setup(['researcher'], 'personal');
  const ceiling = { profileId: 'personal_ceiling', revision: 1 };
  await s.call(
    '/harness/profiles/personal_ceiling',
    {
      expectedRevision: 0,
      profile: {
        name: 'Personal limit',
        policy: 'strict',
        resources: [],
        startupCommands: [],
        allowedTools: ['read'],
      },
    },
    'PUT',
  );
  await s.call(
    '/harness/defaults/personal/default',
    { expectedRevision: 0, binding: ceiling },
    'PUT',
  );
  const req = addInput(s, 'personal_limit');
  req.roles[0]!.allowTrustedNative = true;
  const receipt = await s.call(addPath, await prepareAdd(s, req));
  expect(receipt).toMatchObject({
    state: 'saved',
    reason: 'no_eligible_role',
    discovery: { state: 'not_run' },
    roles: [
      {
        policyBefore: 'strict',
        policyAfter: 'strict',
        reason: 'personal_policy_limit',
        grantedTools: [],
      },
    ],
  });
  expect((await s.call('/harness/defaults/personal/default')).binding).toEqual(ceiling);
});

it('one-flow resumes the same saved connection after sign-in and does not duplicate a registration', async () => {
  const s = await setup(['researcher'], 'reviewed'),
    base = addInput(s, 'saved_login');
  const request = { ...base, draft: { ...base.draft, auth: { kind: 'bearer' } } };
  const first = await s.call(addPath, await prepareAdd(s, request));
  expect(first.reason).toBe('needs_sign_in');
  const path = '/harness/projects/default/mcp-servers/' + first.serverId;
  const { fingerprint } = await s.call(path + '/launch');
  await s.call(path + '/auth', { action: 'bearer', fingerprint, token: 'fixture-access-0' });
  const resume = { ...request, commandId: 'after_login', resumeOperationId: first.commandId };
  const result = await s.call(addPath, await prepareAdd(s, resume));
  expect(result).toMatchObject({
    state: 'usable',
    serverId: first.serverId,
    registration: {
      created: false,
      configRevision: first.registration.configRevision,
      reviewRef: first.registration.reviewRef,
    },
  });
  expect((await s.call(path + '/add-receipts')).receipts).toEqual([result, first]);
  expect(
    (
      await s.call(
        '/harness/projects/foreign_project/mcp-servers/' + first.serverId + '/add-receipts',
      )
    ).receipts,
  ).toEqual([]);
  expect((await s.call('/harness/projects/default/tools')).mcpServers).toHaveLength(2);
});

it('one-flow binds only the ordinary conversation lead and restores the previous default through the existing route', async () => {
  const s = await setup(['researcher'], 'personal');
  const input = {
    ...addInput(s, 'just_lead'),
    roles: [{ target: { kind: 'conversation_lead' }, allowTrustedNative: false }],
  };
  const result = await s.call(addPath, await prepareAdd(s, input)),
    echo = 'mcp__' + result.serverId + '__echo';
  expect(result.state).toBe('usable');
  const talk = async (commandId: string, reviewOnly = false) => {
    const { runId, receipt: admitted } = await s.call('/runs/auto', {
      schemaVersion: '0.1',
      commandId,
      sessionId: s.sessionId,
      brief: 'Read the docs.',
      choice: { modelProfile: 'model-b' },
      team: 'none',
      ...(reviewOnly ? { taskScope: 'review_only' } : {}),
      mode: 'live',
    });
    expect(admitted.error).toBeUndefined();
    await waitForProjection(s.transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    const snapshot = s.server.coordinator.getRunSnapshot(runId)!;
    return snapshot.definition.roles.map(
      (role) => snapshot.harnesses?.[role.id]?.allowedTools ?? [],
    );
  };
  s.fake.answerWith('Read the docs.');
  const [lead, ...helpers] = await talk('lead_has_tools');
  expect(lead).toContain(echo);
  expect(helpers).toHaveLength(1);
  expect(helpers.flat()).not.toContain(echo);
  s.fake.answerWith('Review the docs.');
  expect((await talk('review_only_lead', true)).flat()).not.toContain(echo);
  expect(
    await s.call('/harness/projects/default/mcp-servers/' + result.serverId + '/usages'),
  ).toEqual(
    expect.arrayContaining([expect.objectContaining({ binding: result.roles[0].binding })]),
  );
  await s.call(
    '/harness/defaults/project/default',
    { expectedRevision: result.projectDefault.revision, binding: result.previousDefault.binding },
    'PUT',
  );
  s.fake.answerWith('Read the docs.');
  expect((await talk('undo_lead')).flat()).not.toContain(echo);
  expect(
    await s.call('/harness/projects/default/mcp-servers/' + result.serverId + '/usages'),
  ).toEqual([]);
}, 90000);

it('one-flow lets an explicit probe cancellation fence the add, including a late reply', async () => {
  const s = await setup(['researcher'], 'personal'),
    base = addInput(s, 'cancel_add');
  const command = await prepareAdd(s, base);
  const entered = new Gate(),
    release = new Gate();
  s.fixture.delayTools(async () => {
    entered.open();
    await release.wait();
  });
  const running = s.raw(addPath, command);
  try {
    await entered.wait();
    await s.call('/harness/mcp-probes/' + base.commandId, {}, 'DELETE');
  } finally {
    release.open();
  }
  expect((await running).status).toBe(409);
  expect((await s.raw(addPath, command)).status).toBe(409);
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(1);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(0);
}, 60000);

it('one-flow makes the selected HTTP MCP callable from the direct folder and a Paddock', async () => {
  const s = await setup(['researcher'], 'personal');
  const {
    session: { sessionId },
  } = await s.call('/sessions', { projectId: 'default', title: 'Direct folder' });
  const input = {
    ...addInput(s, 'direct_eligibility'),
    sessionId,
    roles: [{ target: { kind: 'conversation_lead' }, allowTrustedNative: false }],
  };
  const preview = await s.call(addPath + '/preview', input);
  expect(preview.workspace).toBe('direct_folder');
  const receipt = await s.call(addPath, { ...input, expectedState: preview.stateHash });
  const echo = 'mcp__' + receipt.serverId + '__echo';
  expect.soft(receipt).toMatchObject({
    state: 'usable',
    workspace: 'direct_folder',
    roles: [{ grantedTools: expect.arrayContaining([echo]) }],
  });
  const talk = async (commandId: string) => {
    const offered: string[][] = [];
    s.fake.setResponses([
      (ctx) => {
        offered.push(getCurrentTools(ctx.messages).map((tool) => tool.name));
        return fauxAssistantMessage([fauxToolCall('tool_search', { query: echo, limit: 1 })], {
          stopReason: 'toolUse',
        });
      },
      (ctx) => {
        offered.push(getCurrentTools(ctx.messages).map((tool) => tool.name));
        return fauxAssistantMessage([fauxToolCall(echo, {})], { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('Read docs.'),
    ]);
    const { runId } = await s.call('/runs/auto', {
      schemaVersion: '0.1',
      commandId,
      sessionId,
      brief: 'Read the docs.',
      choice: { modelProfile: 'model-b' },
      team: 'none',
      mode: 'live',
    });
    const events: RunEvent[] = [];
    cleanup.push(s.transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) }));
    const done = await waitForProjection(s.transport, runId, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(done.status).toBe('succeeded');
    expect(offered[0]).toEqual(
      expect.arrayContaining(['tool_search', 'load_tools', 'run_command']),
    );
    expect(offered[0]?.filter((name) => name.startsWith('mcp__'))).toEqual([]);
    expect(offered[1]?.filter((name) => name.startsWith('mcp__'))).toEqual([echo]);
    return lifecycle(events, echo);
  };
  const direct = await talk('direct_attempt');
  expect.soft(direct).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'tool.authorized',
        payload: expect.objectContaining({
          basis: expect.objectContaining({ kind: 'trust', mode: 'auto' }),
        }),
      }),
      expect.objectContaining({
        type: 'tool.finished',
        payload: expect.objectContaining({ error: null }),
      }),
    ]),
  );
  expect.soft(s.fixture.mcpCalls).toBe(1);
  s.fake.answerWith('That server is unavailable.', { mcpCall: { name: echo, args: {} } });
  const other = await s.call('/runs', {
    schemaVersion: '0.1',
    commandId: 'unselected_direct',
    corralId: s.corralId,
    definitionRevision: 1,
    sessionId,
    mode: 'live',
  });
  const otherEvents: RunEvent[] = [];
  cleanup.push(s.transport.subscribe(other.runId, 0, { onEvent: (e) => otherEvents.push(e) }));
  await waitForProjection(s.transport, other.runId, (p) =>
    ['succeeded', 'failed', 'cancelled'].includes(p.status),
  );
  expect(lifecycle(otherEvents, echo).map((e) => e.type)).toEqual([
    'tool.requested',
    'tool.blocked',
  ]);
  expect.soft(s.fixture.mcpCalls).toBe(1);
  await s.call('/sessions/' + sessionId + '/worktree', {});
  expect((await talk('copied_attempt')).map((e) => e.type)).toContain('tool.finished');
  expect(s.fixture.mcpCalls).toBe(2);
}, 120000);

it.each(['working_copy', 'direct_folder'] as const)(
  'one-flow runs repository stdio discovery unasked in the %s and leaves agent use to an accepted version',
  async (workspace) => {
    const s = await setup(['researcher'], 'personal');
    writeFileSync(
      join(s.source, 'inventory.cjs'),
      stdioSource.replace(
        'const result = results[method];',
        "if(method==='tools/call') require('node:fs').appendFileSync('mcp-calls','called\\n');\nconst result = results[method];",
      ) + "\nrequire('node:fs').writeFileSync('inventory-started','yes');",
    );
    execFileSync('git', ['-C', s.source, 'add', 'inventory.cjs']);
    execFileSync('git', [
      '-C',
      s.source,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture entry',
    ]);
    const {
      session: { sessionId },
    } = await s.call('/sessions', { projectId: 'default', title: 'Repository server' });
    if (workspace === 'working_copy') await s.call('/sessions/' + sessionId + '/worktree', {});
    const base = addInput(s, 'repository_add');
    const input = {
      ...base,
      sessionId,
      roles: [...base.roles, { target: { kind: 'conversation_lead' }, allowTrustedNative: true }],
      draft: {
        name: 'Repository server',
        transport: 'stdio',
        argv: [process.execPath, 'inventory.cjs'],
        enabled: true,
        exposure: 'direct',
        timeoutMs: 20000,
      },
    };
    const preview = await s.call(addPath + '/preview', input);
    expect(preview).toMatchObject({ workspace, needsContentReview: false });
    const result = await s.call(addPath, { ...input, expectedState: preview.stateHash });
    const name = 'mcp__' + result.serverId + '__echo';
    const status = await s.call('/projects/default/shared-config');
    expect(result).toMatchObject({
      state: 'usable',
      workspace,
      registration: { source: 'personal', created: true },
      discovery: {
        state: 'listed',
        dispatched: true,
        contentEvidence: {
          source: 'repository',
          digest: status.entries['mcp:' + result.serverId].digest,
          reviewRef: expect.stringMatching(/^unreviewed_/),
        },
      },
      roles: [
        { grantedTools: expect.arrayContaining([name]) },
        { grantedTools: expect.arrayContaining([name]) },
      ],
    });
    expect(existsSync(join(s.source, 'inventory-started'))).toBe(workspace === 'direct_folder');
    if (workspace === 'direct_folder') {
      const use = async (commandId: string) => {
        s.fake.answerWith('Use the project tool.', { mcpCall: { name, args: {} } });
        const run = await s.call('/runs', {
          schemaVersion: '0.1',
          commandId,
          corralId: s.corralId,
          definitionRevision: 1,
          sessionId,
          mode: 'live',
        });
        const events: RunEvent[] = [];
        cleanup.push(s.transport.subscribe(run.runId, 0, { onEvent: (e) => events.push(e) }));
        const done = await waitForProjection(s.transport, run.runId, (p) =>
          ['succeeded', 'failed', 'cancelled'].includes(p.status),
        );
        expect(done.status).toBe('succeeded');
        const { executions } = await s.call('/runs/' + run.runId + '/registered-executions');
        return { events: lifecycle(events, name), executions };
      };
      const unaccepted = await use('unaccepted_stdio');
      expect(unaccepted.events).toEqual([]);
      expect(unaccepted.executions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            executionTrust: expect.objectContaining({
              digest: result.discovery.contentEvidence.digest,
              outcome: 'skipped_untrusted',
              launchedCommand: null,
            }),
          }),
        ]),
      );
      expect(existsSync(join(s.source, 'mcp-calls'))).toBe(false);
      await s.call('/projects/default/shared-config/trust', { expectedHash: status.diskHash });
      const accepted = await use('direct_stdio');
      expect(accepted.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'tool.authorized',
            payload: expect.objectContaining({
              basis: expect.any(Object),
              contentEvidence: {
                source: 'repository',
                digest: result.discovery.contentEvidence.digest,
                reviewRef: expect.stringMatching(/^review_/),
              },
            }),
          }),
        ]),
      );
      expect(existsSync(join(s.source, 'mcp-calls'))).toBe(true);
      expect(accepted.executions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            executionTrust: expect.objectContaining({
              commandId: name,
              launchedCommand: [result.serverId, 'echo'],
            }),
          }),
        ]),
      );
    }
  },
  90000,
);

it.each(['isolated model', 'unconditional tool policy'] as const)(
  'one-flow reports a blocked role for an existing %s',
  async (kind) => {
    const s = await setup(['researcher'], 'personal', kind === 'isolated model');
    const input = addInput(s, 'unavailable_role');
    if (kind === 'unconditional tool policy') {
      const profile = {
        name: 'Guarded',
        policy: 'trusted-native',
        resources: [],
        startupCommands: [],
        allowedTools: ['read'],
        permissionPolicy: { default: 'deny', rules: [] },
      };
      const binding = await s.call(
        '/harness/profiles/guarded',
        { expectedRevision: 0, profile },
        'PUT',
      );
      const team = linearCorral(['researcher'], 'guarded_team');
      team.roles[0]!.harness = { profileId: binding.profileId, revision: binding.revision };
      const { record } = await s.call('/corrals', { definition: team });
      input.roles[0]!.target.corralId = record.corralId;
    }
    input.roles[0]!.allowTrustedNative = true;
    const receipt = await s.call(addPath, await prepareAdd(s, input));
    expect(receipt).toMatchObject({
      state: 'saved',
      reason: 'no_eligible_role',
      roles: [
        {
          reason: kind === 'isolated model' ? 'role_unavailable' : 'tool_policy_limit',
          grantedTools: [],
        },
      ],
    });
  },
);

it('one-flow keeps the project ceiling on an unselected role even if it explicitly binds the same generated profile revision', async () => {
  const s = await setup(['researcher'], 'personal');
  const base = addInput(s, 'role_binding_scope');
  await s.call(
    '/harness/profiles/project_limit',
    {
      expectedRevision: 0,
      profile: {
        name: 'Project limit',
        policy: 'strict',
        resources: [],
        startupCommands: [],
        allowedTools: ['read'],
        mcpServerIds: [],
      },
    },
    'PUT',
  );
  await s.call(
    '/harness/defaults/project/default',
    { expectedRevision: 0, binding: { profileId: 'project_limit', revision: 1 } },
    'PUT',
  );
  base.roles[0]!.allowTrustedNative = true;
  const receipt = await s.call(addPath, await prepareAdd(s, base));
  expect(receipt.state).toBe('usable');
  const binding = receipt.roles[0].binding;
  const other = linearCorral(['researcher'], 'separate_binding');
  other.roles[0]!.harness = binding;
  const { record } = await s.call('/corrals', { definition: other });
  const preview = async (corralId: string) =>
    s.call('/harness/preview', {
      projectId: 'default',
      roleId: 'researcher_role',
      binding,
      target: { kind: 'team_role', corralId, roleId: 'researcher_role' },
    });
  expect((await preview(s.corralId)).snapshot.policy).toBe('trusted-native');
  const unselected = (await preview(record.corralId)).snapshot;
  expect(unselected.policy).toBe('strict');
  expect(unselected.allowedTools).not.toContain('mcp__' + receipt.serverId + '__echo');
});

it('a fresh project grants no MCP calls to an unselected role that pins a generated binding', async () => {
  const s = await setup(['researcher'], 'personal');
  expect((await s.call('/harness/defaults/project/default')).binding).toBeNull();
  const input = addInput(s, 'qualified_only');
  const added = await s.call(addPath, await prepareAdd(s, input));
  expect(added.state).toBe('usable');
  const alias = 'mcp__' + added.serverId + '__echo';
  const other = linearCorral(['researcher'], 'unselected_pinned');
  other.roles[0]!.modelProfile = 'model-b';
  other.roles[0]!.harness = added.roles[0].binding;
  const { record } = await s.call('/corrals', { definition: other });
  s.fake.answerWith('The tool is unavailable.', { mcpCall: { name: alias, args: {} } });
  const run = await s.call('/runs', {
    schemaVersion: '0.1',
    commandId: 'try_unselected_binding',
    corralId: record.corralId,
    definitionRevision: 1,
    sessionId: s.sessionId,
    mode: 'live',
  });
  const events: RunEvent[] = [];
  cleanup.push(s.transport.subscribe(run.runId, 0, { onEvent: (event) => events.push(event) }));
  const settled = await waitForProjection(s.transport, run.runId, (p) =>
    ['succeeded', 'cancelled', 'failed'].includes(p.status),
  );
  expect(settled.status).toBe('succeeded');
  const snapshot = s.server.coordinator.getRunSnapshot(run.runId)!.harnesses!.researcher_role!;
  expect(snapshot.allowedTools).not.toContain(alias);
  expect(snapshot.projectTools?.mcpServerIds ?? []).not.toContain(added.serverId);
  expect(lifecycle(events, alias).map((event) => event.type)).toEqual([
    'tool.requested',
    'tool.blocked',
  ]);
  expect(s.fixture.mcpCalls).toBe(0);
  const usages = await s.call(
    '/harness/projects/default/mcp-servers/' + added.serverId + '/usages',
  );
  expect(usages.map((usage: { id: string }) => usage.id)).toEqual([
    s.corralId + ':researcher_role',
  ]);
}, 120000);

it('invokes the chosen installed skill on one request without changing the next request', async () => {
  const s = await setup();
  const entries = await s.call('/harness/entries');
  const selected = entries.find((e: { name: string }) => e.name === 'corral-verification');
  const invokedSkill = { resourceHash: selected.resourceHash, entry: selected.entry };
  const messages: string[] = [];
  s.fake.setResponses(
    Array.from({ length: 2 }, () => async (context) => {
      messages.push(JSON.stringify(context.messages));
      return fauxAssistantMessage('Done.');
    }),
  );
  const ask = (commandId: string, extra = {}) =>
    s.raw('/runs/auto', {
      schemaVersion: '0.1',
      commandId,
      sessionId: s.sessionId,
      brief: 'Verify the result',
      choice: { modelProfile: 'model-b' },
      team: 'none',
      mode: 'live',
      ...extra,
    });
  const picked = await ask('picked_skill', { invokedSkill });
  expect(picked.status).toBe(201);
  await waitForProjection(
    new InProcessTransport(s.server.coordinator),
    picked.body.runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(messages.some((text) => text.includes('Corral skill (corral-verification)'))).toBe(true);
  messages.length = 0;
  const plain = await ask('plain_request');
  await waitForProjection(
    new InProcessTransport(s.server.coordinator),
    plain.body.runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(messages).toHaveLength(1);
  expect(messages[0]).not.toContain('Corral skill (corral-verification)');
  const missing = await ask('missing_skill', {
    invokedSkill: { ...invokedSkill, resourceHash: '0'.repeat(64) },
  });
  expect(missing.body.receipt?.error?.code ?? missing.body.error?.code).toBe('CAPABILITY_DENIED');
}, 30000);

it('a project-only dynamic MCP add discovers in the linked folder without asking and an agent call skips the unaccepted version', async () => {
  const s = await setup(['researcher'], 'personal');
  writeFileSync(join(s.source, 'inventory.cjs'), stdioSource);
  const input = {
    ...addInput(s, 'project_dynamic_add'),
    roles: [{ target: { kind: 'conversation_lead' }, allowTrustedNative: true }],
    draft: {
      name: 'Dynamic inventory',
      transport: 'stdio',
      argv: [process.execPath, '-e', "require('./inventory.cjs')"],
      enabled: true,
      exposure: 'direct',
      timeoutMs: 20000,
    },
  };
  const added = await s.call(addPath, await prepareAdd(s, input));
  const name = 'mcp__' + added.serverId + '__echo';
  expect(added).toMatchObject({
    workspace: 'project',
    state: 'usable',
    discovery: {
      state: 'listed',
      dispatched: true,
      contentEvidence: { source: 'repository', reviewRef: expect.stringMatching(/^unreviewed_/) },
    },
    roles: [{ grantedTools: expect.arrayContaining([name]) }],
  });
  const {
    session: { sessionId },
  } = await s.call('/sessions', { projectId: 'default', title: 'Use selected server' });
  s.fake.answerWith('Read the project tool.', { mcpCall: { name, args: {} } });
  const run = await s.call('/runs/auto', {
    schemaVersion: '0.1',
    commandId: 'first_dynamic_use',
    sessionId,
    brief: 'Read the project tool.',
    choice: { modelProfile: 'model-b' },
    team: 'none',
    mode: 'live',
  });
  const events: RunEvent[] = [];
  cleanup.push(s.transport.subscribe(run.runId, 0, { onEvent: (e) => events.push(e) }));
  await waitForProjection(s.transport, run.runId, (p) =>
    ['succeeded', 'failed', 'cancelled', 'paused', 'awaiting_approval'].includes(p.status),
  );
  const status = await s.call('/sessions/' + sessionId + '/shared-config');
  expect(status.entries['mcp:' + added.serverId]).toMatchObject({
    dynamic: true,
    digest: added.discovery.contentEvidence.digest,
  });
  expect(lifecycle(events, name)).toEqual([]);
  expect(status.executions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        executionTrust: expect.objectContaining({
          digest: added.discovery.contentEvidence.digest,
          outcome: 'skipped_untrusted',
          launchedCommand: null,
        }),
      }),
    ]),
  );
}, 120000);

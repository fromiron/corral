import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ConversationBranchesApi,
  HttpSseTransport,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import type { AgentStartInput, RunEvent, RunReference } from '@corral/contracts';
import {
  InProcessTransport,
  loopRoundEvidence,
  ToolRefusal,
  teamTemplate,
  waitForProjection,
} from '@corral/core';
import {
  openDatabase,
  openReadOnlyDatabase,
  SqliteCorralRepository,
  SqliteRunStore,
} from '@corral/storage-sqlite';
import {
  collaborationCorral,
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  copyHistoricalComparison,
  prePermissionDatabase,
  seedHistoricalConversation,
} from '../../../packages/storage-sqlite/test/pre-permission-database.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { WorkspaceAccessStore } from '../src/files/workspace-access.ts';
import { startCorralServer } from '../src/index.ts';
import * as owned from '../src/processes/owned-process.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

// docs/specs/features/sub-sessions.md over HTTP: opening from a Paddock, the start state, the
// command's idempotency and the parent-merge read.

vi.setConfig({ testTimeout: 40_000 });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
const short = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 6);

async function setup(
  agents: ConstructorParameters<typeof ScriptedAgentAdapter>[0] = { turns: 1 },
  live = false,
  clock?: FakeClock,
  workspaceAlias = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-sub-session-http-'));
  if (workspaceAlias) {
    const physical = join(root, 'workspace-data');
    mkdirSync(physical);
    symlinkSync(
      physical,
      join(root, 'workspace'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  writeFileSync(join(original, '.gitignore'), '.env\n');
  for (const name of ['a.txt', 'd.txt']) writeFileSync(join(original, name), `${name}\n`);
  git(original, 'add', '.');
  git(original, 'commit', '-qm', 'first');
  const token = 'sub-sessions-http-fixture-0123456789abcdef';
  const fake = live
    ? fakeOpenAI({
        configDir: join(root, 'config'),
        codexLogin: {},
        ...(clock ? { imageInput: true } : {}),
      })
    : null;
  const ids = new SequentialIdFactory();
  if (fake) fake.live.agents = () => new ScriptedAgentAdapter(agents);
  const start = () =>
    startCorralServer({
      workspace: join(root, 'workspace'),
      worktreeRoot: join(root, 'copies'),
      bootstrapToken: token,
      agents: new ScriptedAgentAdapter(agents),
      ...(clock ? { clock, timers: clock, ids } : {}),
      ...(fake ? { live: { ...fake.live, defaultProfiles: async () => FAKE_PROFILES } } : {}),
      port: 0,
    });
  let server = await start();
  cleanups.push(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const signIn = () =>
    fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  let login = await signIn();
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '');
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const repository = new RestCorralRepository(options);
  const workspaces = new WorkspacesApi(options);
  await workspaces.bind('default', original);
  const created = await repository.createSession({ projectId: 'default', title: 'Login work' });
  assert(created.ok);
  const parent = created.session.sessionId;
  const post = (path: string, body: unknown) =>
    call(`${server.url}/api/v1${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const open = (sessionId: string, body: unknown) =>
    post(`/sessions/${sessionId}/sub-sessions`, body);
  const parentMerge = (sessionId: string) =>
    call(`${server.url}/api/v1/sessions/${sessionId}/parent-merge`);
  // The copies root holds one folder per binding; the fixture binds exactly one.
  const copy = (sessionId: string) =>
    join(root, 'copies', readdirSync(join(root, 'copies'))[0] ?? '', sessionId);
  return {
    root,
    original,
    get server() {
      return server;
    },
    async restart() {
      await server.close();
      server = await start();
      login = await signIn();
    },
    async reopenDraftStorage() {
      await server.close();
      const db = openDatabase(join(root, 'workspace', '.corral', 'corral.db'));
      db.pragma('user_version = 72');
      db.close();
      server = await start();
      login = await signIn();
    },
    async reopenPrePermissionComparison() {
      await server.close();
      const path = join(root, 'workspace', '.corral', 'corral.db');
      const source = join(root, 'current-fixture.db');
      renameSync(path, source);
      copyHistoricalComparison(path, source);
      server = await start();
      login = await signIn();
    },
    repository,
    workspaces,
    parent,
    open,
    parentMerge,
    copy,
    call,
    post,
  };
}

it('opens, lists and scrolls the remaining conversation after retiring an unattested Run in 0069', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corral-history-0069-'));
  mkdirSync(join(root, '.corral'));
  const seed = prePermissionDatabase(join(root, '.corral', 'corral.db'));
  const { sessionId, omitted, attested, retired, independent, derived } =
    await seedHistoricalConversation(seed);
  seed.close();
  const token = 'history-layout-fixture-0123456789abcdef';
  const server = await startCorralServer({
    workspace: root,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 0 }),
    port: 0,
  });
  cleanups.push(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const headers = {
    origin: server.url,
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0]!,
    'x-corral-csrf': login.headers.get('x-corral-csrf')!,
  };
  const options = {
    baseUrl: server.url,
    fetch: (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(url, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers },
      }),
  };
  const repo = new RestCorralRepository(options),
    transport = new HttpSseTransport(options);
  expect((await repo.getSession(sessionId))?.entries.map((e) => e.text)).toEqual([
    'omitted',
    'attested',
  ]);
  expect((await transport.listRuns()).map((r) => r.runId).sort()).toEqual(
    [omitted, attested, independent].sort(),
  );
  for (const run of [omitted, attested, independent]) {
    const last = (await transport.getSnapshot(run)).projection.lastSeq;
    const seen: RunEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      const stop = transport.subscribe(run, 0, {
        onError: reject,
        onEvent(event) {
          seen.push(event);
          if (event.runSeq === last) {
            stop();
            resolve();
          }
        },
      });
    });
    expect(seen.map((e) => e.runSeq)).toEqual(Array.from({ length: last }, (_, i) => i + 1));
  }
  expect((await transport.listRuns()).some((r) => r.runId === derived)).toBe(false);
  expect(await new WorkspacesApi(options).exportRunArchive(independent)).toMatchObject({
    visibility: 'public',
  });
  const api = async (path: string) => options.fetch(`${server.url}/api/v1${path}`);
  const inbox = await api('/projects/default/inbox');
  expect(inbox.status).toBe(200);
  expect(await inbox.text()).not.toContain(retired);
  const privateExport = await options.fetch(`${server.url}/api/v1/runs/${omitted}/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ privateTranscript: true }),
  });
  const archive = await privateExport.json();
  const importArchive = (body: unknown) =>
    options.fetch(`${server.url}/api/v1/history/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const broken = structuredClone(archive);
  delete broken.events[0].payload.permissionModeSource;
  const malformed = await importArchive(broken);
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ error: { code: 'SCHEMA_INVALID' } });
  delete archive.snapshot.permissionMode;
  delete archive.snapshot.permissionModeSource;
  delete archive.events[0].payload.permissionMode;
  delete archive.events[0].payload.permissionModeSource;
  for (const mode of [undefined, 'accept_edits']) {
    if (mode) {
      archive.snapshot.permissionMode = mode;
      archive.events[0].payload.permissionMode = mode;
    }
    const imported = await importArchive(archive);
    expect(imported.status).toBe(422);
    expect(await imported.json()).toMatchObject({ error: { code: 'ARCHIVE_FORMAT_RETIRED' } });
  }
});

it('only links a delegated attempt owned by the parent and reads its exact origin back', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const transport = new InProcessTransport(s.server.coordinator);
  const { runId } = s.server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'delegated_run',
    sessionId: s.parent,
    mode: 'mock',
    definition: collaborationCorral(),
  });
  assert(runId);
  const projection = await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  const execution = Object.values(projection.executions).find(
    (e) => e.parentExecutionId && e.nodeId === 'helper',
  );
  assert(execution);
  const delegationOrigin = {
    sourceRunId: runId,
    sourceExecutionId: execution.executionId,
    sourceTaskId: execution.taskId,
    sourceAttemptNo: execution.attemptNo,
  };
  const input = { commandId: 'open_delegation', title: 'Delegated work', delegationOrigin };
  const stale = await s.open(s.parent, {
    ...input,
    delegationOrigin: { ...delegationOrigin, sourceAttemptNo: 2 },
  });
  expect(stale.status).toBe(409);
  const opened = await s.open(s.parent, input);
  expect(opened.status).toBe(201);
  const { sessionId } = await opened.json();
  expect(await s.repository.getSession(sessionId)).toMatchObject({
    parentSessionId: s.parent,
    delegationOrigin,
    entries: [],
  });
  expect(await (await s.open(s.parent, input)).json()).toEqual({ sessionId });
  expect(await (await s.open(s.parent, { ...input, commandId: 'other_open' })).json()).toEqual({
    sessionId,
  });
});

it('starts two different model runs with one exact prompt, independent copies and stable receipt IDs', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  await s.workspaces.configure('default', {
    setupCommand: 'echo ready > ready.txt',
    setupRevision: 0,
  });
  writeFileSync(join(s.copy(s.parent), 'uncommitted.txt'), 'parent snapshot\n');
  const path = `/sessions/${s.parent}/compare-launch`;
  const input = {
    commandId: 'compare_prompt',
    prompt: 'Compare the login behavior.\nUse the reports.',
    modelProfiles: ['model-a', 'model-b'],
    mode: 'mock',
    permissionMode: 'ask',
  };
  const opened = await s.post(path, input);
  expect(opened.status).toBe(201);
  const { sides } = await opened.json();
  expect(sides).toHaveLength(2);
  expect(sides[0].runId).not.toBe(sides[1].runId);
  expect(sides[0].sessionId).not.toBe(sides[1].sessionId);
  for (const [index, { sessionId, runId }] of sides.entries()) {
    const snapshot = s.server.coordinator.getRunSnapshot(runId);
    expect(snapshot?.definition.input.brief).toBe(input.prompt);
    expect(snapshot).toMatchObject({ permissionMode: 'ask', permissionModeSource: 'request' });
    expect(new Set(snapshot?.definition.roles.map((role) => role.modelProfile))).toEqual(
      new Set([input.modelProfiles[index]]),
    );
    const session = await s.repository.getSession(sessionId);
    expect(session).toMatchObject({
      parentSessionId: s.parent,
      comparisonOrigin: { commandId: input.commandId, modelProfile: input.modelProfiles[index] },
    });
    expect(session?.entries[0]).toMatchObject({ runId, text: input.prompt });
    expect(readFileSync(join(s.copy(sessionId), 'uncommitted.txt'), 'utf8')).toBe(
      'parent snapshot\n',
    );
    expect(readFileSync(join(s.copy(sessionId), 'ready.txt'), 'utf8')).toBe('ready\n');
  }
  expect((await (await s.post(path, input)).json()).sides).toEqual(sides);
  expect((await s.post(path, { ...input, prompt: 'Different request' })).status).toBe(409);
});

type Served = Pick<Awaited<ReturnType<typeof setup>>, 'call' | 'server'>;
const attemptGroups = async (s: Served, sessionId: string) =>
  (await s.call(`${s.server.url}/api/v1/sessions/${sessionId}/attempt-groups`)).json();
const ended = (s: Served, runId: string) =>
  waitForProjection(new InProcessTransport(s.server.coordinator), runId, (p) =>
    ['succeeded', 'failed', 'cancelled'].includes(p.status),
  );

it('starts one run per chosen model, a repeated model included, and reads them back as one attempt group', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const path = `/sessions/${s.parent}/compare-launch`;
  const input = {
    commandId: 'compare_three',
    prompt: 'Fix the rounding bug.',
    modelProfiles: ['model-a', 'model-a', 'model-b'],
    mode: 'mock',
  };
  const opened = await s.post(path, input);
  expect(opened.status, await opened.clone().text()).toBe(201);
  const sides = (await opened.json()).sides as {
    sessionId: string;
    runId: string;
    modelProfile: string;
  }[];
  expect(sides.map((side) => side.modelProfile)).toEqual(input.modelProfiles);
  expect(new Set(sides.map((side) => side.sessionId)).size).toBe(3);
  expect(new Set(sides.map((side) => side.runId)).size).toBe(3);
  for (const [index, side] of sides.entries()) {
    expect(side.runId).toMatch(/^run_/);
    expect((await s.repository.getSession(side.sessionId))?.comparisonOrigin).toMatchObject({
      commandId: input.commandId,
      side: index,
      modelProfile: input.modelProfiles[index],
    });
  }
  const groups = await attemptGroups(s, s.parent);
  expect(groups).toEqual([
    {
      groupId: 'multi_model:compare_three',
      origin: 'multi_model',
      relation: 'alternatives',
      createdAt: expect.any(String),
      requestHash: createHash('sha256').update(input.prompt).digest('hex'),
      startTree: expect.stringMatching(/^[0-9a-f]{40}$/),
      members: sides.map((side, index) => ({
        index,
        sessionId: side.sessionId,
        runId: side.runId,
        modelProfile: side.modelProfile,
        status: 'started',
        error: null,
      })),
    },
  ]);
  expect(await attemptGroups(s, sides[1]!.sessionId)).toEqual(groups);
  await ended(s, sides[2]!.runId);
  const bundle = await s.workspaces.runResultBundle?.(sides[2]!.sessionId, sides[2]!.runId);
  expect(bundle?.group).toEqual({
    groupId: 'multi_model:compare_three',
    origin: 'multi_model',
    index: 2,
  });
  expect((await (await s.post(path, input)).json()).sides).toEqual(sides);
  expect((await s.call(`${s.server.url}/api/v1/sessions/none/attempt-groups`)).status).toBe(404);
});

it('sends the references to every side, copies an image into each sub-session and refuses a role reference', async () => {
  const s = await setup({ turns: 1 }, true, new FakeClock());
  const path = `/sessions/${s.parent}/compare-launch`;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
    'base64',
  );
  const image = await s.workspaces.uploadImage(s.parent, 'dot.png', new Blob([png]));
  const note = {
    kind: 'text_attachment' as const,
    name: 'note.txt',
    mime: 'text/plain' as const,
    text: 'Attached note',
    bytes: 13,
    sha256: createHash('sha256').update('Attached note').digest('hex'),
  };
  const body = {
    commandId: 'compare_references',
    prompt: 'Describe the picture.',
    modelProfiles: ['model-a', 'model-b'],
    mode: 'live',
    references: [note, image, { kind: 'file', path: 'a.txt' }],
  };
  const role = await s.post(path, {
    ...body,
    commandId: 'compare_role',
    references: [{ kind: 'role', roleId: 'writer_role' }],
  });
  expect(role.status).toBe(400);
  const absent = await s.post(path, {
    ...body,
    commandId: 'compare_absent_image',
    references: [{ ...image, imageId: `image_${'f'.repeat(64)}` }],
  });
  expect(absent.status).toBe(404);
  expect((await s.repository.listSessions('default')).map((row) => row.sessionId)).toEqual([
    s.parent,
  ]);
  const opened = await s.post(path, body);
  expect(opened.status, await opened.clone().text()).toBe(201);
  const { sides } = await opened.json();
  expect(sides).toHaveLength(2);
  for (const side of sides) {
    expect(side.error ?? null).toBeNull();
    const snapshot = s.server.coordinator.getRunSnapshot(side.runId);
    expect(snapshot?.definition.input.images).toEqual([image]);
    expect(snapshot?.definition.input.brief).toContain('Attached note');
    expect(snapshot?.definition.input.brief).toContain('- file a.txt');
    const read = await s.call(
      `${s.server.url}/api/v1/sessions/${side.sessionId}/images/${image.imageId}`,
    );
    expect(read.status).toBe(200);
  }
});

it('keeps a side that could not start, with its reason, when the attempt group is read again', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const prepare = vi.spyOn(WorkspaceService.prototype, 'prepareComparisonCopy');
  prepare.mockRejectedValueOnce(new ToolRefusal('CAPABILITY_DENIED', 'the setup command failed'));
  try {
    const path = `/sessions/${s.parent}/compare-launch`;
    const body = {
      commandId: 'compare_refused',
      prompt: 'Try it three ways.',
      modelProfiles: ['model-a', 'model-b', 'model-a'],
      mode: 'mock',
    };
    const receipt = await (await s.post(path, body)).json();
    expect(receipt.groupId).toBe('multi_model:compare_refused');
    const sides = receipt.sides as {
      sessionId: string;
      runId: string | null;
      modelProfile: string;
    }[];
    expect(sides.filter((side) => !side.runId)).toHaveLength(1);
    const expected = [
      {
        groupId: receipt.groupId,
        origin: 'multi_model',
        members: sides.map((side, index) => ({
          index,
          sessionId: side.sessionId,
          runId: side.runId,
          modelProfile: side.modelProfile,
          status: side.runId ? 'started' : 'not_started',
          error: side.runId
            ? null
            : { code: 'CAPABILITY_DENIED', message: 'the setup command failed' },
        })),
      },
    ];
    expect(await attemptGroups(s, s.parent)).toMatchObject(expected);
    for (const side of sides) if (side.runId) await ended(s, side.runId);
    await s.restart();
    expect(await attemptGroups(s, s.parent)).toMatchObject(expected);
    const replay = await (await s.post(path, body)).json();
    expect(replay.groupId).toBe(receipt.groupId);
    const retried = replay.sides as { runId: string | null }[];
    for (const [i, side] of sides.entries())
      if (side.runId) expect(retried[i]?.runId).toBe(side.runId);
    expect(retried.every((side) => side.runId)).toBe(true);
    const [group] = await attemptGroups(s, s.parent);
    expect(group.members.map((member: { status: string }) => member.status)).toEqual([
      'started',
      'started',
      'started',
    ]);
    expect(group.members.every((member: { error: unknown }) => member.error === null)).toBe(true);
  } finally {
    prepare.mockRestore();
  }
});

it('branches from committed files without a parent Paddock and refuses both starts if setup fails', async () => {
  const s = await setup();
  writeFileSync(join(s.original, 'a.txt'), 'the original folder has uncommitted changes\n');
  await s.workspaces.configure('default', { setupCommand: 'exit 7', setupRevision: 0 });
  const response = await s.post(`/sessions/${s.parent}/compare-launch`, {
    commandId: 'compare_setup_refused',
    prompt: 'Read committed files.',
    modelProfiles: ['model-a', 'model-b'],
    mode: 'mock',
  });
  expect(response.status).toBe(201);
  const { groupId, sides } = await response.json();
  expect(groupId).toBe('multi_model:compare_setup_refused');
  expect(
    (await attemptGroups(s, s.parent)).map((group: { groupId: string }) => group.groupId),
  ).toEqual([groupId]);
  expect(sides).toHaveLength(2);
  for (const side of sides) {
    expect(side).toMatchObject({ runId: null, error: { code: 'CAPABILITY_DENIED' } });
    expect(readFileSync(join(s.copy(side.sessionId), 'a.txt'), 'utf8')).toBe('a.txt\n');
    expect((await s.repository.getSession(side.sessionId))?.parentSessionId).toBe(s.parent);
  }
  expect(s.server.coordinator.listRuns()).toEqual([]);
  expect(await s.workspaces.worktree(s.parent)).toBeNull();
});

it('refuses an unavailable comparison model before either session or setup is created', async () => {
  const s = await setup(undefined, true);
  const setupMarker = join(s.root, 'setup-ran');
  await s.workspaces.configure('default', {
    setupCommand: `touch '${setupMarker}'`,
    setupRevision: 0,
  });
  const response = await s.post(`/sessions/${s.parent}/compare-launch`, {
    commandId: 'compare_unavailable',
    prompt: 'Use two connected models.',
    modelProfiles: ['model-a', 'unknown-profile'],
    mode: 'live',
  });
  expect(response.ok).toBe(false);
  expect(await attemptGroups(s, s.parent)).toEqual([]);
  expect(await response.json()).toMatchObject({
    error: { message: expect.stringContaining('unknown-profile') },
  });
  expect((await s.repository.listSessions('default')).map((row) => row.sessionId)).toEqual([
    s.parent,
  ]);
  expect(existsSync(setupMarker)).toBe(false);
  expect(s.server.coordinator.listRuns()).toEqual([]);
});

it.each([undefined, 'ask', 'accept_edits'] as const)(
  'retries a pre-0069 comparison under its original permission (%s)',
  async (permissionMode) => {
    const s = await setup();
    await s.workspaces.createWorktree(s.parent);
    const body = {
      commandId: 'prior_compare',
      prompt: 'Compare both histories.',
      modelProfiles: ['model-a', 'model-b'],
      mode: 'mock',
      ...(permissionMode ? { permissionMode } : {}),
    };
    const path = `/sessions/${s.parent}/compare-launch`;
    await s.post(`/sessions/${s.parent}/permission-mode`, {
      permissionMode: 'ask',
      expectedRevision: 0,
    });
    const prepare = vi
      .spyOn(WorkspaceService.prototype, 'prepareComparisonCopy')
      .mockRejectedValueOnce(new ToolRefusal('CAPABILITY_DENIED', 'deferred'));
    try {
      const first = (await (await s.post(path, body)).json()).sides as {
        runId: string | null;
        sessionId: string;
      }[];
      const admitted = first.filter((side) => side.runId);
      expect(admitted).toHaveLength(1);
      await s.reopenPrePermissionComparison();
      expect(
        (
          await s.post(`/sessions/${s.parent}/permission-mode`, {
            permissionMode: 'auto',
            expectedRevision: 0,
          })
        ).status,
      ).toBe(200);
      const response = await s.post(path, body);
      expect(response.status, await response.clone().text()).toBe(200);
      const retry = (await response.json()).sides as {
        runId: string | null;
        sessionId: string;
        error?: unknown;
      }[];
      expect(retry.filter((side) => side.runId)).toHaveLength(2);
      expect(retry.find((side) => side.sessionId === admitted[0]!.sessionId)?.runId).toBe(
        admitted[0]!.runId,
      );
      for (const side of retry) {
        const expected = {
          permissionMode: permissionMode ?? 'ask',
          permissionModeSource: permissionMode ? 'request' : 'builtin',
        };
        expect(s.server.coordinator.getRunSnapshot(side.runId!)).toMatchObject(expected);
        const stored = openReadOnlyDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
        try {
          expect(
            new SqliteRunStore(stored).readEvents(side.runId!, 0, 1)[0]?.payload,
          ).toMatchObject(expected);
        } finally {
          stored.close();
        }
      }
    } finally {
      prepare.mockRestore();
    }
  },
);

it("starts an outstanding comparison side on the model its profile names now, its sibling's model included", async () => {
  const s = await setup(undefined, true);
  const prepare = vi.spyOn(WorkspaceService.prototype, 'prepareComparisonCopy');
  prepare.mockRejectedValueOnce(new ToolRefusal('CAPABILITY_DENIED', 'setup can be retried'));
  try {
    const path = `/sessions/${s.parent}/compare-launch`;
    const body = {
      commandId: 'compare_model_rebound',
      prompt: 'Use the two distinct models.',
      modelProfiles: ['model-a', 'model-b'],
      mode: 'live',
    };
    const setting = `/sessions/${s.parent}/permission-mode`;
    expect(
      (await s.post(setting, { permissionMode: 'accept_edits', expectedRevision: 0 })).status,
    ).toBe(200);
    const first = (await (await s.post(path, body)).json()).sides;
    expect(first).toHaveLength(2);
    expect(first.filter((side: { runId: string | null }) => side.runId)).toHaveLength(1);
    expect((await s.post(setting, { permissionMode: 'ask', expectedRevision: 1 })).status).toBe(
      200,
    );
    const configure = async (modelProfiles: typeof FAKE_PROFILES) => {
      const url = `${s.server.url}/api/v1/model-config`;
      const { revision } = await (await s.call(url)).json();
      const updated = await s.call(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision, modelProfiles, modelProviders: [] }),
      });
      expect(updated.status).toBe(200);
    };
    const [firstProfile, secondProfile] = FAKE_PROFILES;
    assert(firstProfile && secondProfile);
    await configure([
      { ...firstProfile, model: secondProfile.model },
      { ...secondProfile, model: firstProfile.model },
    ]);
    const retried = (await (await s.post(path, body)).json()).sides;
    for (const [index, side] of first.entries())
      if (side.runId) expect(retried[index]).toMatchObject({ runId: side.runId });
    for (const side of retried)
      expect(s.server.coordinator.getRunSnapshot(side.runId)).toMatchObject({
        permissionMode: 'accept_edits',
        permissionModeSource: 'conversation',
      });
    expect(retried.every((side: { runId: string | null }) => side.runId)).toBe(true);
    expect(s.server.coordinator.listRuns()).toHaveLength(2);
    const models = retried.map(
      (side: { runId: string; modelProfile: string }) =>
        s.server.coordinator.getRunSnapshot(side.runId)?.models[side.modelProfile]?.modelId,
    );
    expect(models[0]).toBe(models[1]);
  } finally {
    prepare.mockRestore();
  }
});

it('reports the started Run if its session entry fails and reconciles the same entry on retry', async () => {
  const s = await setup();
  const append = vi.spyOn(SqliteCorralRepository.prototype, 'addSessionEntry');
  append.mockRejectedValueOnce(new Error('entry write unavailable'));
  try {
    const path = `/sessions/${s.parent}/compare-launch`;
    const body = {
      commandId: 'compare_entry_write',
      prompt: 'Keep both Run IDs.',
      modelProfiles: ['model-a', 'model-b'],
      mode: 'mock',
    };
    const first = (await (await s.post(path, body)).json()).sides;
    const failedEntry = first.find((side: { entryError?: unknown }) => side.entryError);
    expect(failedEntry).toMatchObject({
      runId: expect.stringMatching(/^run_/),
      entryError: { code: 'STORAGE_UNAVAILABLE' },
    });
    expect((await s.repository.getSession(failedEntry.sessionId))?.entries).toEqual([]);
    const second = (await (await s.post(path, body)).json()).sides;
    const third = (await (await s.post(path, body)).json()).sides;
    expect(second.map((side: { runId: string }) => side.runId)).toEqual(
      first.map((side: { runId: string }) => side.runId),
    );
    expect(third).toEqual(second);
    expect(s.server.coordinator.listRuns()).toHaveLength(2);
    expect(
      second.find((side: { sessionId: string }) => side.sessionId === failedEntry.sessionId)
        ?.entryError,
    ).toBeUndefined();
    expect((await s.repository.getSession(failedEntry.sessionId))?.entries).toEqual([
      expect.objectContaining({ runId: failedEntry.runId, text: body.prompt }),
    ]);
  } finally {
    append.mockRestore();
  }
});

it('starts from the parent HEAD and its uncommitted files, leaving the parent as it was', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const p = s.copy(s.parent);
  writeFileSync(join(p, 'b.txt'), 'b\n');
  git(p, 'add', 'b.txt');
  git(p, 'commit', '-qm', 'parent commit');
  writeFileSync(join(p, 'a.txt'), 'changed by parent\n');
  writeFileSync(join(p, 'c.txt'), 'staged\n');
  git(p, 'add', 'c.txt');
  unlinkSync(join(p, 'd.txt'));
  writeFileSync(join(p, 'u.txt'), 'untracked\n');
  writeFileSync(join(p, '.env'), 'SECRET=1\n');
  const head = git(p, 'rev-parse', 'HEAD');
  const status = git(p, 'status', '--porcelain');
  const checkpoints = (await s.workspaces.checkpoints(s.parent)).checkpoints.length;

  const response = await s.open(s.parent, { commandId: 'open_1', title: 'New conversation' });
  expect(response.status).toBe(201);
  const { sessionId } = (await response.json()) as { sessionId: string };
  const c = s.copy(sessionId);

  expect(git(c, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(c, 'symbolic-ref', '--short', 'HEAD')).toBe(`corral/login-work-${short(sessionId)}`);
  expect(readFileSync(join(c, 'a.txt'), 'utf8')).toBe('changed by parent\n');
  expect(readFileSync(join(c, 'c.txt'), 'utf8')).toBe('staged\n');
  expect(existsSync(join(c, 'd.txt'))).toBe(false);
  expect(readFileSync(join(c, 'u.txt'), 'utf8')).toBe('untracked\n');
  expect(existsSync(join(c, '.env'))).toBe(false);
  expect(git(c, 'diff', '--cached', '--name-only')).toBe('');
  // The whole-session range starts at this state: the base ref is the copy's current tree.
  const index = join(s.root, 'probe-index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync('git', ['read-tree', 'HEAD'], { cwd: c, env });
  execFileSync('git', ['add', '-A', '--', '.'], { cwd: c, env });
  const tree = execFileSync('git', ['write-tree'], { cwd: c, env, encoding: 'utf8' }).trim();
  expect(git(c, 'rev-parse', `refs/corral/${sessionId}/base`)).toBe(tree);

  expect(git(p, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(p, 'status', '--porcelain')).toBe(status);
  expect((await s.workspaces.checkpoints(s.parent)).checkpoints.length).toBe(checkpoints);

  const sub = await s.repository.getSession(sessionId);
  const main = await s.repository.getSession(s.parent);
  expect(sub).toMatchObject({
    parentSessionId: s.parent,
    title: 'New conversation',
    autoTitle: true,
    corralId: main?.corralId,
  });
  expect(main?.parentSessionId).toBeNull();
});

it('returns the same sub-session for the same command and refuses a changed one', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const first = await s.open(s.parent, { commandId: 'open_2', title: 'New conversation' });
  const again = await s.open(s.parent, { commandId: 'open_2', title: 'New conversation' });
  expect(again.status).toBe(200);
  const a = (await first.json()) as { sessionId: string };
  expect(await again.json()).toEqual(a);
  const changed = await s.open(s.parent, { commandId: 'open_2', title: 'Other' });
  expect(changed.status).toBe(409);
  expect(await changed.json()).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  expect((await s.repository.listSessions('default')).length).toBe(2);
});

it('refuses a parent without a Paddock and makes no copy', async () => {
  const s = await setup();
  const refused = await s.open(s.parent, { commandId: 'open_3', title: 'New conversation' });
  expect(await refused.json()).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
  expect(await s.workspaces.worktree(s.parent)).toBeNull();
  expect((await s.repository.listSessions('default')).length).toBe(1);
});

it('reads what a merge into the parent would take', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const opened = await s.open(s.parent, { commandId: 'open_4', title: 'New conversation' });
  const { sessionId } = (await opened.json()) as { sessionId: string };
  const branch = `corral/login-work-${short(sessionId)}`;
  expect(await (await s.parentMerge(sessionId)).json()).toEqual({
    parentSessionId: s.parent,
    branch,
    commits: 0,
    parentPaddock: true,
  });
  const c = s.copy(sessionId);
  writeFileSync(join(c, 'e.txt'), 'e\n');
  git(c, 'add', 'e.txt');
  git(c, 'commit', '-qm', 'sub commit');
  expect(await (await s.parentMerge(sessionId)).json()).toMatchObject({ commits: 1 });
  const removal = await s.workspaces.removalPlan(s.parent);
  await s.workspaces.removeWorktree(
    s.parent,
    removal.copyGeneration,
    removal.lossConfirmation ?? undefined,
  );
  expect(await (await s.parentMerge(sessionId)).json()).toMatchObject({
    commits: null,
    parentPaddock: false,
  });
  const main = await s.parentMerge(s.parent);
  expect(await main.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
});

it('returns the same sub-session for its command after the sub-session was used', async () => {
  const s = await setup();
  await s.workspaces.createWorktree(s.parent);
  const body = { commandId: 'open_5', title: 'New conversation' };
  const { sessionId } = (await (await s.open(s.parent, body)).json()) as { sessionId: string };
  writeFileSync(join(s.copy(sessionId), 'work.txt'), 'sub work\n');
  const again = await s.open(s.parent, body);
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ sessionId });
  expect(readFileSync(join(s.copy(sessionId), 'work.txt'), 'utf8')).toBe('sub work\n');
  const parent = await s.repository.getSession(s.parent);
  const archived = await s.repository.updateSession(s.parent, {
    archived: true,
    expectedRevision: parent?.revision ?? 0,
  });
  expect(archived.ok).toBe(true);
  expect((await s.open(s.parent, body)).status).toBe(200);
});

it('opens while the parent runs, and a run in the sub-session finishes', async () => {
  const gate = new Gate();
  const s = await setup({ turns: 1, beforeReply: () => gate.wait() });
  cleanups.unshift(async () => gate.open());
  await s.workspaces.createWorktree(s.parent);
  const transport = new InProcessTransport(s.server.coordinator);
  const run = (sessionId: string, commandId: string) => {
    const started = s.server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId,
      definition: linearCorral(['writer']),
      mode: 'mock',
      sessionId,
    });
    if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
    return started.runId;
  };
  const parentRun = run(s.parent, 'cmd_parent_run');
  await waitForProjection(transport, parentRun, (p) => p.status === 'running');
  const opened = await s.open(s.parent, { commandId: 'open_6', title: 'New conversation' });
  expect(opened.status).toBe(201);
  const { sessionId } = (await opened.json()) as { sessionId: string };
  expect(await s.workspaces.worktree(sessionId)).toMatchObject({ missing: false });
  gate.open();
  await waitForProjection(transport, parentRun, (p) => p.status === 'succeeded');
  const subRun = run(sessionId, 'cmd_sub_run');
  const ended = await waitForProjection(transport, subRun, (p) =>
    ['succeeded', 'failed', 'cancelled'].includes(p.status),
  );
  expect(ended.status).toBe('succeeded');
});

it('opens a sub-session of a sub-session, which merges into the middle one and keeps the team', async () => {
  const s = await setup();
  const saved = await s.repository.save({
    definition: linearCorral(['writer']),
    expectedDefinitionRevision: null,
  });
  assert(saved.ok);
  const parent = await s.repository.getSession(s.parent);
  const teamed = await s.repository.updateSession(s.parent, {
    corralId: saved.record.corralId,
    expectedRevision: parent?.revision ?? 0,
  });
  assert(teamed.ok);
  await s.workspaces.createWorktree(s.parent);
  const open = async (from: string, commandId: string) =>
    (
      (await (await s.open(from, { commandId, title: 'New conversation' })).json()) as {
        sessionId: string;
      }
    ).sessionId;
  const middle = await open(s.parent, 'open_7');
  const leaf = await open(middle, 'open_8');
  expect(await s.repository.getSession(leaf)).toMatchObject({
    parentSessionId: middle,
    corralId: saved.record.corralId,
  });
  expect(await (await s.parentMerge(leaf)).json()).toMatchObject({
    parentSessionId: middle,
    branch: `corral/new-conversation-${short(leaf)}`,
    commits: 0,
    parentPaddock: true,
  });
  expect(git(s.copy(leaf), 'rev-parse', 'HEAD')).toBe(git(s.copy(middle), 'rev-parse', 'HEAD'));
});

// docs/specs/features/fork-and-breakpoints.md, 그때 파일로 포크, over HTTP with a git Paddock.
describe('fork with the files from then', () => {
  async function forkSetup() {
    let copy = (_sessionId: string) => '';
    let root = '';
    let writing = true;
    const s = await setup({
      turns: 1,
      beforeReply: async (_turn, input) => {
        const folder =
          input.sessionId && existsSync(join(root, 'copies')) ? copy(input.sessionId) : '';
        if (!writing || !folder || !existsSync(folder)) return;
        if (input.nodeId === 'a') writeFileSync(join(folder, 'notes.md'), 'from a\n');
        if (input.nodeId === 'b') writeFileSync(join(folder, 'notes.md'), 'b changed it\n');
      },
    });
    copy = s.copy;
    root = s.root;
    const definition = linearCorral(['a', 'b'], 'ab');
    for (const role of definition.roles)
      role.allowedWorkTools = ['write_artifact', 'list_files', 'read_file', 'write_file'];
    const saved = await s.repository.save({ definition, expectedDefinitionRevision: null });
    assert(saved.ok);
    const transport = new InProcessTransport(s.server.coordinator);
    const post = async (body: object) => {
      const response = await s.call(`${s.server.url}/api/v1/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: '0.1',
          corralId: saved.record.corralId,
          definitionRevision: saved.record.definitionRevision,
          mode: 'mock',
          ...body,
        }),
      });
      return {
        status: response.status,
        body: (await response.json()) as {
          runId: string | null;
          sessionId?: string;
          receipt: { error?: { code: string } };
        },
      };
    };
    const finished = (runId: string) =>
      waitForProjection(transport, runId, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      );
    const runIn = async (sessionId: string, commandId: string) => {
      const started = await post({ commandId, sessionId });
      expect(started.body.receipt.error ?? null).toBeNull();
      const done = await finished(started.body.runId ?? '');
      expect(done.status).toBe('succeeded');
      return done;
    };
    const forkBody = (commandId: string, runId: string, sessionId = s.parent) => ({
      commandId,
      sessionId,
      forkFrom: { runId, nodeId: 'b', files: 'step_start', title: '실행 #1 · b에서 다시' },
    });
    const children = async () =>
      (await s.repository.listSessions('default')).filter((x) => x.parentSessionId === s.parent);
    return {
      ...s,
      transport,
      post,
      finished,
      runIn,
      forkBody,
      children,
      stopWriting: () => {
        writing = false;
      },
    };
  }

  it('forks Build and Break at round two with its tracked tree and the first breaker result', async () => {
    const reads: { sessionId: string; round: number; file: string; carry: string[] }[] = [];
    const s = await setup({
      turns: 1,
      review: () => 'revise',
      reply: (_turn, input) => `${input.nodeId} from ${input.sessionId} round ${input.round}`,
      beforeReply: async (_turn, input) => {
        if (input.nodeId !== 'build' || !input.sessionId || !input.round) return;
        const path = join(s.copy(input.sessionId), 'a.txt');
        reads.push({
          sessionId: input.sessionId,
          round: input.round,
          file: readFileSync(path, 'utf8'),
          carry: input.inputs
            .filter((i) => i.kind === 'previous_iteration_output')
            .map((i) => i.text),
        });
        writeFileSync(path, `${input.sessionId} round ${input.round}`);
      },
    });
    const definition = teamTemplate('build-and-break', 'rounds', {
      name: 'Build and break',
      brief: 'Update a.txt',
      criteria: ['Check its text'],
      roles: {
        build: { name: 'Builder', duty: 'Edit' },
        break: { name: 'Checker', duty: 'Inspect' },
        judge: { name: 'Judge', duty: 'Review' },
      },
      labels: {
        loop: 'Loop',
        decision: 'Review',
        verifyLoop: 'Verify',
        verifyDecision: 'Check',
        join: 'Join',
        output: 'Output',
      },
    });
    const saved = await s.repository.save({ definition, expectedDefinitionRevision: null });
    assert(saved.ok);
    await s.workspaces.createWorktree(s.parent);
    const source = {
      schemaVersion: '0.1' as const,
      mode: 'mock' as const,
      sessionId: s.parent,
      corralId: saved.record.corralId,
      definitionRevision: saved.record.definitionRevision,
      commandId: 'source',
    };
    const transport = new InProcessTransport(s.server.coordinator);
    const ended = (id: string) =>
      waitForProjection(transport, id, (p) => ['succeeded', 'failed'].includes(p.status));
    const client = new HttpSseTransport({ baseUrl: s.server.url, fetch: s.call });
    const created = await client.startRun(source);
    assert(created.runId);
    const origin = await ended(created.runId);
    expect(origin.status).toBe('succeeded');
    const fork = {
      ...source,
      commandId: 'fork_two',
      forkFrom: {
        runId: origin.runId,
        nodeId: 'review_loop',
        round: 2,
        files: 'step_start' as const,
        title: 'Round two',
      },
    };
    const second = Object.values(origin.iterations).find((i) => i.no === 2);
    assert(second?.start?.files?.tree);
    const first = Object.values(origin.iterations).find((i) => i.no === 1);
    assert(first);
    const breaker = loopRoundEvidence(origin, first.iterationId).find(
      (submission) => submission.nodeId === 'break',
    );
    expect(
      second.start.inputs.find((input) => input.sourceNodeId === 'break')?.artifactVersionIds,
    ).toEqual([breaker?.artifactVersionId]);
    const evidence = loopRoundEvidence(origin, second.iterationId);
    expect(evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: 'break', artifactVersionId: expect.any(String) }),
        expect.objectContaining({
          nodeId: 'judge',
          review: expect.objectContaining({ verdict: 'revise' }),
        }),
      ]),
    );
    expect(await s.workspaces.stepStartForkPreview(fork)).toMatchObject({ eligible: true });
    const result = await client.startRun(fork);
    expect(result.receipt.error).toBeUndefined();
    assert(result.runId && result.sessionId);
    const branch = await ended(result.runId);
    expect(branch.status).toBe('succeeded');
    expect(branch.forkedFrom?.round).toBe(2);
    const attempts = reads.filter((r) => r.sessionId === result.sessionId);
    expect(attempts.map((r) => r.round)).toEqual([2, 3]);
    expect(attempts[0]).toMatchObject({
      file: `${s.parent} round 1`,
      carry: expect.arrayContaining([
        `build from ${s.parent} round 1`,
        `break from ${s.parent} round 1`,
      ]),
    });
    expect(attempts[1]?.carry).toContain(`break from ${result.sessionId} round 2`);
    expect(readFileSync(join(s.copy(s.parent), 'a.txt'), 'utf8')).toBe(`${s.parent} round 3`);
    expect(readFileSync(join(s.copy(result.sessionId), 'a.txt'), 'utf8')).toBe(
      `${result.sessionId} round 3`,
    );
    const missing = { ...fork, commandId: 'missing', forkFrom: { ...fork.forkFrom, round: 4 } };
    expect(await s.workspaces.stepStartForkPreview(missing)).toMatchObject({
      eligible: false,
      error: { code: 'TARGET_NOT_FOUND', forkReason: 'round_start_missing' },
    });
    expect((await client.startRun(missing)).receipt.error?.code).toBe('TARGET_NOT_FOUND');
    const ref = createHash('sha256').update(second.start.files.checkpointId).digest('hex');
    git(s.copy(s.parent), 'update-ref', '-d', `refs/corral/${s.parent}/checkpoints/${ref}`);
    expect(await s.workspaces.stepStartForkPreview(fork)).toMatchObject({
      eligible: false,
      error: { code: 'TARGET_NOT_FOUND', forkReason: 'files_unavailable' },
    });
    expect(
      (await client.startRun({ ...fork, commandId: 'missing_tree' })).receipt.error?.code,
    ).toBe('TARGET_NOT_FOUND');
    expect(
      (await s.repository.listSessions('default')).filter((x) => x.parentSessionId === s.parent),
    ).toHaveLength(1);
  });

  it('opens a branch conversation with the files the step started with and starts the run there', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const p = s.copy(s.parent);
    expect(readFileSync(join(p, 'notes.md'), 'utf8')).toBe('b changed it\n');
    const [bExecution] = origin.nodeExecutions.b ?? [];
    const start = origin.executions[bExecution ?? '']?.start;
    expect(start?.files).not.toBeNull();
    const received = start?.inputs[0]?.artifactVersionIds ?? [];
    expect(received).toHaveLength(1);
    const originSeq = s.server.coordinator.findSnapshot(origin.runId)?.projection.lastSeq;
    const originStatus = git(p, 'status', '--porcelain');
    const originHead = git(p, 'rev-parse', 'HEAD');

    const forked = await s.post(s.forkBody('fork_1', origin.runId));
    expect(forked.status, JSON.stringify(forked.body)).toBe(201);
    const sessionId = forked.body.sessionId ?? '';
    const runId = forked.body.runId ?? '';
    expect(sessionId).toMatch(/^session_sub_/);
    expect(await s.repository.getSession(sessionId)).toMatchObject({
      parentSessionId: s.parent,
      title: '실행 #1 · b에서 다시',
      autoTitle: false,
    });
    const c = s.copy(sessionId);
    expect(readFileSync(join(c, 'notes.md'), 'utf8')).toBe('from a\n');
    expect(git(c, 'rev-parse', 'HEAD')).toBe(start?.files?.head);
    expect(git(c, 'symbolic-ref', '--short', 'HEAD')).toMatch(/^corral\//);

    const done = await s.finished(runId);
    expect(done.status).toBe('succeeded');
    expect(s.server.coordinator.listRuns().find((r) => r.runId === runId)?.sessionId).toBe(
      sessionId,
    );
    expect(done.nodeExecutions.a).toBeUndefined();
    expect(done.forkedFrom).toMatchObject({
      runId: origin.runId,
      nodeId: 'b',
      files: { checkpointId: start?.files?.checkpointId, tree: start?.files?.tree },
    });
    expect(await attemptGroups(s, sessionId)).toMatchObject([
      {
        groupId: `fork:${origin.runId}`,
        origin: 'fork',
        relation: 'alternatives',
        members: [
          { index: 0, sessionId: s.parent, runId: origin.runId, status: 'started' },
          { index: 1, sessionId, runId, status: 'started' },
        ],
      },
    ]);
    const [copy] = done.forkedFrom?.carried[0]?.artifactVersionIds ?? [];
    expect(copy).not.toBe(received[0]);
    expect(s.server.coordinator.getArtifactText(runId, copy ?? '')).toBe(
      s.server.coordinator.getArtifactText(origin.runId, received[0] ?? ''),
    );

    expect(s.server.coordinator.findSnapshot(origin.runId)?.projection.lastSeq).toBe(originSeq);
    expect(readFileSync(join(p, 'notes.md'), 'utf8')).toBe('b changed it\n');
    expect(git(p, 'status', '--porcelain')).toBe(originStatus);
    expect(git(p, 'rev-parse', 'HEAD')).toBe(originHead);
  });

  it('a retry after the run did not start resumes the same branch conversation and starts one run', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    const lost = vi.spyOn(s.server.coordinator, 'startRun').mockImplementationOnce(() => {
      throw new Error('the response was lost');
    });
    const first = await s.post(s.forkBody('fork_lost', origin.runId));
    expect(first.status).toBe(500);
    lost.mockRestore();
    expect(await s.children()).toHaveLength(1);

    const retried = await s.post(s.forkBody('fork_lost', origin.runId));
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    const [child] = await s.children();
    expect(retried.body.sessionId).toBe(child?.sessionId);
    const again = await s.post(s.forkBody('fork_lost', origin.runId));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ runId: retried.body.runId, sessionId: child?.sessionId });
    expect(await s.children()).toHaveLength(1);
    expect(
      s.server.coordinator.listRuns().filter((r) => r.sessionId === child?.sessionId),
    ).toHaveLength(1);
  });

  it('starts no run when the branch copy no longer holds the files from then', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const lost = vi.spyOn(s.server.coordinator, 'startRun').mockImplementationOnce(() => {
      throw new Error('the response was lost');
    });
    expect((await s.post(s.forkBody('fork_changed', origin.runId))).status).toBe(500);
    lost.mockRestore();
    const [child] = await s.children();
    writeFileSync(join(s.copy(child?.sessionId ?? ''), 'notes.md'), 'a setup step rewrote it\n');

    const retried = await s.post(s.forkBody('fork_changed', origin.runId));
    expect(retried.status, JSON.stringify(retried.body)).toBe(409);
    expect(retried.body).toMatchObject({
      runId: null,
      sessionId: child?.sessionId,
      receipt: { error: { code: 'REVISION_CONFLICT' } },
    });
    expect(
      s.server.coordinator.listRuns().filter((r) => r.sessionId === child?.sessionId),
    ).toHaveLength(0);
  });

  it('a retry that changed the request does not start in the branch conversation the first one opened', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const lost = vi.spyOn(s.server.coordinator, 'startRun').mockImplementationOnce(() => {
      throw new Error('the response was lost');
    });
    expect((await s.post(s.forkBody('fork_edited', origin.runId))).status).toBe(500);
    lost.mockRestore();

    const changed = await s.post({ ...s.forkBody('fork_edited', origin.runId), mode: 'live' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(409);
    const [child] = await s.children();
    expect(
      s.server.coordinator.listRuns().filter((r) => r.sessionId === child?.sessionId),
    ).toHaveLength(0);
    const same = await s.post(s.forkBody('fork_edited', origin.runId));
    expect(same.status, JSON.stringify(same.body)).toBe(201);
    expect(same.body.sessionId).toBe(child?.sessionId);
    expect(await s.children()).toHaveLength(1);
  });

  it('refuses a run without file records and a record whose ref no longer resolves, creating nothing', async () => {
    const s = await forkSetup();
    const bare = await s.runIn(s.parent, 'bare_run');
    const noRecord = await s.post(s.forkBody('fork_bare', bare.runId));
    expect(noRecord.status).toBe(404);
    expect(noRecord.body.receipt.error?.code).toBe('TARGET_NOT_FOUND');

    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    const [b] = origin.nodeExecutions.b ?? [];
    const checkpointId = origin.executions[b ?? '']?.start?.files?.checkpointId ?? '';
    const ref = `refs/corral/${s.parent}/checkpoints/${createHash('sha256').update(checkpointId).digest('hex')}`;
    git(s.copy(s.parent), 'update-ref', '-d', ref);
    const pruned = await s.post(s.forkBody('fork_pruned', origin.runId));
    expect(pruned.status).toBe(404);
    expect(pruned.body.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    expect(await s.children()).toEqual([]);
    expect(s.server.coordinator.listRuns()).toHaveLength(2);
  });

  it('runs a request again in a branch conversation under the original, from the files its run began with', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const p = s.copy(s.parent);
    expect(readFileSync(join(p, 'notes.md'), 'utf8')).toBe('b changed it\n');
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    expect(preview.kind).toBe('checkpoint');
    const request = {
      ...point,
      commandId: 'again_1',
      expectedHash: preview.hash,
      title: '다시: 로그인 고치기',
    };
    const again = await s.workspaces.branchMessage(request);
    const sessionId = again.sessionId ?? '';
    const runId = again.runId ?? '';
    const session = await s.repository.getSession(sessionId);
    expect(session).toMatchObject({ parentSessionId: s.parent, title: '다시: 로그인 고치기' });
    expect(session?.entries[0]).toMatchObject({
      runId,
      text: linearCorral(['a', 'b'], 'ab').input.brief,
    });
    const c = s.copy(sessionId);
    expect(existsSync(join(c, 'notes.md'))).toBe(false);
    expect(readFileSync(join(c, 'a.txt'), 'utf8')).toBe('a.txt\n');
    expect(git(c, 'symbolic-ref', '--short', 'HEAD')).toMatch(/^corral\//);
    const done = await s.finished(runId);
    expect(done.status).toBe('succeeded');
    expect(done.branchedFrom).toMatchObject({ runId: origin.runId, kind: 'checkpoint' });
    expect(readFileSync(join(p, 'notes.md'), 'utf8')).toBe('b changed it\n');
    expect(sessionId).toMatch(/^session_sub_/);
    writeFileSync(join(c, 'picked.txt'), 'from the rerun\n');
    git(c, 'add', 'picked.txt');
    git(c, 'commit', '-qm', 'picked');
    expect(await (await s.parentMerge(sessionId)).json()).toMatchObject({
      parentSessionId: s.parent,
      branch: expect.stringMatching(/^corral\//),
      commits: 1,
      parentPaddock: true,
    });
    expect(await s.workspaces.branchMessage(request)).toMatchObject({ runId, sessionId });
    expect(await s.children()).toHaveLength(1);

    const [answer] = origin.output?.artifactVersionIds ?? [];
    const body = () => s.server.coordinator.getArtifactText(origin.runId, answer ?? '');
    await s.runIn(s.parent, 'later_1');
    expect(typeof body()).toBe('string');
    const removal = await s.repository.deletionPreview(sessionId);
    assert(removal.workingCopy?.lossConfirmation);
    await s.repository.deleteSession(sessionId, {
      expectedRevision: removal.revision,
      copyGeneration: removal.workingCopy.copyGeneration,
      lossConfirmation: removal.workingCopy.lossConfirmation,
    });
    await s.runIn(s.parent, 'later_2');
    expect(typeof body()).toBe('string');
  });

  it('reads a request run again twice back as three repeats of one attempt group', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const again = async (commandId: string, sourceRunId: string) => {
      const point = { sourceRunId, requestStart: true as const };
      const preview = await s.workspaces.branchPreview(point);
      const started = await s.workspaces.branchMessage({
        ...point,
        commandId,
        expectedHash: preview.hash,
        title: `Again ${commandId}`,
      });
      await s.finished(started.runId ?? '');
      return { sessionId: started.sessionId ?? '', runId: started.runId ?? '' };
    };
    const first = await again('again_1', origin.runId);
    const second = await again('again_2', first.runId);
    const expected = [
      {
        origin: 'rerun',
        relation: 'repeats',
        members: [
          { index: 0, sessionId: s.parent, runId: origin.runId, status: 'started', error: null },
          { index: 1, ...first, status: 'started', error: null },
          { index: 2, ...second, status: 'started', error: null },
        ],
      },
    ];
    expect(await attemptGroups(s, s.parent)).toMatchObject(expected);
    expect(await attemptGroups(s, second.sessionId)).toMatchObject(expected);
    expect(
      (await s.workspaces.runResultBundle?.(second.sessionId, second.runId))?.group,
    ).toMatchObject({ origin: 'rerun', index: 2 });
  });

  it('starts no rerun when the branch copy no longer holds the files from then', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    const request = {
      ...point,
      commandId: 'again_lost',
      expectedHash: preview.hash,
      title: 'Again',
    };
    const coordinator = s.server.coordinator;
    const real = coordinator.branchRun.bind(coordinator);
    type Prepare = Parameters<typeof coordinator.branchRun>[1];
    const lost = vi.spyOn(coordinator, 'branchRun').mockImplementationOnce(async (raw, prepare) => {
      let plan: Parameters<Prepare>[0] | undefined;
      await real(raw, async (seen) => {
        plan = seen;
        throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'held before the run starts');
      });
      if (plan) await prepare(plan);
      throw new Error('the response was lost');
    });
    await expect(s.workspaces.branchMessage(request)).rejects.toMatchObject({ status: 500 });
    lost.mockRestore();
    const [child] = await s.children();
    writeFileSync(join(s.copy(child?.sessionId ?? ''), 'a.txt'), 'a setup step rewrote it\n');

    await expect(s.workspaces.branchMessage(request)).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
    expect(await s.children()).toHaveLength(1);
    expect(coordinator.listRuns().filter((r) => r.sessionId === child?.sessionId)).toHaveLength(0);
  });

  it('says the source checkpoint changed when its files are no longer the recorded ones', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    const p = s.copy(s.parent);
    const empty = git(p, 'hash-object', '-t', 'tree', '-w', '/dev/null').trim();
    const refs = git(p, 'for-each-ref', '--format=%(refname) %(objectname)')
      .split('\n')
      .filter((line) => line.endsWith(` ${preview.tree}`))
      .map((line) => line.split(' ')[0] ?? '');
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) git(p, 'update-ref', ref, empty);

    await expect(
      s.workspaces.branchMessage({
        ...point,
        commandId: 'again_moved',
        expectedHash: preview.hash,
      }),
    ).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
      message: 'the source checkpoint changed',
    });
    expect(await s.children()).toHaveLength(0);
  });

  it('says the source checkpoint changed when its files are no longer kept', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    const p = s.copy(s.parent);
    const refs = git(p, 'for-each-ref', '--format=%(refname) %(objectname)')
      .split('\n')
      .filter((line) => line.endsWith(` ${preview.tree}`))
      .map((line) => line.split(' ')[0] ?? '');
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) git(p, 'update-ref', '-d', ref);

    await expect(
      s.workspaces.branchMessage({
        ...point,
        commandId: 'again_gone',
        expectedHash: preview.hash,
      }),
    ).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
      message: 'the source checkpoint changed',
    });
    expect(await s.children()).toHaveLength(0);
  });

  it('runs a request again with the current files: the branch conversation starts from the Paddock as it is now', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const point = { sourceRunId: origin.runId, requestStart: true as const, contextOnly: true };
    const preview = await s.workspaces.branchPreview(point);
    expect(preview).toMatchObject({ kind: 'context_only', tree: null });
    const again = await s.workspaces.branchMessage({
      ...point,
      commandId: 'again_now',
      expectedHash: preview.hash,
      title: 'Again: now',
    });
    const sessionId = again.sessionId ?? '';
    expect(await s.repository.getSession(sessionId)).toMatchObject({ parentSessionId: s.parent });
    expect(readFileSync(join(s.copy(sessionId), 'notes.md'), 'utf8')).toBe('b changed it\n');
    const done = await s.finished(again.runId ?? '');
    expect(done.status).toBe('succeeded');
    expect(done.branchedFrom).toMatchObject({ runId: origin.runId, kind: 'context_only' });
    expect(readFileSync(join(s.copy(s.parent), 'notes.md'), 'utf8')).toBe('b changed it\n');
  });

  it('runs a request again under a conversation without a Paddock: the branch conversation has none either', async () => {
    const s = await forkSetup();
    const origin = await s.runIn(s.parent, 'origin_run');
    const point = { sourceRunId: origin.runId, requestStart: true as const };
    const preview = await s.workspaces.branchPreview(point);
    expect(preview.kind).toBe('context_only');
    const request = {
      ...point,
      commandId: 'again_bare',
      expectedHash: preview.hash,
      title: 'Again',
    };
    const again = await s.workspaces.branchMessage(request);
    const sessionId = again.sessionId ?? '';
    expect(await s.repository.getSession(sessionId)).toMatchObject({ parentSessionId: s.parent });
    expect(await s.workspaces.worktree(sessionId)).toBeNull();
    expect((await s.finished(again.runId ?? '')).status).toBe('succeeded');
    expect(await s.workspaces.branchMessage(request)).toMatchObject({
      runId: again.runId,
      sessionId,
    });
    expect(await s.children()).toHaveLength(1);
    expect(git(s.original, 'status', '--porcelain')).toBe('');
  });

  it('keeps the origin bodies while its branch conversation exists and after it is deleted', async () => {
    const s = await forkSetup();
    await s.workspaces.createWorktree(s.parent);
    const origin = await s.runIn(s.parent, 'origin_run');
    s.stopWriting();
    const [b] = origin.nodeExecutions.b ?? [];
    const kept = [
      ...(origin.executions[b ?? '']?.start?.inputs[0]?.artifactVersionIds ?? []),
      ...(origin.output?.artifactVersionIds ?? []),
    ];
    expect(kept.length).toBe(2);
    const forked = await s.post(s.forkBody('fork_keep', origin.runId));
    const sessionId = forked.body.sessionId ?? '';
    await s.finished(forked.body.runId ?? '');
    const bodies = () => kept.map((id) => s.server.coordinator.getArtifactText(origin.runId, id));

    await s.runIn(s.parent, 'later_1');
    expect(bodies().every((text) => typeof text === 'string' && text.length > 0)).toBe(true);

    const preview = await s.repository.deletionPreview(sessionId);
    assert(preview.workingCopy?.lossConfirmation);
    await s.repository.deleteSession(sessionId, {
      expectedRevision: preview.revision,
      copyGeneration: preview.workingCopy.copyGeneration,
      lossConfirmation: preview.workingCopy.lossConfirmation,
    });
    expect(await s.repository.getSession(sessionId)).toBeNull();
    expect(bodies().every((text) => typeof text === 'string')).toBe(true);
    await s.runIn(s.parent, 'later_2');
    expect(bodies().every((text) => typeof text === 'string' && text.length > 0)).toBe(true);
  });
});

it.each(['valid', 'stale', 'capacity'] as const)(
  'commits a grant only for a %s revalidated command from the HTTP composer before spawn',
  async (scenario) => {
    const s = await setup(
      {
        turns: 0,
        script: async (input, host) => {
          const harness = input.harness!;
          await host.reportHarness!({
            ok: true,
            snapshotHash: harness.snapshotHash,
            tools: harness.tools,
            diagnostics: [],
          });
          const read = await host.invokeTool({
            name: 'read_file',
            args: { path: 'private-payroll.md' },
          });
          if (!read.ok) throw new Error(read.error.message);
          const result = await host.invokeTool({
            name: 'run_command',
            args: { command: 'git status --short' },
          });
          if (!result.ok) throw new Error(result.error.message);
          return { outcome: 'cancelled' };
        },
      },
      true,
    );
    const current = `${s.server.url}/api/v1/sessions/${s.parent}/permission-mode`;
    expect(await s.workspaces.worktree(s.parent)).toBeNull();
    expect((await (await s.call(current)).json()).effective).toEqual({
      mode: 'auto',
      source: 'builtin',
    });
    expect((await (await s.call(current + '?target=worktree')).json()).effective).toEqual({
      mode: 'auto',
      source: 'builtin',
    });
    await s.workspaces.createWorktree(s.parent);
    writeFileSync(join(s.copy(s.parent), 'private-payroll.md'), 'private fixture');
    const db = openReadOnlyDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
    const store = new SqliteRunStore(db);
    const runCommand = WorkspaceService.prototype.runCommand;
    const spawn = owned.spawnOwnedProcess;
    const observed: string[] = [];
    let expected: { runId: string; effectId: string; attemptNo: number } | undefined;
    const dispatch = vi
      .spyOn(WorkspaceService.prototype, 'runCommand')
      .mockImplementation(async function (this: WorkspaceService, ...args) {
        expected = args[0];
        if (scenario === 'stale')
          writeFileSync(join(s.copy(s.parent), 'changed-before-launch'), 'changed');
        return runCommand.apply(this, args);
      });
    const spawning = vi.spyOn(owned, 'spawnOwnedProcess').mockImplementation((...args) => {
      if (expected) {
        const call = expected;
        const events = store.readEvents(call.runId, 0);
        const started = events.find(
          (e) => e.type === 'tool.started' && e.payload.effectId === call.effectId,
        );
        if (started?.type !== 'tool.started') throw new Error('missing tool plan');
        const grants = events.filter(
          (e) =>
            e.type === 'tool.authorized' && e.payload.toolCallId === started.payload.toolCallId,
        );
        expect(grants.map((e) => e.payload)).toMatchObject([
          {
            attemptNo: call.attemptNo,
            basis: { kind: 'mode', mode: 'auto', source: 'builtin' },
            target: { kind: 'worktree', tool: 'run_command' },
          },
        ]);
        observed.push(call.runId);
        if (scenario === 'capacity') throw new owned.HostProcessCapacityError();
      }
      return spawn(...args);
    });
    try {
      const response = await s.post('/runs/auto', {
        schemaVersion: '0.1',
        commandId: 'command_dispatch',
        sessionId: s.parent,
        brief: 'Inspect the working tree.',
        team: 'none',
        choice: { modelProfile: 'model-a' },
        mode: 'live',
      });
      expect(response.status).toBe(201);
      const { runId } = await response.json();
      const transport = new HttpSseTransport({ baseUrl: s.server.url, fetch: s.call });
      await waitForProjection(transport, runId, (p) =>
        ['cancelled', 'failed', 'succeeded'].includes(p.status),
      );
      const stream: RunEvent[] = [];
      const end = store.getRun(runId)!.projection.lastSeq;
      await new Promise<void>((resolve, reject) => {
        const stop = transport.subscribe(runId, 0, {
          onEvent: (e) => {
            stream.push(e);
            if (e.runSeq === end) {
              stop();
              resolve();
            }
          },
          onError: reject,
        });
      });
      const readRequest = stream.find(
        (e) => e.type === 'tool.requested' && e.payload.name === 'read_file',
      );
      if (readRequest?.type !== 'tool.requested') throw new Error('missing read');
      expect(readRequest.payload.validatedArgs).toHaveProperty('hash');
      const grant = stream.find(
        (e) =>
          e.type === 'tool.authorized' && e.payload.toolCallId === readRequest.payload.toolCallId,
      );
      expect(grant?.payload).toMatchObject({
        target: { kind: 'worktree', argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(JSON.stringify([readRequest, grant])).not.toContain('private-payroll.md');
      const command = stream.find(
        (e) => e.type === 'tool.requested' && e.payload.name === 'run_command',
      );
      if (command?.type !== 'tool.requested') throw new Error('missing command request');
      expect(
        stream.some(
          (e) =>
            e.type === 'approval.requested' &&
            e.payload.tool?.toolCallId === command.payload.toolCallId,
        ),
      ).toBe(false);
      const terminal = stream.find(
        (e) => e.type === 'tool.finished' && e.payload.toolCallId === command.payload.toolCallId,
      );
      if (scenario === 'valid')
        expect(terminal?.payload).toMatchObject({ error: null, resultRef: expect.any(String) });
      if (scenario === 'stale')
        expect(terminal?.payload).toMatchObject({
          error: 'tool_target_changed',
          errorCode: 'REVISION_CONFLICT',
          resultRef: null,
        });
      expect(expected?.runId).toBe(runId);
      expect(observed).toEqual(scenario === 'stale' ? [] : [runId]);
      const grants = store
        .readEvents(runId, 0)
        .filter((e) => e.type === 'tool.authorized' && e.payload.target.tool === 'run_command');
      expect(grants).toHaveLength(scenario === 'stale' ? 0 : 1);
      if (scenario === 'capacity') {
        const call = grants[0]!;
        if (call.type !== 'tool.authorized') throw new Error('expected command grant');
        const finished = stream.find(
          (e) => e.type === 'tool.finished' && e.payload.toolCallId === call.payload.toolCallId,
        );
        expect(finished?.payload).toMatchObject({
          resultRef: null,
          errorCode: 'RESOURCE_CAPACITY',
          error: 'tool_capacity',
        });
        const report = db
          .prepare('SELECT report_json FROM command_operations WHERE run_id=?')
          .pluck()
          .get(runId) as string;
        expect(JSON.parse(report)).toMatchObject({
          state: 'failed',
          exitCode: null,
          cleanupConfirmed: true,
          output: { text: expect.stringMatching(/capacity/i) },
        });
      }
    } finally {
      spawning.mockRestore();
      dispatch.mockRestore();
      db.close();
    }
  },
);

describe('conversation branch drafts', () => {
  async function fixture(hold?: Gate, workspaceAlias = false) {
    const inputs: AgentStartInput[] = [];
    const clock = new FakeClock();
    const s = await setup(
      {
        turns: 1,
        collaborate: false,
        appendNotes: false,
        script: async (input) => {
          inputs.push(input);
          if (input.inputs[0]?.text === 'Hold') await hold?.wait();
          return null;
        },
        reply: (_n, i) => 'Answer for ' + i.runId,
      },
      true,
      clock,
      workspaceAlias,
    );
    const start = (
      id: string,
      sessionId: string,
      text: string,
      references: RunReference[] = [],
      throughRunId?: string,
    ) => {
      const definition = linearCorral(['writer']);
      definition.input.brief = text;
      const result = s.server.coordinator.startRun({
        schemaVersion: '0.1',
        mode: references.some((ref) => ref.kind === 'image_attachment') ? 'live' : 'mock',
        sessionId,
        commandId: id,
        definition,
        references,
        ...(throughRunId ? { conversation: { throughRunId } } : {}),
      });
      assert(result.runId, result.receipt.error?.message);
      clock.advance(1);
      return result.runId;
    };
    const finish = async (runId: string) => {
      await waitForProjection(
        new InProcessTransport(s.server.coordinator),
        runId,
        (p) => p.status === 'succeeded',
      );
      const turn = s.server.coordinator.getConversationTurn(runId);
      assert(turn?.artifactVersionId);
      return turn.artifactVersionId;
    };
    const draft = (parent: string, commandId: string, anchor: unknown, files?: unknown) =>
      s.post('/sessions/' + parent + '/branch-drafts', {
        commandId,
        anchor,
        ...(files ? { files } : {}),
      });
    const get = async (path: string) => {
      const r = await s.call(s.server.url + '/api/v1' + path);
      return { status: r.status, body: await r.json() };
    };
    const points = (id: string, runId: string) =>
      get('/sessions/' + id + '/branch-points/' + runId);
    return Object.assign(s, {
      start,
      finish,
      draft,
      get,
      points,
      inputs,
      clock,
      coordinator: () => s.server.coordinator,
    });
  }

  it('freezes an exclusive request and its editable inputs before any child Run, including after parent deletion', async () => {
    const s = await fixture();
    const first = s.start('first', s.parent, 'First');
    const answer = await s.finish(first);
    const attachment = {
      kind: 'text_attachment' as const,
      name: 'note.txt',
      mime: 'text/plain' as const,
      text: 'Frozen note',
      bytes: 11,
      sha256: createHash('sha256').update('Frozen note').digest('hex'),
    };
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
      'base64',
    );
    const image = await s.workspaces.uploadImage(s.parent, 'dot.png', new Blob([png]));
    const refs: RunReference[] = [
      attachment,
      image,
      { kind: 'result', runId: first, artifactVersionId: answer },
    ];
    const selected = s.start('selected', s.parent, 'Edit my request', refs, first);
    await s.finish(selected);
    writeFileSync(join(s.original, 'a.txt'), 'Uncommitted at open');
    writeFileSync(join(s.original, 'untracked'), 'Carry');
    writeFileSync(join(s.original, '.env'), 'Omit');
    const anchor = { kind: 'request', runId: selected };
    const response = await s.draft(s.parent, 'edit_here', anchor);
    expect(response.status).toBe(201);
    const result = await response.json();
    expect(result).toMatchObject({
      projectId: 'default',
      title: 'Login work · branch',
      sourceSessionId: s.parent,
      anchor,
      inclusive: false,
      turns: [{ runId: first, request: 'First', answer: 'Answer for ' + first }],
      composer: { text: 'Edit my request', references: refs },
      files: {
        kind: 'current',
        source: 'direct',
        head: git(s.original, 'rev-parse', 'HEAD'),
        tree: expect.any(String),
      },
    });
    const child = result.sessionId;
    expect(s.coordinator().listRuns()).toHaveLength(2);
    expect(s.inputs).toHaveLength(2);
    expect(readFileSync(join(s.copy(child), 'a.txt'), 'utf8')).toBe('Uncommitted at open');
    expect(readFileSync(join(s.copy(child), 'untracked'), 'utf8')).toBe('Carry');
    expect(existsSync(join(s.copy(child), '.env'))).toBe(false);
    writeFileSync(join(s.original, 'a.txt'), 'Changed after opening');
    const later = s.start('later', s.parent, 'Parent later', [], selected);
    await s.finish(later);
    const old = await s.repository.getSession(s.parent);
    assert(old);
    await s.repository.deleteSession(s.parent, { expectedRevision: old.revision });
    await s.reopenDraftStorage();
    const branches = new ConversationBranchesApi({ baseUrl: s.server.url, fetch: s.call });
    expect(await branches.read(child)).toEqual(result);
    expect((await s.draft(s.parent, 'edit_here', anchor)).status).toBe(200);
    const imageRead = await s.call(
      s.server.url.replace(/\/$/, '') + '/api/v1/sessions/' + child + '/images/' + image.imageId,
    );
    expect(imageRead.status).toBe(200);
    const work = s.start('use_draft', child, 'Edited request', result.composer.references);
    await s.finish(work);
    const firstInput = s.inputs.find((i) => i.runId === work);
    expect(firstInput?.conversation?.turns).toMatchObject([
      { runId: first, request: 'First', answer: 'Answer for ' + first },
    ]);
    expect(firstInput?.inputs.find((i) => i.name === 'brief')?.text).toContain(
      'Answer for ' + first,
    );
    expect(firstInput?.images?.[0]?.sha256).toBe(image.sha256);
    expect(readFileSync(join(s.original, 'a.txt'), 'utf8')).toBe('Changed after opening');
  });

  it('returns an editable request when a referenced result was already deleted, with the missing input identified', async () => {
    const s = await fixture();
    const peer = await s.repository.createSession({
      projectId: 'default',
      title: 'Reference source',
    });
    assert(peer.ok);
    const other = s.start('other_turn', peer.session.sessionId, 'Reference text'),
      version = await s.finish(other);
    const ref = { kind: 'result' as const, runId: other, artifactVersionId: version };
    const run = s.start('linked_request', s.parent, 'Edit this text', [ref]);
    await s.finish(run);
    const state = await s.repository.getSession(peer.session.sessionId);
    assert(state);
    await s.repository.deleteSession(peer.session.sessionId, { expectedRevision: state.revision });
    const open = await s.draft(s.parent, 'unavailable_input', { kind: 'request', runId: run });
    expect(open.status).toBe(201);
    expect((await open.json()).composer).toEqual({
      text: 'Edit this text',
      references: [],
      unavailableReferences: [ref],
    });
  });

  it('includes exactly the anchored final answer and supports independent siblings and nested cuts', async () => {
    const s = await fixture();
    const first = s.start('first', s.parent, 'First'),
      version = await s.finish(first);
    const later = s.start('later', s.parent, 'Later', [], first);
    await s.finish(later);
    const anchor = { kind: 'answer', runId: first, artifactVersionId: version };
    const points = await s.points(s.parent, first);
    expect(points.status).toBe(200);
    expect(points.body).toMatchObject({
      request: { anchor: { kind: 'request', runId: first } },
      answer: { anchor, checkpoint: null },
    });
    const [one, two] = await Promise.all([
      s.draft(s.parent, 'same_cmd', anchor),
      s.draft(s.parent, 'same_cmd', anchor),
    ]);
    expect([one.status, two.status].sort()).toEqual([200, 201]);
    const child = await one.json();
    expect(await two.json()).toEqual(child);
    expect(child).toMatchObject({
      anchor,
      inclusive: true,
      composer: null,
      turns: [{ runId: first, artifactVersionId: version, answer: 'Answer for ' + first }],
    });
    expect((await s.draft(s.parent, 'same_cmd', { kind: 'request', runId: first })).status).toBe(
      409,
    );
    const sibling = await (await s.draft(s.parent, 'sibling', anchor)).json();
    expect(sibling.sessionId).not.toBe(child.sessionId);
    writeFileSync(join(s.copy(sibling.sessionId), 'only-here'), 'Separate');
    expect(existsSync(join(s.copy(child.sessionId), 'only-here'))).toBe(false);
    const next = s.start('child', child.sessionId, 'Child request'),
      childAnswer = await s.finish(next);
    const follow = s.start('child_more', child.sessionId, 'Another request', [], next);
    await s.finish(follow);
    expect(
      s.inputs.find((i) => i.runId === follow)?.conversation?.turns.map((t) => t.runId),
    ).toEqual([first, next]);
    const nested = await (
      await s.draft(child.sessionId, 'nested', {
        kind: 'answer',
        runId: next,
        artifactVersionId: childAnswer,
      })
    ).json();
    expect(nested.turns.map((t: { runId: string }) => t.runId)).toEqual([first, next]);
    const previous = await (
      await s.draft(nested.sessionId, 'nested_edit', { kind: 'request', runId: first })
    ).json();
    expect(previous).toMatchObject({ turns: [], composer: { text: 'First' } });
    expect(
      (await s.draft(sibling.sessionId, 'foreign', { kind: 'request', runId: later })).status,
    ).toBe(404);
  });

  it('does not recreate a deliberately deleted child on a late open and purges the private draft', async () => {
    const s = await fixture();
    const run = s.start('request', s.parent, 'Private draft text');
    await s.finish(run);
    const anchor = { kind: 'request', runId: run };
    const opened = await s.draft(s.parent, 'late_open', anchor),
      draft = await opened.json();
    expect(opened.status).toBe(201);
    const state = await s.repository.deletionPreview(draft.sessionId);
    await s.repository.deleteSession(draft.sessionId, {
      expectedRevision: state.revision,
      copyGeneration: state.workingCopy!.copyGeneration,
    });
    const replay = await s.draft(s.parent, 'late_open', anchor);
    expect(replay.status).toBe(404);
    expect((await replay.json()).error.code).toBe('TARGET_NOT_FOUND');
    const db = openReadOnlyDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
    try {
      const record = db
        .prepare('SELECT * FROM conversation_branch_drafts WHERE command_id=?')
        .get('late_open');
      expect(JSON.stringify(record)).not.toContain('Private draft text');
    } finally {
      db.close();
    }
    expect(await s.repository.listSessions('default')).toHaveLength(1);
  });

  it('resumes a disconnected open with its reserved child and file tree after the parent changes', async () => {
    const s = await fixture(),
      release = new Gate(),
      reserved = new Gate();
    const prepare = WorkspaceService.prototype.prepareDraftCopy;
    let childId = '';
    const held = vi
      .spyOn(WorkspaceService.prototype, 'prepareDraftCopy')
      .mockImplementation(async function (this: WorkspaceService, ...args) {
        childId = args[0];
        reserved.open();
        await release.wait();
        return prepare.apply(this, args);
      });
    try {
      const run = s.start('before_open', s.parent, 'Source');
      await s.finish(run);
      const anchor = { kind: 'request', runId: run },
        commandId = 'lost_open';
      writeFileSync(join(s.original, 'at-open'), 'reserved');
      const abort = new AbortController();
      const incoming = s.call(s.server.url + '/api/v1/sessions/' + s.parent + '/branch-drafts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId, anchor }),
        signal: abort.signal,
      });
      const disconnected = expect(incoming).rejects.toMatchObject({ name: 'AbortError' });
      await reserved.wait();
      abort.abort();
      await disconnected;
      expect(await s.get('/sessions/' + childId + '/branch-draft')).toMatchObject({
        status: 404,
        body: { error: { code: 'TARGET_NOT_FOUND' } },
      });
      const premature = s.server.coordinator.startRun({
        schemaVersion: '0.1',
        commandId: 'too_early',
        mode: 'mock',
        sessionId: childId,
        definition: linearCorral(['writer']),
      });
      expect(premature.receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
      const changed = await s.draft(s.parent, commandId, {
        kind: 'answer',
        runId: run,
        artifactVersionId: 'other_result',
      });
      expect((await changed.json()).error.code).toBe('IDEMPOTENCY_CONFLICT');
      writeFileSync(join(s.original, 'at-open'), 'after disconnect');
      const retry = s.draft(s.parent, commandId, anchor);
      release.open();
      const response = await retry;
      expect(response.status).toBe(200);
      expect((await response.json()).sessionId).toBe(childId);
      expect(readFileSync(join(s.copy(childId), 'at-open'), 'utf8')).toBe('reserved');
      expect(s.server.coordinator.listRuns()).toHaveLength(1);
    } finally {
      release.open();
      held.mockRestore();
    }
  });

  it('opens a fileless draft and refuses a non-Git direct folder without sharing it', async () => {
    const s = await fixture();
    const project = await s.repository.createProject({ name: 'Text only' });
    assert(project.ok);
    const parent = await s.repository.createSession({
      projectId: project.project.projectId,
      title: 'No folder',
    });
    assert(parent.ok);
    const id = parent.session.sessionId,
      run = s.start('plain', id, 'Work without files');
    await s.finish(run);
    const anchor = { kind: 'request', runId: run };
    const bare = await s.draft(id, 'fileless', anchor);
    expect(bare.status).toBe(201);
    expect((await bare.json()).files).toEqual({
      kind: 'current',
      source: 'none',
      head: null,
      tree: null,
    });
    const folder = join(s.root, 'non-git');
    mkdirSync(folder);
    await s.workspaces.bind(project.project.projectId, folder);
    expect(await s.points(id, run)).toMatchObject({
      status: 403,
      body: { error: { code: 'CAPABILITY_DENIED' } },
    });
    const denied = await s.draft(id, 'no_independent_copy', anchor);
    expect((await denied.json()).error.code).toBe('CAPABILITY_DENIED');
    expect(await s.repository.listSessions(project.project.projectId)).toHaveLength(2);
  });

  it('rejects the active writer and a missing or wrong checkpoint without creating a child', async () => {
    const hold = new Gate();
    const s = await fixture(hold);
    try {
      await s.workspaces.createWorktree(s.parent);
      const started = await s.post('/runs/auto', {
        schemaVersion: '0.1',
        sessionId: s.parent,
        commandId: 'waiting',
        brief: 'Hold',
        team: 'none',
        choice: { modelProfile: 'model-a' },
        mode: 'mock',
      });
      expect(started.status).toBe(201);
      const run = (await started.json()).runId,
        anchor = { kind: 'request', runId: run };
      const blocked = await s.draft(s.parent, 'while_active', anchor);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({
        error: { code: 'RUN_ALREADY_ACTIVE', owner: { id: run } },
      });
      expect(await s.points(s.parent, run)).toEqual({
        status: 200,
        body: { request: null, answer: null },
      });
      expect(await s.get('/sessions/' + s.parent + '/branch-draft')).toEqual({
        status: 200,
        body: null,
      });
      hold.open();
      const artifactVersionId = await s.finish(run);
      const points = await vi.waitFor(
        async () => {
          const x = await s.points(s.parent, run);
          expect(x.body.request?.checkpoint?.tree).toEqual(expect.any(String));
          expect(x.body.answer?.checkpoint?.tree).toEqual(expect.any(String));
          return x.body;
        },
        { timeout: 10000 },
      );
      const fileChoice = (ref: { checkpointId: string; manifestHash: string }) => ({
        kind: 'checkpoint',
        checkpointId: ref.checkpointId,
        manifestHash: ref.manifestHash,
      });
      const mismatch = await s.draft(
        s.parent,
        'mismatch',
        anchor,
        fileChoice(points.answer.checkpoint),
      );
      expect(mismatch.status).toBe(409);
      const answer = { kind: 'answer', runId: run, artifactVersionId };
      writeFileSync(join(s.copy(s.parent), 'after-answer'), 'Newer than answer');
      const then = await (
        await s.draft(s.parent, 'historical', answer, fileChoice(points.answer.checkpoint))
      ).json();
      expect(then.files).toMatchObject({
        ...fileChoice(points.answer.checkpoint),
        tree: points.answer.checkpoint.tree,
      });
      expect(existsSync(join(s.copy(then.sessionId), 'after-answer'))).toBe(false);
      const ref =
        'refs/corral/' +
        s.parent +
        '/checkpoints/' +
        createHash('sha256').update(points.request.checkpoint.checkpointId).digest('hex');
      git(s.copy(s.parent), 'update-ref', '-d', ref);
      const invalid = await s.draft(
        s.parent,
        'changed',
        anchor,
        fileChoice(points.request.checkpoint),
      );
      expect(invalid.status).toBe(409);
      expect((await invalid.json()).error.code).toBe('REVISION_CONFLICT');
      expect((await s.repository.listSessions('default')).map((x) => x.sessionId).sort()).toEqual(
        [s.parent, then.sessionId].sort(),
      );
    } finally {
      hold.open();
    }
  });

  it('refuses a linked Git root that lost its metadata before writing a tree or reserving a child', async () => {
    const s = await fixture();
    const run = s.start('root_anchor', s.parent, 'Settled anchor');
    await s.finish(run);
    git(s.root, 'init', '-q');
    writeFileSync(join(s.root, 'outer.txt'), 'Outer project');
    git(s.root, 'add', 'outer.txt');
    git(s.root, 'commit', '-qm', 'outer repo');
    renameSync(join(s.original, '.git'), join(s.root, 'former-git-dir'));
    const marker = 'isolated nested root marker';
    writeFileSync(join(s.original, 'nested.txt'), marker);
    const hash = git(s.root, 'hash-object', join(s.original, 'nested.txt'));
    const opened = await s.draft(s.parent, 'nested_root', { kind: 'request', runId: run });
    expect([opened.status, (await opened.json()).error?.code]).toEqual([409, 'REVISION_CONFLICT']);
    expect(existsSync(join(s.root, '.git', 'objects', hash.slice(0, 2), hash.slice(2)))).toBe(
      false,
    );
    expect(await s.repository.listSessions('default')).toHaveLength(1);
  });

  it.each([false, true])(
    'omits private runtime files before writing Git objects but carries eligible workspace-root files (workspace alias %s)',
    async (alias) => {
      const s = await fixture(undefined, alias);
      const run = s.start('workspace_anchor', s.parent, 'Settled workspace anchor');
      await s.finish(run);
      const folder = join(s.root, 'workspace');
      git(folder, 'init', '-q');
      writeFileSync(join(folder, 'project.txt'), 'Committed project file');
      const tracked = join(folder, '.corral', 'tracked-fixture');
      writeFileSync(tracked, 'old tracked fixture');
      git(folder, 'add', '-f', 'project.txt', '.corral/tracked-fixture');
      git(folder, 'commit', '-qm', 'project');
      expect(
        (await s.call(s.server.url + '/api/v1/projects/default/workspace', { method: 'DELETE' }))
          .ok,
      ).toBe(true);
      await s.workspaces.bind('default', folder);
      const marker = join(folder, '.corral', 'private-fixture');
      writeFileSync(marker, 'private marker unique to the capture test');
      writeFileSync(join(folder, 'eligible.txt'), 'new project file');
      const hash = git(folder, 'hash-object', marker);
      writeFileSync(tracked, 'private tracked edits');
      const updated = git(folder, 'hash-object', tracked);
      const trackedBlob = join(folder, '.git', 'objects', updated.slice(0, 2), updated.slice(2));
      const blob = join(folder, '.git', 'objects', hash.slice(0, 2), hash.slice(2));
      assert(!existsSync(blob));
      const response = await s.draft(s.parent, 'workspace_root', { kind: 'request', runId: run });
      const child = await response.json();
      expect(
        existsSync(blob),
        'the private fixture blob must never enter the object database',
      ).toBe(false);
      expect(existsSync(trackedBlob)).toBe(false);
      expect(response.status).toBe(201);
      expect(git(folder, 'ls-tree', '-r', '--name-only', child.files.tree).split('\n')).toEqual([
        'eligible.txt',
        'project.txt',
      ]);
      expect(readFileSync(join(s.copy(child.sessionId), 'eligible.txt'), 'utf8')).toBe(
        'new project file',
      );
    },
  );

  it('reopens a registered but unseeded draft in the same workspace without exposing it to reads, edits or starts', async () => {
    const s = await fixture();
    const run = s.start('restart_anchor', s.parent, 'Settled before restart');
    await s.finish(run);
    writeFileSync(join(s.original, 'a.txt'), 'frozen before interruption');
    const anchor = { kind: 'request', runId: run };
    const create = WorkspaceService.prototype.createWorktree;
    let child = '';
    const interrupted = vi
      .spyOn(WorkspaceService.prototype, 'createWorktree')
      .mockImplementationOnce(async function (this: WorkspaceService, ...args) {
        await create.apply(this, args);
        child = args[0];
        throw new Error('fixture stopped after worktree registration');
      });
    try {
      expect((await s.draft(s.parent, 'interrupted_copy', anchor)).ok).toBe(false);
      assert(child);
      expect(existsSync(s.copy(child))).toBe(true);
      expect(
        (await s.repository.listSessions('default')).map((row) => row.sessionId),
      ).not.toContain(child);
      for (const url of [
        '/sessions/' + child,
        '/sessions/' + child + '/worktree',
        '/sessions/' + child + '/branch-draft',
      ]) {
        const read = await s.get(url);
        expect([read.status, read.body.error?.code]).toEqual([404, 'TARGET_NOT_FOUND']);
      }
      const edit = await s.post('/sessions/' + child + '/entries', {
        intent: 'queue',
        state: 'queued',
        text: 'premature edit',
      });
      expect([edit.status, (await edit.json()).error?.code]).toEqual([404, 'TARGET_NOT_FOUND']);
      const start = await s.post('/runs/auto', {
        schemaVersion: '0.1',
        commandId: 'premature_start',
        sessionId: child,
        brief: 'Premature work',
        team: 'none',
        mode: 'mock',
        choice: { modelProfile: 'model-a' },
      });
      const attempted = await start.json();
      expect([start.status, (attempted.error ?? attempted.receipt?.error)?.code]).toEqual([
        404,
        'TARGET_NOT_FOUND',
      ]);
    } finally {
      interrupted.mockRestore();
    }
    await s.restart();
    const separateFile = join(s.copy(child), 'separate.txt');
    writeFileSync(separateFile, 'files saved outside draft preparation');
    expect((await s.draft(s.parent, 'interrupted_copy', anchor)).status).toBe(409);
    expect(readFileSync(separateFile, 'utf8')).toBe('files saved outside draft preparation');
    renameSync(separateFile, join(s.root, 'separate.txt'));
    writeFileSync(join(s.original, 'a.txt'), 'parent edited after opening');
    const db = openDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
    try {
      db.exec(`CREATE TRIGGER stop_before_publication BEFORE UPDATE OF ready ON conversation_branch_drafts
        WHEN NEW.ready=1 BEGIN SELECT RAISE(ABORT, 'interrupted publication'); END`);
      expect((await s.draft(s.parent, 'interrupted_copy', anchor)).ok).toBe(false);
      expect(readFileSync(join(s.copy(child), 'a.txt'), 'utf8')).toBe('frozen before interruption');
      expect((await s.get('/sessions/' + child)).status).toBe(404);
      db.exec('DROP TRIGGER stop_before_publication');
    } finally {
      db.close();
    }
    const [one, two] = await Promise.all([
      s.draft(s.parent, 'interrupted_copy', anchor),
      s.draft(s.parent, 'interrupted_copy', anchor),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(await one.json()).toMatchObject({ sessionId: child });
    expect(await two.json()).toMatchObject({ sessionId: child });
    expect(readFileSync(join(s.copy(child), 'a.txt'), 'utf8')).toBe('frozen before interruption');
    writeFileSync(join(s.copy(child), 'a.txt'), 'after publication');
    expect((await s.draft(s.parent, 'interrupted_copy', anchor)).status).toBe(200);
    expect(readFileSync(join(s.copy(child), 'a.txt'), 'utf8')).toBe('after publication');
    const deletion = await s.get('/sessions/' + child + '/deletion');
    expect(deletion.body.workingCopy.lossConfirmation).toEqual(expect.any(String));
    const deleted = await s.call(s.server.url + '/api/v1/sessions/' + child, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedRevision: deletion.body.revision,
        copyGeneration: deletion.body.workingCopy.copyGeneration,
        lossConfirmation: deletion.body.workingCopy.lossConfirmation,
      }),
    });
    expect(deleted.status).toBe(204);
    expect((await s.draft(s.parent, 'interrupted_copy', anchor)).status).toBe(404);
  }, 60_000);

  it.each(['direct', 'copy'] as const)(
    'refuses a different durable writer on the %s folder before reserving a current-files draft',
    async (mode) => {
      const s = await fixture();
      if (mode === 'copy') await s.workspaces.createWorktree(s.parent);
      const initial = await s.post('/runs/auto', {
        schemaVersion: '0.1',
        sessionId: s.parent,
        commandId: 'writer_anchor',
        brief: 'Settled before a different writer',
        team: 'none',
        choice: { modelProfile: 'model-a' },
        mode: 'mock',
      });
      expect(initial.status).toBe(201);
      const run = (await initial.json()).runId;
      const answer = await s.finish(run);
      const anchor = { kind: 'answer', runId: run, artifactVersionId: answer };
      const db = openDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
      const access = new WorkspaceAccessStore(db);
      const owner = { kind: 'user' as const, id: 'later_service' };
      const path = mode === 'direct' ? s.original : s.copy(s.parent);
      const point =
        mode === 'copy'
          ? await vi.waitFor(
              async () => {
                const item = (await s.points(s.parent, run)).body.answer.checkpoint;
                expect(item).toBeTruthy();
                return item;
              },
              { timeout: 10000 },
            )
          : null;
      try {
        access.acquire(owner, s.parent, path, true, 1);
        for (const state of ['active', 'uncertain']) {
          if (state === 'uncertain') access.release(owner, false);
          const command = 'busy_' + state;
          const refusal = await s.draft(s.parent, command, anchor);
          const body = await refusal.json();
          expect([refusal.status, body.error]).toMatchObject([
            409,
            { code: 'RUN_ALREADY_ACTIVE', owner: { id: owner.id, sessionId: s.parent, state } },
          ]);
          expect(
            db.prepare('SELECT 1 FROM conversation_branch_drafts WHERE command_id=?').get(command),
          ).toBeUndefined();
        }
        if (point) {
          const historical = await s.draft(s.parent, 'independent_checkpoint', anchor, {
            kind: 'checkpoint',
            checkpointId: point.checkpointId,
            manifestHash: point.manifestHash,
          });
          expect(historical.status).toBe(201);
          expect((await historical.json()).files.tree).toBe(point.tree);
        }
      } finally {
        access.release(owner, true);
        db.close();
      }
    },
    60_000,
  );
  it('holds the folder against a writer arriving while a current-files capture is reading it', async () => {
    const s = await fixture();
    const run = s.start('observed_anchor', s.parent, 'Original');
    await s.finish(run);
    const db = openDatabase(join(s.root, 'workspace', '.corral', 'corral.db'));
    const access = new WorkspaceAccessStore(db);
    const writer = { kind: 'user' as const, id: 'arriving_during_capture' };
    const entered = new Gate(),
      release = new Gate();
    const methods = WorkspaceService.prototype as unknown as {
      snapshotTree(path: string, ...options: unknown[]): Promise<string>;
    };
    const snapshot = methods.snapshotTree;
    const spy = vi.spyOn(methods, 'snapshotTree').mockImplementation(async function (
      this: WorkspaceService,
      path,
      ...options
    ) {
      if (path === s.original) {
        entered.open();
        await release.wait();
      }
      return snapshot.call(this, path, ...options);
    });
    const opening = s.draft(s.parent, 'hold_source', { kind: 'request', runId: run });
    try {
      await entered.wait();
      expect(() => access.acquire(writer, s.parent, s.original, true, 1)).toThrowError(
        expect.objectContaining({
          code: 'RUN_ALREADY_ACTIVE',
          owner: expect.objectContaining({ operationKind: 'branch_draft', sessionId: s.parent }),
        }),
      );
    } finally {
      access.release(writer, true);
      release.open();
      spy.mockRestore();
      db.close();
      await opening;
    }
    expect((await opening).status).toBe(201);
  }, 60_000);
});

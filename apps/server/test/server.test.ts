import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, RestCorralRepository, WorkspacesApi } from '@corral/client';
import {
  type AgentAdapter,
  type AgentStartInput,
  type Clock,
  type CorralDefinition,
  DEFAULT_LIMITS,
  type RunEvent,
} from '@corral/contracts';
import { SPEC_HARD_CAPS, waitForProjection } from '@corral/core';
import { describeTransportContract } from '@corral/core/testing';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, Gate, linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json' with { type: 'json' };
import { type CorralServer, startCorralServer } from '../src/index.ts';
import { InputRegistry } from '../src/inputs.ts';
import { recordedRuns, recordedTesting } from '../src/pull-requests/evidence.ts';

const TOKEN = 'test-bootstrap-token-0123456789abcdef';
const servers: CorralServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'corral-server-'));
  dirs.push(dir);
  return dir;
}

async function start(
  options: { agents?: AgentAdapter; workspace?: string; staticDir?: string; clock?: Clock } = {},
) {
  const server = await startCorralServer({
    workspace: options.workspace ?? tempWorkspace(),
    port: 0,
    agents: options.agents ?? new ScriptedAgentAdapter({ turns: 1 }),
    bootstrapToken: TOKEN,
    clock: options.clock,
    worktreeRoot: join(tempWorkspace(), 'worktrees'),
    ...(options.staticDir ? { staticDir: options.staticDir } : {}),
  });
  servers.push(server);
  return server;
}

/** A browser on the Studio origin: sends Origin and the session cookie like a real tab. */
async function browser(server: CorralServer) {
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token: TOKEN }),
  });
  expect(login.status).toBe(204);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const call: typeof fetch = (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    if (!headers.has('origin')) headers.set('origin', server.url);
    return fetch(input, { ...init, headers });
  };
  return { call, cookie, login };
}

it.skipIf(process.platform !== 'linux')(
  'releases a retired editor session from a previous boot and preserves its receipt',
  async () => {
    const workspace = tempWorkspace();
    await mkdir(join(workspace, '.corral'));
    const db = openDatabase(join(workspace, '.corral/corral.db'));
    try {
      const owner = 'legacy_editor';
      const result = {
        kind: 'language',
        identity: { owner, pid: 99, sessionId: 99, startTicks: '1', bootId: 'prior-boot' },
      };
      db.prepare(`INSERT INTO workbench_operations
      (operation_id,request_hash,target_json,kind,state,result_json,created_at,updated_at)
      VALUES (?,'hash','{}','language','running',?,'x','x')`).run(owner, JSON.stringify(result));
      db.prepare(`INSERT INTO workspace_access
      (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state)
      VALUES ('user',?,'session','/copy',1,0,'active')`).run(owner);
      await start({ workspace });
      expect(db.prepare('SELECT state FROM workspace_access WHERE owner_id=?').get(owner)).toEqual({
        state: 'released',
      });
      expect(
        db
          .prepare('SELECT state, result_json FROM workbench_operations WHERE operation_id=?')
          .get(owner),
      ).toEqual({ state: 'cancelled', result_json: JSON.stringify(result) });
    } finally {
      db.close();
    }
  },
);

/** A request with headers fetch() would not send as given (Host). */
function rawStatus(
  base: string,
  path: string,
  headers: Record<string, string>,
  method = 'GET',
  body?: object,
) {
  const url = new URL(base);
  return new Promise<number>((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path, headers, method }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function saved(server: CorralServer, definition: CorralDefinition, call: typeof fetch) {
  const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
  const result = await repo.save({
    definition,
    expectedDefinitionRevision: null,
  });
  if (!result.ok) throw new Error(result.message);
  return result.record;
}

describeTransportContract('HTTP + SSE against the local server', async (agents) => {
  const server = await start({ agents });
  const { call } = await browser(server);
  return {
    transport: new HttpSseTransport({ baseUrl: server.url, fetch: call }),
    startRequest: async (definition, commandId) => {
      const record = await saved(server, definition, call);
      return {
        schemaVersion: '0.1',
        commandId,
        corralId: record.corralId,
        definitionRevision: record.definitionRevision,
        mode: 'mock',
      };
    },
  };
});

describe('server plan execution', () => {
  async function run(definition: CorralDefinition, agents: AgentAdapter) {
    const server = await start({ agents });
    const { call } = await browser(server);
    const record = await saved(server, definition, call);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_plan',
      corralId: record.corralId,
      definitionRevision: record.definitionRevision,
      mode: 'mock',
    });
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    return { transport, runId };
  }

  it('exports the public run through the authenticated workspace client', async () => {
    const server = await start();
    const { call } = await browser(server);
    const definition = linearCorral(['writer']);
    definition.input.brief = 'Private user body Authorization: Bearer secret /home/example/private';
    const row = await saved(server, definition, call);
    const options = { baseUrl: server.url, fetch: call };
    const transport = new HttpSseTransport(options);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'export_test',
      corralId: row.corralId,
      definitionRevision: row.definitionRevision,
      mode: 'mock',
    });
    if (!runId) throw new Error('run required');
    await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    const archive = await new WorkspacesApi(options).exportRunArchive(runId);
    expect(archive).toMatchObject({ formatVersion: 1, visibility: 'public', status: 'succeeded' });
    expect(JSON.stringify(archive)).not.toMatch(/Private user body|Bearer secret|\/home\/example/);
    expect((await fetch(`${server.url}/api/v1/runs/${runId}/export`)).ok).toBe(false);
  });

  it('ends a repeating review loop at its round cap', async () => {
    const definition = structuredClone(researchTeam) as CorralDefinition;
    definition.controlEdges = definition.controlEdges.filter((e) => e.sourcePort !== 'exhausted');
    const { transport, runId } = await run(
      definition,
      new ScriptedAgentAdapter({ turns: 1, collaborate: false, review: () => 'revise' }),
    );
    const final = await waitForProjection(transport, runId, (p) => p.status !== 'running');
    expect(final.status).toBe('failed');
    expect(final.statusReason).toBe('loop_exhausted: review_loop cap_reached');
    expect(final.loopIterations.review_loop?.map((id) => final.iterations[id]?.outcome)).toEqual([
      'revise',
      'cap_reached',
    ]);
    expect(final.nodeExecutions.write).toHaveLength(2);
    expect(final.output).toBeNull();
  });

  it.each(['all', 'any'] as const)('continues once after an %s Join', async (policy) => {
    const definition = linearCorral(['split', 'left', 'merge']);
    const left = definition.nodes.find((node) => node.id === 'left');
    if (left?.type !== 'agent') throw new Error('expected a left branch');
    definition.nodes.push(
      { ...left, id: 'right' },
      { id: 'join', type: 'join', label: 'Join', policy },
    );
    definition.controlEdges = [
      ...definition.controlEdges.filter((edge) => edge.source !== 'left'),
      { id: 'fork', source: 'split', sourcePort: 'out', target: 'right', targetPort: 'in' },
      { id: 'left_join', source: 'left', sourcePort: 'out', target: 'join', targetPort: 'in' },
      { id: 'right_join', source: 'right', sourcePort: 'out', target: 'join', targetPort: 'in' },
      { id: 'joined', source: 'join', sourcePort: 'out', target: 'merge', targetPort: 'in' },
    ];
    const gate = new Gate();
    const agents = new ScriptedAgentAdapter({
      turns: 1,
      beforeReply: async (_turn, input) => {
        if (input.nodeId === 'right') await gate.wait();
      },
    });
    const { transport, runId } = await run(definition, agents);
    try {
      const halfway = await waitForProjection(transport, runId, (p) =>
        policy === 'all'
          ? Object.values(p.executions).some((e) => e.nodeId === 'left' && e.status === 'succeeded')
          : Boolean(p.nodeExecutions.merge?.length),
      );
      expect(halfway.nodeExecutions.right).toHaveLength(1);
      expect(halfway.nodeExecutions.merge ?? []).toHaveLength(policy === 'all' ? 0 : 1);
    } finally {
      gate.open();
    }
    const final = await waitForProjection(transport, runId, (p) => p.status !== 'running');
    expect(final.status).toBe('succeeded');
    expect(final.nodeExecutions.merge).toHaveLength(1);
    expect(final.nodeExecutions.right?.map((id) => final.executions[id]?.status)).toEqual([
      policy === 'all' ? 'succeeded' : 'cancelled',
    ]);
  });
});

describe('project agent library routes', () => {
  it('guards project originals and writes by session and CSRF', async () => {
    const server = await start();
    const url = `${server.url}/api/v1/projects/default/agents`;
    expect((await fetch(url)).status).toBe(401);
    const { cookie, call } = await browser(server);
    const denied = await fetch(url, {
      method: 'POST',
      headers: { cookie, origin: server.url, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('ORIGIN_REJECTED');
    expect(await (await call(url)).json()).toEqual([]);
  });

  it('validates, creates, replays, reads and patches only in the owning project', async () => {
    const server = await start();
    const { call } = await browser(server);
    const projects = `${server.url}/api/v1/projects`;
    const url = `${projects}/default/agents`;
    const write = (path: string, method: string, body: object) =>
      call(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const role = {
      name: 'Researcher',
      prompt: 'Investigate.',
      modelProfile: 'model-a',
      outputContract: 'notes',
      allowedWorkTools: [],
      allowedCollaborationTools: [],
    };
    const create = { operationId: 'create_one', role };
    const invalid = await write(url, 'POST', { ...create, role: { ...role, id: 'team_role' } });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('SCHEMA_INVALID');
    const response = await write(url, 'POST', create);
    expect(response.status).toBe(201);
    const first = await response.json();
    expect(first).toMatchObject({ revision: 1, role, projectId: 'default' });
    expect(await (await write(url, 'POST', create)).json()).toEqual(first);
    const conflict = await write(url, 'POST', { ...create, role: { ...role, name: 'Different' } });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('IDEMPOTENCY_CONFLICT');
    const path = `${url}/${first.agentId}`;
    expect(await (await call(path)).json()).toEqual(first);
    const patch = { expectedRevision: 1, role: { ...role, name: 'Editor' } };
    const second = await (await write(path, 'PATCH', patch)).json();
    expect(second).toMatchObject({ revision: 2, role: patch.role });
    expect(await (await call(url)).json()).toEqual([second]);
    const stale = await write(path, 'PATCH', { expectedRevision: 1, archived: true });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('REVISION_CONFLICT');
    expect((await write(path, 'PATCH', { expectedRevision: 2 })).status).toBe(400);

    const other = await (await write(projects, 'POST', { name: 'Other' })).json();
    const outside = `${projects}/${other.projectId}/agents/${first.agentId}`;
    for (const refusal of [await call(outside), await write(outside, 'PATCH', patch)]) {
      expect(refusal.status).toBe(404);
      expect((await refusal.json()).error.code).toBe('TARGET_NOT_FOUND');
    }
    expect(await (await call(path)).json()).toEqual(second);
  });
});

describe('local security boundary', () => {
  it('refuses to listen anywhere but the loopback interface', async () => {
    await expect(
      startCorralServer({
        workspace: tempWorkspace(),
        host: '0.0.0.0',
        port: 0,
        agents: new ScriptedAgentAdapter({ turns: 1 }),
      }),
    ).rejects.toThrow(/127\.0\.0\.1/);
  });

  it('reuses bootstrap links without rotating an existing browser session or CSRF token', async () => {
    const server = await start();
    expect(server.bootstrapUrl).toBe(`${server.url}/#bootstrap=${TOKEN}`);
    const anonymous = await fetch(`${server.url}/api/v1/corrals`);
    expect(anonymous.status).toBe(401);
    expect((await anonymous.json()).error.code).toBe('SESSION_INVALID');

    const { call, login, cookie: authenticatedCookie } = await browser(server);
    const cookie = login.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//);
    expect((await call(`${server.url}/api/v1/corrals`)).status).toBe(200);

    const reused = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: server.url,
        cookie: authenticatedCookie,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    expect(reused.status).toBe(204);
    expect(reused.headers.get('set-cookie')).toBe(cookie);
    expect(reused.headers.get('x-corral-csrf')).toBe(login.headers.get('x-corral-csrf'));

    const otherBrowser = await browser(server);
    expect(otherBrowser.cookie).not.toBe(authenticatedCookie);
    expect(otherBrowser.login.headers.get('x-corral-csrf')).not.toBe(
      login.headers.get('x-corral-csrf'),
    );
    expect((await otherBrowser.call(`${server.url}/api/v1/corrals`)).status).toBe(200);
    expect(
      (
        await call(`${server.url}/api/v1/run-modes`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: 'tab', mode: 'mock' }),
        })
      ).status,
    ).toBe(200);
  });

  it('issues a fresh session for an invalid cookie with the current bootstrap link', async () => {
    const server = await start();
    const first = await browser(server);
    const response = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: {
        origin: server.url,
        'content-type': 'application/json',
        cookie: `${first.cookie.split('=')[0]}=invalid-session`,
      },
      body: JSON.stringify({ token: TOKEN }),
    });
    expect(response.status).toBe(204);
    const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe(first.cookie);
    expect((await fetch(`${server.url}/api/v1/session`, { headers: { cookie } })).status).toBe(200);
    expect((await first.call(`${server.url}/api/v1/session`)).status).toBe(200);
  });

  it('rejects incorrect bootstrap tokens even with an authenticated cookie', async () => {
    const server = await start();
    const { cookie, call } = await browser(server);
    for (const token of [undefined, null, 0, {}, TOKEN.slice(1), `x${TOKEN.slice(1)}`]) {
      const response = await fetch(`${server.url}/api/v1/session`, {
        method: 'POST',
        headers: { cookie, origin: server.url, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect((await call(`${server.url}/api/v1/session`)).status).toBe(200);
  });

  it('keeps authentication and CSRF separate for servers sharing a browser cookie jar', async () => {
    const first = await start();
    const second = await start();
    const firstBrowser = await browser(first);
    const secondBrowser = await browser(second);
    const firstName = firstBrowser.cookie.split('=')[0];
    const secondName = secondBrowser.cookie.split('=')[0];
    expect(firstName).not.toBe(secondName);
    const cookie = `${firstBrowser.cookie}; ${secondBrowser.cookie}`;

    for (const [server, own, other] of [
      [first, firstBrowser, secondBrowser],
      [second, secondBrowser, firstBrowser],
    ] as const) {
      expect((await fetch(`${server.url}/api/v1/session`, { headers: { cookie } })).status).toBe(
        200,
      );
      expect(
        (await fetch(`${server.url}/api/v1/session`, { headers: { cookie: other.cookie } })).status,
      ).toBe(401);
      const foreignSession = `${own.cookie.split('=')[0]}=${other.cookie.split('=')[1]}`;
      expect(
        (await fetch(`${server.url}/api/v1/session`, { headers: { cookie: foreignSession } }))
          .status,
      ).toBe(401);
      const headers = {
        cookie,
        origin: server.url,
        'content-type': 'application/json',
        'x-corral-csrf': own.login.headers.get('x-corral-csrf') ?? '',
      };
      const input = { method: 'PUT', headers, body: JSON.stringify({ key: 'tab', mode: 'mock' }) };
      expect((await fetch(`${server.url}/api/v1/run-modes`, input)).status).toBe(200);
      headers['x-corral-csrf'] = other.login.headers.get('x-corral-csrf') ?? '';
      expect((await fetch(`${server.url}/api/v1/run-modes`, input)).status).toBe(403);
    }
  });

  it('rejects other origins and hosts before doing anything', async () => {
    const server = await start();
    const { call, cookie } = await browser(server);
    const create = (origin: string) =>
      call(`${server.url}/api/v1/corrals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({
          definition: linearCorral(['w']),
        }),
      });
    const evil = await create('https://evil.example');
    expect(evil.status).toBe(403);
    expect((await evil.json()).error.code).toBe('ORIGIN_REJECTED');
    const listed = await (await call(`${server.url}/api/v1/corrals`)).json();
    expect(listed).toEqual([]);

    // DNS rebinding: the right socket, a foreign Host name.
    const port = new URL(server.url).port;
    expect(await rawStatus(server.url, '/api/v1/health', { host: `evil.example:${port}` })).toBe(
      403,
    );
    expect(await rawStatus(server.url, '/api/v1/health', { host: `localhost:${port}` })).toBe(200);

    // No state change without an Origin header, even with a valid session.
    const noOrigin = await fetch(`${server.url}/api/v1/corrals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: '{}',
    });
    expect(noOrigin.status).toBe(403);
  });

  it('requires the session CSRF token and rejects query secrets without echo', async () => {
    const server = await start();
    const { cookie } = await browser(server);
    const headers = { cookie, origin: server.url, 'content-type': 'application/json' };
    const missing = await fetch(`${server.url}/api/v1/corrals/validate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ definition: linearCorral(['writer']) }),
    });
    expect(missing.status).toBe(403);
    const session = await fetch(`${server.url}/api/v1/session`, { headers });
    const { csrfToken } = await session.json();
    expect(csrfToken).toEqual(expect.any(String));
    const good = await fetch(`${server.url}/api/v1/corrals/validate`, {
      method: 'POST',
      headers: { ...headers, 'x-corral-csrf': csrfToken },
      body: JSON.stringify({ definition: linearCorral(['writer']) }),
    });
    expect(good.status).toBe(200);
    const leaked = await fetch(`${server.url}/api/v1/health?api_key=private-sentinel`);
    expect(leaked.status).toBe(400);
    expect(await leaked.text()).not.toContain('private-sentinel');
  });

  it('protects encoded and absolute-form API routes with the same session and CSRF checks', async () => {
    const server = await start();
    const { cookie, login } = await browser(server);
    const headers = { origin: server.url, 'content-type': 'application/json' };
    const signed = {
      ...headers,
      cookie,
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const body = { title: 'Input', mimeType: 'text/plain', text: 'Registered once.' };
    for (const prefix of ['/%61pi/v1', '/%61%70%69/%76%31', `${server.url}/api/v1`]) {
      expect(await rawStatus(server.url, `${prefix}/corrals`, {})).toBe(401);
      expect(await rawStatus(server.url, `${prefix}/corrals`, {}, 'HEAD')).toBe(401);
      expect(await rawStatus(server.url, `${prefix}/corrals`, signed)).toBe(200);
      expect(await rawStatus(server.url, `${prefix}/health`, {})).toBe(200);
      expect(await rawStatus(server.url, `${prefix}/health?api_key=private-sentinel`, {})).toBe(
        400,
      );
      expect(await rawStatus(server.url, `${prefix}/health#api_key=private-sentinel`, {})).toBe(
        400,
      );
      const path = `${prefix}/documents/import`;
      expect(await rawStatus(server.url, path, headers, 'POST', body)).toBe(401);
      expect(await rawStatus(server.url, path, { ...headers, cookie }, 'POST', body)).toBe(403);
      expect(
        await rawStatus(server.url, path, { ...signed, 'x-corral-csrf': 'wrong' }, 'POST', body),
      ).toBe(403);
      expect(await rawStatus(server.url, path, signed, 'POST', body)).toBe(201);
    }
  });

  it('loads fourteen quick conversation switches after a warm minute of signed-in navigation reads', async () => {
    const server = await start({ clock: new FakeClock() });
    const { call } = await browser(server);
    const repository = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const ids: string[] = [];
    for (let i = 0; i < 15; i++) {
      const session = await repository.createSession({
        projectId: 'default',
        title: 'Switch ' + i,
      });
      if (!session.ok) throw new Error('Fixture conversation was refused');
      ids.push(session.session.sessionId);
    }
    const visit = async (id: string) => {
      const session = '/sessions/' + id;
      const indexes = [
        '/projects',
        '/corrals',
        '/sessions?projectId=default',
        session,
        '/projects/default/inbox',
        '/inbox',
        '/sessions/triage',
      ];
      const urls = [
        ...indexes,
        ...indexes,
        ...indexes,
        '/runs',
        '/runs',
        session + '/worktree',
        session + '/terminals',
        session + '/meeting-handoffs',
        '/projects/default/workspace',
        '/model-profiles',
        session + '/previews',
        session + '/previews/events',
        session + '/pull-request?passive=1',
      ];
      const statuses = await Promise.all(
        urls.map(async (path) => {
          const response = await call(server.url + '/api/v1' + path);
          if (path.endsWith('/events')) await response.body?.cancel();
          else await response.arrayBuffer();
          return response.status;
        }),
      );
      expect(new Set(statuses)).toEqual(new Set([200]));
    };
    for (let step = 0; step < 46; step++) await visit(ids[step % ids.length]!);
  }, 10000);

  it('keeps unsigned navigation on the ordinary read limit', async () => {
    const server = await start({ clock: new FakeClock() });
    const { call } = await browser(server);
    const index = server.url + '/api/v1/projects';
    for (let batch = 0; batch < 60; batch++) {
      const statuses = await Promise.all(
        Array.from({ length: 20 }, async () => {
          const response = await fetch(index);
          await response.arrayBuffer();
          return response.status;
        }),
      );
      expect(new Set(statuses)).toEqual(new Set([401]));
    }
    expect((await fetch(index)).status).toBe(429);
    expect((await call(index)).status).toBe(200);
    expect((await call(server.url + '/api/v1/health')).status).toBe(429);
  }, 10000);

  it('shares the mutation rate limit across canonical, encoded and absolute-form routes', async () => {
    const server = await start();
    const { cookie, login } = await browser(server);
    const headers = {
      cookie,
      origin: server.url,
      'content-type': 'application/json',
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    expect(await rawStatus(server.url, '/api/v1/projects', { cookie })).toBe(200);
    const prefixes = ['/api/v1', '/%61pi/v1', `${server.url}/api/v1`];
    for (let i = 0; i < 120; i++) {
      const status = await rawStatus(
        server.url,
        `${prefixes[i % prefixes.length]}/documents/import`,
        headers,
        'POST',
        { title: 'Input', mimeType: 'text/plain', text: 'Registered once.' },
      );
      expect(status).toBe(i < 119 ? 201 : 429);
    }
  });

  it('bounds mutation rate and body size, without reflecting malformed body values', async () => {
    const server = await start();
    const { call } = await browser(server);
    const oversized = await call(`${server.url}/api/v1/documents/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Large',
        mimeType: 'text/plain',
        text: 'x'.repeat(2 * 1024 * 1024),
      }),
    }).catch((cause) => {
      throw new Error('oversized request did not receive its HTTP refusal', { cause });
    });
    expect(oversized.status).toBe(413);
    const malformed = await call(`${server.url}/api/v1/documents/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'private-body-sentinel': 'secret' }),
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.text()).not.toContain('private-body-sentinel');
    let last: Response | undefined;
    for (let i = 0; i < 120; i++) {
      last = await call(`${server.url}/api/v1/corrals/validate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ definition: linearCorral(['writer']) }),
      });
      await last.text();
      if (last.status === 429) break;
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get('retry-after')).toBe('60');
  });

  it('sends no CORS headers and a strict CSP on every response', async () => {
    const server = await start();
    const preflight = await fetch(`${server.url}/api/v1/corrals`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    const health = await fetch(`${server.url}/api/v1/health`);
    expect(health.headers.get('access-control-allow-origin')).toBeNull();
    const csp = health.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp.split('; ').find((value) => value.startsWith('script-src'))).toBe(
      "script-src 'self'",
    );
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    const body = await health.json();
    expect(body).toMatchObject({ ok: true, schemaVersion: '0.1' });
    expect(JSON.stringify(body)).not.toMatch(/token|key|secret/i);
  });

  it('serves Studio with the same CSP and falls back to index.html for app routes', async () => {
    const staticDir = join(tempWorkspace(), 'dist');
    await mkdir(staticDir);
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Studio</title></head></html>',
    );
    const server = await start({ staticDir });
    const page = await fetch(`${server.url}/corrals/corral_x/edit`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('<title>Studio</title>');
    expect(html).toContain('<meta name="corral-runtime" content="server">');
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect((await fetch(`${server.url}/api/v1/nope`)).status).toBe(401);
  });
});

describe('REST: Corrals and runs', () => {
  it.each(['revise', 'keep', 'earlier', 'skip', 'ordinary'] as const)(
    'opens the exact versions for on-request artifact review: %s',
    async (choice) => {
      const v1Text = 'Draft without a source.';
      const v2Text = 'Draft citing source A.';
      const opinion = 'Add source A to the draft.';
      const reviews = choice !== 'skip' && choice !== 'ordinary';
      let hiddenId = '';
      let v1 = '';
      let v2 = '';
      let targetAllowsReview = false;
      const reviewedTexts: string[] = [];
      const refusals: string[] = [];
      const agents = new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        script: async (input, host) => {
          const write = async (text: string) => {
            const result = await host.invokeTool({ name: 'write_artifact', args: { text } });
            if (!result.ok) throw new Error(result.error.message);
            return String(result.result.artifactVersionId);
          };
          if (input.nodeId === 'planner') {
            hiddenId = await write('Unsubmitted notes held by planner.');
            return null;
          }
          if (input.assignment.kind === 'question') {
            const reference = input.inputs.find((i) => i.artifactVersionId === v1);
            if (reference) reviewedTexts.push(reference.text);
            const replied = await host.invokeTool({
              name: 'reply',
              args: {
                questionId: input.assignment.questionId,
                body: opinion,
                evidenceRefs: [v1],
              },
            });
            return replied.ok
              ? { outcome: 'succeeded' }
              : { outcome: 'failed', error: replied.error.message };
          }
          if (input.nodeId !== 'writer') return null;
          const target = input.capabilities.askTo[0];
          if (!target) throw new Error('Writer has no consultation target');
          targetAllowsReview = target.artifactReview === true;
          v1 = await write(v1Text);
          if (choice === 'earlier') {
            const reading = await host.invokeTool({
              name: 'read_artifact',
              args: { artifactVersionId: v1 },
            });
            if (!reading.ok) throw new Error(reading.error.message);
            v2 = await write(v2Text);
          }
          if (choice !== 'skip') {
            const refused = await host.invokeTool({
              name: 'ask',
              args: {
                targetNodeId: target.nodeId,
                body: 'Review this version.',
                reviewArtifactVersionId: choice === 'ordinary' ? v1 : hiddenId,
              },
            });
            if (!refused.ok) refusals.push(refused.error.code);
            const asked = await host.invokeTool({
              name: 'ask',
              args: {
                targetNodeId: target.nodeId,
                body: 'Should the writer cite a source?',
                ...(choice === 'ordinary'
                  ? { artifactRefs: [v1] }
                  : { reviewArtifactVersionId: v1 }),
              },
            });
            if (!asked.ok || asked.result.body !== opinion)
              throw new Error('Writer did not receive the advice');
          }
          if (choice === 'revise') v2 = await write(v2Text);
          const submitted = await host.invokeTool({
            name: 'submit_result',
            args: {
              artifactVersionIds: [v2 || v1],
            },
          });
          return submitted.ok
            ? { outcome: 'succeeded' }
            : { outcome: 'failed', error: submitted.error.message };
        },
      });
      const server = await start({ agents });
      const { call } = await browser(server);
      const options = { baseUrl: server.url, fetch: call };
      const definition = linearCorral(['planner', 'writer']);
      definition.roles
        .find((role) => role.id === 'writer_role')
        ?.allowedCollaborationTools.push('read_artifact');
      definition.sharedOutrider = {
        modelProfile: 'model-a',
        principles: 'Give specific advice.',
        targets: { kind: 'all' },
        ...(choice === 'ordinary' ? {} : { artifactReview: true }),
      };
      const record = await saved(server, definition, call);
      const transport = new HttpSseTransport(options);
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'artifact_review',
        corralId: record.corralId,
        definitionRevision: record.definitionRevision,
        mode: 'mock',
      });
      if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
      const runId = started.runId;
      const final = await waitForProjection(transport, runId, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      );
      expect(final.status).toBe('succeeded');
      expect(targetAllowsReview).toBe(choice !== 'ordinary');
      const questions = Object.values(final.questions);
      expect(questions).toHaveLength(choice === 'skip' ? 0 : 1);
      if (choice !== 'skip') {
        const [q] = questions;
        expect(q?.sharedOutrider).toBe(true);
        expect(q?.reviewArtifactVersionId).toBe(reviews ? v1 : undefined);
        expect(q?.artifactRefs).toEqual([v1]);
        expect(q?.answer?.body).toBe(opinion);
        expect(reviewedTexts).toEqual([v1Text]);
        expect(refusals).toEqual(['CAPABILITY_DENIED']);
      }
      const finalId = v2 || v1;
      expect(final.output?.artifactVersionIds).toEqual([finalId]);
      const produced = final.artifacts[finalId];
      expect(final.executions[produced?.authorExecutionId ?? '']?.nodeId).toBe('writer');
      expect(await transport.getArtifactText(runId, finalId)).toBe(v2 ? v2Text : v1Text);
      if (v2) {
        expect(final.artifacts[v1]?.version).toBe(1);
        expect(final.artifacts[v2]?.parentVersionId).toBe(v1);
        expect(await transport.getArtifactText(runId, v1)).toBeNull();
      }
    },
  );

  it.each([true, false])(
    'runs a saved shared Outrider revision with workers choosing to consult: %s',
    async (consult) => {
      const scheduled = new Gate();
      const proceed = new Gate();
      const responderInputs: AgentStartInput[] = [];
      const startedNodes: string[] = [];
      const workers = new ScriptedAgentAdapter({
        turns: 1,
        collaborate: consult,
        script: async (input) => {
          startedNodes.push(input.nodeId);
          if (input.assignment.kind === 'question') responderInputs.push(input);
          if (input.nodeId === 'planner') {
            scheduled.open();
            await proceed.wait();
          }
          return null;
        },
        reply: (_turn, input) =>
          input.assignment.kind === 'question'
            ? `Reply to ${input.assignment.askerExecutionId}`
            : `Submitted by ${input.nodeId}`,
      });
      const server = await start({ agents: workers });
      const { call } = await browser(server);
      const options = { baseUrl: server.url, fetch: call };
      const repository = new RestCorralRepository(options);
      const transport = new HttpSseTransport(options);
      const definition = linearCorral(['planner', 'writer']);
      definition.sharedOutrider = {
        modelProfile: 'model-a',
        principles: 'Only answer the worker who asked.',
        targets: { kind: 'all' },
      };
      const first = await saved(server, definition, call);
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'start_shared',
        mode: 'mock',
        corralId: first.corralId,
        definitionRevision: first.definitionRevision,
      });
      if (!started.runId) throw new Error(JSON.stringify(started.receipt.error));
      const runId = started.runId;
      try {
        await scheduled.wait();
        // A later edit removes the shared advisor. The running team must keep the saved snapshot.
        const changed = { ...first.definition };
        delete changed.sharedOutrider;
        const next = await repository.save({
          definition: changed,
          expectedDefinitionRevision: first.definitionRevision,
        });
        if (!next.ok) throw new Error(next.message);
        expect(next.record.definitionRevision).toBe(first.definitionRevision + 1);
      } finally {
        proceed.open();
      }
      const final = await waitForProjection(transport, runId, (p) =>
        ['succeeded', 'failed', 'cancelled'].includes(p.status),
      );
      expect(final.status).toBe('succeeded');
      const questions = Object.values(final.questions);
      expect(questions).toHaveLength(consult ? 2 : 0);
      expect(responderInputs).toHaveLength(consult ? 2 : 0);
      expect(final.output?.artifactVersionIds).toHaveLength(1);
      const last = await transport.getArtifactText(
        runId,
        final.output?.artifactVersionIds[0] ?? '',
      );
      expect(last).toContain('Submitted by writer');
      if (!consult) {
        expect(startedNodes).toEqual(['planner', 'writer']);
        return;
      }
      expect(new Set(questions.map((q) => q.targetNodeId)).size).toBe(1);
      expect(questions.map((q) => final.executions[q.senderExecutionId]?.nodeId)).toEqual([
        'planner',
        'writer',
      ]);
      for (const q of questions) {
        expect(q.status).toBe('answered');
        const responder = final.executions[q.answer?.responderExecutionId ?? ''];
        expect(responder?.parentExecutionId).toBe(q.senderExecutionId);
        expect(responder?.modelCallIds).toHaveLength(1);
        expect(q.answer?.body).toContain(`Reply to ${q.senderExecutionId}`);
      }
      for (const responder of responderInputs) {
        expect(responder.role.prompt).toContain(definition.sharedOutrider.principles);
        expect(responder.role.allowedWorkTools).not.toContain('write_file');
        expect(responder.role.allowedWorkTools).not.toContain('run_command');
        expect(responder.role.allowedCollaborationTools).toContain('reply');
        expect(responder.role.allowedCollaborationTools).not.toContain('submit_result');
        expect(responder.capabilities.askTo).toEqual([]);
        expect(responder.capabilities.delegateTo).toEqual([]);
      }
    },
  );

  it('saves Corrals by definition revision and refuses a stale save', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const record = await saved(server, linearCorral(['writer']), call);
    expect(record).toMatchObject({ definitionRevision: 1 });
    const unchanged = await repo.save({
      definition: record.definition,
      expectedDefinitionRevision: 1,
    });
    expect(unchanged.ok && unchanged.record.definitionRevision).toBe(1);
    const renamed = { ...record.definition, name: 'Renamed' };
    await repo.save({
      definition: renamed,
      expectedDefinitionRevision: 1,
    });
    const stale = await repo.save({
      definition: record.definition,
      expectedDefinitionRevision: 1,
    });
    expect(stale).toMatchObject({ ok: false, error: 'revision_conflict' });
    expect((await repo.list()).map((c) => c.name)).toEqual(['Renamed']);
    expect(await repo.get('corral_missing')).toBeNull();
    // A reference Team reads the revision it names, not the latest one.
    expect((await repo.getRevision(record.corralId, 1))?.name).toBe(record.definition.name);
    expect((await repo.getRevision(record.corralId, 2))?.name).toBe('Renamed');
    expect(await repo.getRevision(record.corralId, 9)).toBeNull();
    expect(await repo.getRevision('corral_missing', 1)).toBeNull();

    // The revision travels as If-Match (API-Contract §1); without it nothing is saved.
    const noPrecondition = await call(`${server.url}/api/v1/corrals/${record.corralId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        definition: renamed,
      }),
    });
    expect(noPrecondition.status).toBe(400);
  });

  it('saves under the stable createId and checks replays against the first definition', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const project = await repo.createProject({ name: 'Writing' });
    if (!project.ok) throw new Error(project.message);
    const projectId = project.project.projectId;
    const definition = { ...linearCorral(['writer']), id: 'corral_new-team' };
    const create = { projectId, definition, createId: definition.id };
    const url = `${server.url}/api/v1/corrals`;
    const firstSave = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(create),
    };
    const first = await call(url, firstSave);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      ok: true,
      record: { corralId: definition.id, projectId, definitionRevision: 1, definition },
    });

    const edited = { ...definition, name: 'Revised team' };
    const update = await repo.save({ definition: edited, expectedDefinitionRevision: 1 });
    if (!update.ok) throw new Error(update.message);
    const request = { ...create, expectedDefinitionRevision: null };
    const replay = await call(url, firstSave);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({
      ok: true,
      record: update.record,
      changed: { definition: false },
    });
    for (const conflict of [{ definition: edited }, { projectId: 'default' }]) {
      expect(await repo.save({ ...request, ...conflict })).toMatchObject({
        ok: false,
        error: 'revision_conflict',
      });
    }
    expect(await repo.get(definition.id)).toEqual(update.record);
    expect(await repo.list()).toHaveLength(1);

    // The same imported definition, without an explicit identity, still gets a new id.
    const copy = await repo.save({ definition, projectId, expectedDefinitionRevision: null });
    if (!copy.ok) throw new Error(copy.message);
    expect(copy.record.corralId).not.toBe(definition.id);
    expect(copy.record.definitionRevision).toBe(1);
  });

  it('refuses a malformed or mismatched stable createId without writing', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const definition = linearCorral(['writer']);
    for (const [id, createId] of [
      ['corral_right', 'corral_other'],
      ['other_prefix', 'other_prefix'],
      ['corral_', 'corral_'],
      ['corral_/path', 'corral_/path'],
      ['corral_right', null],
    ] as const) {
      const invalid = await call(`${server.url}/api/v1/corrals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ definition: { ...definition, id }, createId }),
      });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ error: { code: 'SCHEMA_INVALID' } });
    }
    const invalid = await repo.save({ definition, createId: '', expectedDefinitionRevision: null });
    expect(invalid).toMatchObject({ ok: false, error: 'validation_error' });
    expect(await repo.list()).toEqual([]);
  });

  it('runs the same scripted Corral to the same event order in a fresh workspace', async () => {
    const order = async () => {
      const server = await start();
      const { call } = await browser(server);
      const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
      const record = await saved(server, linearCorral(['research', 'writer']), call);
      const { runId } = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'cmd_same',
        corralId: record.corralId,
        definitionRevision: 1,
        mode: 'mock',
      });
      const events: RunEvent[] = [];
      transport.subscribe(runId ?? '', 0, { onEvent: (e) => events.push(e) });
      const final = await waitForProjection(
        transport,
        runId ?? '',
        (p) => p.status === 'succeeded',
      );
      while (events.length < final.lastSeq) await new Promise((r) => setTimeout(r, 10));
      return events.map((e) => e.type);
    };
    expect(await order()).toEqual(await order());
  });

  it('saved revisions stay exactly once while independent runs overlap', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const record = await saved(server, linearCorral(['writer']), call);
    const body = {
      schemaVersion: '0.1',
      commandId: 'cmd_run_1',
      corralId: record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    };
    const post = (value: object) =>
      call(`${server.url}/api/v1/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      });
    const first = await post(body);
    expect(first.status).toBe(201);
    const created = await first.json();
    expect(created.receipt.status).toBe('applied');
    const again = await post(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(created);
    const conflict = await post({ ...body, mode: 'live' });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).receipt.error.code).toBe('IDEMPOTENCY_CONFLICT');
    const second = await post({ ...body, commandId: 'cmd_run_2' });
    expect(second.status).toBe(201);
    const concurrent = await second.json();
    expect(concurrent.receipt.status).toBe('applied');
    expect(concurrent.runId).not.toBe(created.runId);
    expect(server.coordinator.getSnapshot(created.runId).projection.status).toBe('running');
    const repeatedSecond = await post({ ...body, commandId: 'cmd_run_2' });
    expect(repeatedSecond.status).toBe(200);
    expect(await repeatedSecond.json()).toEqual(concurrent);
    const missing = await post({ ...body, commandId: 'cmd_run_3', definitionRevision: 7 });
    expect(missing.status).toBe(404);
    const inline = await post({ ...body, commandId: 'cmd_run_4', definition: linearCorral(['w']) });
    expect(inline.status).toBe(400);
    gate.open();

    const history = await (await call(`${server.url}/api/v1/runs`)).json();
    expect(new Set(history.map((r: { runId: string }) => r.runId))).toEqual(
      new Set([created.runId, concurrent.runId]),
    );
  });

  it('the HTTP entry refuses only a second writer to the same working copy', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const rest = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const original = tempWorkspace();
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
        { cwd: original, stdio: 'pipe' },
      );
    git('init', '-q');
    writeFileSync(join(original, 'README.md'), 'fixed input\n');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const write = async (path: string, method: string, body: unknown) => {
      const response = await call(`${server.url}/api/v1${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.ok).toBe(true);
      return response;
    };
    await write('/projects/default/workspace', 'PUT', { path: original });
    const sessions: string[] = [];
    for (const title of ['Writer and reader', 'Independent writer']) {
      const result = await rest.createSession({ projectId: 'default', title });
      if (!result.ok) throw new Error(result.message);
      sessions.push(result.session.sessionId);
      await write(`/sessions/${result.session.sessionId}/worktree`, 'POST', {});
    }
    const writer = linearCorral(['writer'], 'concurrent_writer');
    if (!writer.roles[0]) throw new Error('writer role missing');
    writer.roles[0].allowedWorkTools = ['write_artifact', 'list_files', 'read_file', 'write_file'];
    const reader = linearCorral(['reader'], 'concurrent_reader');
    if (!reader.roles[0]) throw new Error('reader role missing');
    reader.roles[0].allowedWorkTools = ['write_artifact', 'list_files', 'read_file'];
    const w = await saved(server, writer, call),
      r = await saved(server, reader, call);
    const launch = (commandId: string, sessionId: string, record: typeof w) =>
      transport.startRun({
        schemaVersion: '0.1',
        commandId,
        sessionId,
        corralId: record.corralId,
        definitionRevision: record.definitionRevision,
        mode: 'mock',
      });
    try {
      const first = await launch('writer_a', sessions[0] ?? '', w);
      expect(first.receipt.status).toBe('applied');
      const duplicate = await launch('writer_a', sessions[0] ?? '', w);
      expect(duplicate).toEqual(first);
      const denied = await launch('writer_conflict', sessions[0] ?? '', w);
      expect(denied.runId).toBeNull();
      expect(denied.receipt.error?.code).toBe('RUN_ALREADY_ACTIVE');
      const reading = await launch('reader_b', sessions[0] ?? '', r);
      const separate = await launch('writer_c', sessions[1] ?? '', w);
      expect(reading.receipt.status).toBe('applied');
      expect(separate.receipt.status).toBe('applied');
      expect(server.coordinator.listRuns()).toHaveLength(3);
      expect(
        [first, reading, separate].every(
          ({ runId }) =>
            server.coordinator.getSnapshot(runId ?? '').projection.status === 'running',
        ),
      ).toBe(true);
      gate.open();
      await Promise.all(
        [first, reading, separate].map(({ runId }) =>
          waitForProjection(transport, runId ?? '', (projection) =>
            ['succeeded', 'failed', 'cancelled'].includes(projection.status),
          ),
        ),
      );
      expect(server.coordinator.listRuns().every((run) => run.status === 'succeeded')).toBe(true);
    } finally {
      gate.open();
    }
  }, 30_000);

  it('reports a queued steer as HTTP 202, not as applied', async () => {
    const gates = [new Gate(), new Gate()];
    let reply = 0;
    const server = await start({
      agents: new ScriptedAgentAdapter({
        turns: 2,
        beforeReply: () => gates[reply++]?.wait() ?? Promise.resolve(),
      }),
    });
    const { call } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const record = await saved(server, linearCorral(['writer']), call);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_start',
      corralId: record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    });
    const id = runId ?? '';
    const inFlight = await waitForProjection(
      transport,
      id,
      (p) => Object.values(p.modelCalls).length === 1,
    );
    const steer = {
      schemaVersion: '0.1',
      commandId: 'cmd_steer',
      runId: id,
      type: 'steer',
      payload: {
        targetExecutionId: inFlight.executionOrder[0],
        text: 'Primary sources only.',
        delivery: 'next_request',
      },
    };
    const sent = await call(`${server.url}/api/v1/runs/${id}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(steer),
    });
    expect(sent.status).toBe(202);
    expect((await sent.json()).status).toBe('queued');
    const unsupported = await call(`${server.url}/api/v1/runs/${id}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: 'cmd_pause',
        runId: id,
        type: 'pause',
        payload: { scope: { kind: 'run' }, expectedControlRevision: 0 },
      }),
    });
    expect([501, 400]).toContain(unsupported.status);
    // Advice comes only from an advisor's tool: a person's submit_advice is refused and recorded
    // nowhere, so its command id stays unused.
    const advice = await call(`${server.url}/api/v1/runs/${id}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: 'cmd_advice',
        runId: id,
        type: 'submit_advice',
        payload: {
          observerExecutionId: inFlight.executionOrder[0],
          attemptNo: 1,
          targetExecutionId: inFlight.executionOrder[0],
          severity: 'blocker',
          note: 'Stop now.',
        },
      }),
    });
    expect(advice.status).toBe(403);
    // The route refuses it before the Coordinator: an error, not a receipt.
    expect(await advice.json()).toEqual({
      error: { code: 'CAPABILITY_DENIED', message: expect.any(String) },
    });
    expect((await call(`${server.url}/api/v1/runs/${id}/commands/cmd_advice`)).status).toBe(404);
    // Opening an execution row is recorded once; an unknown row is not.
    const opened = (executionId: string) =>
      call(`${server.url}/api/v1/runs/${id}/executions/${executionId}/opened`, { method: 'POST' });
    expect((await opened(inFlight.executionOrder[0] ?? '')).status).toBe(204);
    expect((await opened(inFlight.executionOrder[0] ?? '')).status).toBe(204);
    expect((await opened('exec_9999')).status).toBe(404);
    for (const gate of gates) gate.open();
    await waitForProjection(transport, id, (p) => p.status === 'succeeded');
    const receipt = await call(`${server.url}/api/v1/runs/${id}/commands/cmd_steer`);
    expect((await receipt.json()).status).toBe('applied');
  });
});

describe('SSE event stream', () => {
  async function finishedRun() {
    const server = await start();
    const { call, cookie } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const record = await saved(server, linearCorral(['writer']), call);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_start',
      corralId: record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    });
    const final = await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    return { server, call, cookie, runId: runId ?? '', final };
  }

  /** Reads `count` SSE frames from a response body. */
  async function frames(response: Response, count: number) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('no body');
    const decoder = new TextDecoder();
    let text = '';
    const out: { id: string; event: string; data: RunEvent }[] = [];
    while (out.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      let end = text.indexOf('\n\n');
      while (end >= 0) {
        const block = text.slice(0, end);
        text = text.slice(end + 2);
        const fields = Object.fromEntries(
          block
            .split('\n')
            .filter((line) => line && !line.startsWith(':'))
            .map((line) => [
              line.slice(0, line.indexOf(':')),
              line.slice(line.indexOf(':') + 1).trim(),
            ]),
        );
        if (fields.data)
          out.push({
            id: fields.id ?? '',
            event: fields.event ?? '',
            data: JSON.parse(fields.data),
          });
        end = text.indexOf('\n\n');
      }
    }
    await reader.cancel();
    return out;
  }

  it('streams committed events after the cursor with id = runSeq', async () => {
    const { server, call, runId, final } = await finishedRun();
    const response = await call(`${server.url}/api/v1/runs/${runId}/events?after=3`);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const received = await frames(response, final.lastSeq - 3);
    expect(received.map((f) => Number(f.id))).toEqual(
      Array.from({ length: final.lastSeq - 3 }, (_, i) => i + 4),
    );
    expect(received.every((f) => f.event === 'domain' && f.data.runSeq === Number(f.id))).toBe(
      true,
    );
  });

  it('prefers a valid Last-Event-ID over ?after and rejects cursors out of range', async () => {
    const { server, call, runId, final } = await finishedRun();
    const resumed = await call(`${server.url}/api/v1/runs/${runId}/events?after=1`, {
      headers: { 'last-event-id': String(final.lastSeq - 1) },
    });
    const [only] = await frames(resumed, 1);
    expect(Number(only?.id)).toBe(final.lastSeq);
    for (const after of ['-1', 'abc', String(final.lastSeq + 1)]) {
      const bad = await call(`${server.url}/api/v1/runs/${runId}/events?after=${after}`);
      expect(bad.status).toBe(400);
    }
    expect((await call(`${server.url}/api/v1/runs/run_missing/events`)).status).toBe(404);
  });

  it('streams text frames to a live subscriber, without ids and without storing them', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const record = await saved(server, linearCorral(['writer']), call);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_stream',
      corralId: record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    });
    const frames: string[] = [];
    const subscribed = new Gate();
    const unsubscribe = transport.subscribe(runId ?? '', 0, {
      onEvent: (event) => {
        if (event.type === 'model.request_prepared') subscribed.open();
      },
      onFrame: (f) => frames.push(f.text),
    });
    // A separate snapshot can arrive before this HTTP stream is attached.
    await subscribed.wait();
    gate.open();
    const final = await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    const output = await transport.getArtifactText(
      runId ?? '',
      final.output?.artifactVersionIds[0] ?? '',
    );
    await expect.poll(() => frames.join('')).toBe(output);
    unsubscribe();
    const replay = await call(`${server.url}/api/v1/runs/${runId}/events?after=0`);
    const text = await (async () => {
      const reader = replay.body?.getReader();
      if (!reader) return '';
      const { value } = await reader.read();
      await reader.cancel();
      return new TextDecoder().decode(value);
    })();
    expect(text).not.toContain('event: stream');
  });

  it('flushes a bounded replay prefix so reconnect advances beyond 1 MiB', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const created = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_large_replay',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    const runId = created.runId ?? '';
    const active = await waitForProjection(
      transport,
      runId,
      (p) => Object.keys(p.modelCalls).length === 1,
    );
    for (let i = 0; i < 400; i++)
      server.coordinator.submit({
        schemaVersion: '0.1',
        commandId: `cmd_large_steer_${i}`,
        runId,
        type: 'steer',
        payload: {
          targetExecutionId: active.executionOrder[0] as string,
          text: 'x'.repeat(3000),
          delivery: 'next_request',
        },
      });
    const end = server.coordinator.findSnapshot(runId)?.seq ?? 0;
    let cursor = 0;
    for (let attempt = 0; cursor < end && attempt < 5; attempt++) {
      const response = await call(`${server.url}/api/v1/runs/${runId}/events?after=${cursor}`, {
        signal: AbortSignal.timeout(3000),
      });
      const received = await frames(response, end - cursor);
      expect(received.length).toBeGreaterThan(0);
      expect(Number(received[0]?.id)).toBe(cursor + 1);
      cursor = Number(received.at(-1)?.id);
    }
    expect(cursor).toBe(end);
    gate.open();
    await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  }, 30_000); // Over 1 MiB of events through SSE: room for a loaded CI runner (#25); assertions unchanged.

  it('replays an accepted cancellation larger than the outgoing buffer', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const created = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_oversized_cancel_run',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    const runId = created.runId ?? '';
    await waitForProjection(transport, runId, (p) => Object.keys(p.modelCalls).length === 1);
    const reason = 'x'.repeat(1_100_000);
    const accepted = await call(`${server.url}/api/v1/runs/${runId}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: '0.1',
        commandId: 'cmd_oversized_cancel',
        runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason },
      }),
    });
    expect(accepted.status).toBe(202);
    gate.open();
    const end = server.coordinator.findSnapshot(runId)?.seq ?? 0;
    const received: RunEvent[] = [];
    let cursor = 0;
    for (let attempt = 0; cursor < end && attempt < 5; attempt++) {
      const response = await call(`${server.url}/api/v1/runs/${runId}/events?after=${cursor}`, {
        signal: AbortSignal.timeout(3000),
      });
      const batch = await frames(response, end - cursor);
      expect(batch.length).toBeGreaterThan(0);
      expect(Number(batch[0]?.id)).toBe(cursor + 1);
      received.push(...batch.map((frame) => frame.data));
      cursor = Number(batch.at(-1)?.id);
    }
    expect(cursor).toBeGreaterThanOrEqual(end);
    expect(received.find((event) => event.type === 'cancel.requested')?.payload.reason).toBe(
      reason,
    );
  });

  it('reconnects through a stored patch larger than the request and client frame limits', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, beforeReply: () => gate.wait() }),
    });
    const { call } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const created = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_oversized_patch_run',
      definition: linearCorral(['writer']),
      mode: 'mock',
    });
    const runId = created.runId ?? '';
    await waitForProjection(transport, runId, (p) => Object.keys(p.modelCalls).length === 1);
    const prompts = ['x'.repeat(2_000_000), '나'.repeat(666_600)];
    for (const [index, prompt] of prompts.entries()) {
      const response = await call(`${server.url}/api/v1/runs/${runId}/commands`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: '0.1',
          commandId: `cmd_oversized_patch_${index}`,
          runId,
          expectedControlRevision: server.coordinator.getSnapshot(runId).projection.controlRevision,
          type: 'patch',
          payload: { kind: 'node_future', nodeId: 'writer', prompt },
        }),
      });
      expect(response.ok).toBe(true);
    }
    const end = server.coordinator.getSnapshot(runId).seq;
    const received: RunEvent[] = [];
    const cursors: string[] = [];
    const replay = new HttpSseTransport({
      baseUrl: server.url,
      fetch: (input, init) => {
        cursors.push(new Headers(init?.headers).get('last-event-id') ?? '');
        return call(input, init);
      },
    });
    const stop = replay.subscribe(runId, 0, { onEvent: (event) => received.push(event) });
    try {
      await expect.poll(() => received.at(-1)?.runSeq, { timeout: 5_000 }).toBe(end);
      const patches = received.filter((event) => event.type === 'patch.committed');
      expect(patches).toHaveLength(2);
      expect(patches[1]?.payload.before.prompt).toBe(prompts[0]);
      expect(patches[1]?.payload.after.prompt).toBe(prompts[1]);
      expect(Buffer.byteLength(JSON.stringify(patches[1]))).toBeGreaterThan(3_900_000);
      expect(cursors.length).toBeGreaterThan(1);
      expect(received.map((event) => event.runSeq)).toEqual(
        Array.from({ length: end }, (_, index) => index + 1),
      );
    } finally {
      stop();
      gate.open();
    }
  });

  it('keeps every criteria patch version readable after a later revision', async () => {
    const gate = new Gate();
    const server = await start({
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        beforeReply: async (_turn, input) => {
          if (input.round !== null) await gate.wait();
        },
      }),
    });
    const { call } = await browser(server);
    const created = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_criteria_history',
      definition: structuredClone(researchTeam) as CorralDefinition,
      mode: 'mock',
    });
    const runId = created.runId ?? '';
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const active = await waitForProjection(
      transport,
      runId,
      (p) => Object.keys(p.iterations).length > 0,
    );
    let versionId = active.currentCriteriaVersionId ?? '';
    const versions: { id: string; text: string }[] = [];
    for (let revision = 0; revision < 2; revision++) {
      const text = `Criteria revision ${revision + 1}`;
      const receipt = server.coordinator.submit({
        schemaVersion: '0.1',
        commandId: `cmd_criteria_patch_${revision}`,
        runId,
        type: 'patch',
        expectedControlRevision: revision,
        payload: { kind: 'criteria', baseCriteriaVersionId: versionId, criteria: [text] },
      });
      expect(receipt.status).toBe('applied');
      versionId = server.coordinator.findSnapshot(runId)?.projection.currentCriteriaVersionId ?? '';
      versions.push({ id: versionId, text });
    }
    for (const version of versions) {
      const response = await call(
        `${server.url}/api/v1/runs/${runId}/artifact-versions/${version.id}`,
      );
      expect(response.status).toBe(200);
      expect((await response.json()).text).toBe(version.text);
    }
    server.coordinator.submit({
      schemaVersion: '0.1',
      commandId: 'cmd_criteria_cancel',
      runId,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'test complete' },
    });
    gate.open();
    await waitForProjection(transport, runId, (p) => p.status === 'cancelled');
  });

  it('serves an HTML result as an isolated preview', async () => {
    const page =
      '<!doctype html><html><body><h1>Page</h1><img src="https://tracker.example/p.png"><script>alert(1)</script></body></html>';
    const server = await start({
      agents: new ScriptedAgentAdapter({ turns: 1, appendNotes: false, reply: () => page }),
    });
    const { call, cookie } = await browser(server);
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const record = await saved(server, linearCorral(['writer']), call);
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_preview',
      corralId: record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    });
    const final = await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    const versionId = final.output?.artifactVersionIds[0] ?? '';
    const url = `${server.url}/api/v1/runs/${runId}/artifact-versions/${versionId}/preview`;
    // An iframe load: same-site GET with the cookie and no Origin header.
    const preview = await fetch(url, { headers: { cookie } });
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toContain('text/html');
    expect(await preview.text()).toBe(page);
    const csp = preview.headers.get('content-security-policy') ?? '';
    expect(csp.split(';').map((d) => d.trim())).toEqual(
      expect.arrayContaining(['sandbox', "default-src 'none'", "frame-ancestors 'self'"]),
    );
    expect(csp).not.toContain('script-src');
    expect(csp).not.toContain('allow-');
    expect(preview.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(preview.headers.get('x-content-type-options')).toBe('nosniff');
    // Studio itself may frame its own origin, nothing else.
    const studioCsp = (await call(`${server.url}/api/v1/health`)).headers.get(
      'content-security-policy',
    );
    expect(studioCsp).toContain("frame-src 'self'");
    expect(studioCsp).toContain("frame-ancestors 'none'");
    // No session, no preview; unknown versions and non-HTML bodies are not previews.
    expect((await fetch(url)).status).toBe(401);
    expect(
      (
        await fetch(`${server.url}/api/v1/runs/${runId}/artifact-versions/nope/preview`, {
          headers: { cookie },
        })
      ).status,
    ).toBe(404);
    const responseRef = Object.values(final.modelCalls)[0]?.responseRef ?? '';
    expect(
      (
        await fetch(`${server.url}/api/v1/runs/${runId}/artifact-versions/${responseRef}/preview`, {
          headers: { cookie },
        })
      ).status,
    ).toBe(404);
  });

  it('does not preview a result that is not an HTML document', async () => {
    const { server, runId, final, cookie } = await finishedRun();
    const versionId = final.output?.artifactVersionIds[0] ?? '';
    const response = await fetch(
      `${server.url}/api/v1/runs/${runId}/artifact-versions/${versionId}/preview`,
      { headers: { cookie } },
    );
    expect(response.status).toBe(404);
  });

  it('serves final results, completed responses and metadata after the run settles', async () => {
    const { server, call, runId, final } = await finishedRun();
    const versionId = final.output?.artifactVersionIds[0] ?? '';
    const text = await call(`${server.url}/api/v1/runs/${runId}/artifact-versions/${versionId}`);
    expect((await text.json()).text).toContain('writer (writer) turn 1');
    const modelCall = Object.values(final.modelCalls)[0];
    const responseText = await call(
      `${server.url}/api/v1/runs/${runId}/artifact-versions/${modelCall?.responseRef}`,
    );
    expect(responseText.status).toBe(200);
    expect((await responseText.json()).text).toContain('writer (writer) turn 1');
    expect(modelCall?.responseRef).toBeTruthy();
    const snapshot = await (await call(`${server.url}/api/v1/runs/${runId}/snapshot`)).json();
    const committed = server.coordinator.getSnapshot(runId);
    expect(snapshot.seq).toBe(committed.seq);
    expect(snapshot.projection).toEqual(committed.projection);
    expect(snapshot.projection.output).toEqual(final.output);
  });
});

describe('registered input API and tool integration', () => {
  it('imports text, searches and reads by ID through authorized Coordinator tools', async () => {
    let documentId = '';
    const seen: unknown[] = [];
    const readsReady = new Gate(),
      finishRead = new Gate();
    const workspace = tempWorkspace();
    const server = await start({
      workspace,
      agents: new ScriptedAgentAdapter({
        turns: 1,
        script: async (_input, host) => {
          seen.push(await host.invokeTool({ name: 'search', args: { query: 'primary' } }));
          seen.push(await host.invokeTool({ name: 'read_document', args: { documentId } }));
          seen.push(
            await host.invokeTool({ name: 'read_document', args: { path: '/etc/passwd' } }),
          );
          readsReady.open();
          await finishRead.wait();
          return null;
        },
      }),
    });
    const { call } = await browser(server);
    const db = openDatabase(join(workspace, '.corral/corral.db'));
    let webDocument: Record<string, unknown>;
    try {
      const inputs = new InputRegistry(db, {
        network: {
          resolve: async () => [{ address: '8.8.8.8', family: 4 }],
          request: async () => ({
            status: 200,
            headers: { 'content-type': 'text/html' },
            body: (async function* () {
              yield Buffer.from('<main>Private source</main>');
            })(),
            close() {},
          }),
        },
      });
      const source = await inputs.importSource({ url: 'https://source.example/article' });
      webDocument = await inputs.read({ sourceId: source.sourceId }, 'live');
    } finally {
      db.close();
    }
    const sourceUrl = `${server.url}/api/v1/documents/${webDocument.documentId}/source`;
    expect((await fetch(sourceUrl)).status).toBe(401);
    const evidence = await call(sourceUrl);
    expect(evidence.status).toBe(200);
    expect(evidence.headers.get('cache-control')).toBe('no-store');
    expect(evidence.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await evidence.json()).toMatchObject({
      rawText: '<main>Private source</main>',
      metadata: webDocument.source,
    });

    const response = await call(`${server.url}/api/v1/documents/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Evidence',
        mimeType: 'text/markdown',
        text: 'A primary source.',
      }),
    });
    expect(response.status).toBe(201);
    documentId = (await response.json()).documentId;
    const listed = await (await call(`${server.url}/api/v1/documents`)).json();
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: documentId, kind: 'document', bytes: 17 }),
      ]),
    );
    const definition = linearCorral(['writer']);
    definition.roles[0]?.allowedWorkTools.push('search', 'read_document');
    const created = server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_inputs',
      definition,
      mode: 'mock',
    });
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    await readsReady.wait();
    const active = server.coordinator.getSnapshot(created.runId ?? '').projection;
    const readCall = Object.values(active.toolCalls).find(
      (tool) => tool.name === 'read_document' && tool.resultRef,
    );
    const readback = await call(
      `${server.url}/api/v1/runs/${created.runId}/artifact-versions/${readCall?.resultRef}`,
    );
    expect(readback.status).toBe(200);
    expect(JSON.parse((await readback.json()).text)).toMatchObject({
      documentId,
      text: 'A primary source.',
    });
    expect(
      (await call(`${server.url}/api/v1/runs/run_other/artifact-versions/${readCall?.resultRef}`))
        .status,
    ).toBe(404);
    finishRead.open();
    const completed = await waitForProjection(
      transport,
      created.runId ?? '',
      (p) => p.status === 'succeeded',
    );
    expect(completed.toolCalls[readCall?.toolCallId ?? '']?.resultRef).toBe(readCall?.resultRef);
    const released = await call(
      `${server.url}/api/v1/runs/${created.runId}/artifact-versions/${readCall?.resultRef}`,
    );
    expect(released.status).toBe(200);
    expect(await released.json()).toMatchObject({ text: null, bodyAvailable: false });
    expect(seen[0]).toMatchObject({
      ok: true,
      result: { provider: 'corpus', results: [{ documentId }] },
    });
    expect(seen[1]).toMatchObject({ ok: true, result: { documentId, text: 'A primary source.' } });
    expect(seen[2]).toMatchObject({ ok: false });
    const events: RunEvent[] = [];
    const stop = server.coordinator.subscribe(
      created.runId ?? '',
      0,
      (event) => events.push(event),
      () => {},
    );
    stop();
    expect(JSON.stringify(events)).not.toContain('/etc/passwd');
    const exported = await call(`${server.url}/api/v1/runs/${created.runId}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(exported.status).toBe(200);
    const bundle = await exported.text();
    expect(bundle).not.toContain('A primary source.');
    expect(bundle).not.toContain('/etc/passwd');
  });
});

describe('workspace configuration', () => {
  it('starts with the product contract §9 defaults when there is no config file', async () => {
    const server = await start();
    expect(server.policy).toEqual(SPEC_HARD_CAPS);
  });

  it('refuses to start with an invalid config, naming the field', async () => {
    const workspace = tempWorkspace();
    await mkdir(join(workspace, '.corral'));
    writeFileSync(
      join(workspace, '.corral', 'config.json'),
      JSON.stringify({ schemaVersion: '0.1', hardCaps: { maxSpawns: 500 } }),
    );
    await expect(start({ workspace })).rejects.toThrow(/hardCaps\.maxSpawns/);
  });

  it('matches the product contract §9 table: defaults and hard caps', () => {
    const spec = readFileSync(
      join(import.meta.dirname, '../../../docs/specs/product-contract.md'),
      'utf-8',
    );
    const section = spec.slice(spec.indexOf('## 9.'), spec.indexOf('## 10.'));
    const row = (label: string) => {
      const line = section.split('\n').find((l) => l.startsWith(`| ${label}`));
      if (!line) throw new Error(`product contract §9 has no row ${label}`);
      return line.split('|').map((cell) => cell.trim());
    };
    const number = (text: string) => Number((text.match(/[\d,]+/)?.[0] ?? '').replaceAll(',', ''));
    expect(number(row('실행당 동적 생성')[2] ?? '')).toBe(DEFAULT_LIMITS.maxSpawns);
    expect(number(row('실행당 동적 생성')[3] ?? '')).toBe(SPEC_HARD_CAPS.maxSpawns);
    expect(section).toContain('실행을 조용히 끝내는 사용량 상한은 없다.');
    expect(section).not.toMatch(/\| (실행당 모델 요청|총 출력 토큰 예산|전체 wall deadline)/);
    expect(row('요청별 출력 토큰 상한')[2]).toBe('모델 능력·남은 컨텍스트');
    expect(number(row('동시 모델 요청')[2] ?? '')).toBe(DEFAULT_LIMITS.maxModelConcurrency);
    expect(number(row('실행당 질문')[2] ?? '')).toBe(DEFAULT_LIMITS.maxQuestions);
    expect(number(row('질문 대기')[2] ?? '') * 1000).toBe(DEFAULT_LIMITS.questionTimeoutMs);
    expect(row('모델/문서 도구 timeout')[2]).toBe('없음 / 30초');
    expect(row('Loop 회차 상한')[3]).toContain('설치 상한 없음');
    expect(SPEC_HARD_CAPS).not.toHaveProperty('maxLoopIterations');
    expect(number(row('동적 위임 깊이')[2] ?? '')).toBe(DEFAULT_LIMITS.maxDelegationDepth);
  });
});

describe('REST: projects', () => {
  it('creates, renames and archives projects; Corrals and runs carry theirs', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    expect((await repo.listProjects()).map((p) => p.projectId)).toEqual(['default']);

    const created = await repo.createProject({ name: 'Docs', description: 'Writing' });
    if (!created.ok) throw new Error(created.message);
    const projectId = created.project.projectId;
    const corral = await repo.save({
      definition: linearCorral(['writer']),
      expectedDefinitionRevision: null,
      projectId,
    });
    if (!corral.ok) throw new Error(corral.message);
    expect(corral.record.projectId).toBe(projectId);
    expect((await repo.list())[0]?.projectId).toBe(projectId);

    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_project_run',
      corralId: corral.record.corralId,
      definitionRevision: 1,
      mode: 'mock',
    });
    await waitForProjection(transport, runId ?? '', (p) => p.status === 'succeeded');
    expect((await transport.listRuns())[0]).toMatchObject({ runId, projectId });

    // Moved: the Corral goes, the finished run stays where it started.
    const moved = await repo.moveCorral(corral.record.corralId, 'default');
    expect(moved.ok && moved.record.projectId).toBe('default');
    expect((await transport.listRuns())[0]?.projectId).toBe(projectId);

    expect(
      await repo.updateProject(projectId, { name: 'Docs 2', expectedRevision: 1 }),
    ).toMatchObject({ ok: true, project: { name: 'Docs 2', revision: 2 } });
    expect(await repo.updateProject(projectId, { name: 'x', expectedRevision: 1 })).toMatchObject({
      ok: false,
      error: 'revision_conflict',
    });
    expect(
      await repo.updateProject('default', { archived: true, expectedRevision: 1 }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    expect(await repo.createProject({ name: ' ' })).toMatchObject({ ok: false, error: 'invalid' });
    expect(await repo.moveCorral(corral.record.corralId, 'project_missing')).toMatchObject({
      ok: false,
      error: 'not_found',
    });
  });

  it('refuses project changes without a session or from another origin', async () => {
    const server = await start();
    const { call } = await browser(server);
    expect((await fetch(`${server.url}/api/v1/projects`)).status).toBe(401);
    const foreign = await call(`${server.url}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(foreign.status).toBe(403);
    const extra = await call(`${server.url}/api/v1/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', path: '/home/someone' }),
    });
    expect(extra.status).toBe(400);
  });
});

describe('REST: work sessions', () => {
  it('a follow-up and a question join the session; another project’s session is refused', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const project = await repo.createProject({ name: 'P' });
    if (!project.ok) throw new Error(project.message);
    const projectId = project.project.projectId;
    const corral = await repo.save({
      definition: linearCorral(['writer']),
      expectedDefinitionRevision: null,
      projectId,
    });
    if (!corral.ok) throw new Error(corral.message);
    const session = await repo.createSession({
      projectId,
      title: '',
      objective: 'Compare two databases',
      corralId: corral.record.corralId,
    });
    if (!session.ok) throw new Error(session.message);
    const sessionId = session.session.sessionId;
    const imageUrl = `${server.url}/api/v1/sessions/${sessionId}/images`;
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
      'base64',
    );
    expect(
      (
        await fetch(`${imageUrl}?name=pixel.png`, {
          method: 'POST',
          headers: { 'content-type': 'image/png', origin: server.url },
          body: png,
        })
      ).status,
    ).toBe(401);
    const upload = await call(`${imageUrl}?name=pixel.png`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: png,
    });
    expect(upload.status).toBe(201);
    const image = await upload.json();
    const downloaded = await call(`${imageUrl}/${image.imageId}`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-type')).toBe('image/png');
    expect(downloaded.headers.get('cache-control')).toBe('no-store');
    expect(
      (await call(`${server.url}/api/v1/sessions/session_foreign/images/${image.imageId}`)).status,
    ).toBe(404);
    expect(
      (
        await call(`${imageUrl}?name=pixel.png`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: 'not a png',
        })
      ).status,
    ).toBe(400);

    const first = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_s1',
      corralId: corral.record.corralId,
      definitionRevision: 1,
      input: { brief: 'Compare SQLite and Postgres', criteria: ['Cite sources.'] },
      mode: 'mock',
      sessionId,
    });
    const done = await waitForProjection(
      transport,
      first.runId ?? '',
      (p) => p.status === 'succeeded',
    );
    const resultId = done.output?.artifactVersionIds[0] ?? '';
    const asked = await transport.startExplain({
      commandId: 'cmd_q1',
      sessionId,
      question: 'Which one for one writer?',
      modelProfile: 'model-a',
      mode: 'mock',
      startFrom: { runId: first.runId ?? '', artifactVersionId: resultId },
    });
    expect(asked.receipt.status).toBe('applied');
    await waitForProjection(transport, asked.runId ?? '', (p) => p.status === 'succeeded');
    const runs = await transport.listRuns();
    expect(runs.filter((r) => r.sessionId === sessionId).map((r) => r.projectId)).toEqual([
      projectId,
      projectId,
    ]);

    const entry = await repo.addSessionEntry(sessionId, {
      intent: 'next',
      text: 'Compare SQLite and Postgres',
      state: 'started',
      runId: first.runId,
    });
    expect(entry.ok && entry.session.entries).toHaveLength(1);

    // A session from another project cannot take this Corral's run.
    const other = await repo.createSession({ projectId: 'default', title: 'Elsewhere' });
    if (!other.ok) throw new Error(other.message);
    const refused = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_s2',
      corralId: corral.record.corralId,
      definitionRevision: 1,
      mode: 'mock',
      sessionId: other.session.sessionId,
    });
    expect(refused.runId).toBeNull();
    expect(refused.receipt.error?.code).toBe('TARGET_NOT_FOUND');
  });
});

describe('work folders and file changes', () => {
  function repo() {
    const dir = tempWorkspace();
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: dir,
      });
    run('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'README.md'), 'hello\n');
    writeFileSync(join(dir, 'exists.cjs'), "require('fs').statSync('notes/writer.md')");
    writeFileSync(join(dir, 'fail.cjs'), 'process.exit(3)');
    writeFileSync(join(dir, 'wait.cjs'), 'setInterval(()=>{},1000)');
    run('add', '.');
    run('commit', '-q', '-m', 'first');
    // Uncommitted work in the original stays out of the copy.
    writeFileSync(join(dir, 'draft.txt'), 'not committed\n');
    return dir;
  }

  it('reports unavailable run changes for an unlinked conversation', async () => {
    const server = await start();
    const { call } = await browser(server);
    const options = { baseUrl: server.url, fetch: call };
    const rest = new RestCorralRepository(options);
    const transport = new HttpSseTransport(options);
    const owner = await rest.createSession({ projectId: 'default', title: 'Unlinked' });
    const other = await rest.createSession({ projectId: 'default', title: 'Other unlinked' });
    const team = await rest.save({
      definition: linearCorral(['worker']),
      expectedDefinitionRevision: null,
    });
    if (!owner.ok || !other.ok || !team.ok) throw new Error('Unable to create test data');
    const { sessionId } = owner.session;
    const run = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_unlinked_run_changes',
      corralId: team.record.corralId,
      definitionRevision: 1,
      input: { brief: 'Describe the measured result.', criteria: ['Cite sources.'] },
      mode: 'mock',
      sessionId,
    });
    if (!run.runId) throw new Error('Unable to start test run');
    await waitForProjection(transport, run.runId, (p) => p.status === 'succeeded');
    const base = `${server.url}/api/v1/sessions`;
    const ownChanges = await call(`${base}/${sessionId}/changes?scope=run&runId=${run.runId}`);
    expect(ownChanges.status).toBe(200);
    expect(await ownChanges.json()).toMatchObject({
      from: null,
      to: null,
      files: [],
      unavailable: 'no_workspace',
    });
    for (const response of [
      await call(`${base}/${other.session.sessionId}/changes?scope=run&runId=${run.runId}`),
      await call(`${base}/${sessionId}/changes?scope=run&runId=run_unknown`),
      await call(`${base}/${sessionId}/changes?scope=session`),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'TARGET_NOT_FOUND' } });
    }
  });

  it('links, copies, lets a run write through the broker, and compares', async () => {
    const original = repo();
    let replies = 0;
    const server = await start({
      agents: new ScriptedAgentAdapter({
        turns: 1,
        reply: (turn, input) =>
          `${input.role.name} (${input.nodeId}) turn ${turn}, reply ${++replies}`,
      }),
    });
    const { call } = await browser(server);
    const rest = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const json = async (path: string, method = 'GET', body?: unknown) => {
      const response = await call(`${server.url}/api/v1${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        body: response.status === 204 ? null : await response.json(),
      };
    };
    const linked = await json('/projects/default/workspace', 'PUT', { path: original });
    expect(linked.status).toBe(201);
    expect(linked.body.binding).toMatchObject({ isGit: true });
    expect(linked.body.binding.status.changed).toBe(1);

    const session = await rest.createSession({ projectId: 'default', title: 'Files' });
    if (!session.ok) throw new Error(session.message);
    const sessionId = session.session.sessionId;
    const copy = await json(`/sessions/${sessionId}/worktree`, 'POST');
    expect(copy.status).toBe(201);

    const definition = linearCorral(['writer']);
    (definition.roles[0] as { allowedWorkTools: string[] }).allowedWorkTools = [
      'write_artifact',
      'list_files',
      'read_file',
      'write_file',
    ];
    const corral = await rest.save({
      definition,
      expectedDefinitionRevision: null,
    });
    if (!corral.ok) throw new Error(corral.message);
    const startOne = async (commandId: string, brief: string) => {
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId,
        corralId: corral.record.corralId,
        definitionRevision: 1,
        input: { brief, criteria: ['Cite sources.'] },
        mode: 'mock',
        sessionId,
      });
      await waitForProjection(transport, started.runId ?? '', (p) => p.status === 'succeeded');
      return started.runId ?? '';
    };
    const first = await startOne('cmd_files_1', 'Compare two options.');
    const changes = await json(`/sessions/${sessionId}/changes?scope=session`);
    expect(changes.body.files).toEqual([
      expect.objectContaining({
        path: 'notes/writer.md',
        status: 'added',
        provenance: 'managed_agent',
      }),
    ]);
    // The original folder is untouched.
    expect(existsSync(join(original, 'notes'))).toBe(false);

    // A second run reads the file before changing it; its own changes are its run's scope.
    const second = await startOne('cmd_files_2', 'Now for one writer only.');
    const runScope = await json(`/sessions/${sessionId}/changes?scope=run&runId=${second}`);
    expect(
      runScope.body.files.map((f: { path: string; status: string }) => [f.path, f.status]),
    ).toEqual([['notes/writer.md', 'modified']]);
    // Grouped by run on request (features/review-run-groups.md): both runs changed the file.
    const grouped = await json(`/sessions/${sessionId}/changes?scope=session&group=run`);
    expect(grouped.body.files).toEqual([
      expect.objectContaining({
        path: 'notes/writer.md',
        runs: [first, second],
        outsideRuns: false,
      }),
    ]);
    expect(grouped.body.runs).toEqual([first, second]);
    expect(changes.body.files[0]).not.toHaveProperty('runs');
    const misplaced = await json(
      `/sessions/${sessionId}/changes?scope=run&runId=${second}&group=run`,
    );
    expect([misplaced.status, misplaced.body.error.code]).toEqual([400, 'SCHEMA_INVALID']);
    const versions = await json(
      `/sessions/${sessionId}/changes/file?from=${runScope.body.from}&to=${runScope.body.to}&path=notes/writer.md`,
    );
    expect(versions.body.before.kind).toBe('text');
    expect(versions.body.after.text).toContain('writer (writer) turn 1');
    const ops = await json(`/sessions/${sessionId}/file-operations`);
    expect(ops.body.map((o: { run_id: string; state: string }) => [o.run_id, o.state])).toEqual([
      [second, 'applied'],
      [first, 'applied'],
    ]);
    const oneRun = await json(`/sessions/${sessionId}/file-operations?runId=${first}`);
    expect(oneRun.body).toEqual([ops.body[1]]);
    const crossCall = await json(
      `/sessions/${sessionId}/file-operations?runId=${second}&toolCallId=${ops.body[1].tool_call_id}`,
    );
    expect(crossCall.body).toEqual([]);

    // Since the last review: nothing until something changes.
    expect((await json(`/sessions/${sessionId}/reviewed`, 'POST')).status).toBe(204);
    expect((await json(`/sessions/${sessionId}/changes?scope=review`)).body.files).toEqual([]);

    // An agreed check runs in the copy, without a shell, and records its result.
    await json('/projects/default/workspace', 'PATCH', {
      verifyCommands: [
        {
          id: 'ok',
          name: 'Exists',
          argv: [process.execPath, 'exists.cjs'],
          timeoutMs: 20_000,
        },
        {
          id: 'bad',
          name: 'Fails',
          argv: [process.execPath, 'fail.cjs'],
          timeoutMs: 20_000,
        },
      ],
    });
    const reviewChecks = async () => {
      const review = await json('/projects/default/shared-config');
      const receipt = await json('/projects/default/shared-config/trust', 'POST', {
        expectedHash: review.body.diskHash,
      });
      expect(receipt.status).toBe(200);
    };
    await reviewChecks();
    await json(`/sessions/${sessionId}/verifications`, 'POST', { commandId: 'ok' });
    await json(`/sessions/${sessionId}/verifications`, 'POST', { commandId: 'bad' });
    let checks: { commandId: string; state: string; exitCode: number | null; stale: boolean }[] =
      [];
    for (let i = 0; i < 100; i++) {
      checks = (await json(`/sessions/${sessionId}/verifications`)).body;
      if (checks.every((c) => c.state !== 'running')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(
      Object.fromEntries(checks.map((c) => [c.commandId, [c.state, c.exitCode, c.stale]])),
    ).toEqual({
      ok: ['passed', 0, false],
      bad: ['failed', 3, false],
    });
    const reports = (await json(`/sessions/${sessionId}/verifications`)).body;
    expect(reports.find((r: { commandId: string }) => r.commandId === 'ok').report).toMatchObject({
      state: 'completed',
      verdict: 'pass',
      owner: { kind: 'manual', sessionId },
    });
    // The PR evidence reads these same records: a finished check is this commit's result.
    const testing = recordedTesting(
      { registered: [], runsNewestFirst: recordedRuns(reports) },
      reports[0].tree,
    );
    expect(testing.checks).toContainEqual({ label: 'Exists', verdict: 'passed', elsewhere: null });
    expect(testing.checks).toContainEqual({ label: 'Fails', verdict: 'failed', elsewhere: null });
    await json('/projects/default/workspace', 'PATCH', {
      verifyCommands: [
        {
          id: 'wait',
          name: 'Wait',
          argv: [process.execPath, 'wait.cjs'],
          timeoutMs: 10000,
        },
      ],
    });
    await reviewChecks();
    const waiting = await json(`/sessions/${sessionId}/verifications`, 'POST', {
      commandId: 'wait',
    });
    expect(
      (
        await json(
          `/sessions/${sessionId}/verifications/${waiting.body.verificationId}/cancel`,
          'POST',
          {},
        )
      ).status,
    ).toBe(204);
    for (let i = 0; i < 100; i++) {
      const report = (await json(`/sessions/${sessionId}/verifications`)).body.find(
        (r: { verificationId: string }) => r.verificationId === waiting.body.verificationId,
      )?.report;
      if (report?.endedAt) {
        expect(report).toMatchObject({ state: 'cancelled', verdict: 'not_evaluated' });
        break;
      }
      if (i === 99) throw new Error('cancelled check did not finish');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // Real Windows Job startup and confirmed cancellation both occur in this flow.
  }, 30_000);
});

it('serves partial output only through the authenticated workspace snapshot, never artifact or export routes', async () => {
  let host!: import('@corral/contracts').AgentHost;
  const server = await start({
    agents: {
      async start(_input, bound) {
        host = bound;
        let finish!: (value: import('@corral/contracts').AgentSettlement) => void;
        const done = new Promise<import('@corral/contracts').AgentSettlement>((resolve) => {
          finish = resolve;
        });
        return {
          cancel: async () => finish({ outcome: 'cancelled' }),
          waitForSettlement: () => done,
        };
      },
    },
  });
  const { call } = await browser(server);
  const { runId } = server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'prefix',
    mode: 'mock',
    definition: linearCorral(['writer']),
  });
  if (!runId) throw new Error('missing run');
  for (let i = 0; i < 100; i++) await Promise.resolve();
  const permit = await host.prepareModelRequest();
  host.streamText({
    modelCallId: permit.modelCallId,
    chunkIndex: 0,
    text: 'PRIVATE incomplete prefix',
  });
  server.coordinator.submit({
    schemaVersion: '0.1',
    commandId: 'prefix-stop',
    runId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'stop' },
  });
  const base = `${server.url}/api/v1/runs/${runId}`;
  const snapshot = await (await call(`${base}/snapshot`)).json();
  expect(snapshot.partialOutputs[permit.modelCallId].text).toBe('PRIVATE incomplete prefix');
  expect(JSON.stringify(snapshot.projection)).not.toContain('PRIVATE incomplete prefix');
  expect((await fetch(`${base}/snapshot`)).status).toBe(401);
  const ref = encodeURIComponent(`stream:${encodeURIComponent(permit.modelCallId)}:0`);
  expect((await call(`${base}/artifact-versions/${ref}`)).status).toBe(404);
  expect((await call(`${base}/artifact-versions/${ref}/preview`)).status).toBe(404);
  for (const privateTranscript of [false, true]) {
    const response = await call(`${base}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ privateTranscript }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('PRIVATE incomplete prefix');
  }
});

// docs/specs/features/fork-and-breakpoints.md over the local server.
describe('fork and breakpoints', () => {
  it('pauses at a breakpoint, then forks the finished run from a step', async () => {
    const server = await start();
    const { call } = await browser(server);
    const repo = new RestCorralRepository({ baseUrl: server.url, fetch: call });
    const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
    const project = await repo.createProject({ name: 'Fork' });
    if (!project.ok) throw new Error(project.message);
    const corral = await repo.save({
      definition: linearCorral(['a', 'b'], 'ab'),
      expectedDefinitionRevision: null,
      projectId: project.project.projectId,
    });
    if (!corral.ok) throw new Error(corral.message);
    const session = await repo.createSession({
      projectId: project.project.projectId,
      title: '',
      objective: 'Fork a run',
      corralId: corral.record.corralId,
    });
    if (!session.ok) throw new Error(session.message);
    const sessionId = session.session.sessionId;
    const begin = (commandId: string, extra: object) =>
      transport.startRun({
        schemaVersion: '0.1',
        commandId,
        corralId: corral.record.corralId,
        definitionRevision: corral.record.definitionRevision,
        mode: 'mock',
        sessionId,
        ...extra,
      });

    const first = await begin('cmd_bp', { breakpoints: ['b'] });
    expect(first.receipt.error ?? null).toBeNull();
    const runId = first.runId ?? '';
    const waiting = await waitForProjection(transport, runId, (p) =>
      Object.values(p.approvals).some((a) => a.status === 'pending'),
    );
    const approval = Object.values(waiting.approvals).find((a) => a.status === 'pending');
    expect(approval?.kind).toBe('breakpoint');
    expect(approval?.nodeId).toBe('b');
    const resolved = await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cmd_bp_go',
      runId,
      type: 'resolve_approval',
      expectedControlRevision: waiting.controlRevision,
      payload: {
        approvalId: approval?.approvalId ?? '',
        decision: 'approve',
        subjectVersionId: approval?.subjectVersionIds[0] ?? '',
      },
    });
    expect(resolved.error ?? null).toBeNull();
    const done = await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
    const aVersion = approval?.subjectVersionIds[0] ?? '';
    const aText = await transport.getArtifactText(runId, aVersion);
    expect(aText).toBeTruthy();
    expect(done.breakpoints).toEqual(['b']);

    const fork = await begin('cmd_fork', { forkFrom: { runId, nodeId: 'b' } });
    expect(fork.receipt.error ?? null).toBeNull();
    const forked = await waitForProjection(transport, fork.runId ?? '', (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(forked.status).toBe('succeeded');
    expect(forked.forkedFrom?.runId).toBe(runId);
    expect(forked.nodeExecutions.a).toBeUndefined();
    const copy = forked.forkedFrom?.carried[0]?.artifactVersionIds[0] ?? '';
    expect(await transport.getArtifactText(fork.runId ?? '', copy)).toBe(aText);
    expect(await transport.getArtifactText(runId, aVersion)).toBe(aText);
  });
});

it('tells an idle compact caller to wait for live work using the same bounded refusal on retry', async () => {
  const server = await start();
  const runtime = new HttpSseTransport({
    baseUrl: server.url,
    fetch: (await browser(server)).call,
  });
  const started = server.coordinator.startRun({
    schemaVersion: '0.1',
    commandId: 'old_work',
    definition: linearCorral(['writer']),
    mode: 'mock',
  });
  const runId = started.runId!;
  const p = await waitForProjection(runtime, runId, (p) => p.status === 'succeeded');
  const command = {
    schemaVersion: '0.1' as const,
    commandId: 'idle_compact',
    runId,
    type: 'compact_context' as const,
    expectedControlRevision: p.controlRevision,
    payload: { executionId: p.executionOrder[0]!, attemptNo: 1 },
  };
  const refused = await runtime.sendCommand(command);
  expect(refused.error).toEqual({
    code: 'TARGET_TERMINAL',
    reason: 'compact_idle',
    message: 'TARGET_TERMINAL',
  });
  expect(await runtime.sendCommand(command)).toEqual(refused);
});

it('pins and removes the project without erasing its folder or recorded Run', async () => {
  const workspace = tempWorkspace(),
    server = await start({ workspace });
  const { call } = await browser(server);
  const opts = { baseUrl: server.url, fetch: call },
    repo = new RestCorralRepository(opts),
    api = new WorkspacesApi(opts);
  const a = await repo.createProject({ name: 'Alpha' }),
    z = await repo.createProject({ name: 'Zulu' });
  if (!a.ok || !z.ok) throw new Error();
  const id = z.project.projectId;
  const folder = tempWorkspace();
  execFileSync('git', ['init', '-q', folder]);
  writeFileSync(join(folder, 'keep.txt'), 'keep');
  await api.bind(id, folder);
  const made = await repo.createSession({ projectId: id, title: 'Earlier work' });
  if (!made.ok) throw new Error();
  const startRun = server.coordinator.startRun({
    commandId: 'project_history',
    schemaVersion: '0.1',
    sessionId: made.session.sessionId,
    mode: 'mock',
    definition: linearCorral(['writer']),
  });
  const transport = new HttpSseTransport(opts);
  await waitForProjection(transport, startRun.runId!, (p) => p.status === 'succeeded');
  const execute = async (projectId: string, cmd: object) => {
    const r = await call(server.url + '/api/v1/projects/' + projectId + '/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cmd),
    });
    return { status: r.status, body: await r.json() };
  };
  const pin = {
    type: 'pin_project',
    pinned: true,
    expectedRevision: z.project.revision,
    commandId: 'pin',
  };
  const pinned = await execute(id, pin);
  expect(pinned).toMatchObject({
    status: 200,
    body: { type: 'project.meta-updated', pinnedAt: expect.any(String), deletedAt: null },
  });
  expect(await execute(id, pin)).toEqual(pinned);
  expect((await repo.listProjects()).map((x) => x.projectId)).toEqual([
    'default',
    id,
    a.project.projectId,
  ]);
  expect((await execute(id, { ...pin, pinned: false })).body).toMatchObject({
    error: { code: 'IDEMPOTENCY_CONFLICT' },
  });
  const remove = {
    type: 'remove_project',
    commandId: 'remove',
    expectedRevision: pinned.body.revision,
  };
  expect(
    (await execute(id, { ...remove, expectedRevision: 1, commandId: 'stale' })).body,
  ).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  const removed = await execute(id, remove);
  expect(removed).toMatchObject({
    status: 200,
    body: { type: 'project.deleted', deletedAt: expect.any(String) },
  });
  expect(await execute(id, remove)).toEqual(removed);
  expect((await repo.listProjects()).map((x) => x.projectId)).not.toContain(id);
  expect((await repo.createSession({ projectId: id, title: 'New' })).ok).toBe(false);
  expect((await repo.getSession(made.session.sessionId))?.title).toBe('Earlier work');
  expect((await transport.getSnapshot(startRun.runId!)).projection.status).toBe('succeeded');
  expect(readFileSync(join(folder, 'keep.txt'), 'utf8')).toBe('keep');
  expect(
    (await execute('default', { ...remove, commandId: 'default', expectedRevision: 1 })).body,
  ).toMatchObject({ error: { code: 'CAPABILITY_DENIED' } });
});

it('searches a directly linked non-Git folder and opens the current file over the existing browse route', async () => {
  const server = await start();
  const { call } = await browser(server);
  const opts = { baseUrl: server.url, fetch: call };
  const api = new WorkspacesApi(opts);
  const folder = tempWorkspace();
  const binding = await api.bind('default', folder);
  const made = await new RestCorralRepository(opts).createSession({
    projectId: 'default',
    title: 'Direct search',
  });
  if (!made.ok) throw new Error(made.message);
  writeFileSync(join(folder, 'notes.txt'), 'first\nsearch fixture');
  const target = { kind: 'project' as const, id: 'default', bindingId: binding.bindingId };
  const result = await api.searchContents(made.session.sessionId, {
    target,
    query: 'fixture',
    queryId: 'query_direct',
    caseSensitive: false,
  });
  expect(result.target).toEqual(target);
  expect(result.matches.map((match) => [match.path, match.range.startLine])).toEqual([
    ['notes.txt', 2],
  ]);
  writeFileSync(join(folder, 'notes.txt'), 'first\ncurrent');
  expect(
    (await api.readFile({ kind: 'project', id: 'default' }, 'notes.txt')).content,
  ).toMatchObject({ kind: 'text', text: 'first\ncurrent' });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type CorralServer,
  describeStartupFailure,
  startCorralServer,
  startupProblem,
} from '../src/index.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const TOKEN = 'test-bootstrap-token-0123456789abcdef';
const servers: CorralServer[] = [];
const holders: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const holder of holders.splice(0)) await new Promise((done) => holder.close(done));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `corral-${name}-`));
  dirs.push(dir);
  return dir;
};
const start = (workspace: string, extra: Partial<Parameters<typeof startCorralServer>[0]> = {}) =>
  startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: TOKEN,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    ...extra,
  });

async function preparedWorkspace() {
  const workspace = temp('workspace');
  await (await start(workspace)).close();
  return workspace;
}

async function failure(promise: Promise<CorralServer>) {
  const error = await promise.then(
    (server) => {
      servers.push(server);
      return null;
    },
    (caught: unknown) => caught,
  );
  if (!error) throw new Error('the server started');
  return { problem: startupProblem(error), message: describeStartupFailure(error) };
}

function holdPort(): Promise<number> {
  const holder = createServer();
  holders.push(holder);
  return new Promise((done) =>
    holder.listen(0, '127.0.0.1', () => done((holder.address() as { port: number }).port)),
  );
}

describe('damaged workspace files', () => {
  it('names a config.json that is not JSON and leaves its bytes alone', async () => {
    const workspace = await preparedWorkspace();
    const path = join(workspace, '.corral-state', 'config.json');
    writeFileSync(path, '{"schemaVer');
    const { problem, message } = await failure(start(workspace));
    expect(problem).toEqual({
      kind: 'damaged',
      file: '.corral-state/config.json',
      detail: 'not valid JSON',
    });
    expect(message).toMatch(
      /^\.corral-state\/config\.json cannot be read \(not valid JSON\)\. Fix it/,
    );
    expect(message).not.toContain(workspace);
    expect(readFileSync(path, 'utf8')).toBe('{"schemaVer');
  });

  it('names a database that is not SQLite or was truncated', async () => {
    for (const damage of [
      (path: string) => writeFileSync(path, 'garbage'),
      (path: string) => truncateSync(path, 5000),
      (path: string) => {
        const bytes = readFileSync(path);
        bytes.fill(0xa5, 4096, bytes.length - 4096);
        writeFileSync(path, bytes);
      },
    ]) {
      const workspace = await preparedWorkspace();
      const path = join(workspace, '.corral-state', 'corral.db');
      for (const side of ['-wal', '-shm']) rmSync(`${path}${side}`, { force: true });
      damage(path);
      const before = readFileSync(path);
      const { problem, message } = await failure(start(workspace));
      expect(problem).toEqual({ kind: 'damaged', file: '.corral-state/corral.db' });
      expect(message).toContain('Restore it from a backup');
      expect(readFileSync(path).equals(before)).toBe(true);
    }
  });

  it('names a damaged workspace-id', async () => {
    const workspace = await preparedWorkspace();
    writeFileSync(join(workspace, '.corral-state', 'workspace-id'), 'abc');
    const { problem, message } = await failure(start(workspace));
    expect(problem).toEqual({ kind: 'damaged', file: '.corral-state/workspace-id' });
    expect(message).toContain('sessions and runs are kept');
  });

  it('says when the workspace is not a folder', async () => {
    const file = join(temp('parent'), 'file');
    writeFileSync(file, 'not a directory');
    expect((await failure(start(file))).problem).toEqual({ kind: 'not_a_folder' });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says which part of the workspace this user cannot open',
    async () => {
      const workspace = temp('workspace');
      mkdirSync(join(workspace, '.corral-state'), { mode: 0o500 });
      const { problem, message } = await failure(start(workspace));
      expect(problem.kind).toBe('denied');
      expect(message).not.toContain(workspace);
    },
  );

  it('says when another server holds the workspace', async () => {
    const workspace = temp('workspace');
    servers.push(await start(workspace));
    const { problem, message } = await failure(start(workspace));
    expect(problem).toEqual({ kind: 'in_use' });
    expect(message).toBe(
      'This workspace is already open in another Corral server. Stop that server or choose another folder.',
    );
  });
});

describe('ports', () => {
  it('fails on a busy port before touching the workspace', async () => {
    const port = await holdPort();
    const workspace = join(temp('parent'), 'fresh');
    const { problem, message } = await failure(start(workspace, { port }));
    expect(problem).toEqual({ kind: 'port_in_use', port });
    expect(message).toContain(`Port ${port} is already in use`);
    expect(() => readFileSync(join(workspace, '.corral-state', 'workspace-id'))).toThrow();
  });
});

describe('damaged credentials.json', () => {
  it.each([
    '{"version":1,"cred',
    '{"version":1,"credentials":[]}',
    '{"version":1,"credentials":null}',
    '{"version":1,"credentials":{"other":null}}',
  ])('opens the workspace and preserves damaged credentials (%#)', async (contents) => {
    const configDir = temp('config');
    const file = join(configDir, 'credentials.json');
    writeFileSync(file, contents, { mode: 0o600 });
    const workspace = temp('workspace');
    mkdirSync(join(workspace, '.corral-state'));
    writeFileSync(
      join(workspace, '.corral-state', 'config.json'),
      JSON.stringify({ schemaVersion: '0.1', modelProfiles: FAKE_PROFILES }),
    );
    const fake = fakeOpenAI({ configDir });
    fake.addDecisionModels();
    const { live } = fake;
    const server = await start(workspace, { live });
    servers.push(server);
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token: TOKEN }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
      origin: server.url,
    };
    const auth = (await (await fetch(`${server.url}/api/v1/model-auth`, { headers })).json()) as {
      providerId: string;
      signedIn: boolean;
    }[];
    expect(auth.find((provider) => provider.providerId === 'openai')?.signedIn).toBe(false);
    const config = await fetch(`${server.url}/api/v1/model-config`, { headers });
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      modelProfiles: FAKE_PROFILES,
      decisionProviders: [],
    });
    const judges = await fetch(`${server.url}/api/v1/meeting-judges`, { headers });
    expect(judges.status).toBe(200);
    expect(await judges.json()).toEqual([]);
    for (const [path, method, body] of [
      ['/model-auth/openai/api-key', 'PUT', { key: 'sk-test' }],
      ['/model-auth/openai/decision-key', 'PUT', { key: 'test-decision' }],
      ['/model-auth/openai/decision-key', 'DELETE', undefined],
      ['/model-auth/openai', 'DELETE', undefined],
    ] as const) {
      const response = await fetch(`${server.url}/api/v1${path}`, {
        method,
        headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(response.status, path).toBe(503);
      expect(await response.json(), path).toEqual({
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: expect.stringContaining('credentials.json'),
        },
      });
    }
    expect(readFileSync(file, 'utf8')).toBe(contents);
  });
});

it('names the database when a damaged page is found after it opened', async () => {
  const workspace = await preparedWorkspace();
  const path = join(workspace, '.corral-state', 'corral.db');
  const pristine = readFileSync(path);
  const kinds = new Set<string>();
  for (let page = 1; page <= 12 && (page + 1) * 4096 <= pristine.length; page++) {
    const bytes = Buffer.from(pristine);
    bytes.fill(0xa5, page * 4096, (page + 1) * 4096);
    writeFileSync(path, bytes);
    for (const side of ['-wal', '-shm']) rmSync(`${path}${side}`, { force: true });
    const outcome = await start(workspace).then(
      async (server) => {
        await server.close();
        return 'opened';
      },
      (error: unknown) => JSON.stringify(startupProblem(error)),
    );
    kinds.add(outcome);
  }
  kinds.delete('opened');
  expect([...kinds]).toEqual([
    JSON.stringify({ kind: 'damaged', file: '.corral-state/corral.db' }),
  ]);
}, 60_000);

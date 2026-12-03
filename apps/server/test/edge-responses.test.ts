import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type CorralServer, startCorralServer } from '../src/index.ts';

const TOKEN = 'test-bootstrap-token-0123456789abcdef';
const servers: CorralServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function start() {
  const workspace = mkdtempSync(join(tmpdir(), 'corral-edge-'));
  dirs.push(workspace);
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: TOKEN,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
  });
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
    'content-type': 'application/json',
  };
  return { server, headers };
}

describe('session titles', () => {
  it('answers every over-long title with the same limit', async () => {
    const { server, headers } = await start();
    const create = (title: string) =>
      fetch(`${server.url}/api/v1/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: 'default', title }),
      });
    expect((await create('t'.repeat(120))).status).toBe(201);
    for (const length of [121, 200, 201, 5_000]) {
      const response = await create('t'.repeat(length));
      expect(response.status, String(length)).toBe(400);
      expect(await response.json(), String(length)).toEqual({
        error: { code: 'SCHEMA_INVALID', message: 'A session title has 1 to 120 characters.' },
      });
    }
  });
});

describe('request headers over the limit', () => {
  it('answer 431 with the same error body as other refusals', async () => {
    const { server } = await start();
    const { port } = new URL(server.url);
    const raw = await new Promise<string>((done, reject) => {
      const socket = connect(Number(port), '127.0.0.1');
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk.toString();
      });
      socket.on('close', () => done(text));
      socket.on('error', (error) => (text ? done(text) : reject(error)));
      socket.write(
        `GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Big: ${'a'.repeat(40_000)}\r\n\r\n`,
      );
    });
    const [head = '', body = ''] = raw.split('\r\n\r\n');
    expect(head.split('\r\n')[0]).toBe('HTTP/1.1 431 Request Header Fields Too Large');
    expect(JSON.parse(body)).toEqual({
      error: { code: 'SCHEMA_INVALID', message: 'request headers exceed their size limit' },
    });
  });
});

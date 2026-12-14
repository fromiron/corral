import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loginAcpAgent } from '../src/login.ts';

const fixture = fileURLToPath(new URL('./acp-fixture.mjs', import.meta.url));
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const logFile = () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-acp-login-'));
  directories.push(directory);
  return join(directory, 'log.jsonl');
};
const entries = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('loginAcpAgent', () => {
  it('authenticates with the advertised method and hands the address on, without a prompt', async () => {
    const file = logFile();
    const login = await loginAcpAgent(
      { id: 'fixture', command: fixture, protocolPreference: 'v1' },
      {
        environment: [
          { name: 'ACP_FIXTURE_LOG', value: file },
          { name: 'ACP_FIXTURE_CAPS', value: 'auth' },
        ],
      },
    );
    expect(login).toMatchObject({ status: 'started', url: 'https://example.com/device?code=ABCD' });
    if (login.status !== 'started') return;
    expect(await login.finished).toBe(true);
    const log = entries(file);
    expect(log.map((entry) => entry.event)).toEqual([
      'spawn',
      'initialize',
      'authenticate',
      'login_elicitation',
    ]);
    expect(log[1]?.clientCapabilities).toEqual({ elicitation: { form: {}, url: {} } });
    expect(log[2]?.methodId).toBe('browser');
  });

  it('has nothing to start for an agent that advertises no sign-in method', async () => {
    const file = logFile();
    expect(
      await loginAcpAgent(
        { id: 'fixture', command: fixture, protocolPreference: 'v1' },
        { environment: [{ name: 'ACP_FIXTURE_LOG', value: file }] },
      ),
    ).toEqual({ status: 'no_method' });
    expect(entries(file).map((entry) => entry.event)).toEqual(['spawn', 'initialize']);
  });

  it('uses auth/login with an ACP v2 agent method and sends no session request', async () => {
    const file = logFile();
    const worker = String.raw`
      import { appendFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }));
      let loginId;
      for await (const line of createInterface({ input: process.stdin })) {
        const msg = JSON.parse(line);
        appendFileSync(process.env.ACP_FIXTURE_LOG, line + '\n');
        if (msg.method === 'initialize') send({ id: msg.id, result: {
          protocolVersion: 2,
          capabilities: {},
          info: { name: 'fixture', version: '1.0.0' },
          authMethods: [
            { type: 'terminal', methodId: 'shell', name: 'Shell' },
            { type: 'agent', methodId: 'browser', name: 'Browser' },
          ],
        } });
        else if (msg.method === 'auth/login' && msg.params.methodId === 'browser') {
          loginId = msg.id;
          send({ id: 'unrelated-url', method: 'elicitation/create', params: {
            mode: 'url', url: 'https://example.com/unrelated', requestId: msg.id + 1,
            elicitationId: 'unrelated', message: 'Unrelated',
          } });
        } else if (msg.id === 'unrelated-url' && msg.result?.action === 'decline') {
          send({ id: 'choose-url', method: 'elicitation/create', params: {
            mode: 'url', url: 'https://example.com/v2', requestId: loginId,
            elicitationId: 'browser', message: 'Sign in',
          } });
        } else if (msg.id === 'choose-url' && msg.result?.action === 'accept') {
          send({ id: loginId, result: {} });
        } else process.exit(9);
      }
    `;
    const login = await loginAcpAgent(
      {
        id: 'fixture',
        command: process.execPath,
        args: ['--input-type=module', '-e', worker],
        protocolPreference: 'v2',
      },
      {
        environment: [{ name: 'ACP_FIXTURE_LOG', value: file }],
        limitMs: 1000,
      },
    );
    expect(login).toMatchObject({ status: 'started', url: 'https://example.com/v2' });
    if (login.status !== 'started') return;
    expect(await login.finished).toBe(true);
    const log = entries(file);
    expect(log.flatMap((entry) => (entry.method ? [entry.method] : []))).toEqual([
      'initialize',
      'auth/login',
    ]);
    expect(log[0]?.params).toMatchObject({
      protocolVersion: 2,
      capabilities: { elicitation: { url: {} } },
    });
  });
});

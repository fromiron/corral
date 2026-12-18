import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-main-'));
  dirs.push(dir);
  return dir;
};

function server(args: string[], onStdout?: (text: string, kill: () => void) => void) {
  const home = temp();
  const child = spawn(process.execPath, [MAIN, '--no-live', ...args], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      CODEX_HOME: join(home, 'codex'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    onStdout?.(stdout, () => {
      if (!child.killed) child.kill('SIGTERM');
    });
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => done({ code, stdout, stderr }));
  });
}

it('says what is wrong with the arguments in one line', async () => {
  expect(await server(['--port', 'abc'])).toEqual({
    code: 1,
    stdout: '',
    stderr: '--port must be a whole number from 0 to 65535.\n',
  });
  expect(await server(['--bogus'])).toEqual({
    code: 1,
    stdout: '',
    stderr: 'Unknown option --bogus. See --help.\n',
  });
}, 60_000);

it('names a damaged config.json instead of printing a stack', async () => {
  const workspace = temp();
  mkdirSync(join(workspace, '.corral-state'));
  writeFileSync(join(workspace, '.corral-state', 'config.json'), '{"schemaVer');
  const result = await server(['--workspace', workspace, '--port', '0']);
  expect(result.code).toBe(1);
  expect(result.stderr).toMatch(
    /^\.corral-state\/config\.json cannot be read \(not valid JSON\)\./,
  );
  expect(result.stderr.trim().split('\n')).toHaveLength(1);
}, 30_000);

it.skipIf(process.platform === 'win32')(
  'says it stopped on SIGTERM',
  async () => {
    const result = await server(['--workspace', temp(), '--port', '0'], (text, kill) => {
      if (text.includes('#bootstrap=')) kill();
    });
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split('\n').at(-1)).toBe('Corral stopped.');
  },
  30_000,
);

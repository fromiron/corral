import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import { type CorralServer, startCorralServer } from '../src/index.ts';

const servers: CorralServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function health(version?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'corral-health-version-'));
  dirs.push(dir);
  const server = await startCorralServer({
    workspace: join(dir, 'workspace'),
    worktreeRoot: join(dir, 'worktrees'),
    port: 0,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    ...(version ? { version } : {}),
  });
  servers.push(server);
  return (await fetch(`${server.url}/api/v1/health`)).json();
}

it('reports the version its launcher ships', async () => {
  expect(await health('0.0.1-alpha.1')).toMatchObject({ version: '0.0.1-alpha.1' });
});

it('reports its own package version when the launcher names none', async () => {
  expect(await health()).toMatchObject({ version: packageJson.version });
});

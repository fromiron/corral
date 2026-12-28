import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelChoice } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  type CorralServer,
  connectExecStudio,
  createLiveModels,
  startCorralServer,
} from '@corral/server';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { startCompatibleEndpoint } from '@corral/testkit/endpoint';
import { expect, it, onTestFinished, vi } from 'vitest';
import { runCli } from '../src/index.ts';

async function fixture(
  models: string[],
  options: { profiles?: string[]; workspaceChoice?: ModelChoice } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-cli-models-'));
  const cwd = join(root, 'workspace');
  const staticDir = join(root, 'studio');
  const endpoint = await startCompatibleEndpoint();
  let server: CorralServer | undefined;
  onTestFinished(async () => {
    await server?.close();
    await endpoint.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  for (const name of Object.keys(process.env)) {
    if (!/^(PATH|PATHEXT|SystemRoot|ComSpec|TEMP|TMP|TMPDIR|VITEST.*|NODE_ENV)$/i.test(name))
      vi.stubEnv(name, undefined);
  }
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('CORRAL_CONFIG_DIR', join(root, 'config'));
  vi.stubEnv('CODEX_HOME', join(root, 'codex'));
  vi.stubEnv('XDG_RUNTIME_DIR', join(root, 'runtime'));
  mkdirSync(staticDir);
  writeFileSync(join(staticDir, 'index.html'), '<head></head>');
  mkdirSync(join(cwd, '.corral-state'), { recursive: true });
  writeFileSync(
    join(cwd, '.corral-state', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProviders: models.length
        ? [
            {
              id: 'local',
              name: 'Local',
              baseUrl: endpoint.baseUrl,
              access: 'none',
              models: models.map((id) => ({ id, reasoning: true })),
            },
          ]
        : [],
      modelProfiles: options.profiles?.map((id) => ({ id, provider: 'local', model: id })) ?? [],
      newConversationModel: options.workspaceChoice,
    }),
  );
  const efforts: unknown[] = [];
  endpoint.setReply((body) => {
    efforts.push((body as { reasoning_effort?: unknown }).reasoning_effort);
    return 'Local answer.';
  });
  async function attach() {
    server = await startCorralServer({
      workspace: cwd,
      staticDir,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
      live: createLiveModels(),
      port: 0,
    });
    return server;
  }
  async function cli(command: 'exec' | 'run', ...args: string[]) {
    const output: string[] = [];
    const flags = command === 'run' ? ['--static', staticDir, '--port', '0'] : ['--json'];
    const code = await runCli([command, ...flags, ...args], {
      cwd,
      signal: new AbortController().signal,
      write: (line) => output.push(line),
    });
    return { code, output: output.at(-1) ?? '' };
  }
  return { cli, endpoint, efforts, attach, root };
}

const brief = ['--text', 'Answer briefly.'];
const profiles = ['model-a', 'beta'];
const beta: ModelChoice = { modelProfile: 'beta', reasoning: { mode: 'fixed', level: 'high' } };

async function studioHttp(server: CorralServer) {
  const token = new URLSearchParams(new URL(server.bootstrapUrl).hash.slice(1)).get('bootstrap');
  if (!token) throw new Error('Missing Studio bootstrap token.');
  return (await connectExecStudio(server.url, token)).http;
}

it.each(['exec', 'run', 'studio'] as const)(
  'uses the only connected model without a named profile in %s',
  async (mode) => {
    const { cli, endpoint, attach } = await fixture(['alpha']);
    const server = mode === 'studio' ? await attach() : null;
    const flags = server ? ['--studio', server.bootstrapUrl] : [];
    const result = await cli(mode === 'run' ? 'run' : 'exec', ...brief, ...flags);
    expect(result.code, result.output).toBe(0);
    expect(endpoint.models).toEqual(['alpha']);
    expect(endpoint.authorizations).toEqual(['Bearer no-key']);
    if (server) expect(server.coordinator.listRuns()).toHaveLength(1);
  },
);

it('uses the workspace model and its reasoning ahead of a ready model-a in run', async () => {
  const { cli, endpoint, efforts } = await fixture(profiles, { profiles, workspaceChoice: beta });
  expect((await cli('run', ...brief)).code).toBe(0);
  expect(endpoint.models).toEqual(['beta']);
  expect(efforts).toEqual(['high']);
});

it('keeps the session choice ahead of workspace defaults and only overrides it for one exec', async () => {
  const { cli, endpoint, efforts, attach } = await fixture([...profiles, 'gamma'], {
    profiles,
    workspaceChoice: { modelProfile: 'local:gamma' },
  });
  const http = await studioHttp(await attach());
  const { session } = await http.json<{ session: WorkSession }>('/sessions', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'default', title: 'Saved model' }),
  });
  const path = `/sessions/${session.sessionId}`;
  await http.json(path, {
    method: 'PATCH',
    body: JSON.stringify({ choice: beta, expectedRevision: session.revision }),
  });
  const args = [...brief, '--session', session.sessionId];
  expect((await cli('exec', ...args, '--effort', 'low')).code).toBe(0);
  expect(
    (await cli('exec', ...args, '--model-profile', 'model-a', '--effort', 'medium')).code,
  ).toBe(0);
  expect((await cli('exec', ...args)).code).toBe(0);
  expect(endpoint.models).toEqual(['beta', 'model-a', 'beta']);
  expect(efforts).toEqual(['low', 'medium', 'high']);
  expect((await http.json<WorkSession>(path)).choice).toEqual(beta);
});

it('prefers configured model-a when no choice is saved', async () => {
  const { cli, endpoint } = await fixture(profiles, { profiles });
  expect((await cli('exec', ...brief)).code).toBe(0);
  expect(endpoint.models).toEqual(['model-a']);
});

it('does not replace an unavailable model-a with the only ready connection', async () => {
  const { cli, endpoint } = await fixture(['beta'], { profiles: ['model-a'] });
  const result = await cli('run', ...brief);
  expect(result.code).toBe(1);
  expect(result.output).toContain(
    'Model model-a is unavailable. Check its connection in Settings → Models → Connections.',
  );
  expect(endpoint.models).toEqual([]);
});

it('does not retry an invalid override with the saved model or effort', async () => {
  const { cli, endpoint } = await fixture(profiles, { profiles, workspaceChoice: beta });
  expect((await cli('exec', ...brief, '--model-profile', 'removed')).code).toBe(1);
  expect((await cli('exec', ...brief, '--effort', 'max')).code).toBe(1);
  expect(endpoint.models).toEqual([]);
});

it.each([
  { modelProfile: 'removed' },
  { modelProfile: 'beta', reasoning: { mode: 'fixed', level: 'max' } },
] satisfies ModelChoice[])(
  'never substitutes model-a for a rejected choice %j',
  async (workspaceChoice) => {
    const { cli, endpoint, attach } = await fixture(profiles, { profiles, workspaceChoice });
    const server = await attach();
    expect((await cli('exec', ...brief)).code).toBe(1);
    expect(server.coordinator.listRuns()).toEqual([]);
    expect(endpoint.models).toEqual([]);
  },
);

it('lists specific choices before starting work and accepts an explicit connection ID', async () => {
  const { cli, endpoint, attach, efforts } = await fixture(['alpha', 'beta']);
  const server = await attach();
  const result = await cli('exec', ...brief);
  expect(result.code).toBe(1);
  expect(result.output).toContain(
    'Several models are available. Choose one of the following --model-profile options.',
  );
  expect(result.output).toContain('--model-profile local:alpha');
  expect(result.output).toContain('--model-profile local:beta');
  expect(server.coordinator.listRuns()).toEqual([]);
  expect(endpoint.models).toEqual([]);
  expect(
    (await cli('exec', ...brief, '--model-profile', 'local:beta', '--effort', 'high')).code,
  ).toBe(0);
  expect(endpoint.models).toEqual(['beta']);
  expect(efforts).toEqual(['high']);
});

it.each([undefined, beta])(
  'explains how to connect before starting work with no models and default %j',
  async (workspaceChoice) => {
    const { cli, attach, endpoint } = await fixture([], { workspaceChoice });
    const server = await attach();
    for (const text of ['Write a note', '/goal Write a note']) {
      const result = await cli('exec', '--text', text);
      expect(result.code).toBe(1);
      expect(result.output).toContain('Settings → Models');
    }
    expect(server.coordinator.listRuns()).toEqual([]);
    expect(endpoint.models).toEqual([]);
  },
);

it('reads and clears an existing goal with no configured models', async () => {
  const { cli, endpoint } = await fixture([]);
  const created = await cli('exec', '--demo', '--text', '/goal Write a note');
  const { sessionId, goal } = JSON.parse(created.output);
  expect(goal.criteria).toEqual(['Write a note']);
  const args = ['--session', sessionId];
  const read = await cli('exec', ...args, '--text', '/goal');
  expect(read.code).toBe(0);
  expect(JSON.parse(read.output)).toEqual({ sessionId, goal });
  expect(await cli('exec', ...args, '--goal')).toEqual(read);
  const cleared = await cli('exec', ...args, '--text', '/goal clear');
  expect(cleared.code).toBe(0);
  expect(JSON.parse(cleared.output)).toEqual({ sessionId, goal: null });
  expect(endpoint.models).toEqual([]);
});

async function registeredAgent() {
  const { cli, attach, endpoint, root } = await fixture([]);
  const server = await attach();
  const http = await studioHttp(server);
  const log = join(root, 'acp.jsonl');
  const agent = fileURLToPath(new URL('../../adapter-acp/test/acp-fixture.mjs', import.meta.url));
  const { agentId } = await http.json<{ agentId: string }>('/external-agents', {
    method: 'POST',
    body: JSON.stringify({
      preset: 'custom',
      command: [process.execPath, agent],
      environment: [{ name: 'ACP_FIXTURE_LOG', value: log }],
      protocolPreference: 'v1',
    }),
  });
  return { cli, endpoint, server, http, agentId, log };
}

it('preserves the saved external agent and its configuration without a Pi connection', async () => {
  const { cli, server, endpoint, http, agentId } = await registeredAgent();
  const config = {
    model: { configId: 'model', value: 'beta' },
    reasoning: { configId: 'thinking', value: 'high' },
  };
  const path = '/settings/new-conversation-model';
  const { revision } = await http.json<{ revision: string }>(path);
  await http.json(path, {
    method: 'PUT',
    body: JSON.stringify({
      choice: { modelProfile: 'acp-only', externalAgent: { agentId, config } },
      expectedRevision: revision,
    }),
  });
  const unconfirmed = await cli('exec', '--text', '@say Done', '--effort', 'medium');
  expect(unconfirmed.code).toBe(1);
  expect(unconfirmed.output).toContain('--effort medium');
  expect(server.coordinator.listRuns()).toEqual([]);
  const result = await cli('exec', '--text', '@say Done');
  expect(result.code, result.output).toBe(0);
  const { runId } = JSON.parse(result.output);
  expect(server.coordinator.getRunSnapshot(runId)?.main).toMatchObject({
    externalAgentId: agentId,
    externalAgentConfig: config,
  });
  expect(endpoint.models).toEqual([]);
});

async function acpSession() {
  const { cli, server, http, agentId, log } = await registeredAgent();
  await http.json(`/external-agents/${agentId}/discover-catalog`, {
    method: 'POST',
    body: '{}',
  });
  const { session } = await http.json<{ session: WorkSession }>('/sessions', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'default', title: 'Saved ACP agent' }),
  });
  const config = {
    model: { configId: 'model', value: 'default' },
    reasoning: { configId: 'thinking', value: 'high' },
  };
  const choice = { modelProfile: 'acp-only', externalAgent: { agentId, config } };
  const path = `/sessions/${session.sessionId}`;
  await http.json(path, {
    method: 'PATCH',
    body: JSON.stringify({ choice, expectedRevision: session.revision }),
  });
  const run = (effort: string) =>
    cli('exec', '--text', '@say Done', '--session', session.sessionId, '--effort', effort);
  return { run, log, server, http, path, choice };
}

it('sends the requested effort to the saved ACP reasoning option for one request', async () => {
  const { run, log, http, path, choice } = await acpSession();
  const result = await run('medium');
  expect(result.code, result.output).toBe(0);
  const settings = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === 'set_config_option' && entry.configId !== 'model');
  expect(settings).toEqual([{ event: 'set_config_option', configId: 'thinking', value: 'medium' }]);
  expect((await http.json<WorkSession>(path)).choice).toEqual(choice);
});

it('rejects unsupported ACP effort before dispatching the saved agent', async () => {
  const { run, log, server } = await acpSession();
  const before = readFileSync(log, 'utf8');
  const result = await run('max');
  expect(result.code).toBe(1);
  expect(result.output).toContain('--effort max');
  expect(server.coordinator.listRuns()).toEqual([]);
  expect(readFileSync(log, 'utf8')).toBe(before);
});

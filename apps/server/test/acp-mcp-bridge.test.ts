import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectAutomationApi, RestCorralRepository, WorkspacesApi } from '@corral/client';
import {
  type RoleMcpToolRef,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { InProcessTransport, type RunProjection, waitForProjection } from '@corral/core';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const agentProgram = String.raw`
  import { spawn } from 'node:child_process';
  import { writeFileSync } from 'node:fs';
  import { createInterface } from 'node:readline';
  const send = (value) => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
  const sessionId = 'bridge-fixture';
  let position = 0;
  let bridge;
  let opened;
  async function runTools() {
    if (!bridge) return 'MCP bridge missing';
    const relay = spawn(bridge.command, bridge.args, {
      cwd: process.cwd(), stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...Object.fromEntries(bridge.env.map(({ name, value }) => [name, value])) },
    });
    const replies = createInterface({ input: relay.stdout })[Symbol.asyncIterator]();
    async function rpc(method, params = {}) {
      const id = ++position;
      relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
      const reply = await replies.next();
      if (reply.done) throw new Error('MCP relay closed');
      const result = JSON.parse(reply.value);
      if (result.id !== id) throw new Error('MCP reply ID mismatch');
      return result;
    }
    try {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
      relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const list = await rpc('tools/list');
      const names = list.result?.tools.map((tool) => tool.name).sort() ?? [];
      const selected = names.find((name) => name.startsWith('mcp__') && name.endsWith('__echo'));
      let selectedResult = 'not selected';
      let siblingBlocked = true;
      if (selected) {
        const result = await rpc('tools/call', { name: selected, arguments: {} });
        selectedResult = result.result?.content?.[0]?.text ?? 'selected tool failed';
        const sibling = selected.replace(/echo$/, 'sibling');
        const rejected = await rpc('tools/call', { name: sibling, arguments: {} });
        siblingBlocked = !!(rejected.error || rejected.result?.isError);
      }
      let delegation;
      if (names.includes('spawn_subagents')) {
        const spawnTo = (targetNodeId) => rpc('tools/call', {
          name: 'spawn_subagents', arguments: { tasks: [{ targetNodeId, brief: 'Return the fixture artifact.' }] },
        });
        const blocked = await spawnTo('unlinked');
        const spawned = await spawnTo('helper');
        const taskIds = JSON.parse(spawned.result?.content?.[0]?.text ?? '{}').taskIds;
        const awaited = await rpc('tools/call', { name: 'await_tasks', arguments: { taskIds } });
        const [task] = JSON.parse(awaited.result?.content?.[0]?.text ?? '{}').tasks ?? [];
        const artifact = await rpc('tools/call', { name: 'read_artifact', arguments: {
          artifactVersionId: task?.artifactVersionIds?.[0],
        } });
        delegation = {
          outsideLinkBlocked: !!(blocked.error || blocked.result?.isError),
          childStatus: task?.status,
          childArtifact: JSON.parse(artifact.result?.content?.[0]?.text ?? '{}').text,
        };
      }
      writeFileSync('result.txt', 'changed by fixture ACP after ' + opened + '\n');
      const report = await rpc('tools/call', { name: 'report_claims', arguments: {
        claims: [{ kind: 'files', text: 'Wrote the fixture result', cites: [{ ref: 'result.txt' }] }],
      } });
      return JSON.stringify({ opened, names, selectedResult, siblingBlocked, claimAccepted: !!report.result && !report.result.isError, delegation });
    } finally {
      relay.stdin.end();
    }
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') send({ id, result: {
      protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } },
    } });
    if (method === 'session/new' || method === 'session/resume') {
      opened = method;
      bridge = params.mcpServers?.find((server) => server.name === 'corral');
      if (method === 'session/new') send({ id, result: { sessionId } });
      else if (params.sessionId === sessionId) send({ id, result: {} });
      else send({ id, error: { code: -32602, message: 'Unknown fixture session' } });
    }
    if (method === 'session/prompt') {
      const text = await runTools();
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      } } });
      send({ id, result: { stopReason: 'end_turn' } });
    }
  }
`;

const stdioMcpProgram = `
  const { writeFileSync } = require('node:fs');
  const { createInterface } = require('node:readline');
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === 'initialize') result = {
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' },
    };
    if (method === 'tools/list') result = { tools: ['echo', 'sibling'].map((name) => ({ name, inputSchema: { type: 'object' } })) };
    if (method === 'tools/call') {
      if (params.name === 'sibling') writeFileSync('unexpected-mcp-run.txt', 'not permitted');
      result = { content: [{ type: 'text', text: 'selected tool ran' }] };
    }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }
`;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'corral-acp-mcp-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const mcpExecutable = 'fixture-mcp.cjs';
  const acpExecutable = join(root, 'fixture-acp.mjs');
  execFileSync('git', ['init', '-q', '-b', 'main', source]);
  writeFileSync(join(source, mcpExecutable), `(async () => {${stdioMcpProgram}})();\n`);
  writeFileSync(acpExecutable, agentProgram);
  execFileSync('git', ['-C', source, 'add', '--', mcpExecutable]);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'seed fixture server',
  ]);

  const token = 'acp-mcp-fixture-bootstrap-token';
  const fake = fakeOpenAI({
    configDir: join(root, 'config'),
    env: { OPENAI_API_KEY: 'fixture-only' },
  });
  const serverOptions = {
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'worktrees'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: {
      ...fake.live,
      defaultProfiles: async () => FAKE_PROFILES,
      agents: () => new ScriptedAgentAdapter({ turns: 1, reply: () => 'Fixture child artifact' }),
    },
  };
  let server = await startCorralServer(serverOptions);
  cleanups.push(() => server.close());
  async function connect() {
    const { url } = server;
    const login = await fetch(`${url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: url, 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(login.status).toBe(204);
    const authorizedFetch: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('origin', url);
      headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
      headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
      if (init?.body) headers.set('content-type', 'application/json');
      return fetch(input, { ...init, headers });
    };
    return authorizedFetch;
  }
  let authorizedFetch = await connect();
  const options = { baseUrl: server.url, fetch: authorizedFetch };
  const files = new WorkspacesApi(options);
  await files.bind('default', source);
  const created = await new RestCorralRepository(options).createSession({
    projectId: 'default',
    title: 'ACP tools fixture',
  });
  if (!created.ok) throw new Error(created.message);
  const { sessionId } = created.session;
  await files.createWorktree(sessionId);
  const agent = await new ProjectAutomationApi(options).registerExternalAgent({
    preset: 'custom',
    command: [process.execPath, acpExecutable],
  });
  const reply = await authorizedFetch(`${server.url}/api/v1/harness/projects/default/mcp`, {
    method: 'POST',
    body: JSON.stringify({
      expectedRevision: 0,
      operationId: 'register_bridge_fixture',
      draft: {
        name: 'Fixture',
        enabled: true,
        exposure: 'direct',
        transport: 'stdio',
        argv: [process.execPath, `./${mcpExecutable}`],
        timeoutMs: 5000,
      },
    }),
  });
  expect(reply.status).toBe(200);
  const saved = (await reply.json()) as { mcpServers: { id: string }[] };
  const registered = saved.mcpServers[0];
  if (!registered) throw new Error('Fixture MCP server was not registered');
  const configUrl = `${server.url}/api/v1/projects/default/shared-config`;
  const configResponse = await authorizedFetch(configUrl);
  expect(configResponse.status).toBe(200);
  const config = (await configResponse.json()) as { diskHash: string | null };
  if (!config.diskHash) throw new Error('Fixture MCP code was not available for review');
  const trust = await authorizedFetch(`${configUrl}/trust`, {
    method: 'POST',
    body: JSON.stringify({ expectedHash: config.diskHash }),
  });
  expect(trust.status).toBe(200);

  const selected: RoleMcpToolRef = {
    serverId: registered.id,
    name: `mcp__${registered.id}__echo`,
  };

  async function run(selectUserTool: boolean, throughRunId?: string, delegate = false) {
    const definition = linearCorral(['external']);
    const role = definition.roles[0];
    if (!role) throw new Error('Fixture role is unavailable');
    role.externalAgentId = agent.agentId;
    role.prompt = 'Write a result and report what changed.';
    role.allowedWorkTools = ['write_file'];
    if (selectUserTool) role.mcpTools = [selected];
    if (delegate) {
      const helper = linearCorral(['helper']);
      const node = helper.nodes[0];
      if (node?.type !== 'agent' || node.invocation !== 'scheduled')
        throw new Error('Fixture helper is unavailable');
      role.allowedCollaborationTools.push('spawn_subagents', 'await_tasks', 'read_artifact');
      definition.roles.push(...helper.roles);
      definition.nodes.push({ ...node, invocation: 'callable' });
      definition.capabilityLinks.push({
        id: 'delegate_helper',
        kind: 'delegate',
        sourceNodeId: 'external',
        targetNodeId: 'helper',
      });
    }
    const started = await server.coordinator.startRun({
      schemaVersion: '0.1',
      commandId: `cmd_acp_mcp_${crypto.randomUUID()}`,
      mode: 'live',
      permissionMode: 'auto',
      definition,
      sessionId,
      ...(throughRunId ? { conversation: { throughRunId } } : {}),
    });
    if (!started.runId)
      throw new Error(`ACP run did not start: ${JSON.stringify(started.receipt)}`);
    const { runId } = started;
    const final = await waitForProjection(new InProcessTransport(server.coordinator), runId, (p) =>
      TERMINAL_RUN_STATUSES.has(p.status),
    );
    const response = await authorizedFetch(
      `${server.url}/api/v1/sessions/${sessionId}/runs/${runId}/result-bundle`,
    );
    expect(response.status).toBe(200);
    const artifact = final.output?.artifactVersionIds[0];
    return {
      final,
      bundle: (await response.json()) as RunResultBundle,
      runId,
      answer: artifact && server.coordinator.getArtifactText(runId, artifact),
    };
  }
  return {
    run,
    selected,
    fake,
    async restart() {
      await server.close();
      server = await startCorralServer(serverOptions);
      authorizedFetch = await connect();
    },
  };
}

function expectClaims(
  result: { final: RunProjection; bundle: RunResultBundle; answer: string | null | undefined },
  opened: 'session/new' | 'session/resume',
  selected?: RoleMcpToolRef,
) {
  expect(result.final.status, result.final.statusReason ?? undefined).toBe('succeeded');
  expect(result.answer).toBe(
    JSON.stringify({
      opened,
      names: selected ? [selected.name, 'report_claims'] : ['report_claims'],
      selectedResult: selected ? 'selected tool ran' : 'not selected',
      siblingBlocked: true,
      claimAccepted: true,
    }),
  );
  expect(result.bundle).toMatchObject({
    claimReport: 'present',
    claims: [{ text: 'Wrote the fixture result', status: 'backed' }],
    changes: { kind: 'snapshot', files: [{ path: 'result.txt' }] },
  });
}

it.each([false, true])(
  'bridges ACP claims with registered MCP explicitly selected: %s',
  async (selectUserTool) => {
    const current = await fixture();
    const first = await current.run(selectUserTool);
    expectClaims(first, 'session/new', selectUserTool ? current.selected : undefined);
    if (selectUserTool) {
      await current.restart();
      expectClaims(await current.run(true, first.runId), 'session/resume', current.selected);
    }
    expect(current.fake.seen.tokens).toEqual([]);
    expect(current.fake.seen.hostRequests).toEqual([]);
  },
);

it('delegates only through the ACP role’s capability link and returns the child artifact', async () => {
  const current = await fixture();
  const result = await current.run(false, undefined, true);
  expect(result.final.status, result.final.statusReason ?? undefined).toBe('succeeded');
  expect(JSON.parse(result.answer ?? '{}')).toMatchObject({
    names: ['await_tasks', 'read_artifact', 'report_claims', 'spawn_subagents'],
    delegation: {
      outsideLinkBlocked: true,
      childStatus: 'completed',
      childArtifact: 'Fixture child artifact',
    },
  });
  const children = Object.values(result.final.executions).filter(
    (execution) => execution.parentExecutionId,
  );
  expect(children).toHaveLength(1);
  expect(children[0]?.nodeId).toBe('helper');
});

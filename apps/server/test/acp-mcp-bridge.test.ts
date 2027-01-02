import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HarnessApi,
  HttpSseTransport,
  ProjectAutomationApi,
  RestCorralRepository,
  WorkspacesApi,
} from '@corral/client';
import {
  type CreateRunRequest,
  type McpToolRef,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { InProcessTransport, type RunProjection, waitForProjection } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { agentConfig, runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import { readScreenReport } from '../src/evidence/screens.ts';
import { FAKE_PROFILES, fakeOpenAI } from '../src/testing.ts';

const agentProgram = String.raw`
  import { spawn } from 'node:child_process';
  import { readdirSync, writeFileSync } from 'node:fs';
  import { createInterface } from 'node:readline';
  const send = (value) => console.log(JSON.stringify({ jsonrpc: '2.0', ...value }));
  const sessionId = 'bridge-fixture';
  let position = 0;
  let bridge;
  let opened;
  let mode = 'default';
  const modes = { currentModeId: mode, availableModes: [{ id: mode, name: 'Default' }, { id: 'read-only', name: 'Read-only' }] };
  async function runTools(prompt) {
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
      if (names.includes('workspace_status')) {
        const status = await rpc('tools/call', { name: 'workspace_status', arguments: {} });
        const offer = await rpc('tools/call', { name: 'propose', arguments: {
          bot: { name: 'Lumi', instructions: 'Look for missing states.' },
        } });
        const other = await rpc('tools/call', { name: 'run_command', arguments: { command: 'ls' } });
        return JSON.stringify({
          names, mode, folder: readdirSync(process.cwd()), otherBlocked: !!other.error,
          status: JSON.parse(status.result.content[0].text), offer: offer.result.content[0].text,
        });
      }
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
      const delegation = await rpc('tools/call', {
        name:'spawn_subagents', arguments:{tasks:[{brief:'Return a child artifact.'}]},
      });
      const delegationBlocked = !!(delegation.error || delegation.result?.isError);
      writeFileSync('result.txt', 'changed by fixture ACP after ' + opened + '\n');
      const report = await rpc('tools/call', { name: 'report_claims', arguments: {
        claims: [{ kind: 'files', text: 'Wrote the fixture result', cites: [{ ref: 'result.txt' }] }],
      } });
      if (screenEdit && names.includes('show_screens')) {
        const submit = (screens) => rpc('tools/call', { name: 'show_screens', arguments: { screens,
          brief: { title: 'Updated title', sections: [{ blocks: [{ id: 'title', kind: 'screen', screen: 1 }] }] } } });
        const screen = {route: '/', focus: 'Heading', reason: 'Updated title', files: ['result.txt', 'unknown.txt']};
        const declined = await rpc('tools/call', { name: 'show_screens',
          arguments: { noVisibleChange: 'Only a text file changed.' } });
        await submit([{ ...screen, route: '/older' }]);
        const latest = await submit([screen, {...screen, route: '/second', files: ['unknown.txt']}]);
        const refused = await submit([{...screen, route: '//outside.invalid'}]);
        return JSON.stringify({
          observed: latest.result?.content?.some(item=>item.type==='image' && item.mimeType==='image/png' && item.data.startsWith('iVBOR')) && !latest.result?.content?.[0].text.includes('iVBOR'),
          guidance: prompt.includes('show_screens') && prompt.includes('noVisibleChange'),
          declined: !!declined.result && !declined.result.isError,
          accepted: !!latest.result && !latest.result.isError, refused: !!refused.result?.isError });
      }
      return JSON.stringify({ opened, names, selectedResult, siblingBlocked, claimAccepted: !!report.result && !report.result.isError, delegationBlocked });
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
      if (method === 'session/new') send({ id, result: { sessionId, modes } });
      else if (params.sessionId === sessionId) send({ id, result: {} });
      else send({ id, error: { code: -32602, message: 'Unknown fixture session' } });
    }
    if (method === 'session/set_mode') { mode = params.modeId; send({ id, result: {} }); }
    if (method === 'session/prompt') {
      const text = await runTools(params.prompt[0].text);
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

async function fixture(screenEdit = false, staticPage = false) {
  const root = mkdtempSync(join(tmpdir(), 'corral-acp-mcp-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const mcpExecutable = 'fixture-mcp.cjs';
  const acpExecutable = join(root, 'fixture-acp.mjs');
  execFileSync('git', ['init', '-q', '-b', 'main', source]);
  writeFileSync(join(source, mcpExecutable), `(async () => {${stdioMcpProgram}})();\n`);
  writeFileSync(acpExecutable, `const screenEdit=${screenEdit};\n${agentProgram}`);
  if (staticPage) writeFileSync(join(source, 'index.html'), '<h1>Updated title</h1>');
  execFileSync('git', [
    '-C',
    source,
    'add',
    '--',
    mcpExecutable,
    ...(staticPage ? ['index.html'] : []),
  ]);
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

  const selected: McpToolRef = {
    serverId: registered.id,
    name: `mcp__${registered.id}__echo`,
  };

  async function run(selectUserTool: boolean, throughRunId?: string) {
    const main = agentConfig({
      modelProfile: 'acp-only',
      externalAgentId: agent.agentId,
      prompt: 'Write a result and report what changed.',
      allowedWorkTools: ['write_file'],
      allowedCollaborationTools: [],
      ...(selectUserTool ? { mcpTools: [selected] } : {}),
    });
    const started = server.coordinator.startRun(
      runRequest({
        commandId: `cmd_acp_mcp_${crypto.randomUUID()}`,
        mode: 'live',
        permissionMode: 'auto',
        main,
        sessionId,
        ...(throughRunId ? { conversation: { throughRunId } } : {}),
      }),
    );
    return finish(started);
  }
  async function finish(started: { runId: string | null; receipt: unknown }) {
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
    dbPath: join(serverOptions.workspace, '.corral-state', 'corral.db'),
    run,
    finish,
    transport: new HttpSseTransport(options),
    async askAssistant(brief: string) {
      const post = async (path: string, method: string, body: unknown) => {
        const reply = await authorizedFetch(`${server.url}/api/v1${path}`, {
          method,
          body: JSON.stringify(body),
        });
        expect(reply.ok, path).toBe(true);
        return reply.json();
      };
      const model = { modelProfile: agent.agentId, externalAgent: { agentId: agent.agentId } };
      await post('/assistant', 'PUT', {
        expectedRevision: 0,
        draft: { name: 'Cori', face: 'horse', model },
      });
      const talk = await post('/sessions', 'POST', { projectId: 'assistant', title: 'Today' });
      const { runId } = await post('/runs', 'POST', {
        schemaVersion: '0.1',
        commandId: 'ask_external_assistant',
        sessionId: talk.session.sessionId,
        choice: model,
        mode: 'live',
        brief,
      });
      const final = await waitForProjection(
        new InProcessTransport(server.coordinator),
        runId,
        (p) => TERMINAL_RUN_STATUSES.has(p.status),
      );
      const artifact = final.output?.artifactVersionIds[0];
      return {
        final,
        answer: JSON.parse(
          (artifact && server.coordinator.getArtifactText(runId, artifact)) || '{}',
        ),
      };
    },
    harnesses: new HarnessApi(options),
    automation: new ProjectAutomationApi(options),
    request: {
      schemaVersion: '0.1',
      commandId: 'acp_mcp_http',
      sessionId,
      choice: { modelProfile: 'acp-only', externalAgent: { agentId: agent.agentId } },
      mode: 'live',
      permissionMode: 'auto',
      brief: 'Write a result and report what changed.',
      mcpTools: [selected],
    } satisfies CreateRunRequest,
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
  selected?: McpToolRef,
) {
  expect(result.final.status, result.final.statusReason ?? undefined).toBe('succeeded');
  expect(Object.values(result.final.executions).map((execution) => execution.purpose)).toEqual([
    'main',
  ]);
  expect(result.answer).toBe(
    JSON.stringify({
      opened,
      names: selected
        ? [selected.name, 'report_claims', 'show_screens']
        : ['report_claims', 'show_screens'],
      selectedResult: selected ? 'selected tool ran' : 'not selected',
      siblingBlocked: true,
      claimAccepted: true,
      delegationBlocked: true,
    }),
  );
  expect(result.bundle).toMatchObject({
    claimReport: 'present',
    claims: [{ text: 'Wrote the fixture result', status: 'backed' }],
    changes: { kind: 'snapshot', files: [{ path: 'result.txt' }] },
  });
}

it.skipIf(!process.env.CORRAL_BROWSER_EXECUTABLE)(
  'delivers an observed PNG through the external ACP MCP bridge without base64 in JSON text',
  async () => {
    const current = await fixture(true, true);
    const { final, answer } = await current.run(false);
    expect(final.status).toBe('succeeded');
    expect(JSON.parse(answer ?? '{}')).toMatchObject({ accepted: true, observed: true });
    expect(JSON.stringify(final)).not.toContain('iVBOR');
  },
  45000,
);

it('bridges optional ACP screen proposals and reads only the last successful private report after restart', async () => {
  vi.stubEnv('CORRAL_SCREEN_PROPOSALS', undefined);
  cleanups.push(() => {
    vi.unstubAllEnvs();
  });
  const current = await fixture(true);
  const { runId, final, answer } = await current.run(false);
  expect(final.status, final.statusReason ?? undefined).toBe('succeeded');
  expect(final.screenReportOffered).toBe(true);
  expect(JSON.parse(answer ?? '{}')).toEqual({
    guidance: true,
    observed: false,
    declined: true,
    accepted: true,
    refused: true,
  });
  vi.stubEnv('CORRAL_SCREEN_PROPOSALS', '0');
  await current.restart();
  const disabled = await current.run(false);
  const db = openDatabase(current.dbPath);
  cleanups.push(() => {
    db.close();
  });
  const changed = new Set(['result.txt']);
  expect(readScreenReport(db, disabled.runId, changed)).toEqual({
    status: 'not_offered',
    screens: [],
  });
  expect(readScreenReport(db, runId, changed)).toEqual({
    status: 'present',
    screens: [
      { route: '/', focus: 'Heading', reason: 'Updated title', files: ['result.txt'] },
      { route: '/second', focus: 'Heading', reason: 'Updated title', files: [] },
    ],
    brief: {
      title: 'Updated title',
      sections: [{ blocks: [{ id: 'title', kind: 'screen', screen: 1 }] }],
    },
  });
  const last = Object.values(final.toolCalls)
    .filter((call) => call.name === 'show_screens' && call.phase === 'finished')
    .sort((a, b) => (b.completedSeq ?? 0) - (a.completedSeq ?? 0))[0];
  if (!last) throw new Error('No completed screen report');
  db.prepare('UPDATE run_tool_args SET truncated=1 WHERE run_id=? AND tool_call_id=?').run(
    runId,
    last.toolCallId,
  );
  expect(readScreenReport(db, runId, changed)).toEqual({ status: 'unavailable', screens: [] });
  db.prepare(
    "UPDATE runs SET projection_json=json_set(projection_json,'$.toolCalls',json('{}')) WHERE id=?",
  ).run(runId);
  expect(readScreenReport(db, runId, changed)).toEqual({ status: 'missing', screens: [] });
});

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

it('checks explicit ACP MCP tools at HTTP preparation and starts only the authorized selection', async () => {
  const { transport, request, selected, finish, fake } = await fixture();
  expect(await transport.prepareRun(request)).toEqual({ ready: true, problems: [] });
  for (const invalid of [
    { ...request, choice: { modelProfile: 'model-a' } },
    { ...request, taskScope: 'review_only' as const },
    { ...request, mcpTools: [{ serverId: 'absent', name: 'mcp__absent__echo' }] },
  ]) {
    expect(await transport.prepareRun(invalid)).toMatchObject({
      ready: false,
      problems: [{ field: 'mcpTools', code: 'CAPABILITY_DENIED' }],
    });
    expect(
      await transport.startRun({ ...invalid, commandId: `cmd_${crypto.randomUUID()}` }),
    ).toMatchObject({ runId: null, receipt: { error: { code: 'CAPABILITY_DENIED' } } });
  }
  expectClaims(await finish(await transport.startRun(request)), 'session/new', selected);
  expect(fake.seen.tokens).toEqual([]);
  expect(fake.seen.hostRequests).toEqual([]);
});

it('keeps project command denials in effect when an external agent selects MCP tools', async () => {
  const { transport, request, selected, finish, harnesses, automation } = await fixture();
  const agent = await automation.registerExternalAgent({
    preset: 'custom',
    protocolPreference: 'v1',
    command: [
      process.execPath,
      new URL('../../../packages/adapter-acp/test/acp-fixture.mjs', import.meta.url).pathname,
    ],
  });
  const command = 'echo restricted';
  const profile = await harnesses.save('guarded', 0, {
    name: 'Project policy',
    policy: 'trusted-native',
    allowedTools: ['run_command', selected.name],
    mcpServerIds: [selected.serverId],
    resources: [],
    startupCommands: [],
    permissionPolicy: {
      default: 'ask',
      rules: [{ tool: 'run_command', action: 'deny', arguments: { command } }],
    },
  });
  await harnesses.setDefault(await harnesses.default('project', 'default'), {
    profileId: profile.profileId,
    revision: profile.revision,
  });
  const guarded = {
    ...request,
    choice: { ...request.choice, externalAgent: { agentId: agent.agentId } },
    brief: `@permit execute ${command}\n@say Reviewed`,
  };
  expect(await transport.prepareRun(guarded)).toEqual({ ready: true, problems: [] });
  const result = await finish(await transport.startRun(guarded));
  expect(result.final.status).toBe('succeeded');
  expect(result.answer).toContain('permission:r1;');
});

it('lets an external agent answer as the assistant with only the state of work and proposals', async () => {
  const current = await fixture();
  const { final, answer } = await current.askAssistant('What is going on?');
  expect(final.status, final.statusReason ?? undefined).toBe('succeeded');
  expect(answer).toMatchObject({
    names: ['propose', 'workspace_status'],
    mode: 'read-only',
    folder: [],
    otherBlocked: true,
    status: { waiting: { rows: [] } },
  });
  expect(answer.offer).toContain('Lumi');
});

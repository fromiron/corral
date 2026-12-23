import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, DEFAULT_GATES, InProcessTransport, waitForProjection } from '@corral/core';
import { connectExecStudio, startCorralServer } from '@corral/server';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import {
  FakeClock,
  Gate,
  runRequest,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from '../src/index.ts';
import { runReader } from '../src/observe.ts';
import { requireApproval } from './fixtures/approval.ts';

const PRIVATE = 'only the person reads this';
const cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.stubEnv('XDG_RUNTIME_DIR', '');
  vi.stubEnv('XDG_STATE_HOME', join(tmpdir(), 'corral-no-studio'));
});
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
  vi.unstubAllEnvs();
});

async function workspace(agents = new ScriptedAgentAdapter({ turns: 1 })) {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-external-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.corral-state'));
  const file = join(cwd, '.corral-state', 'corral.db');
  const db = openDatabase(file);
  cleanup.push(() => db.close());
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    store: new SqliteRunStore(db),
    agents,
  });
  const { runId } = coordinator.startRun(
    runRequest({ input: { brief: PRIVATE, criteria: ['Cite sources.'] } }),
  );
  if (!runId) throw new Error('expected a run');
  const reach = (status: string) =>
    waitForProjection(new InProcessTransport(coordinator), runId, (p) => p.status === status);
  const output: string[] = [];
  const io = (lines?: AsyncIterable<string>) => ({
    cwd,
    write: (line: string) => output.push(line),
    signal: new AbortController().signal,
    ...(lines ? { lines: () => lines } : {}),
  });
  return { cwd, file, db, runId, reach, output, io };
}

function client() {
  const queue: string[] = [];
  let wake = () => {};
  let open = true;
  return {
    send(message: Record<string, unknown>) {
      queue.push(JSON.stringify({ jsonrpc: '2.0', ...message }));
      wake();
    },
    raw(line: string) {
      queue.push(line);
      wake();
    },
    close() {
      open = false;
      wake();
    },
    async *lines() {
      while (open || queue.length) {
        const line = queue.shift();
        if (line !== undefined) yield line;
        else
          await new Promise<void>((done) => {
            wake = done;
          });
      }
    },
  };
}

it('reads runs, checks and the missing Brief with Studio closed, and changes nothing', async () => {
  const { file, db, runId, reach, output, io } = await workspace();
  await reach('succeeded');
  const tree = 'a'.repeat(40);
  db.prepare(
    `INSERT INTO verifications(id,session_id,command_id,command_json,tree,timed_out,output_tail,state,started_at,report_json)
     VALUES('v','s','c',?,?,0,?,'failed','2026',?)`,
  ).run(
    JSON.stringify({ name: 'Unit tests' }),
    tree,
    PRIVATE,
    JSON.stringify({ owner: { runId }, state: 'completed', verdict: 'fail', output: PRIVATE }),
  );
  db.pragma('wal_checkpoint(TRUNCATE)');
  const before = readFileSync(file);
  const last = () => JSON.parse(output.at(-1) ?? 'null');

  expect(await runCli(['runs', '--json'], io())).toBe(0);
  expect(last()).toEqual([
    expect.objectContaining({ runId, status: 'succeeded', needsPerson: false }),
  ]);
  expect(last()[0]).not.toHaveProperty('url');
  expect(await runCli(['runs', '--status', 'failed', '--json'], io())).toBe(0);
  expect(last()).toEqual([]);
  expect(await runCli(['status', runId, '--wait', '--json'], io())).toBe(0);
  expect(last().checks).toEqual([
    { name: 'Unit tests', state: 'completed', verdict: 'fail', tree },
  ]);
  expect(await runCli(['proof', runId], io())).toBe(1);
  expect(output.at(-1)).toBe('This run has no recorded public proof.');
  expect(await runCli(['status', 'run_absent'], io())).toBe(1);
  expect(output.at(-1)).toBe('No such run.');
  expect(await runCli(['runs', '--limit', '0'], io())).toBe(1);
  expect(output.join('\n')).not.toContain(PRIVATE);
  expect(readFileSync(file)).toEqual(before);
});

it('stops waiting when the run needs a person', async () => {
  const gate = DEFAULT_GATES['model.request'];
  DEFAULT_GATES['model.request'] = requireApproval;
  cleanup.push(() => {
    DEFAULT_GATES['model.request'] = gate;
  });
  const { runId, reach, output, io } = await workspace();
  await reach('awaiting_user');
  expect(await runCli(['status', runId, '--wait', '--json'], io())).toBe(3);
  expect(JSON.parse(output.at(-1) ?? '{}')).toMatchObject({ needsPerson: true });
});

it('serves the same reads over MCP and keeps answering while a call waits', async () => {
  const hold = new Gate();
  const { runId, reach, output, io } = await workspace(
    new ScriptedAgentAdapter({
      turns: 1,
      script: async () => {
        await hold.wait();
        return null;
      },
    }),
  );
  await reach('running');
  const mcp = client();
  const served = runCli(['mcp'], io(mcp.lines()));
  const replies = () => output.map((line) => JSON.parse(line));
  const reply = (id: number) =>
    vi.waitFor(
      () => {
        const found = replies().find((message) => message.id === id);
        if (!found) throw new Error(`no reply to ${id}`);
        return found;
      },
      { timeout: 10_000 },
    );
  const call = (id: number, name: string, args: Record<string, unknown> = {}) =>
    mcp.send({ id, method: 'tools/call', params: { name, arguments: args } });

  mcp.send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  expect((await reply(1)).result.protocolVersion).toBe('2025-06-18');
  mcp.send({ method: 'notifications/initialized' });
  mcp.send({ id: 2, method: 'tools/list' });
  const { tools } = (await reply(2)).result;
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
    'list_runs',
    'run_status',
    'run_brief',
    'start_work',
    'work_status',
    'stop_work',
    'run_checks',
  ]);
  expect(
    tools
      .filter((tool: { annotations: { readOnlyHint: boolean } }) => !tool.annotations.readOnlyHint)
      .map((tool: { name: string }) => tool.name),
  ).toEqual(['start_work', 'stop_work', 'run_checks']);

  call(3, 'run_status', { runId, waitSeconds: 50 });
  call(4, 'run_status', { runId, waitSeconds: 50 });
  mcp.send({ id: 5, method: 'ping' });
  expect((await reply(5)).result).toEqual({});
  expect(replies().some((message) => message.id === 3 || message.id === 4)).toBe(false);
  mcp.send({ method: 'notifications/cancelled', params: { requestId: 3 } });

  call(6, 'run_status', { runId: 'run_absent' });
  expect((await reply(6)).result).toEqual({
    content: [{ type: 'text', text: 'No such run.' }],
    isError: true,
  });
  call(7, 'run_status', { waitSeconds: 500 });
  expect((await reply(7)).result.isError).toBe(true);
  call(8, 'start_run');
  expect((await reply(8)).error.code).toBe(-32602);
  mcp.raw('not json');

  hold.open();
  await reach('succeeded');
  expect(JSON.parse((await reply(4)).result.content[0].text)).toMatchObject({
    runId,
    status: 'succeeded',
  });
  call(9, 'list_runs');
  expect(JSON.parse((await reply(9)).result.content[0].text)).toHaveLength(1);
  mcp.close();
  expect(await served).toBe(0);
  expect(replies().some((message) => message.id === 3)).toBe(false);
  expect(replies().some((message) => message.error?.code === -32700)).toBe(true);
  expect(output.join('\n')).not.toContain(PRIVATE);
});

it('asks an open Studio for the current Brief and keeps reading after it closes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-external-studio-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  vi.stubEnv('XDG_RUNTIME_DIR', join(cwd, 'runtime'));
  const source = join(cwd, 'source');
  const staticDir = join(cwd, 'studio');
  for (const path of [source, staticDir, join(cwd, 'runtime')]) mkdirSync(path);
  writeFileSync(join(staticDir, 'index.html'), '<head></head>');
  writeFileSync(join(source, 'a.txt'), 'one\n');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: source,
    });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'one');
  const root = join(cwd, 'workspace');
  const server = await startCorralServer({
    workspace: root,
    staticDir,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    port: 0,
  });
  let closed = false;
  const close = async () => {
    if (!closed) await server.close();
    closed = true;
  };
  try {
    const token = server.bootstrapUrl.split('#bootstrap=')[1]!;
    const { http, transport } = await connectExecStudio(server.url, token);
    const send = async (method: string, path: string, body: unknown) => {
      const response = await http.request(path, { method, body: JSON.stringify(body) });
      expect(response.ok, path).toBe(true);
      return response.json() as Promise<{ session: { sessionId: string } }>;
    };
    await send('PUT', '/projects/default/workspace', { path: source });
    const { session } = await send('POST', '/sessions', { projectId: 'default', title: PRIVATE });
    const { sessionId } = session;
    await send('POST', `/sessions/${sessionId}/worktree`, {});
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_brief',
      sessionId,
      brief: PRIVATE,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
    if (!runId) throw new Error('expected a run');
    const reader = runReader(root);
    const wait = { ms: 20_000, signal: new AbortController().signal };
    expect(await reader.status(runId, wait)).toMatchObject({
      status: 'succeeded',
      url: `${server.url}/runs/${runId}`,
    });
    const brief = await reader.brief(runId);
    expect(brief.baseTree).toBe(git('rev-parse', 'HEAD^{tree}').toString().trim());
    await close();
    const after = await reader.list();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toHaveProperty('url');
    expect(await reader.brief(runId)).toEqual(brief);
    expect(JSON.stringify([after, brief])).not.toMatch(new RegExp(`${PRIVATE}|${cwd}|${token}`));
  } finally {
    await close();
  }
}, 60_000);

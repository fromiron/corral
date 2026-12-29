import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import type { WorkSession } from '@corral/core';
import { connectExecStudio, startCorralServer } from '@corral/server';
import { Gate, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { runCli } from '../src/index.ts';
import { isProjectPath } from '../src/outside-work.ts';

const PRIVATE = 'only the person reads this';
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  vi.unstubAllEnvs();
});

async function studio(hold?: Gate) {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-outside-'));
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
    worktreeRoot: join(cwd, 'copies'),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      beforeReply: async (_turn, input) => {
        if (JSON.stringify(input).includes('hold this')) await hold?.wait();
      },
      reply: () => `Done in ${source}/a.txt, see /srv/private/notes`,
    }),
    port: 0,
  });
  let open = true;
  const close = async () => {
    if (open) await server.close();
    open = false;
  };
  cleanup.push(close);
  const token = server.bootstrapUrl.split('#bootstrap=')[1]!;
  const { http, transport } = await connectExecStudio(server.url, token);
  const send = async <T>(method: string, path: string, body?: unknown) => {
    const response = await http.request(path, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(response.ok, path).toBe(true);
    return response.json() as Promise<T>;
  };
  const { binding } = await send<{ binding: { bindingId: string; checksRevision: number } }>(
    'PUT',
    '/projects/default/workspace',
    { path: source },
  );
  const sessions = () => send<WorkSession[]>('GET', '/sessions?projectId=default');
  const ask = async (projectId = 'default') => {
    const { session } = await send<{ session: WorkSession }>('POST', '/sessions', {
      projectId,
      title: PRIVATE,
    });
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: projectId === 'default' ? 'cmd_person' : `cmd_${projectId}`,
      sessionId: session.sessionId,
      brief: PRIVATE,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
    if (!runId) throw new Error('expected a run');
    return { sessionId: session.sessionId, runId };
  };
  return { cwd, source, root, token, close, send, sessions, ask, binding };
}

async function agent(root: string, cwd: string) {
  const output: string[] = [];
  const queue: string[] = [];
  let wake = () => {};
  let open = true;
  async function* lines() {
    while (open || queue.length) {
      const line = queue.shift();
      if (line !== undefined) yield line;
      else
        await new Promise<void>((done) => {
          wake = done;
        });
    }
  }
  const served = runCli(['mcp', '--workspace', root], {
    cwd,
    write: (line) => output.push(line),
    signal: new AbortController().signal,
    lines,
  });
  cleanup.push(async () => {
    open = false;
    wake();
    await served;
  });
  let id = 0;
  const request = async (method: string, params: Record<string, unknown> = {}) => {
    const mine = ++id;
    queue.push(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }));
    wake();
    return vi.waitFor(
      () => {
        const found = output.map((line) => JSON.parse(line)).find((reply) => reply.id === mine);
        if (!found) throw new Error(`no reply to ${method}`);
        return found.result;
      },
      { timeout: 30_000 },
    );
  };
  await request('initialize', {
    protocolVersion: '2025-06-18',
    clientInfo: { name: 'claude-code', version: '1' },
  });
  const raw = (name: string, args: Record<string, unknown> = {}) =>
    request('tools/call', { name, arguments: args });
  return {
    output,
    raw,
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await raw(name, args);
      expect(result.isError, result.content[0].text).toBeUndefined();
      return JSON.parse(result.content[0].text);
    },
    async refused(name: string, args: Record<string, unknown> = {}): Promise<string> {
      const result = await raw(name, args);
      expect(result.isError).toBe(true);
      return result.content[0].text;
    },
  };
}

it('infers a Windows project only for its own folder and descendants on the same drive', () => {
  const root = 'C:\\work\\project';
  expect(isProjectPath(root, root, win32)).toBe(true);
  expect(isProjectPath(root, 'c:\\work\\project\\src', win32)).toBe(true);
  expect(isProjectPath(root, 'C:\\work', win32)).toBe(false);
  expect(isProjectPath(root, 'C:\\work\\other', win32)).toBe(false);
  expect(isProjectPath(root, 'D:\\work\\project', win32)).toBe(false);
});

it('starts work in a new copy, returns its masked answer, and keeps it readable with Studio closed', async () => {
  const s = await studio();
  const elsewhere = await agent(s.root, s.cwd);
  const mcp = await agent(s.root, s.source);
  expect(await mcp.refused('start_work', { request: 'Too early' })).toContain('Studio');
  expect(await s.sessions()).toEqual([]);
  const person = await s.ask();
  expect(await elsewhere.refused('start_work', { request: 'Nowhere' })).toContain('(default)');

  const started = await mcp.call('start_work', { request: 'Fix the parser' });
  const done = await mcp.call('work_status', { workId: started.workId, waitSeconds: 30 });
  expect(done).toMatchObject({
    workId: started.workId,
    sessionId: started.sessionId,
    status: 'succeeded',
    done: true,
    outcome: 'completed',
    needsPerson: false,
    answerCut: false,
    checks: [],
  });
  expect(done.url).toContain(`/runs/${done.runId}`);
  expect(done.answer).toContain('Done in [workspace]/a.txt, see [path]');
  const session = (await s.sessions()).find((item) => item.sessionId === started.sessionId);
  expect(session?.title).toBe('Fix the parser');
  expect(session?.entries).toMatchObject([
    { text: 'Fix the parser', state: 'started', sentFrom: 'claude-code' },
  ]);
  const { worktree } = await s.send<{ worktree: { missing: boolean } }>(
    'GET',
    `/sessions/${started.sessionId}/worktree`,
  );
  expect(worktree.missing).toBe(false);
  expect(done.branch).toEqual(expect.any(String));

  for (const id of ['cmd_person', person.runId]) {
    expect(await mcp.refused('work_status', { workId: id })).toBe('No such work.');
    expect(await mcp.refused('stop_work', { workId: id })).toBe('No such work.');
  }
  expect(await mcp.call('stop_work', { workId: started.workId })).toMatchObject({
    status: 'succeeded',
  });

  await s.close();
  expect(await mcp.refused('start_work', { request: 'Closed' })).toContain('Open Corral Studio');
  const later = await mcp.call('work_status', { workId: started.workId });
  expect(later).toMatchObject({ status: 'succeeded', answer: done.answer });
  expect(later).not.toHaveProperty('url');
  for (const hidden of [PRIVATE, s.token, s.cwd])
    expect(mcp.output.join('\n')).not.toContain(hidden);
}, 90_000);

it('queues a follow-up behind running work and stops only what it is asked to stop', async () => {
  const hold = new Gate();
  const s = await studio(hold);
  await s.ask();
  const mcp = await agent(s.root, s.source);
  const first = await mcp.call('start_work', { request: 'hold this' });
  const next = await mcp.call('start_work', { request: 'Then this', sessionId: first.sessionId });
  expect(next).toMatchObject({ sessionId: first.sessionId, status: 'queued', runId: null });
  expect(await mcp.call('stop_work', { workId: next.workId })).toMatchObject({
    status: 'removed',
    done: true,
  });
  expect(await mcp.call('work_status', { workId: first.workId })).toMatchObject({ done: false });

  await mcp.call('stop_work', { workId: first.workId });
  hold.open();
  expect(await mcp.call('work_status', { workId: first.workId, waitSeconds: 30 })).toMatchObject({
    status: 'cancelled',
    done: true,
    answer: null,
  });
}, 90_000);

it('runs every registered check once in the copy of the conversation', async () => {
  const s = await studio();
  const person = await s.ask();
  const mcp = await agent(s.root, s.source);
  const { sessionId, workId } = await mcp.call('start_work', { request: 'Fix the parser' });
  await mcp.call('work_status', { workId, waitSeconds: 30 });
  expect(await mcp.refused('run_checks', { sessionId })).toContain('no registered checks');
  await s.send('PATCH', '/projects/default/workspace', {
    expectedBindingId: s.binding.bindingId,
    expectedChecksRevision: s.binding.checksRevision,
    verifyCommands: [
      { id: 'good', name: 'Good', argv: ['node', '-e', '0'], timeoutMs: 30_000 },
      {
        id: 'bad',
        name: 'Bad',
        argv: ['node', '-e', `console.log('${PRIVATE}');process.exit(1)`],
        timeoutMs: 30_000,
      },
    ],
  });
  expect(await mcp.refused('run_checks', { sessionId: person.sessionId })).toContain(
    'working copy',
  );
  const ran = await mcp.call('run_checks', { sessionId, waitSeconds: 50 });
  expect(ran).toMatchObject({
    done: true,
    checks: [
      { name: 'Good', state: 'completed', verdict: 'pass' },
      { name: 'Bad', state: 'completed', verdict: 'fail' },
    ],
  });
  expect(await mcp.call('run_checks', { sessionId, checkRunId: ran.checkRunId })).toEqual(ran);
  expect(await s.send<unknown[]>('GET', `/sessions/${sessionId}/verifications`)).toHaveLength(2);
  expect(mcp.output.join('\n')).not.toContain(PRIVATE);
}, 120_000);

it('keeps one conversation per command and none for a folder without Git', async () => {
  const s = await studio();
  await s.ask();
  const work = { commandId: 'outside_once', client: 'codex', text: 'Once', projectId: 'default' };
  const first = await s.send<{ sessionId: string }>('POST', '/outside-work', work);
  expect(await s.send('POST', '/outside-work', work)).toEqual(first);
  const saved = (await s.sessions()).filter((item) => item.sessionId === first.sessionId);
  expect(saved.flatMap((item) => item.entries)).toHaveLength(1);

  const { project } = await s.send<{ project: { projectId: string } }>('POST', '/projects', {
    name: 'Notes',
  });
  const { projectId } = project;
  const plain = join(s.cwd, 'plain');
  mkdirSync(plain);
  await s.send('PUT', `/projects/${projectId}/workspace`, { path: plain });
  await s.ask(projectId);
  const mcp = await agent(s.root, plain);
  expect(await mcp.refused('start_work', { request: 'Write a note' })).toContain('Git');
  expect(await s.send<unknown[]>('GET', `/sessions?projectId=${projectId}`)).toHaveLength(1);
}, 90_000);

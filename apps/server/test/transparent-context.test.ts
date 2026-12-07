import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, RestCorralRepository } from '@corral/client';
import {
  type AgentStartInput,
  CONTEXT_PIN_MAX_BYTES,
  ComparisonSearch,
  type TextAttachment,
} from '@corral/contracts';
import { waitForProjection } from '@corral/core';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { searchComparison } from '../src/files/comparison-search.ts';
import { type CorralServer, startCorralServer } from '../src/index.ts';
import type { GhRunner } from '../src/pull-requests/gh.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function gitRepo(origin?: string) {
  const dir = tempDir('corral-context-repo-');
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
    })
      .toString()
      .trim();
  run('init', '-q', '-b', 'main');
  if (origin) run('remote', 'add', 'origin', origin);
  return { dir, run };
}

async function setup(options: { gh?: GhRunner } = {}) {
  const root = tempDir('corral-transparent-context-');
  const token = 'test-transparent-context-0123456789abcdef';
  const inputs: AgentStartInput[] = [];
  const server: CorralServer = await startCorralServer({
    workspace: join(root, 'workspace'),
    worktreeRoot: join(root, 'copies'),
    port: 0,
    bootstrapToken: token,
    ...(options.gh ? { gh: options.gh } : {}),
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) => {
        inputs.push(input);
        return 'Done.';
      },
    }),
  });
  cleanup.push(() => server.close());
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token }),
  });
  const headers = {
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    origin: server.url,
  };
  const call: typeof fetch = (input, init = {}) => {
    const merged = new Headers(init.headers);
    for (const [key, value] of Object.entries(headers)) merged.set(key, value);
    if (init.body) merged.set('content-type', 'application/json');
    return fetch(input, { ...init, headers: merged });
  };
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await call(`${server.url}/api/v1${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const repository = new RestCorralRepository({ baseUrl: server.url, fetch: call });
  const transport = new HttpSseTransport({ baseUrl: server.url, fetch: call });
  const session = async (title: string, projectId = 'default') => {
    const created = await repository.createSession({ projectId, title });
    if (!created.ok) throw new Error(created.message);
    return created.session.sessionId;
  };
  const turn = async (sessionId: string, commandId: string, brief: string) => {
    const started = await transport.startAuto({
      commandId,
      sessionId,
      brief,
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
    });
    await waitForProjection(transport, started.runId ?? '', (p) => p.status === 'succeeded');
    return started.runId ?? '';
  };
  const pin = (sessionId: string, body: unknown) =>
    send('POST', `/sessions/${sessionId}/context-pin`, body);
  return { server, send, repository, transport, session, turn, pin, inputs };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('pinned conversation references (features/transparent-context.md 고정 참조)', () => {
  it('pins a same-project conversation at its revision and leaves an earlier pin as it was', async () => {
    const s = await setup();
    const source = await s.session('Schema notes');
    const asker = await s.session('Asker');
    await s.turn(source, 'cmd_t1', 'Which index for one writer? token=abcdefgh12345678');
    const first = await s.pin(asker, { kind: 'thread', sessionId: source });
    expect(first.status).toBe(200);
    const pinned = first.body.attachment as TextAttachment;
    expect(pinned.provenance).toMatchObject({
      kind: 'thread',
      projectId: 'default',
      sessionId: source,
      turns: 1,
      truncated: false,
    });
    expect(pinned.text).toContain('Which index for one writer?');
    expect(pinned.text).not.toContain('abcdefgh12345678');
    expect(pinned.sha256).toBe(sha256(pinned.text));

    await s.turn(source, 'cmd_t2', 'And for many writers?');
    const again = (await s.pin(asker, { kind: 'thread', sessionId: source })).body
      .attachment as TextAttachment;
    expect(again.provenance).toMatchObject({ kind: 'thread', turns: 2 });
    expect(again.sha256).not.toBe(pinned.sha256);
    expect(pinned.text).not.toContain('many writers');
  });

  it('cuts long turns, stays under its byte cap and says it was truncated', async () => {
    const s = await setup();
    const source = await s.session('Long');
    const asker = await s.session('Asker');
    await s.turn(source, 'cmd_long', `긴 요청 ${'가'.repeat(5_000)}`);
    const pinned = (await s.pin(asker, { kind: 'thread', sessionId: source })).body
      .attachment as TextAttachment;
    expect(pinned.provenance).toMatchObject({ kind: 'thread', truncated: true });
    expect(pinned.bytes).toBeLessThanOrEqual(CONTEXT_PIN_MAX_BYTES);
  });

  it('refuses itself, another project, a missing conversation and malformed targets', async () => {
    const s = await setup();
    const asker = await s.session('Asker');
    const project = await s.repository.createProject({ name: 'Elsewhere' });
    if (!project.ok) throw new Error('project');
    const foreign = await s.session('Foreign', project.project.projectId);
    const refused = async (body: unknown) => {
      const response = await s.pin(asker, body);
      return [response.status, response.body.error?.code];
    };
    expect(await refused({ kind: 'thread', sessionId: asker })).toEqual([403, 'CAPABILITY_DENIED']);
    expect(await refused({ kind: 'thread', sessionId: foreign })).toEqual([
      403,
      'CAPABILITY_DENIED',
    ]);
    expect(await refused({ kind: 'thread', sessionId: 'session_missing' })).toEqual([
      404,
      'TARGET_NOT_FOUND',
    ]);
    for (const body of [
      { kind: 'thread', sessionId: '../session_x' },
      { kind: 'thread', sessionId: 'a/b' },
      { kind: 'thread', sessionId: asker, path: '/etc/passwd' },
      { kind: 'pull_request', number: 0 },
      { kind: 'pull_request', number: '12' },
      { kind: 'file', path: 'x' },
    ])
      expect((await refused(body))[0]).toBe(400);
    expect((await s.pin('session_missing', { kind: 'thread', sessionId: asker })).status).toBe(404);
  });
});

describe('pinned pull request references (features/transparent-context.md 고정 참조)', () => {
  const headSha = 'a'.repeat(40);
  const linked = async (gh: GhRunner, origin?: string) => {
    const s = await setup({ gh });
    const { dir, run } = gitRepo(origin);
    writeFileSync(join(dir, 'README.md'), 'hello\n');
    run('add', '.');
    run('commit', '-q', '-m', 'first');
    expect((await s.send('PUT', '/projects/default/workspace', { path: dir })).status).toBe(201);
    return { s, asker: await s.session('Asker') };
  };

  it('reads the PR once, pins its head and base, and truncates a long body', async () => {
    const calls: string[][] = [];
    const { s, asker } = await linked(async (args) => {
      calls.push(args);
      return {
        code: 0,
        stdout: JSON.stringify({
          number: 12,
          title: 'Add index',
          state: 'OPEN',
          isDraft: false,
          body: `본문 ${'x'.repeat(30_000)}`,
          url: 'https://github.com/o/r/pull/12',
          baseRefName: 'main',
          headRefName: 'feature',
          headRefOid: headSha,
          files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
        }),
      };
    }, 'https://github.com/o/r.git');
    const pinned = await s.pin(asker, { kind: 'pull_request', number: 12 });
    expect(pinned.status).toBe(200);
    const attachment = pinned.body.attachment as TextAttachment;
    expect(attachment.provenance).toMatchObject({
      kind: 'pull_request',
      repository: 'o/r',
      number: 12,
      headSha,
      baseRefName: 'main',
      truncated: true,
    });
    expect(attachment.text).toContain('src/a.ts');
    expect(attachment.bytes).toBeLessThanOrEqual(CONTEXT_PIN_MAX_BYTES);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 5)).toEqual(['pr', 'view', '12', '--repo', 'o/r']);
  });

  it('refuses a folder without a GitHub origin and a PR GitHub does not have', async () => {
    const notGithub = await linked(async () => ({ code: 0, stdout: '{}' }));
    const refused = await notGithub.s.pin(notGithub.asker, { kind: 'pull_request', number: 3 });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'CAPABILITY_DENIED']);

    const missing = await linked(
      async () => ({ code: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a PullRequest' }),
      'git@github.com:o/r.git',
    );
    const absent = await missing.s.pin(missing.asker, { kind: 'pull_request', number: 99 });
    expect([absent.status, absent.body.error.code]).toEqual([404, 'TARGET_NOT_FOUND']);
  });
});

describe('side question (features/transparent-context.md 곁질문)', () => {
  it('answers from the ended turns and stays out of the run list', async () => {
    const s = await setup();
    const sessionId = await s.session('Aside');
    const first = await s.turn(sessionId, 'cmd_first', 'Plan the schema');
    const asked = await s.send('POST', '/runs/explain', {
      commandId: 'cmd_aside_1',
      sessionId,
      question: 'What did we decide?',
      modelProfile: 'model-a',
      mode: 'mock',
      aside: true,
    });
    expect(asked.status).toBe(201);
    const runId = asked.body.runId as string;
    await waitForProjection(s.transport, runId, (p) => p.status === 'succeeded');
    const seen = s.inputs.at(-1);
    expect(seen?.conversation?.turns.map((turn) => turn.runId)).toEqual([first]);
    expect(seen?.role.allowedWorkTools).toEqual([]);
    expect((await s.transport.listRuns()).map((run) => run.runId)).toEqual([first]);
    expect((await s.transport.getRunDefinition(runId))?.id).toMatch(/^aside_/);

    const withResult = await s.send('POST', '/runs/explain', {
      commandId: 'cmd_aside_2',
      sessionId,
      question: 'Why?',
      modelProfile: 'model-a',
      mode: 'mock',
      aside: true,
      startFrom: { runId: first, artifactVersionId: 'artifact_x' },
    });
    expect([withResult.status, withResult.body.error.code]).toEqual([400, 'SCHEMA_INVALID']);
  });
});

describe('comparison search (features/transparent-context.md 비교 검색)', () => {
  function comparison() {
    const { dir, run } = gitRepo();
    writeFileSync(join(dir, 'kept.txt'), 'needle in an unchanged file\n');
    writeFileSync(join(dir, 'a.txt'), 'first line\nold needle here\n');
    writeFileSync(join(dir, 'gone.txt'), 'needle that is removed\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    const from = run('rev-parse', 'HEAD^{tree}');
    writeFileSync(join(dir, 'a.txt'), 'first line\nNEW Needle here, api_key = "needle-value"\n');
    rmSync(join(dir, 'gone.txt'));
    writeFileSync(join(dir, '.env'), 'NEEDLE=1\n');
    writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 110, 101, 101, 100, 108, 101]));
    writeFileSync(join(dir, 'big.txt'), `needle\n${'x'.repeat(600 * 1024)}\n`);
    symlinkSync('a.txt', join(dir, 'link.txt'));
    writeFileSync(join(dir, 'many.txt'), 'needle\n'.repeat(250));
    run('add', '.');
    run('commit', '-q', '-m', 'head');
    return { dir, from, to: run('rev-parse', 'HEAD^{tree}') };
  }
  const input = (from: string, to: string, query: string, caseSensitive = false) =>
    ComparisonSearch.parse({ from, to, query, caseSensitive });

  it('reads only the changed files, skips secrets, binaries, links and large files, and caps matches', async () => {
    const { dir, from, to } = comparison();
    const result = await searchComparison(
      dir,
      input(from, to, 'needle'),
      new AbortController().signal,
    );
    expect(result.totalFiles).toBe(7);
    expect(result.matches.some((match) => match.path === 'kept.txt')).toBe(false);
    for (const skipped of ['.env', 'blob.bin', 'big.txt', 'link.txt'])
      expect(result.matches.some((match) => match.path === skipped)).toBe(false);
    expect(result.skippedFiles).toBe(4);
    expect(
      result.matches
        .filter((match) => match.path !== 'many.txt')
        .map((match) => [match.path, match.side, match.line, match.column, match.length]),
    ).toEqual([
      ['a.txt', 'base', 2, 5, 6],
      ['a.txt', 'head', 2, 5, 6],
      ['a.txt', 'head', 2, 29, 6],
      ['gone.txt', 'base', 1, 1, 6],
    ]);
    expect(result.matches[0]?.preview).toBe('old needle here');
    expect(result.matches[1]?.preview).toBe('NEW Needle here, [credential redacted]');
    expect(result.searchedFiles).toBe(3);
    expect(result.matches).toHaveLength(200);
    expect(result.truncated).toBe(true);

    const exact = await searchComparison(
      dir,
      input(from, to, 'Needle', true),
      new AbortController().signal,
    );
    expect(exact.matches.map((match) => [match.path, match.side])).toEqual([['a.txt', 'head']]);
    expect(exact.truncated).toBe(false);
  });

  it('stops when the request is dropped', async () => {
    const { dir, from, to } = comparison();
    const dropped = new AbortController();
    dropped.abort();
    await expect(
      searchComparison(dir, input(from, to, 'needle'), dropped.signal),
    ).rejects.toThrow();
  });

  it('refuses malformed comparisons and a conversation without a working copy', async () => {
    const s = await setup();
    const sessionId = await s.session('Review');
    const tree = 'b'.repeat(40);
    for (const body of [
      { from: 'HEAD', to: tree, query: 'x' },
      { from: tree, to: tree, query: '' },
      { from: tree, to: tree, query: 'a\nb' },
      { from: tree, to: tree, query: 'x'.repeat(201) },
      { from: tree, to: tree, query: 'x', path: '../etc' },
    ])
      expect((await s.send('POST', `/sessions/${sessionId}/review/search`, body)).status).toBe(400);
    const none = await s.send('POST', `/sessions/${sessionId}/review/search`, {
      from: tree,
      to: tree,
      query: 'x',
    });
    expect([none.status, none.body.error.code]).toEqual([404, 'TARGET_NOT_FOUND']);
  });
});

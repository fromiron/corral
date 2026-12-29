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
import { type RunSummary, type WorkSession, waitForProjection } from '@corral/core';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type ContextPinDeps, pinContext } from '../src/context-pins.ts';
import { searchComparison } from '../src/files/comparison-search.ts';
import { type CorralServer, startCorralServer } from '../src/index.ts';
import type { GhResult, GhRunner } from '../src/pull-requests/gh.ts';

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

const observed = '2026-12-07T08:00:00Z';
const connection = <T>(nodes: T[], totalCount = nodes.length) => ({ totalCount, nodes });
const issue = {
  __typename: 'Issue',
  number: 12,
  title: 'Track index',
  state: 'OPEN',
  updatedAt: observed,
  body: 'Issue description',
  labels: connection([{ name: 'database' }]),
  comments: connection([{ body: 'Latest reply' }]),
};
const pull = {
  ...issue,
  __typename: 'PullRequest',
  prState: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'feature',
  headRefOid: 'a'.repeat(40),
  files: connection([{ path: 'src/a.ts', additions: 3, deletions: 1 }]),
};
const graphql = (item: unknown, errors?: unknown[]) =>
  JSON.stringify({ data: { repository: { issueOrPullRequest: item } }, ...(errors && { errors }) });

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
    const started = await transport.startRun({
      schemaVersion: '0.1',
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
const wellFormed = (text: string | undefined) =>
  text !== undefined &&
  !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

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

  it('lists the conversations to pin by title only, without their entries', async () => {
    const s = await setup();
    const source = await s.session('Schema notes /home/person/keys token=abcdefgh12345678');
    await s.turn(source, 'cmd_titles', 'A long request body that stays on the server');
    const listed = await s.send('GET', '/sessions?projectId=default&view=titles');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      {
        sessionId: source,
        title: 'Schema notes [path] [credential redacted]',
        archivedAt: null,
        meeting: false,
      },
    ]);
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

describe('pinning without a server (features/transparent-context.md 고정 참조)', () => {
  const at = '2026-12-07T00:00:00.000Z';
  const conversation = (over: Partial<WorkSession>): WorkSession => ({
    sessionId: 'session_source',
    projectId: 'default',
    choice: null,
    title: 'Source',
    objective: '',
    pinned: false,
    revision: 3,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    autoStart: false,
    entries: [],
    ...over,
  });
  const run = (index: number, status: RunSummary['status'] = 'succeeded'): RunSummary => ({
    runId: `run_${String(index).padStart(2, '0')}`,
    status,
    requestId: 'request_' + index,
    round: 1,
    startedAt: `2026-12-07T00:00:${String(index).padStart(2, '0')}.000Z`,
    projectId: 'default',
    sessionId: 'session_source',
  });
  const deps = (
    sessions: WorkSession[],
    over: Partial<ContextPinDeps> = {},
  ): ContextPinDeps & { read: string[] } => {
    const read: string[] = [];
    return {
      read,
      session: async (id) => sessions.find((session) => session.sessionId === id) ?? null,
      runs: () => [],
      turn: (runId) => {
        read.push(runId);
        return { request: `asked in ${runId}`, answer: `answered in ${runId}` };
      },
      folders: async () => ({ repository: null, roots: ['/home/person/work'] }),
      gh: async () => ({ code: 1, stdout: '' }),
      now: () => at,
      ...over,
    };
  };
  const asker = conversation({ sessionId: 'session_asker', title: 'Asker' });

  it('reads only the newest turns it keeps and names the last ended run', async () => {
    const runs = [...Array.from({ length: 10 }, (_, i) => run(i + 1)), run(11, 'running')];
    const d = deps([asker, conversation({})], { runs: () => runs });
    const pinned = await pinContext(d, 'session_asker', {
      kind: 'thread',
      sessionId: 'session_source',
    });
    if (!pinned.ok) throw new Error(pinned.message);
    expect(d.read).toEqual(runs.slice(2, 10).map((r) => r.runId));
    expect(pinned.attachment.provenance).toMatchObject({
      kind: 'thread',
      turns: 8,
      truncated: true,
      throughRunId: 'run_10',
    });
  });

  it('points at the request that began the last turn, not a later steer', async () => {
    const entry = (entryId: string, intent: 'next' | 'steer') => ({
      entryId,
      intent,
      text: entryId,
      createdAt: at,
      state: 'accepted',
      runId: 'run_01',
      executionId: null,
      detail: null,
    });
    const source = conversation({
      entries: [entry('entry_request', 'next'), entry('entry_steer', 'steer')],
    } as Partial<WorkSession>);
    const pinned = await pinContext(
      deps([asker, source], { runs: () => [run(1)] }),
      'session_asker',
      {
        kind: 'thread',
        sessionId: 'session_source',
      },
    );
    if (!pinned.ok) throw new Error(pinned.message);
    expect(pinned.attachment.provenance).toMatchObject({ throughEntryId: 'entry_request' });
  });

  it('cuts on whole characters and masks the title it is named after', async () => {
    const source = conversation({
      title: `Deploy token=abcdefgh12345678 from /home/person/secret ${'😀'.repeat(80)}`,
    });
    const pinned = await pinContext(
      deps([asker, source], {
        runs: () => [run(1)],
        turn: () => ({ request: `${'a'.repeat(1_999)}${'😀'.repeat(5)}`, answer: null }),
      }),
      'session_asker',
      { kind: 'thread', sessionId: 'session_source' },
    );
    if (!pinned.ok) throw new Error(pinned.message);
    expect(wellFormed(pinned.attachment.text)).toBe(true);
    expect(wellFormed(pinned.attachment.name)).toBe(true);
    expect(pinned.attachment.name).not.toContain('abcdefgh12345678');
    expect(pinned.attachment.name).not.toContain('/home/person');
  });

  it('masks a pull request’s title, description and paths, and says when a field was cut', async () => {
    const dir = gitRepo('https://github.com/o/r.git').dir;
    const pinned = await pinContext(
      deps([asker], {
        folders: async () => ({ repository: dir, roots: [dir] }),
        gh: async () => ({
          code: 0,
          stdout: graphql({
            ...pull,
            number: 7,
            title: `Fix token=abcdefgh12345678 ${'t'.repeat(400)}`,
            isDraft: false,
            body: 'See /Users/person/notes.txt and api_key=supersecretvalue1',
            baseRefName: 'release/token=abcdefgh87654321',
            headRefName: 'feature',
            headRefOid: 'c'.repeat(40),
            files: connection([
              { path: 'keys/sk-abcdefghijklmnop.txt', additions: 1, deletions: 0 },
            ]),
          }),
        }),
      }),
      'session_asker',
      { kind: 'pull_request', number: 7 },
    );
    if (!pinned.ok) throw new Error(pinned.message);
    for (const secret of [
      'abcdefgh12345678',
      '/Users/person',
      'supersecretvalue1',
      'sk-abcdefghij',
      'abcdefgh87654321',
    ])
      expect(pinned.attachment.text).not.toContain(secret);
    expect(pinned.attachment.provenance).toMatchObject({
      baseRefName: 'release/[credential redacted]',
      truncated: true,
    });
  });
});

describe('pinned GitHub references (features/transparent-context.md 고정 참조)', () => {
  const linked = async (gh: GhRunner, origin?: string) => {
    const s = await setup({ gh });
    const { dir, run } = gitRepo(origin);
    writeFileSync(join(dir, 'README.md'), 'hello\n');
    run('add', '.');
    run('commit', '-q', '-m', 'first');
    expect((await s.send('PUT', '/projects/default/workspace', { path: dir })).status).toBe(201);
    return { s, asker: await s.session('Asker') };
  };

  it('lists recent issues and PRs together and filters the bounded local list by number or title', async () => {
    const calls: string[][] = [];
    const { s, asker } = await linked(async (args) => {
      calls.push([...args]);
      return {
        code: 0,
        stdout: JSON.stringify([
          { number: 34, title: 'Fix Display', pull_request: {} },
          { number: 7, title: 'Display report' },
          { number: 19, title: 'Other' },
        ]),
      };
    }, 'https://github.com/example/project.git');
    const path = '/sessions/' + asker + '/github-candidates';
    const all = await s.send('GET', path);
    expect(all.status).toBe(200);
    expect(all.body.items).toEqual([
      { kind: 'pull_request', number: 34, title: 'Fix Display' },
      { kind: 'issue', number: 7, title: 'Display report' },
      { kind: 'issue', number: 19, title: 'Other' },
    ]);
    expect((await s.send('GET', path + '?q=DISPLAY')).body.items).toEqual(
      all.body.items.slice(0, 2),
    );
    expect((await s.send('GET', path + '?q=34')).body.items).toEqual(all.body.items.slice(0, 1));
    expect(calls).toHaveLength(3);
    expect(
      calls.every((args) => args.join(' ').includes('per_page=30') && !args.includes('DISPLAY')),
    ).toBe(true);
  });
  it.each([
    ['github_number', issue, 'issue'],
    ['github_number', pull, 'pull_request'],
    ['issue', issue, 'issue'],
    ['pull_request', pull, 'pull_request'],
  ] as const)('pins %s from a GraphQL target in one read', async (kind, item, resolved) => {
    const calls: string[][] = [];
    const { s, asker } = await linked(async (args) => {
      calls.push(args);
      return { code: 0, stdout: graphql(item) };
    }, 'https://github.com/o/r.git');
    const pinned = await s.pin(asker, { kind, number: 12 });
    expect(pinned.status).toBe(200);
    const attachment = pinned.body.attachment as TextAttachment;
    expect(attachment.provenance).toMatchObject({
      kind: resolved,
      repository: 'o/r',
      number: 12,
      observedAt: expect.any(String),
      truncated: false,
      ...(resolved === 'issue'
        ? { updatedAt: observed, state: 'OPEN' }
        : { headSha: pull.headRefOid, baseRefName: 'main' }),
    });
    expect(attachment.text).toContain('Latest reply');
    expect(attachment.text).toContain('database');
    if (resolved === 'pull_request') expect(attachment.text).toContain('src/a.ts');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 2)).toEqual(['api', 'graphql']);
    expect(calls[0]).toEqual(expect.arrayContaining(['owner=o', 'name=r', 'number=12']));
    const query = calls[0]?.join(' ');
    expect(query).toMatch(/issueOrPullRequest\(number:\s*\$number\)/);
    expect(query).toContain('__typename');
    expect(query).toMatch(/comments\(last:\s*10\)/);
  });

  it.each([
    { ...issue, labels: null },
    { ...pull, files: null, labels: null },
    { ...pull, files: { totalCount: 2, nodes: [null, ...pull.files.nodes] } },
  ])('retains available GitHub data when a connection is incomplete', async (item) => {
    const { s, asker } = await linked(
      async () => ({ code: 0, stdout: graphql(item) }),
      'https://github.com/o/r.git',
    );
    const result = await s.pin(asker, { kind: 'github_number', number: 12 });
    expect(result.status).toBe(200);
    expect(result.body.attachment.provenance.truncated).toBe(true);
    expect(result.body.attachment.text).toContain('Latest reply');
  });

  it('redacts each issue field before measuring, clipping and hashing the captured text', async () => {
    const hidden = 'sk-abcdefghijklmnopqrstuv';
    const privatePath = '/Users/private/notes.txt';
    const secret = `${hidden} ${privatePath}`;
    const item = {
      ...issue,
      title: `Repair ${secret}`,
      labels: connection([{ name: `Label ${secret}` }]),
      body: `Body ${secret} token=${'s'.repeat(CONTEXT_PIN_MAX_BYTES)} retained`,
      comments: connection([{ body: `Comment ${secret}` }]),
    };
    const { s, asker } = await linked(
      async () => ({ code: 0, stdout: graphql(item) }),
      'git@github.com:o/r.git',
    );
    const pin = async () => {
      const response = await s.pin(asker, { kind: 'github_number', number: 12 });
      expect(response.status).toBe(200);
      return response.body.attachment as TextAttachment;
    };
    const short = await pin();
    expect(short.provenance).toMatchObject({ truncated: false });
    expect(short.name).toContain('Repair [redacted] [path]');
    for (const field of ['Repair', 'Label', 'Body', 'Comment'])
      expect(short.text).toContain(`${field} [redacted] [path]`);
    expect(short.text).toContain('retained');
    expect(JSON.stringify(short)).not.toContain(hidden);
    expect(JSON.stringify(short)).not.toContain(privatePath);
    item.comments.nodes.push({ body: '🦊'.repeat(10_000) });
    item.comments.totalCount++;
    const long = await pin();
    expect(long.provenance).toMatchObject({ truncated: true });
    expect(long.bytes).toBeLessThanOrEqual(CONTEXT_PIN_MAX_BYTES);
    expect(long.bytes).toBeGreaterThan(CONTEXT_PIN_MAX_BYTES - 8);
    expect(long.bytes).toBe(Buffer.byteLength(long.text));
    expect(long.text).not.toContain('�');
    expect(wellFormed(long.text)).toBe(true);
    expect(long.sha256).toBe(createHash('sha256').update(long.text).digest('hex'));
  });

  it('marks omitted comments even when all ten returned comments fit', async () => {
    const comments = connection(
      Array.from({ length: 10 }, (_, i) => ({ body: `reply-[${i + 2}]` })),
      11,
    );
    const { s, asker } = await linked(
      async () => ({ code: 0, stdout: graphql({ ...issue, comments }) }),
      'git@github.com:o/r.git',
    );
    const pin = () => s.pin(asker, { kind: 'issue', number: 12 });
    const result = await pin();
    expect(result.status).toBe(200);
    expect(result.body.attachment.provenance.truncated).toBe(true);
    for (const { body } of comments.nodes) expect(result.body.attachment.text).toContain(body);
    comments.totalCount = 10;
    expect((await pin()).body.attachment.provenance.truncated).toBe(false);
  });

  it('refuses explicit kind mismatches and distinguishes read failures from a missing number', async () => {
    let result: GhResult = { code: 0, stdout: graphql(pull) };
    const { s, asker } = await linked(async () => result, 'git@github.com:o/r.git');
    const pin = (kind = 'github_number') => s.pin(asker, { kind, number: 12 });
    const denied = async (reason: string, kind?: string) => {
      const refused = await pin(kind);
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatchObject({ code: 'CAPABILITY_DENIED', reason });
    };
    await denied('is_pull_request', 'issue');
    result.stdout = graphql(issue);
    await denied('is_issue', 'pull_request');
    const missing = { type: 'NOT_FOUND', path: ['repository', 'issueOrPullRequest'] };
    for (const response of [
      { code: 0, stdout: graphql(null) },
      { code: 1, stdout: graphql(null, [missing]) },
    ]) {
      result = response;
      const absent = await pin();
      expect([absent.status, absent.body.error.code]).toEqual([404, 'TARGET_NOT_FOUND']);
    }
    for (const [failure, reason] of [
      [{ code: 'missing', stdout: '' }, 'gh_missing'],
      [{ code: 'timeout', stdout: graphql(null), stderr: 'HTTP 404' }, 'timeout'],
      [{ code: 4, stdout: '' }, 'gh_signed_out'],
      [{ code: 1, stdout: '', stderr: 'gh: Bad credentials (HTTP 401)' }, 'gh_signed_out'],
      [{ code: 1, stdout: '', stderr: 'HTTP 403: API rate limit exceeded' }, 'rate_limited'],
      [{ code: 1, stdout: graphql(null, [missing, { type: 'RATE_LIMITED' }]) }, 'rate_limited'],
      [{ code: 1, stdout: '', stderr: 'HTTP 404' }, 'read_failed'],
      [{ code: 0, stdout: '{"data":{"repository":null}}' }, 'read_failed'],
      [{ code: 0, stdout: graphql({ ...issue, updatedAt: 'bad date' }) }, 'read_failed'],
      [{ code: 0, stdout: graphql(null, [{ type: 'FORBIDDEN' }]) }, 'read_failed'],
    ] as const) {
      result = failure;
      await denied(reason);
    }
    const local = await linked(async () => {
      throw new Error('unexpected gh call');
    });
    const refused = await local.s.pin(local.asker, { kind: 'github_number', number: 12 });
    expect(refused.body.error).toMatchObject({ code: 'CAPABILITY_DENIED', reason: 'not_github' });
  });

  it('keeps the explicit PR body limit after resolving by number', async () => {
    const { s, asker } = await linked(
      async () => ({
        code: 0,
        stdout: graphql({ ...pull, body: 'x'.repeat(30_000) }),
      }),
      'git@github.com:o/r.git',
    );
    const pinned = await s.pin(asker, { kind: 'pull_request', number: 12 });
    expect(pinned.status).toBe(200);
    expect(pinned.body.attachment.text).toContain('src/a.ts');
    expect(pinned.body.attachment.bytes).toBeLessThanOrEqual(CONTEXT_PIN_MAX_BYTES);
    expect(pinned.body.attachment.provenance.truncated).toBe(true);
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
    expect(seen?.agent.allowedWorkTools).toEqual([]);
    expect((await s.transport.listRuns()).map((run) => run.runId)).toEqual([first]);
    expect((await s.transport.getRunSnapshot(runId))?.aside).toBe(true);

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

  it('answers a resend with the first start even after another turn ended', async () => {
    const s = await setup();
    const sessionId = await s.session('Aside resend');
    await s.turn(sessionId, 'cmd_before', 'Plan the schema');
    const body = {
      commandId: 'cmd_aside_resend',
      sessionId,
      question: 'What did we decide?',
      modelProfile: 'model-a',
      mode: 'mock',
      aside: true,
    };
    const first = await s.send('POST', '/runs/explain', body);
    expect(first.status).toBe(201);
    await waitForProjection(s.transport, first.body.runId, (p) => p.status === 'succeeded');
    await s.turn(sessionId, 'cmd_after', 'Add an index');
    const again = await s.send('POST', '/runs/explain', body);
    expect([again.status, again.body.runId]).toEqual([200, first.body.runId]);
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
    expect(result.matches.slice(0, 3).map((match) => match.highlight)).toEqual([
      { start: 4, length: 6 },
      { start: 4, length: 6 },
      null,
    ]);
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

  it('counts shared blobs per path and respects the byte limit between the two sides', async () => {
    const { dir, run } = gitRepo();
    const size = 512 * 1024;
    const write = (side: string) => {
      for (let i = 0; i < 9; i++) {
        const text = `needle ${side}\n${'b'.repeat(40)} blob 17\n\uFEFF😀`;
        const padded = text + 'x'.repeat(size - Buffer.byteLength(text));
        writeFileSync(join(dir, `${i}.txt`), i === 0 && side === 'base' ? '' : padded);
      }
      run('add', '.');
      return run('write-tree');
    };
    const from = write('base');
    const to = write('head');
    const result = await searchComparison(
      dir,
      input(from, to, 'needle'),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      truncated: true,
      totalFiles: 9,
      searchedFiles: 9,
      skippedFiles: 0,
    });
    expect(result.matches).toHaveLength(16);
    expect(result.matches.at(-1)).toMatchObject({
      path: '8.txt',
      side: 'base',
      preview: 'needle base',
    });
  });

  it('masks the whole line before cutting its preview, and marks hits within that preview', async () => {
    const { dir, run } = gitRepo();
    writeFileSync(join(dir, 'a.txt'), 'start\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    const from = run('rev-parse', 'HEAD^{tree}');
    writeFileSync(
      join(dir, 'a.txt'),
      `token=${'s'.repeat(200)} needle\n${'😀'.repeat(130)}x needle\n`,
    );
    run('add', '.');
    run('commit', '-q', '-m', 'head');
    const result = await searchComparison(
      dir,
      input(from, run('rev-parse', 'HEAD^{tree}'), 'needle'),
      new AbortController().signal,
    );
    const [masked, wide] = result.matches;
    expect(masked?.preview).toBe('[credential redacted] needle');
    expect(masked?.highlight).toEqual({ start: 22, length: 6 });
    expect(wellFormed(wide?.preview)).toBe(true);
    const hit = wide?.highlight;
    expect(hit && wide.preview.slice(hit.start, hit.start + hit.length)).toBe('needle');
  });

  it('masks a long line full of hits once and stops at the match cap', async () => {
    const { dir, run } = gitRepo();
    writeFileSync(join(dir, 'a.txt'), 'start\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    const from = run('rev-parse', 'HEAD^{tree}');
    writeFileSync(join(dir, 'a.txt'), `${'needle '.repeat(20_000)}\n`);
    run('add', '.');
    run('commit', '-q', '-m', 'head');
    const result = await searchComparison(
      dir,
      input(from, run('rev-parse', 'HEAD^{tree}'), 'needle'),
      new AbortController().signal,
    );
    expect(result.matches).toHaveLength(200);
    expect(result.truncated).toBe(true);
    expect(result.matches.slice(0, 2).map((match) => match.highlight)).toEqual([
      { start: 0, length: 6 },
      { start: 7, length: 6 },
    ]);
  });

  it('masks a credential match while still highlighting a visible repeat on the same line', async () => {
    const { dir, run } = gitRepo();
    writeFileSync(join(dir, 'a.txt'), 'start\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    const from = run('rev-parse', 'HEAD^{tree}');
    writeFileSync(
      join(dir, 'a.txt'),
      'token=example token\nAuthorization: bearer secret123 bearer\n',
    );
    run('add', '.');
    run('commit', '-q', '-m', 'head');
    const to = run('rev-parse', 'HEAD^{tree}');
    const tokens = await searchComparison(
      dir,
      input(from, to, 'token'),
      new AbortController().signal,
    );
    expect(tokens.matches).toHaveLength(2);
    expect(tokens.matches[0]?.preview).toBe('[credential redacted] token');
    expect(tokens.matches[0]?.highlight).toBeNull();
    expect(tokens.matches[1]?.highlight).toEqual({ start: 22, length: 5 });
    const bearers = await searchComparison(
      dir,
      input(from, to, 'bearer'),
      new AbortController().signal,
    );
    expect(bearers.matches).toHaveLength(2);
    expect(bearers.matches[0]?.preview).toBe('Authorization: bearer [redacted] bearer');
    expect(bearers.matches.map((match) => match.highlight)).toEqual([
      { start: 15, length: 6 },
      { start: 33, length: 6 },
    ]);
  });

  it('searches only trees this conversation keeps', async () => {
    const s = await setup();
    const { dir, run } = gitRepo();
    writeFileSync(join(dir, 'a.txt'), 'needle old\n');
    run('add', '.');
    run('commit', '-q', '-m', 'old');
    const foreign = run('rev-parse', 'HEAD^{tree}');
    const foreignCommit = run('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'a.txt'), 'needle new\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    const base = run('rev-parse', 'HEAD^{tree}');
    expect((await s.send('PUT', '/projects/default/workspace', { path: dir })).status).toBe(201);
    const sessionId = await s.session('Review');
    expect((await s.send('POST', `/sessions/${sessionId}/worktree`)).status).toBeLessThan(300);
    const search = (from: string, to: string) =>
      s.send('POST', `/sessions/${sessionId}/review/search`, { from, to, query: 'needle' });
    expect((await search(base, base)).status).toBe(200);
    for (const [from, to] of [
      [foreign, base],
      [base, foreign],
      [foreignCommit, base],
    ] as const) {
      const refused = await search(from, to);
      expect([refused.status, refused.body.error?.code]).toEqual([409, 'REVISION_CONFLICT']);
    }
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

it('pins a conversation containing NULs as safe text', async () => {
  const s = await setup();
  const source = await s.repository.createSession({
    projectId: 'default',
    title: 'Notes',
    objective: 'before\0after',
  });
  if (!source.ok) throw new Error(source.message);
  const pinned = await s.pin(await s.session('Asker'), {
    kind: 'thread',
    sessionId: source.session.sessionId,
  });
  expect(pinned.status).toBe(200);
  expect(pinned.body.attachment.text).toContain('before�after');
});

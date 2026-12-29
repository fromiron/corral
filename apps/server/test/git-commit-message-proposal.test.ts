import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RestCorralRepository, WorkspacesApi } from '@corral/client';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { Gate, runRequest, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { BackgroundChecks } from '../src/background-checks/scheduler.ts';
import { startCorralServer } from '../src/index.ts';
import type { ProfileConfig } from '../src/models/registry.ts';
import { FAKE_PROFILES, fakeOpenAI, fauxAssistantMessage } from '../src/testing.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
const answer = JSON.stringify({
  subject: 'Explain the staged change',
  body: 'Keep the example current.',
});

async function setup(live = true, modelProfiles: readonly ProfileConfig[] = FAKE_PROFILES) {
  const dir = mkdtempSync(join(tmpdir(), 'corral-commit-proposal-'));
  const original = join(dir, 'original'),
    workspace = join(dir, 'workspace'),
    copies = join(dir, 'copies');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd, encoding: 'utf8' },
    ).trim();
  mkdirSync(original);
  git(original, 'init', '-q', '-b', 'main');
  writeFileSync(join(original, 'guide.txt'), 'old guide\n');
  writeFileSync(join(original, '.env.seed'), 'renamed-private-content\n');
  git(original, 'add', 'guide.txt', '.env.seed');
  git(original, 'commit', '-qm', 'initial');
  mkdirSync(join(workspace, '.corral-state'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral-state', 'config.json'),
    JSON.stringify({ schemaVersion: '0.1', modelProfiles }),
  );
  const fake = fakeOpenAI({
    configDir: join(dir, 'config'),
    env: { OPENAI_API_KEY: 'not-a-provider-key' },
  });
  const token = 'commit-message-proposal-fixture-auth-12345';
  const server = await startCorralServer({
    workspace,
    worktreeRoot: copies,
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    ...(live && { live: fake.live }),
  });
  cleanup.push(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const auth = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert(auth.ok);
  const call: typeof fetch = (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', server.url);
    headers.set('cookie', auth.headers.get('set-cookie')?.split(';')[0] ?? '');
    headers.set('x-corral-csrf', auth.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  const options = { baseUrl: server.url, fetch: call };
  const api = new WorkspacesApi(options),
    repo = new RestCorralRepository(options);
  await api.bind('default', original);
  const created = await repo.createSession({ projectId: 'default', title: 'Commit' });
  assert(created.ok);
  const sid = created.session.sessionId;
  const select = async (modelProfile: string) => {
    const session = await repo.getSession(sid);
    assert(session);
    assert(
      (
        await repo.updateSession(sid, {
          expectedRevision: session.revision,
          choice: { modelProfile },
        })
      ).ok,
    );
  };
  const view = await api.createWorktree(sid);
  const copy = join(copies, view.bindingId, sid);
  const stage = (path: string, contents: string) => {
    writeFileSync(join(copy, path), contents);
    git(copy, 'add', '--', path);
  };
  stage('guide.txt', 'staged guide content\n');
  const status = () => api.gitStatus({ kind: 'session', id: sid });
  const target = (await api.readDocument(sid, 'guide.txt')).target;
  const request = async (operationId = 'draft_commit') => {
    const state = await status();
    return { operationId, target, expect: { head: state.head.oid, indexHash: state.indexHash } };
  };
  const propose = async (body: Awaited<ReturnType<typeof request>>, signal?: AbortSignal) => {
    const res = await call(
      `${server.url}/api/v1/sessions/${sid}/worktree/git/commit-message-proposal`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      },
    );
    return { status: res.status, body: await res.json() };
  };
  const manual = async (
    message: string,
    expectation?: Awaited<ReturnType<typeof request>>['expect'],
  ) => {
    return api.gitChange(sid, {
      kind: 'commit',
      operationId: 'manual_commit',
      target,
      expect: expectation ?? (await request()).expect,
      staged: ['guide.txt'],
      author: { name: 'Person', email: 'person@example.test' },
      message,
      runHooks: false,
    });
  };
  const delayed = () => {
    const entered = new Gate(),
      release = new Gate();
    fake.setResponses([
      async () => {
        entered.open();
        await release.wait();
        return fauxAssistantMessage(answer);
      },
    ]);
    return { entered, release };
  };
  return {
    api,
    repo,
    sid,
    original,
    copy,
    fake,
    call,
    server,
    database: join(workspace, '.corral-state', 'corral.db'),
    stage,
    git,
    status,
    select,
    request,
    propose,
    manual,
    delayed,
  };
}

it('uses the saved conversation model, proposes from the index only and records a body-free draft attempt without committing', async () => {
  const s = await setup();
  await s.select('model-b');
  writeFileSync(join(s.copy, 'guide.txt'), 'different unstaged text\n');
  writeFileSync(join(s.copy, '.env'), 'untracked-credential-marker');
  s.stage('setup.pem', 'staged-private-fixture-marker');
  s.stage('client.txt', 'const token = "token-to-hide-1234";\n');
  const req = await s.request();
  const sent = vi.spyOn(s.fake.live.models, 'streamSimple');
  s.fake.replyText(answer);
  const result = await s.propose(req);
  expect(result.status).toBe(200);
  expect(result.body).toEqual({
    ...req,
    message: 'Explain the staged change\n\nKeep the example current.',
  });
  expect(await s.api.proposeCommitMessage?.(s.sid, req)).toEqual(result.body);
  expect(await s.status()).toMatchObject({
    commitMessageModelReady: true,
    head: { oid: req.expect.head },
    indexHash: req.expect.indexHash,
  });
  const [call] = s.fake.seen.hostRequests;
  expect(call?.model).toBe('gpt-test-b');
  expect(call?.maxTokens).toBe(512);
  expect(s.fake.seen.hostRequests).toHaveLength(1);
  expect(call?.text).toContain('staged guide content');
  for (const held of [
    'different unstaged text',
    '.env',
    'setup.pem',
    'staged-private-fixture-marker',
    'untracked-credential-marker',
    'token-to-hide-1234',
    s.original,
    s.copy,
  ])
    expect(call?.text).not.toContain(held);
  const history = await (
    await s.call(`${s.server.url}/api/v1/model-attempts?ownerId=${req.operationId}`)
  ).json();
  const stream = sent.mock.results[0];
  assert(stream?.type === 'return');
  const { usage } = await stream.value.result();
  expect(usage.output).toBeGreaterThan(0);
  sent.mockRestore();
  expect(history).toMatchObject({
    items: [
      {
        status: 'completed',
        usage: {
          source: 'reported',
          inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
          outputTokens: usage.output,
        },
        intent: {
          requestId: req.operationId,
          owner: { kind: 'draft', sessionId: s.sid },
          purpose: 'draft',
        },
      },
    ],
  });
  for (const held of ['staged guide content', 'Explain the staged change', 'guide.txt'])
    expect(JSON.stringify(history)).not.toContain(held);
  expect(s.server.coordinator.listRuns()).toEqual([]);
});

it('returns no proposal and preserves a hand-written commit when no model is connected', async () => {
  const s = await setup(false);
  expect(await s.status()).toMatchObject({ commitMessageModelReady: false });
  const failure = await s.propose(await s.request());
  expect(failure).toMatchObject({
    status: 502,
    body: { error: { code: 'MODEL_UNAVAILABLE', reason: 'no_model' } },
  });
  expect(failure.body.message).toBeUndefined();
  expect(await s.manual('Written by the person')).toMatchObject({ state: 'succeeded' });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('does not substitute another connected model for an unavailable saved choice', async () => {
  const s = await setup();
  await s.select('model-removed');
  expect(await s.status()).toMatchObject({ commitMessageModelReady: false });
  expect(await s.propose(await s.request())).toMatchObject({
    status: 502,
    body: { error: { code: 'MODEL_UNAVAILABLE', reason: 'no_model' } },
  });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('reports a connected model as unavailable when its saved context policy cannot run', async () => {
  const s = await setup(true, [
    ...FAKE_PROFILES,
    {
      id: 'invalid',
      provider: 'openai',
      model: 'gpt-test-a',
      contextWindow: 32000,
      compaction: { reserveTokens: 32000 },
    },
  ]);
  await s.select('invalid');
  expect((await s.status()).commitMessageModelReady).toBe(false);
  expect(await s.propose(await s.request())).toMatchObject({
    status: 502,
    body: { error: { code: 'MODEL_UNAVAILABLE', reason: 'no_model' } },
  });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('returns a bounded generation failure and never inserts unusable model output', async () => {
  const s = await setup();
  s.fake.replyText('private malformed provider response');
  const req = await s.request();
  const fail = await s.propose(req);
  expect(fail).toMatchObject({
    status: 502,
    body: { error: { code: 'MODEL_UNAVAILABLE', reason: 'generation_failed' } },
  });
  expect(JSON.stringify(fail.body)).not.toContain('private malformed provider response');
  expect(await s.propose(req)).toEqual(fail);
  expect(s.fake.seen.hostRequests).toHaveLength(1);
  expect(await s.manual('Recover by hand')).toMatchObject({ state: 'succeeded' });
});

it('falls back to bounded file names and line counts for an oversized multibyte patch', async () => {
  const s = await setup();
  s.stage('guide.txt', 'patch-only-marker' + '한'.repeat(14000) + '\n');
  s.fake.replyText(answer);
  expect((await s.propose(await s.request())).status).toBe(200);
  const text = s.fake.seen.hostRequests[0]?.text ?? '';
  expect(text).toContain('guide.txt');
  expect(text).toContain('+1');
  expect(text).toContain('-1');
  expect(text).not.toContain('patch-only-marker');
  expect(Buffer.byteLength(text)).toBeLessThan(7000);
});

it('omits both names of a sensitive rename and sends only statistics for a binary file', async () => {
  const s = await setup();
  s.git(s.copy, 'mv', '.env.seed', 'apparently-public.txt');
  writeFileSync(join(s.copy, 'icon.bin'), Buffer.from('binary-only-marker\0'));
  s.git(s.copy, 'add', 'icon.bin');
  s.fake.replyText(answer);
  expect((await s.propose(await s.request())).status).toBe(200);
  const text = s.fake.seen.hostRequests[0]?.text ?? '';
  expect(text).toContain('staged guide content');
  expect(text).toContain('icon.bin');
  expect(text).toContain('binary: 1');
  for (const held of [
    '.env.seed',
    'apparently-public.txt',
    'renamed-private-content',
    'binary-only-marker',
  ])
    expect(text).not.toContain(held);
});

it('keeps complete UTF-8 file rows, omitted count and totals when the staged list exceeds the prompt limits', async () => {
  const s = await setup();
  const names = Array.from({ length: 32 }, (_, i) => `file-${i}-${'계'.repeat(70)}.txt`);
  for (const name of names) writeFileSync(join(s.copy, name), 'patch-only-marker\n');
  s.git(s.copy, 'add', '--', ...names);
  s.fake.replyText(answer);
  expect((await s.propose(await s.request())).status).toBe(200);
  const input: { role: string; content: string | { text: string }[] }[] = JSON.parse(
    s.fake.seen.hostRequests[0]?.text ?? '[]',
  );
  const turn = input.find(({ role }) => role === 'user');
  assert(turn);
  const content =
    typeof turn.content === 'string' ? turn.content : turn.content.map((p) => p.text).join('');
  const [totals, ...rows] = content.split('\n');
  expect(rows.pop()).toBe('Patch omitted; use the staged summary.');
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.length).toBeLessThan(names.length);
  expect(totals).toBe(`Staged files: 33, +33 -1, binary: 0, omitted rows: ${33 - rows.length}`);
  expect(Buffer.byteLength(rows.join('\n'))).toBeLessThanOrEqual(6000);
  for (const row of rows) expect(row).toMatch(/^[AM] ".+\.txt" \+1 -[01]$/u);
});

it('discards an answer when the staged set changes during the call and the existing commit guard rejects a stale proposal', async () => {
  const s = await setup();
  const req = await s.request();
  const gate = s.delayed();
  const proposal = s.propose(req);
  try {
    expect(
      await Promise.race([gate.entered.wait().then(() => true), proposal.then(() => false)]),
    ).toBe(true);
    s.stage('guide.txt', 'new index\n');
  } finally {
    gate.release.open();
  }
  expect(await proposal).toMatchObject({
    status: 409,
    body: { error: { code: 'REVISION_CONFLICT' } },
  });
  s.fake.replyText(answer);
  const fresh = await s.propose(await s.request('fresh_message'));
  expect(fresh.status).toBe(200);
  s.stage('guide.txt', 'changed yet again\n');
  expect(await s.manual(fresh.body.message, fresh.body.expect)).toMatchObject({
    state: 'failed',
    result: { code: 'REVISION_CONFLICT' },
  });
});

it('allows a manual commit during generation and discards a late answer after cancellation', async () => {
  const s = await setup();
  const req = await s.request();
  const gate = s.delayed();
  const abort = new AbortController();
  const submission = s.propose(req, abort.signal).catch(() => null);
  try {
    expect(
      await Promise.race([gate.entered.wait().then(() => true), submission.then(() => false)]),
    ).toBe(true);
    abort.abort();
    await submission;
    expect(await s.manual('My own subject')).toMatchObject({ state: 'succeeded' });
  } finally {
    gate.release.open();
  }
  const replay = await s.propose(req);
  expect(replay).toMatchObject({ status: 409, body: { error: { code: 'TARGET_TERMINAL' } } });
  expect(replay.body.message).toBeUndefined();
  expect(s.git(s.copy, 'log', '-1', '--format=%s')).toBe('My own subject');
  expect(s.fake.seen.hostRequests).toHaveLength(1);
}, 10000);

it('shares concurrent submissions and replays the exact recorded proposal without another model call', async () => {
  const s = await setup();
  const req = await s.request();
  const gate = s.delayed();
  const first = s.propose(req);
  try {
    expect(
      await Promise.race([gate.entered.wait().then(() => true), first.then(() => false)]),
    ).toBe(true);
    const second = s.propose(req);
    gate.release.open();
    expect(await second).toEqual(await first);
  } finally {
    gate.release.open();
  }
  const result = await first;
  expect(result.status).toBe(200);
  expect(await s.manual(result.body.message, req.expect)).toMatchObject({ state: 'succeeded' });
  expect(s.git(s.copy, 'log', '-1', '--format=%B')).toBe(result.body.message);
  s.stage('guide.txt', 'later edit\n');
  expect(await s.propose(req)).toEqual(result);
  expect(await s.propose(await s.request(req.operationId))).toMatchObject({
    status: 409,
    body: { error: { code: 'REVISION_CONFLICT' } },
  });
  expect(s.fake.seen.hostRequests).toHaveLength(1);
});

it('maps a provider error to a translatable code without disclosing provider text or changing the index', async () => {
  const s = await setup();
  const req = await s.request();
  s.fake.setResponses([
    fauxAssistantMessage('', {
      stopReason: 'error',
      errorMessage: 'HTTP 400 bad request: private provider detail',
    }),
  ]);
  const result = await s.propose(req);
  expect(result).toMatchObject({
    status: 502,
    body: { error: { code: 'MODEL_UNAVAILABLE', reason: 'generation_failed' } },
  });
  expect(JSON.stringify(result.body)).not.toContain('private provider detail');
  expect(await s.status()).toMatchObject({
    head: { oid: req.expect.head },
    indexHash: req.expect.indexHash,
  });
});

it('does not contact the model for a sensitive-only staged set or when there are no staged changes', async () => {
  const s = await setup();
  s.git(s.copy, 'restore', '--staged', 'guide.txt');
  expect(await s.propose(await s.request('empty_stage'))).toMatchObject({
    status: 409,
    body: { error: { code: 'REVISION_CONFLICT' } },
  });
  s.stage('.env.private', 'private fixture data');
  expect(await s.propose(await s.request('private_stage'))).toMatchObject({
    status: 403,
    body: { error: { code: 'CAPABILITY_DENIED' } },
  });
  expect(s.fake.seen.hostRequests).toHaveLength(0);
});

it('erases a deleted conversation’s proposals and discards a model reply that arrives after deletion', async () => {
  const s = await setup();
  const done = await s.request('done_proposal');
  s.fake.replyText(answer);
  expect((await s.propose(done)).status).toBe(200);
  const pending = { ...done, operationId: 'pending_proposal' };
  const gate = s.delayed();
  const late = s.propose(pending);
  try {
    expect(await Promise.race([gate.entered.wait().then(() => true), late.then(() => false)])).toBe(
      true,
    );
    const deletion = await s.repo.deletionPreview(s.sid);
    assert(deletion.workingCopy?.lossConfirmation);
    expect(deletion.workingCopy.copyGeneration).toBe(done.target.copyGeneration);
    await s.repo.deleteSession(s.sid, {
      expectedRevision: deletion.revision,
      copyGeneration: deletion.workingCopy.copyGeneration,
      lossConfirmation: deletion.workingCopy.lossConfirmation,
    });
  } finally {
    gate.release.open();
  }
  expect(await late).toMatchObject({ status: 404, body: { error: { code: 'TARGET_NOT_FOUND' } } });
  const db = openReadOnlyDatabase(s.database);
  try {
    expect.soft(db.prepare('SELECT operation_id FROM model_operations').all()).toEqual([]);
    expect(
      db
        .prepare('SELECT owner_id FROM model_attempts WHERE owner_id IN (?, ?)')
        .all(done.operationId, pending.operationId),
    ).toEqual([]);
  } finally {
    db.close();
  }
}, 10000);

it('removes URL userinfo from added and modified text, Git filename rows and the saved proposal', async () => {
  const s = await setup();
  s.stage('added.md', "See https://added-user:p'added-marker@example.test/read\n");
  s.stage('guide.txt', "Use http://changed-user:p'changed-marker@example.test/new\n");
  s.stage(
    'remote.json',
    JSON.stringify({ url: "https://json-user:p'json-marker@example.test/x" }).replaceAll(
      '/',
      '\\/',
    ),
  );
  const dir = 'https:/';
  mkdirSync(join(s.copy, dir), { recursive: true });
  s.stage(dir + "/listed-user:p'listed-marker@example.test.txt", 'plain text\n');
  s.fake.replyText(
    JSON.stringify({
      subject: 'Document endpoints',
      body: "See https://returned-user:p'returned-marker@example.test/guide",
    }),
  );
  const req = await s.request();
  const res = await s.propose(req);
  expect(res.status).toBe(200);
  const sent = s.fake.seen.hostRequests[0]?.text ?? '';
  for (const value of [
    'added-user',
    'added-marker',
    'changed-user',
    'changed-marker',
    'listed-user',
    'listed-marker',
    'json-user',
    'json-marker',
  ])
    expect.soft(sent).not.toContain(value);
  const db = openReadOnlyDatabase(s.database);
  try {
    const stored = db
      .prepare('SELECT result_json FROM model_operations WHERE operation_id=?')
      .get(req.operationId) as { result_json: string };
    for (const value of ['returned-user', 'returned-marker']) {
      expect.soft(res.body.message).not.toContain(value);
      expect.soft(stored.result_json).not.toContain(value);
    }
  } finally {
    db.close();
  }
  expect(await s.propose(req)).toEqual(res);
  expect(s.fake.seen.hostRequests).toHaveLength(1);
});

it('returns an unconfirmed provider outcome on every same-ID read without dispatching again', async () => {
  const s = await setup();
  const req = await s.request();
  s.fake.setResponses([
    fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'unconfirmed provider outcome' }),
  ]);
  const first = await s.propose(req);
  expect(first).toMatchObject({
    status: 409,
    body: { error: { code: 'REQUEST_OUTCOME_UNKNOWN' } },
  });
  expect(first.body.message).toBeUndefined();
  expect(first.body.error.reason).toBeUndefined();
  expect(await s.propose(req)).toEqual(first);
  expect(s.fake.seen.hostRequests).toHaveLength(1);
});

it.each([true, false])(
  'regenerates only the current conversation title when a model is available (%s)',
  async (live) => {
    const s = await setup(live);
    await s.select('model-b');
    const start = s.server.coordinator.startRun(
      runRequest({
        commandId: 'title_run',
        sessionId: s.sid,
        input: { brief: 'Explain the thermostat.', criteria: ['Explain.'] },
      }),
    );
    await waitForProjection(
      new InProcessTransport(s.server.coordinator),
      start.runId!,
      (p) => p.status === 'succeeded',
    );
    const saved = await s.repo.getSession(s.sid);
    assert(saved);
    const calls: string[] = [];
    s.fake.setResponses([
      async (context) => {
        calls.push(JSON.stringify(context.messages));
        return fauxAssistantMessage('Thermostat settings');
      },
    ]);
    const invoke = async (id: string) => {
      const r = await s.call(s.server.url + '/api/v1/sessions/' + s.sid + '/regenerate-title', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId: id, expectedRevision: saved.revision }),
      });
      return { status: r.status, body: await r.json() };
    };
    const outcome = await invoke('rename_once');
    if (!live) {
      expect(outcome.body).toMatchObject({
        error: { code: 'MODEL_UNAVAILABLE', reason: 'no_model' },
      });
      expect((await s.repo.getSession(s.sid))?.title).toBe(saved.title);
      return;
    }
    expect(outcome).toMatchObject({
      status: 200,
      body: { title: 'Thermostat settings', revision: saved.revision + 1 },
    });
    expect(calls[0]).toContain('Explain the thermostat');
    expect(await invoke('rename_once')).toEqual(outcome);
    expect((await invoke('stale_title')).body).toMatchObject({
      error: { code: 'REVISION_CONFLICT' },
    });
    expect(calls).toHaveLength(1);
  },
);

it('preserves a manual rename while a regenerated title is being proposed', async () => {
  const s = await setup();
  await s.select('model-b');
  const r = s.server.coordinator.startRun(
    runRequest({ commandId: 'work_title', sessionId: s.sid }),
  );
  await waitForProjection(
    new InProcessTransport(s.server.coordinator),
    r.runId!,
    (p) => p.status === 'succeeded',
  );
  const session = await s.repo.getSession(s.sid);
  assert(session);
  const entered = new Gate(),
    release = new Gate();
  s.fake.setResponses([
    async () => {
      entered.open();
      await release.wait();
      return fauxAssistantMessage('Late title');
    },
  ]);
  const pending = s.call(s.server.url + '/api/v1/sessions/' + s.sid + '/regenerate-title', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operationId: 'late_title', expectedRevision: session.revision }),
  });
  await entered.wait();
  await s.repo.updateSession(s.sid, {
    expectedRevision: session.revision,
    title: 'Name from the person',
  });
  release.open();
  expect(await (await pending).json()).toMatchObject({ error: { code: 'REVISION_CONFLICT' } });
  expect((await s.repo.getSession(s.sid))?.title).toBe('Name from the person');
}, 10000);

it.each(['generate', 'rename', 'failure', 'check scheduling failure'])(
  'proposes one background title after the first live answer (%s)',
  async (action) => {
    const s = await setup();
    if (action === 'check scheduling failure') {
      const checks = vi.spyOn(BackgroundChecks.prototype, 'runEnded').mockImplementationOnce(() => {
        throw new Error('Check registration unavailable');
      });
      cleanup.push(async () => checks.mockRestore());
    }
    const created = await s.repo.createSession({
      projectId: 'default',
      title: 'New session',
      autoTitle: true,
    });
    assert(created.ok);
    const id = created.session.sessionId;
    const brief = 'Explain the thermostat.';
    const start = { mode: 'live' as const, choice: { modelProfile: 'model-b' } };
    const ask = async (commandId: string) => {
      const response = await s.call(`${s.server.url}/api/v1/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ schemaVersion: '0.1', sessionId: id, commandId, brief, ...start }),
      });
      const { runId, receipt } = await response.json();
      assert(runId, JSON.stringify(receipt?.error));
      const entry = await s.repo.addSessionEntry(id, {
        commandId,
        text: brief,
        intent: 'next',
        runId,
        state: 'started',
        start,
      });
      assert(entry.ok);
      return runId;
    };
    const answer = new Gate();
    const release = new Gate();
    s.fake.setResponses([
      async () => {
        await answer.wait();
        return fauxAssistantMessage('The thermostat controls room temperature.');
      },
      async () => {
        await release.wait();
        return fauxAssistantMessage(action === 'failure' ? 'invalid\ntitle' : 'Room temperature');
      },
    ]);
    const transport = new InProcessTransport(s.server.coordinator);
    try {
      const first = await ask('automatic_title');
      expect((await s.repo.getSession(id))?.title).toBe(brief);
      answer.open();
      await waitForProjection(transport, first, (p) => p.status === 'succeeded');
      await vi.waitFor(() => expect(s.fake.seen.hostRequests).toHaveLength(1));
      const [call] = s.fake.seen.hostRequests;
      expect(call).toMatchObject({ model: 'gpt-test-b', maxTokens: 128 });
      expect(call?.text).toContain('The thermostat controls room temperature.');
      if (action === 'rename') {
        const current = await s.repo.getSession(id);
        assert(current);
        const saved = await s.repo.updateSession(id, {
          expectedRevision: current.revision,
          title: brief,
        });
        assert(saved.ok);
      }
    } finally {
      answer.open();
      release.open();
    }
    const db = openReadOnlyDatabase(s.database);
    try {
      await vi.waitFor(() =>
        expect(
          db.prepare('SELECT 1 FROM model_operations WHERE result_json IS NOT NULL').get(),
        ).toBeTruthy(),
      );
    } finally {
      db.close();
    }
    const expected = action === 'rename' || action === 'failure' ? brief : 'Room temperature';
    expect((await s.repo.getSession(id))?.title).toBe(expected);
    s.fake.replyText('A follow-up answer.');
    const next = await ask('same_session');
    await waitForProjection(transport, next, (p) => p.status === 'succeeded');
    expect((await s.repo.getSession(id))?.title).toBe(expected);
    expect(s.fake.seen.hostRequests).toHaveLength(1);
  },
  15000,
);

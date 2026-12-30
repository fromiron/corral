import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectAutomationApi, WorkspacesApi } from '@corral/client';
import { openDatabase, SqliteProjectToolStore } from '@corral/storage-sqlite';
import { FakeClock, ScriptedAgentAdapter } from '@corral/testkit';
import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { inspectConfig } from '../src/repo-config/inspect.ts';
import { SharedConfig } from '../src/repo-config/service.ts';

const root = mkdtempSync(join(tmpdir(), 'config-'));
const folder = join(root, '.corral');
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => rmSync(folder, { recursive: true, force: true }));
test('unknown files stay opaque and links and escaping cwd are individually rejected', () => {
  mkdirSync(folder);
  symlinkSync('/etc', join(folder, 'skills'));
  writeFileSync(join(folder, 'unknown'), 'bad');
  writeFileSync(
    join(folder, 'checks.json'),
    JSON.stringify([
      {
        id: 'installer',
        name: 'Install',
        argv: ['pwd'],
        timeoutMs: 1000,
        preparation: 'pnpm_frozen',
      },
      { id: 'bad', name: 'Bad', argv: ['pwd'], timeoutMs: 1000, cwd: '../outside' },
      { id: 'ok', name: 'OK', argv: ['pwd'], timeoutMs: 1000 },
    ]),
  );
  const view = inspectConfig(root);
  expect(view.invalid).toHaveLength(3);
  expect(view.notLoaded).toEqual([{ path: 'unknown' }]);
  expect(view.commands.map((c) => c.id)).toEqual(['ok']);
});
test('inspection does not import and disk drift cannot upgrade an approved execution version', () => {
  mkdirSync(folder);
  const write = (binary: string) =>
    writeFileSync(
      join(folder, 'checks.json'),
      JSON.stringify([{ id: 'test', name: 'Test', argv: [binary], timeoutMs: 1000 }]),
    );
  write('pwd');
  const db = openDatabase(':memory:');
  try {
    const tools = new SqliteProjectToolStore(db, new FakeClock());
    const config = new SharedConfig(db, tools);
    const project = 'default';
    const hash = config.status(project, root).diskHash!;
    expect(tools.latest(project)).toBeNull();
    config.trust(project, root, hash);
    expect(config.status(project, root).commands[0]?.trusted).toBe(true);
    write('date');
    expect(config.status(project, root).state).toBe('changed');
    expect(() => config.trust(project, root, hash)).toThrow(/changed/i);
    expect(tools.latest(project)?.checks[0]?.argv).toEqual(['pwd']);
    config.trust(project, root, config.status(project, root).diskHash!);
    expect(
      db
        .prepare('SELECT count(*) FROM execution_review_versions WHERE scope_key=?')
        .pluck()
        .get(config.projectScope(project, root)!.key),
    ).toBe(2);
    expect(() =>
      db
        .prepare("UPDATE execution_review_versions SET snapshot_json='{}' WHERE scope_key=?")
        .run(config.projectScope(project, root)!.key),
    ).toThrow(/immutable/i);
    config.revoke(project);
    expect(tools.latest(project)?.checks).toEqual([]);
  } finally {
    db.close();
  }
});

test('inspects skill metadata and reports malformed siblings without including unknown bytes in the hash', () => {
  mkdirSync(join(folder, 'skills/good'), { recursive: true });
  mkdirSync(join(folder, 'skills/bad'), { recursive: true });
  writeFileSync(
    join(folder, 'skills/good/SKILL.md'),
    '---\nname: good\ndescription: Check text.\n---\nRead both versions.\n',
  );
  writeFileSync(join(folder, 'skills/bad/SKILL.md'), 'unclosed');
  const first = inspectConfig(root);
  expect(first.items).toMatchObject([{ kind: 'skill', name: 'good', description: 'Check text.' }]);
  expect(first.invalid.map((item) => item.path)).toEqual(['skills/bad/SKILL.md']);
  writeFileSync(join(folder, 'unknown'), 'one');
  expect(inspectConfig(root).diskHash).toBe(first.diskHash);
});

test('oversized definitions stay invalid and a tree beyond the file limit cannot be pinned', () => {
  mkdirSync(folder);
  writeFileSync(join(folder, 'checks.json'), Buffer.alloc(512 * 1024 + 1));
  expect(inspectConfig(root).invalid.map((i) => i.path)).toEqual(['checks.json']);
  mkdirSync(join(folder, 'skills'));
  for (let i = 0; i < 200; i++) writeFileSync(join(folder, 'skills', i + '.txt'), 'extra');
  expect(inspectConfig(root)).toMatchObject({ state: 'unreadable', diskHash: null });
});
test('a reviewed scenario launches and refuses a changed capture at the same revision', () => {
  mkdirSync(folder);
  const db = openDatabase(':memory:');
  try {
    const store = new SqliteProjectToolStore(db, new FakeClock()),
      service = new SharedConfig(db, store);
    store.save('default', 0, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'serve', command: 'fixture' }],
    });
    const scenario = {
      scenarioId: 'login',
      name: 'Login',
      revision: 1,
      route: '/login',
      serviceCommandId: 'serve',
      viewports: [{ width: 640, height: 480, label: 'desktop' }],
      themes: ['light'],
      readiness: { kind: 'text', value: 'Login', timeoutMs: 5000 },
    };
    const write = (data: typeof scenario) =>
      writeFileSync(join(folder, 'scenarios.json'), JSON.stringify([data]));
    const prepared = { ...scenario, preparation: 'pnpm_frozen' };
    write(prepared);
    expect(inspectConfig(root).invalid).toMatchObject([{ path: 'scenarios.json' }]);
    write(scenario);
    service.trust('default', root, service.status('default', root).diskHash!);
    const launch = service.scenarioLaunch('default', 'login')!;
    expect(launch.trusted).toBe(true);
    expect(service.trustScenario('default', 'login', launch.target.fingerprint, true).trusted).toBe(
      true,
    );
    write({ ...scenario, route: '/changed' });
    expect(() => service.trust('default', root, service.status('default', root).diskHash!)).toThrow(
      /revision/i,
    );
    write({ ...scenario, route: '/changed', revision: 2 });
    service.trust('default', root, service.status('default', root).diskHash!);
    expect(service.scenarioLaunch('default', 'login')?.trusted).toBe(true);
    expect(() =>
      service.trustScenario('default', 'login', launch.target.fingerprint, true),
    ).toThrow();
  } finally {
    db.close();
  }
});

test('private runtime data does not affect shared config inspection', () => {
  mkdirSync(folder);
  writeFileSync(
    join(folder, 'checks.json'),
    JSON.stringify([{ id: 'test', name: 'Test', argv: ['pwd'], timeoutMs: 1000 }]),
  );
  const shared = inspectConfig(root);
  expect(shared.commands.map((c) => c.id)).toEqual(['test']);
  writeFileSync(join(folder, 'corral.db'), Buffer.alloc(650 * 1024));
  for (const name of ['harness', 'acp', 'evals']) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, 'private'), '');
  }
  for (let i = 0; i < 205; i++) writeFileSync(join(folder, 'evals', i + '.json'), '{}');
  expect(inspectConfig(root)).toEqual(shared);
});

test('one scenario review covers its resolved service and detects a change to its entry script', () => {
  mkdirSync(folder);
  const db = openDatabase(':memory:');
  const script = join(root, 'serve.cjs');
  try {
    const tools = new SqliteProjectToolStore(db, new FakeClock());
    const shared = new SharedConfig(db, tools);
    const scenario = {
      scenarioId: 'sample',
      name: 'Sample',
      revision: 1,
      serviceCommandId: 'serve',
      route: '/',
      viewports: [{ label: 'small', width: 320, height: 240 }],
      themes: ['light'],
      readiness: { kind: 'text', value: 'Sample', timeoutMs: 1000 },
    };
    tools.save('default', 0, {
      checks: [],
      lspServers: [],
      previewServices: [{ id: 'serve', command: 'node serve.cjs' }],
    });
    writeFileSync(join(folder, 'scenarios.json'), JSON.stringify([scenario]));
    writeFileSync(script, "console.log('first');\n");
    const review = shared.status('default', root);
    shared.trust('default', root, review.diskHash!);
    expect.soft(shared.scenarioLaunch('default', 'sample')).toMatchObject({ trusted: true });
    writeFileSync(script, "console.log('second');\n");
    const changed = shared.status('default', root);
    expect(changed.state).toBe('changed');
    expect(changed.diskHash).not.toBe(review.diskHash);
    expect(() => shared.trust('default', root, review.diskHash!)).toThrow(/changed/i);
  } finally {
    rmSync(script, { force: true });
    db.close();
  }
});

test('a launch record keeps a bounded diff per changed text input and says why a binary input has none', async () => {
  mkdirSync(folder);
  const db = openDatabase(':memory:');
  const scripts = ['a.cjs', 'b.cjs', 'c.cjs'];
  try {
    const shared = new SharedConfig(db, new SqliteProjectToolStore(db, new FakeClock()));
    const check = {
      id: 'all',
      name: 'All',
      argv: ['sh', '-c', 'node a.cjs; node b.cjs; node c.cjs; node tool.bin'],
      timeoutMs: 1000,
    };
    writeFileSync(join(folder, 'checks.json'), JSON.stringify([check]));
    const write = (version: number) => {
      for (const script of scripts)
        writeFileSync(
          join(root, script),
          Array.from({ length: 1500 }, (_, line) => `console.log(${version}, ${line});\n`).join(''),
        );
      writeFileSync(join(root, 'tool.bin'), Buffer.from([0, 1, version]));
      shared.trust('default', root, shared.status('default', root).diskHash!);
    };
    write(1);
    write(2);
    const scope = shared.projectScope('default', root)!;
    const owner = { runId: 'run_1', executionId: 'exec_1', attemptNo: 1, effectId: 'all_1' };
    const evidence = shared.execution(scope, 'check', check.id, check, check.argv, { owner })!;
    shared.decisions.record(scope, 'record_1', null, { ...evidence, owner, commandId: check.id });
    const changed = await vi.waitFor(
      () => {
        const [record] = shared.decisions.records({ runId: 'run_1' });
        const inputs = record!.executionTrust.changedInputs!;
        expect(inputs.map((input) => input.path)).toEqual([...scripts, 'tool.bin']);
        expect(
          inputs.every((input) => 'diff' in input || 'truncated' in input || 'noDiff' in input),
        ).toBe(true);
        return inputs;
      },
      { timeout: 10_000 },
    );
    const [a, b, c, binary] = changed;
    expect(a).toMatchObject({
      truncated: true,
      diff: expect.stringMatching(
        /^--- a\/a\.cjs\n\+\+\+ b\/a\.cjs\n@@ -1,1500 \+1,1500 @@\n-console\.log\(1, 0\);\n/,
      ),
    });
    expect(a!.diff!.length).toBeLessThanOrEqual(12_000);
    expect(a!.diff!.endsWith('\n')).toBe(true);
    expect(b).toMatchObject({ truncated: true, diff: expect.stringMatching(/^--- a\/b\.cjs\n/) });
    expect(a!.diff!.length + b!.diff!.length).toBeLessThanOrEqual(24_000);
    expect(c).toEqual({
      path: 'c.cjs',
      previousHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      currentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      truncated: true,
    });
    expect(binary).toEqual({
      path: 'tool.bin',
      previousHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      currentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      noDiff: 'binary',
    });
  } finally {
    for (const script of [...scripts, 'tool.bin']) rmSync(join(root, script), { force: true });
    db.close();
  }
});

test('reopening preserves active, superseded and revoked content decisions', () => {
  const filename = join(root, 'decisions.db');
  let db = openDatabase(filename);
  const connect = () => new SharedConfig(db, new SqliteProjectToolStore(db, new FakeClock()));
  try {
    let shared = connect();
    mkdirSync(folder);
    const write = (id: string) =>
      writeFileSync(
        join(folder, 'checks.json'),
        JSON.stringify([{ id, name: id, argv: ['node', '--version'], timeoutMs: 1000 }]),
      );
    const trust = () => shared.trust('default', root, shared.status('default', root).diskHash!);
    write('a');
    trust();
    write('b');
    trust();
    shared.revoke('default');
    write('c');
    const active = trust();
    const revoked = shared.trust('other', root, shared.status('other', root).diskHash!);
    shared.revoke('other');
    expect(revoked.trustedHash).toBeTruthy();
    const scopes = () =>
      db.prepare('SELECT * FROM execution_review_scopes ORDER BY scope_key').all();
    const savedScopes = scopes();
    const records = () =>
      db.prepare('SELECT * FROM execution_review_versions ORDER BY rowid').all();
    const before = records();
    expect(before.length).toBeGreaterThanOrEqual(3);
    db.close();
    db = openDatabase(filename);
    shared = connect();
    expect(scopes()).toEqual(savedScopes);
    expect(shared.status('other', root).trustedHash).toBeNull();
    expect(records()).toEqual(before);
    expect(shared.status('default', root)).toEqual(active);
  } finally {
    db.close();
  }
});

async function loginClient(server: Awaited<ReturnType<typeof startCorralServer>>) {
  const base = `${server.url}/api/v1`;
  const login = await fetch(`${base}/session`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ token: server.bootstrapUrl.split('#bootstrap=')[1] }),
  });
  const call: typeof fetch = (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('origin', server.url);
    headers.set('cookie', login.headers.get('set-cookie')?.split(';')[0] ?? '');
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    return fetch(url, { ...init, headers });
  };
  return { call, base };
}

test('only a preview of the current root files can enable project instructions for this binding', async () => {
  const home = mkdtempSync(join(tmpdir(), 'project-instructions-'));
  const source = join(home, 'source');
  mkdirSync(source);
  const agents = join(source, 'AGENTS.md');
  const claude = join(source, 'CLAUDE.md');
  const text = '테스트 정책. Keep the original wording.\n';
  writeFileSync(agents, text);
  writeFileSync(claude, '@AGENTS.md\n');
  const server = await startCorralServer({
    workspace: join(home, 'workspace'),
    port: 0,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
  });
  try {
    const { call, base } = await loginClient(server);
    const options = { baseUrl: server.url, fetch: call };
    const workspace = new WorkspacesApi(options);
    const api = new ProjectAutomationApi(options);
    await workspace.bind('default', source);
    const preview = (body: unknown) =>
      call(`${base}/projects/default/instructions/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const first = await preview({ source: 'CLAUDE.md' });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const ref = {
      source: 'CLAUDE.md',
      imported: 'AGENTS.md',
      hash: createHash('sha256').update(text).digest('hex'),
      bytes: Buffer.byteLength(text),
    };
    const initial = await first.json();
    expect(initial).toEqual({
      ...ref,
      text,
      trusted: false,
      expectedHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await api.projectInstructions('default')).toMatchObject({
      state: 'off',
      approved: null,
    });
    const trust = (hash: string) => api.trustProjectInstructions('default', 'CLAUDE.md', hash);
    const conflict = { status: 409, code: 'REVISION_CONFLICT' };
    await expect(
      api.trustProjectInstructions('default', 'AGENTS.md', initial.expectedHash),
    ).rejects.toMatchObject(conflict);
    writeFileSync(agents, 'replacement');
    await expect(trust(initial.expectedHash)).rejects.toMatchObject(conflict);
    writeFileSync(agents, text);
    const refreshed = await api.previewProjectInstructions('default', 'CLAUDE.md');
    const trusted = await trust(refreshed.expectedHash);
    expect(trusted).toEqual({ state: 'trusted', approved: ref, revision: expect.any(String) });
    expect(await trust(refreshed.expectedHash)).toEqual(trusted);
    expect(await api.sharedConfig('default')).toMatchObject({ state: 'absent', trustedHash: null });
    expect((await api.previewProjectInstructions('default', 'CLAUDE.md')).trusted).toBe(true);
    const previous = await api.previewProjectInstructions('default', 'AGENTS.md');
    expect(previous.trusted).toBe(false);
    writeFileSync(join(source, 'new'), text);
    renameSync(join(source, 'new'), agents);
    expect(await api.projectInstructions('default')).toMatchObject({
      state: 'changed',
      approved: ref,
    });
    await expect(
      api.trustProjectInstructions('default', 'AGENTS.md', previous.expectedHash),
    ).rejects.toMatchObject(conflict);
    const replaced = await api.previewProjectInstructions('default', 'CLAUDE.md');
    expect(replaced).toMatchObject({ ...ref, trusted: false });
    expect(replaced.expectedHash).not.toBe(refreshed.expectedHash);
    const renewed = await trust(replaced.expectedHash);
    await expect(api.revokeProjectInstructions('default', trusted.revision)).rejects.toMatchObject(
      conflict,
    );
    writeFileSync(claude, '@AGENTS.md\r\n');
    expect((await api.projectInstructions('default')).state).toBe('changed');
    const again = await api.previewProjectInstructions('default', 'CLAUDE.md');
    expect(await api.revokeProjectInstructions('default', renewed.revision)).toMatchObject({
      state: 'off',
      approved: null,
    });
    await expect(trust(again.expectedHash)).rejects.toMatchObject(conflict);
    const last = await api.previewProjectInstructions('default', 'CLAUDE.md');
    await workspace.unbind('default');
    expect(await api.projectInstructions('default')).toMatchObject({
      state: 'unavailable',
      reason: 'unlinked',
    });
    await workspace.bind('default', source);
    await expect(trust(last.expectedHash)).rejects.toMatchObject(conflict);
    expect((await api.projectInstructions('default')).state).toBe('off');
    for (const body of [
      { source: '../AGENTS.md' },
      { source: agents },
      { source: 'CLAUDE.md', text: 'unreviewed' },
    ])
      expect((await preview(body)).status).toBe(400);
    const invalid = { status: 400, code: 'SCHEMA_INVALID' };
    const inspect = () => api.previewProjectInstructions('default', 'CLAUDE.md');
    const direct = 'é'.repeat(32768);
    writeFileSync(claude, direct);
    const plain = await inspect();
    expect(plain.imported).toBeUndefined();
    expect(plain.bytes).toBe(65536);
    expect(plain.text).toBe(direct);
    const prose = 'Run pnpm --filter @corral/studio test before asking @team for review.\n';
    writeFileSync(claude, prose);
    expect((await inspect()).text).toBe(prose);
    for (const bad of [
      '@../private',
      'Read @docs/review.md before work',
      '@other',
      '@/tmp/not-here',
      '@AGENTS.md\n@AGENTS.md',
      'notes\n@AGENTS.md',
      '@CLAUDE.md',
      '   ',
      'binary\0',
      Buffer.from([255]),
      'x'.repeat(65537),
    ]) {
      writeFileSync(claude, bad);
      const reason =
        typeof bad !== 'string' || !bad.trim() || bad.includes('\0')
          ? 'invalid_text'
          : bad.length > 65536
            ? 'too_large'
            : 'unsupported_import';
      await expect(inspect()).rejects.toMatchObject({ ...invalid, reason });
    }
    writeFileSync(claude, '@AGENTS.md');
    writeFileSync(agents, '@CLAUDE.md');
    await expect(inspect()).rejects.toMatchObject(invalid);
    rmSync(agents);
    await expect(inspect()).rejects.toMatchObject({ status: 404, reason: 'missing' });
    const other = join(home, 'private');
    writeFileSync(other, 'outside instructions');
    symlinkSync(other, agents);
    await expect(inspect()).rejects.toMatchObject({ ...invalid, reason: 'unsafe' });
    rmSync(agents);
    linkSync(other, agents);
    await expect(inspect()).rejects.toMatchObject(invalid);
    rmSync(claude);
    symlinkSync(other, claude);
    await expect(inspect()).rejects.toMatchObject(invalid);
  } finally {
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('discovers checks without a session and rejects concurrent or rebound saves before changing setup', async () => {
  const home = mkdtempSync(join(tmpdir(), 'project-checks-'));
  const source = join(home, 'source');
  mkdirSync(source);
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({ packageManager: 'pnpm@12.2.0', scripts: { test: 'node --test' } }),
  );
  const server = await startCorralServer({
    workspace: join(home, 'workspace'),
    port: 0,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
  });
  try {
    const { call, base } = await loginClient(server);
    const api = new WorkspacesApi({ baseUrl: server.url, fetch: call });
    const initial = await api.bind('default', source);
    const path = `${base}/projects/default/workspace`;
    const discovery = await call(`${path}/check-candidates`);
    expect(discovery.status).toBe(200);
    const candidate = { name: 'test', argv: ['pnpm', 'run', 'test'] };
    expect(await discovery.json()).toEqual({
      bindingId: initial.bindingId,
      checksRevision: 0,
      packageManager: 'pnpm',
      candidates: [candidate],
    });
    expect(await api.binding('default')).toMatchObject({ checksRevision: 0, verifyCommands: [] });
    for (const fields of [
      {},
      { expectedChecksRevision: 0 },
      { expectedBindingId: initial.bindingId },
    ]) {
      const response = await call(path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, verifyCommands: [] }),
      });
      expect(response.status).toBe(400);
    }
    const expected = {
      expectedChecksRevision: initial.checksRevision,
      expectedBindingId: initial.bindingId,
    };
    const check = {
      ...candidate,
      id: 'unit',
      timeoutMs: 45000,
      preparation: 'pnpm_frozen' as const,
    };
    const results = await Promise.allSettled(
      ['first', 'second'].map((name) =>
        api.configure('default', { ...expected, verifyCommands: [{ ...check, name }] }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { status: 409, code: 'REVISION_CONFLICT' },
    });
    const saved = await api.binding('default');
    if (!saved) throw new Error('missing workspace after registration');
    expect(saved).toMatchObject({
      checksRevision: 1,
      verifyCommands: [{ ...check, name: expect.any(String) }],
    });
    const setup = { setupRevision: saved.setupRevision, setupCommand: 'node --version' };
    await expect(
      api.configure('default', { ...setup, ...expected, verifyCommands: [] }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    expect(await api.configure('default', setup)).toMatchObject({
      checksRevision: 1,
      verifyCommands: saved.verifyCommands,
    });
    await api.unbind('default');
    const rebound = await api.bind('default', source);
    await expect(
      api.configure('default', {
        ...expected,
        expectedChecksRevision: rebound.checksRevision,
        verifyCommands: [],
      }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    expect(await api.binding('default')).toEqual(rebound);
  } finally {
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

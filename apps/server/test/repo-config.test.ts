import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, migrate, openDatabase, SqliteProjectToolStore } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterAll, afterEach, expect, test } from 'vitest';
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
      { id: 'bad', name: 'Bad', argv: ['pwd'], timeoutMs: 1000, cwd: '../outside' },
      { id: 'ok', name: 'OK', argv: ['pwd'], timeoutMs: 1000 },
    ]),
  );
  const view = inspectConfig(root);
  expect(view.invalid).toHaveLength(2);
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
  mkdirSync(join(folder, 'crews'));
  for (let i = 0; i < 200; i++) writeFileSync(join(folder, 'crews', i + '.json'), '{}');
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

test('0072 reapplies with active, superseded and revoked content decisions intact', () => {
  const db = openDatabase(':memory:');
  try {
    expect(MIGRATIONS[71]?.name).toMatch(/^0072_/);
    const store = new SqliteProjectToolStore(db, new FakeClock());
    const shared = new SharedConfig(db, store);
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
    db.pragma('user_version=70');
    migrate(db);
    expect(scopes()).toEqual(savedScopes);
    expect(shared.status('other', root).trustedHash).toBeNull();
    expect(records()).toEqual(before);
    expect(shared.status('default', root)).toEqual(active);
  } finally {
    db.close();
  }
});

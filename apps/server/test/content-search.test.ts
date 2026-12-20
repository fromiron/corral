import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodeEngine } from '@corral/code-intelligence';
import { FileEditPreview } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
async function setup(code?: CodeEngine) {
  const root = mkdtempSync(join(tmpdir(), 'corral-content-search-'));
  const original = join(root, 'original');
  execFileSync('git', ['init', '-q', original]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=f@example.test', ...args], {
      cwd: original,
    });
  writeFileSync(join(original, 'base.txt'), 'original text\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default','t','',0,1,'x','x','[]'),('s_direct','default','direct','',0,1,'x','x','[]')",
  ).run();
  const service = new WorkspaceService({
    db,
    code,
    clock: new FakeClock(),
    worktreeRoot: join(root, 'copies'),
    forbidden: [],
    hostId: 'host',
  });
  cleanups.push(async () => {
    await service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  await service.bind('default', original);
  const copy = await service.createWorktree('s1', 'default');
  const target = {
    hostId: 'host',
    projectId: 'default',
    bindingId: copy.bindingId,
    sessionId: 's1',
    copyGeneration: copy.copyGeneration,
  };
  const path = service.copyOf('s1')?.worktree;
  if (!path) throw new Error('fixture copy missing');
  const input = { target, queryId: 'query_1', query: 'A.b', caseSensitive: false };
  return { service, target, path, original, input };
}

it('searches literal disk text with UTF-16 positions and byte hashes while excluding ignored, protected and binary files', async () => {
  const s = await setup();
  const text = '😀 İ A.b A.B\r\nA.b AxB\n';
  writeFileSync(join(s.path, 'source.ts'), text);
  writeFileSync(join(s.path, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(s.path, 'ignored.txt'), 'A.b');
  writeFileSync(join(s.path, 'binary.dat'), Buffer.from([65, 46, 98, 0]));
  writeFileSync(join(s.path, 'large.txt'), 'A.b' + 'x'.repeat(1024 * 1024));
  mkdirSync(join(s.path, '.corral'));
  writeFileSync(join(s.path, '.corral', 'private.txt'), 'A.b');
  mkdirSync(join(s.path, '.corral-state'));
  writeFileSync(join(s.path, '.corral-state', 'config.json'), 'A.b');
  symlinkSync(join(s.path, 'source.ts'), join(s.path, 'link.ts'));
  const before = execFileSync('git', ['status', '--porcelain'], { cwd: s.path }).toString();
  const result = await s.service.searchContents('s1', s.input);
  expect(result).toMatchObject({
    target: s.target,
    queryId: 'query_1',
    query: 'A.b',
    caseSensitive: false,
    truncated: false,
    skippedFiles: 2,
  });
  expect(result.matches).toEqual([
    {
      path: 'source.ts',
      sha256: hash(text),
      range: { startLine: 1, startColumn: 6, endLine: 1, endColumn: 9 },
      preview: '😀 İ A.b A.B',
    },
    {
      path: 'source.ts',
      sha256: hash(text),
      range: { startLine: 1, startColumn: 10, endLine: 1, endColumn: 13 },
      preview: '😀 İ A.b A.B',
    },
    {
      path: 'source.ts',
      sha256: hash(text),
      range: { startLine: 2, startColumn: 1, endLine: 2, endColumn: 4 },
      preview: 'A.b AxB',
    },
  ]);
  expect(
    (await s.service.searchContents('s1', { ...s.input, caseSensitive: true })).matches,
  ).toHaveLength(2);
  expect((await s.service.readDocument('s1', 'source.ts')).version?.sha256).toBe(
    result.matches[0]?.sha256,
  );
  expect(execFileSync('git', ['status', '--porcelain'], { cwd: s.path }).toString()).toBe(before);
  expect(readFileSync(join(s.original, 'base.txt'), 'utf8')).toBe('original text\n');
});

it('keeps disk order, byte hashes and Unicode columns across a long run of misses', async () => {
  const s = await setup();
  const body = `\uFEFF😀 Key\r${'unrelated\r\n'.repeat(8192)}한글 KEY\r\nkey`;
  for (let i = 0; i < 75; i++) {
    writeFileSync(join(s.path, `p${String(i).padStart(2, '0')}.txt`), i === 68 ? body : 'plain');
  }
  writeFileSync(join(s.path, 'q.dat'), Buffer.from([0xc0, 0x80]));
  writeFileSync(join(s.path, 'r.txt'), 'end key');
  const request = { ...s.input, query: 'key' };
  const first = await s.service.searchContents('s1', request);
  expect(first).toMatchObject({ scannedFiles: 77, skippedFiles: 1, truncated: false });
  expect(
    first.matches.map((hit) => [hit.path, hit.range.startLine, hit.range.startColumn]),
  ).toEqual([
    ['p68.txt', 1, 5],
    ['p68.txt', 8194, 4],
    ['p68.txt', 8195, 1],
    ['r.txt', 1, 5],
  ]);
  expect(first.matches[0]).toMatchObject({ preview: '\uFEFF😀 Key', sha256: hash(body) });
  writeFileSync(join(s.path, 'p68.txt'), 'new key');
  const next = await s.service.searchContents('s1', request);
  expect(next.matches.map((hit) => hit.preview)).toEqual(['new key', 'end key']);
});

it('counts the 201st match, not the 200th, as truncation even across files', async () => {
  const s = await setup();
  for (let i = 0; i < 70; i++) writeFileSync(join(s.path, `p${i}.txt`), 'none');
  writeFileSync(join(s.path, 'a.txt'), 'A.b\n'.repeat(200));
  const exact = await s.service.searchContents('s1', s.input);
  expect(exact).toMatchObject({ truncated: false, scannedFiles: 72 });
  expect(exact.matches).toHaveLength(200);
  writeFileSync(join(s.path, 'base.txt'), 'A.b');
  const limited = await s.service.searchContents('s1', s.input);
  expect(limited).toMatchObject({ truncated: true, scannedFiles: 72 });
  expect(limited.matches).toEqual(exact.matches);
});

it.runIf(process.platform !== 'win32')(
  'resumes at the first unconfirmed file on an invalid helper reply',
  async () => {
    const engine = new CodeEngine({
      helper: () => process.execPath,
      launch: (node) =>
        spawn(
          node,
          [
            '-e',
            `
      const input = require('node:readline').createInterface({input:process.stdin});
      input.on('line', line => {
        const {id, files} = JSON.parse(line);
        console.log(JSON.stringify({id, scannedFiles:files.length+1, skippedFiles:0, readBytes:1, truncated:false}));
      });
    `,
          ],
          { stdio: 'pipe' },
        ),
    });
    const s = await setup(engine);
    for (let i = 0; i < 40; i++)
      writeFileSync(join(s.path, `${i}.txt`), i % 8 === 0 ? 'A.b' : 'none');
    const result = await s.service.searchContents('s1', s.input);
    expect(result).toMatchObject({ scannedFiles: 41, skippedFiles: 0, truncated: false });
    expect(result.matches.map((m) => m.path)).toEqual([
      '0.txt',
      '16.txt',
      '24.txt',
      '32.txt',
      '8.txt',
    ]);
    expect(engine.scanning).toBe(false);
  },
);

it.runIf(process.platform !== 'win32')(
  'cancels the active helper without resuming the search on the host',
  async () => {
    const engine = new CodeEngine({
      helper: () => process.execPath,
      launch: (node) => spawn(node, ['-e', 'process.stdin.resume()'], { stdio: 'pipe' }),
    });
    const s = await setup(engine);
    for (let i = 0; i < 40; i++) writeFileSync(join(s.path, `${i}.txt`), 'A.b');
    const controller = new AbortController();
    const pending = s.service.searchContents('s1', s.input, controller.signal);
    await expect.poll(() => engine.scanning).toBe(true);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
    expect(engine.scanning).toBe(false);
  },
);

it('rejects foreign or stale copy targets while preserving the existing read-only trust policy', async () => {
  const s = await setup();
  await expect(
    s.service.searchContents('s1', { ...s.input, target: { ...s.target, hostId: 'another' } }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(
    s.service.searchContents('s1', {
      ...s.input,
      target: { ...s.target, copyGeneration: s.target.copyGeneration + 1 },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it('cancels pending work and reports bounded results and disk-read truncation', async () => {
  const s = await setup();
  const cancelled = new AbortController();
  const pending = s.service.searchContents('s1', s.input, cancelled.signal);
  cancelled.abort();
  await expect(pending).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
  writeFileSync(join(s.path, 'matches.txt'), 'A.b\n'.repeat(201));
  const limited = await s.service.searchContents('s1', s.input);
  expect(limited.matches).toHaveLength(200);
  expect(limited.truncated).toBe(true);
  rmSync(join(s.path, 'matches.txt'));
  for (let index = 0; index < 9; index++)
    writeFileSync(join(s.path, `large-${index}.txt`), 'x'.repeat(1024 * 1024));
  const bounded = await s.service.searchContents('s1', s.input);
  expect(bounded.matches).toEqual([]);
  expect(bounded.truncated).toBe(true);
  expect(bounded.scannedFiles).toBeLessThanOrEqual(8);

  for (let i = 0; i < 8; i++) writeFileSync(join(s.path, `z${i}.txt`), 'A.b');
  const longLine = `${'x'.repeat(1024 * 1024 - 3)}A.b`;
  for (const i of [1, 6, 8]) writeFileSync(join(s.path, `large-${i}.txt`), longLine);
  const mixed = await s.service.searchContents('s1', s.input);
  expect(mixed.truncated).toBe(true);
  expect(mixed.scannedFiles).toBe(8);
  expect(mixed.matches.map((m) => m.path)).toEqual(['large-1.txt', 'large-6.txt']);
  expect(mixed.matches[0]).toMatchObject({ sha256: hash(longLine), preview: longLine.slice(-123) });
});

it('searches only the chosen direct folder with the same exclusions, refusing changed bindings', async () => {
  const s = await setup();
  const target = { kind: 'project' as const, id: 'default', bindingId: s.target.bindingId };
  const request = { ...s.input, target };
  writeFileSync(join(s.original, 'only-source.txt'), 'first\nA.b');
  writeFileSync(join(s.path, 'only-copy.txt'), 'A.b');
  writeFileSync(join(s.original, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(s.original, 'ignored.txt'), 'A.b');
  mkdirSync(join(s.original, '.corral'));
  writeFileSync(join(s.original, '.corral', 'hidden.txt'), 'A.b');
  mkdirSync(join(s.original, '.corral-state'));
  writeFileSync(join(s.original, '.corral-state', 'config.json'), 'A.b');
  symlinkSync(join(s.path, 'only-copy.txt'), join(s.original, 'outside.txt'));
  expect(s.service.sessionFiles('s_direct')).toEqual({ mode: 'direct' });
  const result = await s.service.searchContents('s_direct', request);
  expect(
    FileEditPreview.safeParse({
      target,
      kind: 'replace',
      requestId: 'replace',
      replacement: '',
      query: 'A.b',
    }).success,
  ).toBe(false);
  expect(result.target).toEqual(target);
  expect(result.matches.map((hit) => [hit.path, hit.range.startLine])).toEqual([
    ['only-source.txt', 2],
  ]);
  await expect(
    s.service.searchContents('s_direct', {
      ...request,
      target: { ...target, bindingId: 'replaced' },
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(
    s.service.searchContents('s_direct', { ...request, target: { ...target, id: 'foreign' } }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  renameSync(s.original, s.original + '-moved');
  await expect(s.service.searchContents('s_direct', request)).rejects.toMatchObject({
    code: 'TARGET_NOT_FOUND',
  });
});

it('refuses an unreadable worktree and cannot be redirected to its matching source folder', async () => {
  const s = await setup();
  writeFileSync(join(s.original, 'only-source.txt'), 'A.b');
  renameSync(s.path, s.path + '-moved');
  await expect(s.service.searchContents('s1', s.input)).rejects.toMatchObject({
    code: 'TARGET_NOT_FOUND',
  });
  await expect(
    s.service.searchContents('s1', {
      ...s.input,
      target: { kind: 'project', id: 'default', bindingId: s.target.bindingId },
    }),
  ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
});

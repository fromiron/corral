import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { link, open, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectCheckpointStore } from '../src/files/direct-checkpoints.ts';
import { WorkspaceService } from '../src/files/service.ts';
import { VerificationRunner } from '../src/files/verification.ts';

// Direct mode reads and searches the linked folder, and runs commands there.
// File tools do not write. A working copy, when present, is still the only tree the run uses.

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'corral-direct-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const live = () => ({ aborted: false, onCancel: () => () => {} });

function filePaths(result: Record<string, unknown>): string[] {
  if (!Array.isArray(result.files)) throw new Error('expected a file list');
  return result.files.map((file) => {
    if (
      typeof file !== 'object' ||
      file === null ||
      !('path' in file) ||
      typeof file.path !== 'string'
    )
      throw new Error('expected a file path');
    return file.path;
  });
}

function database() {
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_1', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_copy', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_1', 'request_run_1', 'h', '{"permissionMode":"ask"}', 'running', 0, '{}', 'x', 'default', 'session_1')`,
  ).run();
  db.prepare(
    "INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision, created_at, updated_at, archived_at, entries_json) VALUES ('session_2', 'default', 't', '', 0, 1, 'x', 'x', NULL, '[]')",
  ).run();
  db.prepare(
    `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_2', 'request_run_2', 'h', '{"permissionMode":"auto"}', 'running', 0, '{}', 'x', 'default', 'session_2')`,
  ).run();
  db.prepare(
    `INSERT INTO runs (id, request_id, spec_hash, snapshot_json, status, last_seq,
       projection_json, started_at, project_id, session_id)
     VALUES ('run_copy', 'request_run_copy', 'h', '{}', 'running', 0, '{}', 'x', 'default', 'session_copy')`,
  ).run();
  return db;
}

async function directFolder(
  shares = false,
  git = false,
  io?: ConstructorParameters<typeof WorkspaceService>[0]['io'],
) {
  const root = temp();
  const outside = temp();
  writeFileSync(join(outside, 'secret.txt'), 'secret-bytes');
  writeFileSync(join(root, 'a.txt'), 'needle\n');
  writeFileSync(join(root, 'other.txt'), 'nope\n');
  if (git) {
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'add', 'a.txt', 'other.txt']);
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@e',
      'commit',
      '-qm',
      'base',
    ]);
  }
  symlinkSync(outside, join(root, 'outside'));
  symlinkSync(join(outside, 'secret.txt'), join(root, 'linked.txt'));
  const db = database();
  const service = new WorkspaceService({
    db,
    clock: new FakeClock(),
    worktreeRoot: join(temp(), 'worktrees'),
    forbidden: [],
    allowSharedDevelopment: shares,
    io,
  });
  await service.bind('default', root);
  const call = (name: 'list_files' | 'read_file' | 'write_file', args: Record<string, unknown>) =>
    service.execute(
      { name, args, runId: 'run_1', executionId: 'exec_1', toolCallId: `tool_${Math.random()}` },
      live(),
    );
  return { root, outside, db, service, call };
}

function command(runId: string, effectId: string, line: string) {
  return {
    runId,
    executionId: `exec_${effectId}`,
    attemptNo: 1,
    effectId,
    request: { command: line },
  };
}

async function prepareRestore(s: Awaited<ReturnType<typeof directFolder>>, line: string) {
  const sessionId = 'session_2';
  const runId = 'run_2';
  s.service.acquireRun(runId, sessionId, true);
  const input = command(runId, 'edit', line);
  const plan = await s.service.planCommand(input, live());
  expect((await s.service.runCommand(input, plan, plan.fingerprint, live())).exitCode).toBe(0);
  s.service.releaseRun(runId, true);
  const point = s.service.checkpoints(sessionId).find((p) => p.kind === 'before_run');
  if (!point?.manifestHash) throw new Error('missing request restore point');
  const { checkpointId, manifestHash } = point;
  const { expectedTree } = await s.service.planCheckpointRestore(
    sessionId,
    checkpointId,
    manifestHash,
  );
  return () =>
    s.service.restoreCheckpoint(sessionId, {
      operationId: 'restore',
      checkpointId,
      manifestHash,
      expectedTree,
    });
}

function cancellable() {
  let aborted = false;
  const listeners = new Set<() => void>();
  return {
    get aborted() {
      return aborted;
    },
    onCancel(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    cancel() {
      aborted = true;
      for (const fn of listeners) fn();
    },
  };
}

/** The durable writer reservations held now (direct mode: only a running command's). */
function folderWriters(db: ReturnType<typeof database>) {
  return db
    .prepare(
      "SELECT owner_kind, owner_id, state FROM workspace_access WHERE writer=1 AND state IN ('active','uncertain')",
    )
    .all() as { owner_kind: string; owner_id: string; state: string }[];
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error('condition not reached');
}

async function snapshotIntent(s: Awaited<ReturnType<typeof directFolder>>, script?: string) {
  const version = await s.service.view('default');
  if (!version) throw new Error('No binding');
  if (script) writeFileSync(join(s.root, 'verify.cjs'), script);
  const binding = await s.service.configure('default', {
    expectedBindingId: version.bindingId,
    expectedChecksRevision: version.checksRevision,
    verifyCommands: [
      {
        id: 'unit',
        name: 'Unit',
        argv: [process.execPath, script ? 'verify.cjs' : '--version'],
        timeoutMs: 10000,
      },
    ],
  });
  if (script) {
    const scope = await s.service.reviewTarget('session_1');
    s.service.sharedConfig.trustScope(scope, s.service.sharedConfig.view(scope).diskHash!);
  }
  return {
    operationId: 'once',
    commandId: 'unit',
    expectedBindingId: binding.bindingId,
    expectedChecksRevision: binding.checksRevision,
    expectedIdentity: s.service.grantTargetIdentity('session_1')!,
  };
}

describe('explicit direct snapshot verification', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([true, false])(
    'checks only current eligible bytes in an independent disposable Git repository (git=%s)',
    async (isGit) => {
      const s = await directFolder(false, isGit);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: s.root });
      try {
        writeFileSync(join(s.root, 'old.txt'), 'old checkpoint only');
        s.service.acquireRun('run_1', 'session_1', true);
        await s.service.prepareRun('run_1', true);
        s.service.releaseRun('run_1', true);
        const point = s.service.checkpoints('session_1')[0]!;
        expect(point.tree).toBeTruthy();
        const old = git('hash-object', 'old.txt').toString().trim();
        rmSync(join(s.root, 'old.txt'));
        mkdirSync(join(s.root, '.corral'));
        mkdirSync(join(s.root, 'node_modules'));
        for (const path of [
          '.corral/private',
          'node_modules/private',
          '.env.local',
          'credentials.json',
          'ignored.txt',
        ])
          writeFileSync(join(s.root, path), 'hidden');
        writeFileSync(join(s.root, '.gitignore'), 'ignored.txt\n');
        if (process.platform !== 'win32') execFileSync('mkfifo', [join(s.root, 'pipe')]);
        if (isGit) {
          writeFileSync(join(s.root, 'a.txt'), 'staged');
          git('add', 'a.txt', '.env.local');
        }
        writeFileSync(join(s.root, 'a.txt'), 'current');
        writeFileSync(join(s.root, '.gitattributes'), 'other.txt text eol=crlf\n');
        writeFileSync(join(s.root, 'untracked.txt'), 'extra');
        const body = await snapshotIntent(
          s,
          `
        const fs = require('node:fs');
        const git = (...args) => require('node:child_process').execFileSync('git',args,{stdio:['ignore','pipe','ignore']}).toString().trim();
        const assert = require('node:assert/strict');
        assert.equal(fs.readFileSync('a.txt','utf8'),'current');
        assert.equal(fs.readFileSync('other.txt','utf8'),'nope\\n');
        assert.equal(fs.readFileSync('untracked.txt','utf8'),'extra');
        assert.equal(fs.statSync('a.txt').nlink,1);
        assert.deepEqual(fs.readdirSync('.').sort(),['.git','.gitattributes','.gitignore','a.txt','other.txt','untracked.txt','verify.cjs']);
        assert.equal(git('rev-list','--count','HEAD'),'1');
        assert.throws(()=>git('cat-file','-e','${old}'));
        assert.throws(()=>git('cat-file','-e','${point.tree}'));
        assert.equal(fs.existsSync(git('rev-parse','--git-common-dir')+'/objects/info/alternates'),false);
        console.log('verified');
      `,
        );
        const original = () =>
          isGit
            ? {
                refs: git('show-ref'),
                worktrees: git('worktree', 'list', '--porcelain'),
                index: readFileSync(join(s.root, '.git', 'index')),
                objects: git('count-objects', '-v'),
              }
            : { git: existsSync(join(s.root, '.git')) };
        const before = original();
        const capture = vi.spyOn(DirectCheckpointStore.prototype, 'capture');
        const run = vi.spyOn(VerificationRunner.prototype, 'run');
        expect(s.service.snapshotVerifications('session_1').records).toEqual([]);
        expect(capture).not.toHaveBeenCalled();
        const id = await s.service.startSnapshotVerification('session_1', body);
        expect(folderWriters(s.db)).toEqual([]);
        expect(original()).toEqual(before);
        writeFileSync(join(s.root, 'a.txt'), 'later');
        writeFileSync(join(s.root, 'verify.cjs'), 'process.exit(1)');
        const report = await s.service.waitVerification(id);
        expect(report).toMatchObject({
          owner: {
            kind: 'direct_snapshot',
            sessionId: 'session_1',
            operationId: 'once',
            identity: body.expectedIdentity,
          },
          verdict: 'pass',
          cleanupConfirmed: true,
          targetUnchanged: true,
          output: { text: 'verified\n' },
        });
        expect(report).not.toHaveProperty('sourceHead');
        expect(report.owner).not.toHaveProperty('runId');
        expect(original()).toEqual(before);
        expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('later');
        expect(s.service.snapshotVerifications('session_1').records).toMatchObject([
          { report, tree: report.tree, configChanged: false },
        ]);
        expect(capture).toHaveBeenCalledTimes(1);
        expect(s.service.checkpoints('session_1')).toEqual([point]);
        const input = run.mock.calls[0]![0];
        for (const dir of [input.sourceDirectory, input.copyRoot]) {
          expect(dir.startsWith(s.root + '/')).toBe(false);
          expect(existsSync(dir)).toBe(false);
        }
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it.skipIf(process.platform !== 'linux').each([true, false])(
    'rejects non-UTF-8 filenames before admitting a partial snapshot (git=%s)',
    async (isGit) => {
      const s = await directFolder(false, isGit);
      try {
        const body = await snapshotIntent(s);
        writeFileSync(join(s.root, 'good.txt'), 'good');
        writeFileSync(Buffer.concat([Buffer.from(`${s.root}/bad-`), Buffer.from([0xff])]), 'bad');
        if (isGit) execFileSync('git', ['add', '.'], { cwd: s.root });
        await expect(s.service.startSnapshotVerification('session_1', body)).rejects.toMatchObject({
          code: 'CAPABILITY_DENIED',
          message: expect.stringContaining('UTF-8'),
        });
        expect(folderWriters(s.db)).toEqual([]);
        expect(s.service.snapshotVerifications('session_1').records).toEqual([]);
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('preserves a leading UTF-8 BOM in the first filename of a snapshot', async () => {
    const root = temp();
    const store = new DirectCheckpointStore(temp());
    const name = '\ufeff한글.txt';
    writeFileSync(join(root, name), 'content');
    const { tree } = await store.capture(
      root,
      false,
      async (dir, path) => {
        const bytes = readFileSync(join(dir, path));
        return { bytes, size: bytes.length };
      },
      { excludedRoots: [] },
    );
    if (!tree) throw new Error('Missing snapshot tree');
    const names = execFileSync('git', ['ls-tree', '-z', '--name-only', tree], {
      cwd: store.directory,
    });
    expect(names).toEqual(Buffer.from(`${name}\0`));
  });

  it('refuses active and uncertain writers on a shared host, oversized files and missing Git without admission', async () => {
    const s = await directFolder(true);
    try {
      const body = await snapshotIntent(s);
      const start = () => s.service.startSnapshotVerification('session_1', body);
      s.db
        .prepare(
          `INSERT INTO workspace_access VALUES ('user','writer','session_2',?,1,1,'active',NULL)`,
        )
        .run(s.root);
      await expect(start()).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
      s.db.prepare("UPDATE workspace_access SET state='uncertain'").run();
      await expect(start()).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
      s.db.prepare("UPDATE workspace_access SET state='released'").run();
      writeFileSync(join(s.root, 'large'), Buffer.alloc(8 * 1024 * 1024 + 1));
      await expect(start()).rejects.toMatchObject({ code: 'LIMIT_REACHED' });
      vi.stubEnv('PATH', s.outside);
      await expect(start()).rejects.toMatchObject({ code: 'GIT_NOT_INSTALLED' });
      expect(folderWriters(s.db)).toEqual([]);
      expect(s.db.prepare('SELECT id FROM verifications').all()).toEqual([]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it.each(['edit', 'delete', 'displace'] as const)(
    'refuses a concurrent %s during capture and releases the reservation',
    async (change) => {
      const s = await directFolder();
      try {
        const body = await snapshotIntent(s);
        const capture = DirectCheckpointStore.prototype.capture;
        let snapshotDirectory = '';
        vi.spyOn(DirectCheckpointStore.prototype, 'capture').mockImplementationOnce(async function (
          this: DirectCheckpointStore,
          root,
          isGit,
          read,
          options,
        ) {
          snapshotDirectory = this.directory;
          expect(folderWriters(s.db)).toMatchObject([{ owner_kind: 'user', state: 'active' }]);
          const result = await capture.call(
            this,
            root,
            isGit,
            async (...args) => {
              if (change === 'delete' && args[1] === 'a.txt') await unlink(join(root, 'a.txt'));
              const value = await read(...args);
              if (change === 'edit' && args[1] === 'a.txt')
                writeFileSync(join(root, 'a.txt'), 'edited\n');
              return value;
            },
            options,
          );
          if (change === 'displace') {
            await rename(s.root, join(s.outside, 'old'));
            mkdirSync(s.root);
          }
          return result;
        });
        await expect(s.service.startSnapshotVerification('session_1', body)).rejects.toMatchObject({
          code: 'REVISION_CONFLICT',
        });
        expect(folderWriters(s.db)).toEqual([]);
        expect(s.db.prepare('SELECT id FROM verifications').all()).toEqual([]);
        expect(snapshotDirectory).not.toBe('');
        expect(existsSync(snapshotDirectory)).toBe(false);
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('refuses a live folder command without waiting to capture after the writer exits', async () => {
    const s = await directFolder(true);
    try {
      const body = await snapshotIntent(s);
      s.service.acquireRun('run_2', 'session_2', true);
      const input = command('run_2', 'writer', 'while [ ! -f go ]; do sleep 0.02; done');
      const running = s.service.runCommand(
        input,
        await s.service.planCommand(input, live()),
        null,
        live(),
      );
      await until(() => folderWriters(s.db).length === 1);
      const attempt = s.service.startSnapshotVerification('session_1', body);
      writeFileSync(join(s.root, 'go'), '');
      await expect(attempt).rejects.toMatchObject({ code: 'RUN_ALREADY_ACTIVE' });
      expect(await running).toMatchObject({ exitCode: 0 });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it.skipIf(process.platform === 'win32')(
    'never runs a registered absolute executable inside the original folder',
    async () => {
      const s = await directFolder();
      try {
        const script = join(s.root, 'entry');
        writeFileSync(script, '#!/bin/sh\necho unsafe\n', { mode: 0o700 });
        const body = await snapshotIntent(s);
        const saved = await s.service.configure('default', {
          expectedBindingId: body.expectedBindingId,
          expectedChecksRevision: body.expectedChecksRevision,
          verifyCommands: [{ id: 'unit', name: 'Unit', argv: [script], timeoutMs: 5000 }],
        });
        const id = await s.service.startSnapshotVerification('session_1', {
          ...body,
          expectedChecksRevision: saved.checksRevision,
        });
        expect(await s.service.waitVerification(id)).toMatchObject({
          state: 'error',
          verdict: 'inconclusive',
          cleanupConfirmed: true,
          output: { text: '' },
        });
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('rejects stale identity, worktrees, PR origin, independent drafts and missing links before capture', async () => {
    const s = await directFolder(false, true);
    try {
      const body = await snapshotIntent(s);
      await s.service.createWorktree('session_copy', 'default');
      s.db
        .prepare("UPDATE work_sessions SET review_pr_origin_json='{}' WHERE id='session_2'")
        .run();
      s.db
        .prepare(
          "INSERT INTO conversation_branch_drafts VALUES ('draft','h','session_1','{}','{}',?,1)",
        )
        .run(body.expectedBindingId);
      const capture = vi.spyOn(DirectCheckpointStore.prototype, 'capture');
      for (const id of ['session_copy', 'session_2', 'session_1']) {
        expect(s.service.snapshotVerifications(id).target).toBeNull();
        await expect(s.service.startSnapshotVerification(id, body)).rejects.toMatchObject({
          code: 'CAPABILITY_DENIED',
        });
      }
      s.db.prepare('DELETE FROM conversation_branch_drafts').run();
      for (const change of [{ expectedIdentity: '1'.repeat(64) }, { expectedBindingId: 'other' }])
        await expect(
          s.service.startSnapshotVerification('session_1', { ...body, ...change }),
        ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      await expect(
        s.service.startSnapshotVerification('session_1', { ...body, commandId: 'unknown' }),
      ).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
      s.db.prepare("UPDATE session_worktrees SET removed_at='x'").run();
      await s.service.unbind('default');
      expect(s.service.snapshotVerifications('session_1').target).toBeNull();
      await expect(s.service.startSnapshotVerification('session_1', body)).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      expect(capture).not.toHaveBeenCalled();
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it.each(['approval', 'registration', 'identity'] as const)(
    'checks %s again between admission and process launch',
    async (change) => {
      const s = await directFolder();
      try {
        const body = await snapshotIntent(s, "console.log('must not run')");
        const id = await s.service.startSnapshotVerification('session_1', body);
        if (change === 'approval') s.service.sharedConfig.revoke('default');
        if (change === 'registration')
          await s.service.configure('default', {
            expectedBindingId: body.expectedBindingId,
            expectedChecksRevision: body.expectedChecksRevision,
            verifyCommands: [],
          });
        if (change === 'identity') {
          await rename(s.root, join(s.outside, 'old'));
          mkdirSync(s.root);
        }
        expect(await s.service.waitVerification(id)).toMatchObject({
          state: 'error',
          verdict: 'inconclusive',
          cleanupConfirmed: true,
          output: { text: '' },
        });
        expect(await s.service.startSnapshotVerification('session_1', body)).toBe(id);
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );
});

describe('direct folder file access', () => {
  it.each(['delete', 'replace'])(
    'preserves a save during a restore that would %s the file',
    async (change) => {
      let target = '';
      const s = await directFolder(false, false, {
        rename: async (from, to) => {
          if (from === target) writeFileSync(target, 'editor save');
          return rename(from, to);
        },
      });
      try {
        const file = change === 'delete' ? 'new.txt' : 'a.txt';
        target = join(s.root, file);
        const restore = await prepareRestore(s, 'echo proposed > ' + file);
        expect(await restore()).toMatchObject({ state: 'partial' });
        expect(readFileSync(target, 'utf8')).toBe('editor save');
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it.each(['a.txt', 'other.txt'])(
    'preserves a late save through an open file while retiring %s',
    async (file) => {
      let editor: Awaited<ReturnType<typeof open>> | undefined;
      const s = await directFolder(false, false, {
        unlink: async (path) => {
          if (String(path).endsWith('/before/' + file))
            await editor?.write('editor save', 0, 'utf8');
          return unlink(path);
        },
      });
      try {
        const restore = await prepareRestore(s, 'echo a > a.txt && echo b > other.txt');
        const target = join(s.root, 'a.txt');
        editor = await open(target, 'r+');
        expect(await restore()).toMatchObject({ state: 'partial' });
        expect(readFileSync(target, 'utf8')).toBe('editor save');
      } finally {
        await editor?.close();
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('preserves a new file created while restoring a deletion', async () => {
    let target = '';
    const s = await directFolder(false, false, {
      link: async (from, to) => {
        if (to === target) writeFileSync(target, 'saved during install', { flag: 'wx' });
        return link(from, to);
      },
    });
    try {
      target = join(s.root, 'a.txt');
      const restore = await prepareRestore(s, 'rm a.txt');
      expect(await restore()).toMatchObject({ state: 'partial' });
      expect(readFileSync(target, 'utf8')).toBe('saved during install');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('keeps an installed file and restores a displaced file when its link fails, including on replay', async () => {
    let failAt = '';
    const s = await directFolder(false, false, {
      link: async (from, to) => {
        if (to === failAt && String(from).includes('/after/'))
          throw Object.assign(Error('installation failed'), { code: 'EIO' });
        return link(from, to);
      },
    });
    try {
      const restore = await prepareRestore(s, 'echo a > a.txt && echo b > other.txt');
      failAt = join(s.root, 'other.txt');
      const receipt = await restore();
      expect(receipt).toMatchObject({ state: 'partial', beforeCheckpointId: expect.any(String) });
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\n');
      expect(readFileSync(failAt, 'utf8')).toBe('b\n');
      expect(await restore()).toEqual(receipt);
      expect(readFileSync(failAt, 'utf8')).toBe('b\n');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
  it('a newly linked folder is read and worked in with no trust step', async () => {
    const root = temp();
    writeFileSync(join(root, 'a.txt'), 'needle\n');
    const db = database();
    const service = new WorkspaceService({
      db,
      clock: new FakeClock(),
      worktreeRoot: join(temp(), 'worktrees'),
      forbidden: [],
    });
    try {
      await service.bind('default', root);
      expect(service.sessionFiles('session_1')).toMatchObject({ mode: 'direct' });
      expect(service.available('run_1')).toBe(true);
      const listed = await service.execute(
        {
          name: 'list_files',
          args: {},
          runId: 'run_1',
          executionId: 'exec_1',
          toolCallId: 'tool_list',
        },
        live(),
      );
      expect(filePaths(listed)).toContain('a.txt');
      service.acquireRun('run_1', 'session_1', true);
      await service.prepareRun('run_1');
      const plan = await service.planCommand(command('run_1', 'effect_new', 'printf ok'), live());
      expect(plan.cwd).toBe('.');
    } finally {
      await service.dispose();
      db.close();
    }
  });

  it.each(['Git', 'non-Git'] as const)(
    'M2 prepares a restorable point before the first direct write in a %s folder',
    async (kind) => {
      const s = await directFolder(false, kind === 'Git');
      const points = () =>
        s.service
          .checkpoints('session_2')
          .filter(
            (p) =>
              p.runId === 'run_2' &&
              p.target === 'original' &&
              p.kind === 'before_run' &&
              p.state === 'ready',
          );
      try {
        s.service.acquireRun('run_2', 'session_2', true);
        await s.service.prepareRun('run_2');
        const observed: { before: string; ids: string[] }[] = [];
        for (const value of ['first', 'second']) {
          const input = command(
            'run_2',
            value,
            `node -e "require('fs').writeFileSync('a.txt','${value}')"`,
          );
          const plan = await s.service.planCommand(input, live());
          const report = await s.service.runCommand(input, plan, null, live(), undefined, () => {
            observed.push({
              before: readFileSync(join(s.root, 'a.txt'), 'utf8'),
              ids: points().map((p) => p.checkpointId),
            });
          });
          expect(report.exitCode).toBe(0);
        }
        expect(observed.map((item) => item.before)).toEqual(['needle\n', 'first']);
        expect(observed[0]?.ids, 'ready original-folder checkpoint at first dispatch').toHaveLength(
          1,
        );
        expect(observed[1]?.ids).toEqual(observed[0]?.ids);
        s.service.releaseRun('run_2', true);
        writeFileSync(join(s.root, 'other.txt'), 'independent edit');
        const [point] = points();
        if (!point?.manifestHash) throw new Error('missing checkpoint manifest');
        const plan = await s.service.planCheckpointRestore(
          'session_2',
          point.checkpointId,
          point.manifestHash,
        );
        expect(plan.files.map((file) => file.path)).toEqual(['a.txt']);
        const restored = await s.service.restoreCheckpoint('session_2', {
          operationId: 'restore_request',
          checkpointId: point.checkpointId,
          manifestHash: point.manifestHash,
          expectedTree: plan.expectedTree,
        });
        expect(restored.state).toBe('applied');
        expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\n');
        expect(readFileSync(join(s.root, 'other.txt'), 'utf8')).toBe('independent edit');
        expect(readFileSync(join(s.outside, 'secret.txt'), 'utf8')).toBe('secret-bytes');
        if (kind === 'Git') {
          await s.service.createWorktree('session_2', 'default');
          expect(s.service.runStartFiles('run_2')).toBeNull();
        }
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('M2 excludes an interleaved same-file edit while restoring the request’s other file', async () => {
    const s = await directFolder();
    try {
      const execute = async (runId: string, id: string, line: string) => {
        const input = command(runId, id, line);
        const plan = await s.service.planCommand(input, live());
        expect((await s.service.runCommand(input, plan, plan.fingerprint, live())).exitCode).toBe(
          0,
        );
      };
      s.service.acquireRun('run_1', 'session_1', true);
      s.service.acquireRun('run_2', 'session_2', true);
      await execute('run_2', 'a1', 'echo A1 >> a.txt && echo A1 >> other.txt');
      await execute('run_1', 'b1', 'echo B >> a.txt');
      await execute('run_2', 'a2', 'echo A2 >> a.txt');
      s.service.releaseRun('run_1', true);
      s.service.releaseRun('run_2', true);
      const [point] = s.service.checkpoints('session_2');
      if (!point?.manifestHash) throw new Error('missing request restore point');
      const plan = await s.service.planCheckpointRestore(
        'session_2',
        point.checkpointId,
        point.manifestHash,
      );
      expect(plan.files.map((f) => f.path)).toEqual(['other.txt']);
      expect(plan).toMatchObject({
        excludedPaths: [{ path: 'a.txt', reason: 'ambiguous' }],
        excludedCounts: { ambiguous: 1, unfinished: 0 },
      });
      const restore = {
        operationId: 'restore_a',
        checkpointId: point.checkpointId,
        manifestHash: point.manifestHash,
        expectedTree: plan.expectedTree,
      };
      const receipt = await s.service.restoreCheckpoint('session_2', restore);
      expect(receipt.state).toBe('applied');
      expect(await s.service.restoreCheckpoint('session_2', restore)).toEqual(receipt);
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\nA1\nB\nA2\n');
      expect(readFileSync(join(s.root, 'other.txt'), 'utf8')).toBe('nope\n');
      const undo = s.service
        .checkpoints('session_2')
        .find((p) => p.checkpointId === receipt.beforeCheckpointId)!;
      const back = await s.service.planCheckpointRestore(
        'session_2',
        undo.checkpointId,
        undo.manifestHash!,
      );
      expect(back.files.map((f) => f.path)).toEqual(['other.txt']);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('M2 excludes the visible change of an unfinished direct service', async () => {
    const s = await directFolder();
    try {
      s.service.acquireRun('run_2', 'session_2', true);
      const input = command('run_2', 'service', 'echo pending > pending.txt && sleep 30');
      const call = { ...input, request: { ...input.request, mode: 'service' as const } };
      const plan = await s.service.planCommand(call, live());
      await s.service.runCommand(call, plan, null, live());
      await until(() => existsSync(join(s.root, 'pending.txt')));
      const [point] = s.service.checkpoints('session_2');
      if (!point?.manifestHash) throw new Error('missing request restore point');
      const restore = await s.service.planCheckpointRestore(
        'session_2',
        point.checkpointId,
        point.manifestHash,
      );
      expect(restore).toMatchObject({
        files: [],
        excludedPaths: [{ path: 'pending.txt', reason: 'unfinished' }],
        excludedCounts: { ambiguous: 0, unfinished: 1 },
      });
      await s.service.stopRunServices('run_2');
      const settled = await s.service.planCheckpointRestore(
        'session_2',
        point.checkpointId,
        point.manifestHash,
      );
      expect(settled.files.map((f) => f.path)).toEqual(['pending.txt']);
      await expect(
        s.service.restoreCheckpoint('session_2', {
          operationId: 'stale_preview',
          checkpointId: point.checkpointId,
          manifestHash: point.manifestHash,
          expectedTree: restore.expectedTree,
        }),
      ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect(existsSync(join(s.root, 'pending.txt'))).toBe(true);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('M2 refuses a direct restore when a person changed the verified postimage', async () => {
    const s = await directFolder();
    try {
      s.service.acquireRun('run_2', 'session_2', true);
      await s.service.prepareRun('run_2');
      const call = command('run_2', 'one_write', 'echo by-command > a.txt');
      const report = await s.service.runCommand(
        call,
        await s.service.planCommand(call, live()),
        null,
        live(),
      );
      expect(report.exitCode).toBe(0);
      s.service.releaseRun('run_2', true);
      const point = s.service
        .checkpoints('session_2')
        .find((p) => p.target === 'original' && p.runId === 'run_2' && p.kind === 'before_run');
      if (!point?.manifestHash) throw new Error('missing request restore point');
      const plan = await s.service.planCheckpointRestore(
        'session_2',
        point.checkpointId,
        point.manifestHash,
      );
      writeFileSync(join(s.root, 'a.txt'), 'edited after the request');
      await expect(
        s.service.restoreCheckpoint('session_2', {
          operationId: 'stale_restore',
          checkpointId: point.checkpointId,
          manifestHash: point.manifestHash,
          expectedTree: plan.expectedTree,
        }),
      ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('edited after the request');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('M2 refuses the first direct write if its restore point cannot commit', async () => {
    const s = await directFolder();
    try {
      s.db.exec(
        "CREATE TRIGGER refuse_point BEFORE INSERT ON file_checkpoints BEGIN SELECT RAISE(ABORT, 'unavailable'); END",
      );
      s.service.acquireRun('run_2', 'session_2', true);
      let dispatched = false;
      const launch = async () => {
        await s.service.prepareRun('run_2');
        const input = command('run_2', 'first_write', 'echo changed > a.txt');
        const plan = await s.service.planCommand(input, live());
        return s.service.runCommand(input, plan, null, live(), undefined, () => {
          dispatched = true;
        });
      };
      await expect(launch()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      expect(dispatched).toBe(false);
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\n');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it.each([true, false])(
    'keeps manifests and sibling folders discoverable in a large chat folder (git=%s)',
    async (git) => {
      const s = await directFolder(false, git);
      try {
        const path = 'app';
        const app = join(s.root, path);
        for (const dir of ['output', 'reports']) {
          mkdirSync(join(app, dir), { recursive: true });
          for (let i = 0; i < 501; i++) writeFileSync(join(app, dir, String(i)), 'generated');
        }
        mkdirSync(join(app, 'packages', 'adapter'), { recursive: true });
        writeFileSync(join(app, 'package.json'), '{"workspaces":["packages/*"]}');
        writeFileSync(join(app, 'packages', 'adapter', 'package.json'), '{"@example/pi":"1.2.3"}');

        const listed = await s.call('list_files', { path });
        expect(listed.truncated).toBe(true);
        const paths = filePaths(listed);
        expect(paths).toHaveLength(500);
        expect(paths[0]).toBe('app/package.json');
        expect(paths.some((item) => item.startsWith('app/output/'))).toBe(true);
        expect(paths.some((item) => item.startsWith('app/reports/'))).toBe(true);
        const miss = await s.call('list_files', { path, query: '"pi"' });
        expect(miss).toMatchObject({
          files: [],
          truncated: true,
          samplePaths: paths.slice(0, 8),
        });
        expect(JSON.stringify(miss)).not.toContain('1.2.3');
        const staleName = await s.call('list_files', { path, query: '@old-scope/adapter' });
        expect(staleName).toMatchObject({ files: [], truncated: true });
        expect((staleName.samplePaths as string[])[0]).toBe('app/packages/adapter/package.json');
        const found = await s.call('list_files', { path, query: 'pi' });
        expect(found.truncated).toBe(true);
        expect(filePaths(found)).toEqual(['app/packages/adapter/package.json']);
        expect(found).not.toHaveProperty('samplePaths');
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('lists, reads and searches the linked folder and refuses paths that leave it', async () => {
    const s = await directFolder();
    try {
      expect(s.service.sessionFiles('session_1')).toEqual({ mode: 'direct' });
      expect(s.service.available('run_1')).toBe(true);
      const listed = await s.call('list_files', {});
      expect(listed.files).toEqual(
        expect.arrayContaining([
          { path: 'a.txt', bytes: 7 },
          { path: 'other.txt', bytes: 5 },
        ]),
      );
      expect(filePaths(listed)).not.toContain('secret.txt');
      expect(filePaths(listed)).not.toContain('outside/secret.txt');
      expect(await s.call('read_file', { path: 'a.txt' })).toMatchObject({ text: 'needle\n' });
      const found = await s.call('list_files', { query: 'needle' });
      expect(found.files).toEqual([{ path: 'a.txt', bytes: 7, match: { line: 1, offset: 0 } }]);
      const miss = await s.call('list_files', { query: 'secret' });
      expect(miss.files).toEqual([]);
      expect(miss.samplePaths).toEqual(filePaths(listed));
      const folderName = s.root.split('/').at(-1) ?? 'missing';
      for (const path of ['../secret.txt', '/etc/passwd', 'outside/secret.txt', 'linked.txt']) {
        await expect(s.call('read_file', { path })).rejects.toMatchObject({
          code: expect.stringMatching(/CAPABILITY_DENIED|SCHEMA_INVALID|TARGET_NOT_FOUND/),
          message: expect.not.stringContaining(folderName),
        });
      }
      await expect(s.call('list_files', { path: '..' })).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      await expect(
        s.call('write_file', { path: 'a.txt', text: 'changed\n' }),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\n');
      expect(readFileSync(join(s.outside, 'secret.txt'), 'utf8')).toBe('secret-bytes');
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('runs a command in the linked folder only after approval, and drops tools when trust is revoked', async () => {
    const s = await directFolder();
    try {
      s.service.acquireRun('run_1', 'session_1', true);
      await s.service.prepareRun('run_1');
      const input = {
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
        effectId: 'effect_1',
        request: { command: 'test -f a.txt && printf ok' },
      };
      const plan = await s.service.planCommand(input, live());
      expect(plan.cwd).toBe('.');
      expect(JSON.stringify(plan)).not.toContain(s.root);
      await expect(s.service.runCommand(input, plan, null, live())).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      s.db
        .prepare('UPDATE runs SET snapshot_json=? WHERE id=?')
        .run(JSON.stringify({ permissionMode: 'accept_checks' }), input.runId);
      expect(s.service.ownedWorktree(input.runId)).toBeNull();
      expect(() => s.service.resolvePreviewService(input.runId, 'web')).toThrow(
        'owned working copy',
      );
      await expect(s.service.runCommand(input, plan, null, live())).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      expect(readFileSync(join(s.root, 'a.txt'), 'utf8')).toBe('needle\n');
      // In this mode, only the approved launch fingerprint lets the command run.
      const asked = command('run_1', 'effect_asked', 'touch asked');
      const askedPlan = await s.service.planCommand(asked, live());
      await expect(
        s.service.runCommand(asked, askedPlan, 'not-this-fingerprint', live()),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
      expect(existsSync(join(s.root, 'asked'))).toBe(false);
      expect(
        await s.service.runCommand(asked, askedPlan, askedPlan.fingerprint, live()),
      ).toMatchObject({ state: 'completed', exitCode: 0 });
      expect(existsSync(join(s.root, 'asked'))).toBe(true);
      s.db
        .prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?')
        .run('{"permissionMode":"auto"}', 'run_1');
      // The approved command changed the folder, so the earlier plan no longer matches it.
      await expect(s.service.runCommand(input, plan, null, live())).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
      });
      const report = await s.service.runCommand(
        input,
        await s.service.planCommand(input, live()),
        null,
        live(),
      );
      expect(report).toMatchObject({ state: 'completed', exitCode: 0 });
      expect(report.output?.text).toBe('ok');
      expect(report.output?.text).not.toContain(s.root);
      await expect(
        s.service.planCommand(
          { ...input, effectId: 'effect_out', request: { command: 'printf no', cwd: 'outside' } },
          live(),
        ),
      ).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it('a session with a working copy still reads the copy, and a direct command does not pin refs into the folder', async () => {
    const root = temp();
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['config', 'user.email', 't@e'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    writeFileSync(join(root, 'a.txt'), 'committed\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'first'], { cwd: root });
    const db = database();
    const service = new WorkspaceService({
      db,
      clock: new FakeClock(),
      worktreeRoot: join(temp(), 'worktrees'),
      forbidden: [],
    });
    try {
      await service.bind('default', root);
      await service.createWorktree('session_copy', 'default');
      writeFileSync(join(root, 'only-original.txt'), 'later\n');
      const copy = service.copyOf('session_copy')?.worktree;
      if (!copy) throw new Error('missing copy');
      mkdirSync(join(copy, 'from-copy'), { recursive: true });
      writeFileSync(join(copy, 'from-copy.txt'), 'copy\n');
      service.acquireRun('run_copy', 'session_copy', false);
      // A review names the copy and its project's folder as [workspace].
      expect(service.runWorkspaceRoots('run_copy')).toEqual([copy, root]);
      const copyList = await service.execute(
        {
          name: 'list_files',
          args: {},
          runId: 'run_copy',
          executionId: 'exec_copy',
          toolCallId: 'list_copy',
        },
        live(),
      );
      const copyPaths = filePaths(copyList);
      expect(copyPaths).toContain('from-copy.txt');
      expect(copyPaths).not.toContain('only-original.txt');
      const copySearch = await service.execute(
        {
          name: 'list_files',
          args: { query: 'COPY' },
          runId: 'run_copy',
          executionId: 'exec_copy',
          toolCallId: 'search_copy',
        },
        live(),
      );
      expect(filePaths(copySearch)).toEqual(['from-copy.txt']);
      expect(service.sessionFiles('session_copy')).toEqual({ mode: 'copy' });
      service.acquireRun('run_1', 'session_1', true);
      await service.prepareRun('run_1');
      const input = {
        runId: 'run_1',
        executionId: 'exec_1',
        attemptNo: 1,
        effectId: 'effect_direct',
        request: { command: 'printf ok' },
      };
      db.prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?').run(
        '{"permissionMode":"auto"}',
        'run_1',
      );
      const plan = await service.planCommand(input, live());
      await service.runCommand(input, plan, null, live());
      const refs = execFileSync('git', ['show-ref'], { cwd: root }).toString();
      expect(refs).not.toContain('refs/corral/session_1');
      const directList = await service.execute(
        {
          name: 'list_files',
          args: {},
          runId: 'run_1',
          executionId: 'exec_1',
          toolCallId: 'list_direct',
        },
        live(),
      );
      expect(filePaths(directList)).toContain('only-original.txt');
      expect(filePaths(directList)).not.toContain('from-copy.txt');
    } finally {
      await service.dispose();
      db.close();
    }
  });

  it('two sessions in one trusted project both start, and neither holds the folder before a command', async () => {
    const s = await directFolder();
    try {
      s.service.acquireRun('run_1', 'session_1', true);
      s.service.acquireRun('run_2', 'session_2', true);
      await s.service.prepareRun('run_1');
      await s.service.prepareRun('run_2');
      expect(folderWriters(s.db)).toEqual([]);
      // A direct run's work folder is the linked folder; a run never admitted has none.
      expect(s.service.runWorkspaceRoots('run_1')).toEqual([s.root]);
      expect(s.service.runWorkspaceRoots('run_unknown')).toEqual([]);
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  // A local host shares its Paddock, never a linked folder (execution-and-safety.md 직접 모드).
  it.each([
    ['a server', false],
    ['a local host', true],
  ])(
    '%s runs one command at a time in the folder, refuses another while one runs, and releases the folder when it ends',
    async (_host, shares) => {
      const s = await directFolder(shares);
      try {
        s.db
          .prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?')
          .run('{"permissionMode":"auto"}', 'run_1');
        s.service.acquireRun('run_1', 'session_1', true);
        s.service.acquireRun('run_2', 'session_2', true);
        const first = command(
          'run_1',
          'effect_wait',
          'while [ ! -f go ]; do sleep 0.02; done; printf first',
        );
        const running = s.service.runCommand(
          first,
          await s.service.planCommand(first, live()),
          null,
          live(),
        );
        await until(() => folderWriters(s.db).length === 1);
        // Another session's command, and the same run's next command, are refused, not queued.
        for (const next of [
          command('run_2', 'effect_other', 'printf other'),
          command('run_1', 'effect_again', 'printf again'),
        ])
          await expect(s.service.planCommand(next, live())).rejects.toMatchObject({
            code: 'RUN_ALREADY_ACTIVE',
          });
        writeFileSync(join(s.root, 'go'), '');
        expect(await running).toMatchObject({ state: 'completed', exitCode: 0 });
        expect(folderWriters(s.db)).toEqual([]);
        const next = command('run_2', 'effect_next', 'printf next');
        expect(
          await s.service.runCommand(next, await s.service.planCommand(next, live()), null, live()),
        ).toMatchObject({ state: 'completed', exitCode: 0 });
        expect(folderWriters(s.db)).toEqual([]);
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('a cancelled command releases the folder once its end is confirmed', async () => {
    const s = await directFolder();
    try {
      s.db
        .prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?')
        .run('{"permissionMode":"auto"}', 'run_1');
      s.service.acquireRun('run_1', 'session_1', true);
      s.service.acquireRun('run_2', 'session_2', true);
      const slow = command('run_1', 'effect_slow', 'sleep 30');
      const cancellation = cancellable();
      const running = s.service.runCommand(
        slow,
        await s.service.planCommand(slow, live()),
        null,
        cancellation,
      );
      await until(() => folderWriters(s.db).length === 1);
      cancellation.cancel();
      expect(await running).toMatchObject({ cleanupConfirmed: true });
      expect(folderWriters(s.db)).toEqual([]);
      const next = command('run_2', 'effect_after_cancel', 'printf after');
      expect(
        await s.service.runCommand(next, await s.service.planCommand(next, live()), null, live()),
      ).toMatchObject({ state: 'completed' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });

  it.each([
    ['a server', false],
    ['a local host', true],
  ])(
    '%s: a command whose end is unconfirmed stays uncertain, holding the next command only on a server',
    async (_host, shares) => {
      const s = await directFolder(shares);
      try {
        s.db
          .prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?')
          .run('{"permissionMode":"auto"}', 'run_1');
        s.service.acquireRun('run_1', 'session_1', true);
        s.service.acquireRun('run_2', 'session_2', true);
        // The native helper reports that it could not confirm the process group ended.
        const runtime = (
          s.service as unknown as {
            commandRuntime: { startService: (input: { operationId: string }) => unknown };
          }
        ).commandRuntime;
        const launch = runtime.startService;
        runtime.startService = (input) => ({
          operationId: input.operationId,
          started: Promise.resolve(true),
          completion: Promise.resolve({
            operationId: input.operationId,
            state: 'uncertain',
            exitCode: null,
            signal: null,
            timedOut: false,
            cleanupConfirmed: false,
            output: { text: '', bytes: 0, hash: '0'.repeat(64), truncated: false },
          }),
        });
        const lost = command('run_1', 'effect_lost', 'printf lost');
        expect(
          await s.service.runCommand(lost, await s.service.planCommand(lost, live()), null, live()),
        ).toMatchObject({ cleanupConfirmed: false });
        runtime.startService = launch;
        expect(folderWriters(s.db)).toEqual([expect.objectContaining({ state: 'uncertain' })]);
        s.service.recordRunTarget('run_2', 'session_2');
        const next = command('run_2', 'effect_next', 'printf next');
        if (shares) {
          expect(
            await s.service.runCommand(
              next,
              await s.service.planCommand(next, live()),
              null,
              live(),
            ),
          ).toMatchObject({ state: 'completed', exitCode: 0 });
          expect(
            s.db
              .prepare("SELECT owner_unconfirmed FROM result_run_targets WHERE run_id='run_2'")
              .pluck()
              .get(),
          ).toBe(1);
        } else
          await expect(s.service.planCommand(next, live())).rejects.toMatchObject({
            code: 'RUN_ALREADY_ACTIVE',
          });
        // Worker recovery alone does not return a folder whose command is still unconfirmed.
        s.service.confirmWorkerRecovery();
        expect(folderWriters(s.db)).toEqual([expect.objectContaining({ state: 'uncertain' })]);
      } finally {
        await s.service.dispose();
        s.db.close();
      }
    },
  );

  it('a direct run does not run a command in a working copy made after it started', async () => {
    const root = temp();
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['config', 'user.email', 't@e'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 't'], { cwd: root });
    writeFileSync(join(root, 'a.txt'), 'committed\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'first'], { cwd: root });
    const db = database();
    const service = new WorkspaceService({
      db,
      clock: new FakeClock(),
      worktreeRoot: join(temp(), 'worktrees'),
      forbidden: [],
    });
    try {
      await service.bind('default', root);
      db.prepare('UPDATE runs SET snapshot_json = ? WHERE id = ?').run(
        '{"permissionMode":"auto"}',
        'run_1',
      );
      service.acquireRun('run_1', 'session_1', true);
      await service.createWorktree('session_1', 'default');
      const copy = service.copyOf('session_1')?.worktree;
      if (!copy) throw new Error('missing copy');
      const input = command('run_1', 'effect_in_copy', 'touch from-direct-run');
      await expect(service.planCommand(input, live())).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
      });
      expect(existsSync(join(copy, 'from-direct-run'))).toBe(false);
      expect(existsSync(join(root, 'from-direct-run'))).toBe(false);
      expect(service.runStartFiles('run_1')).toBeNull();
    } finally {
      await service.dispose();
      db.close();
    }
  });

  it('a cancelled read does not return folder contents', async () => {
    const s = await directFolder();
    try {
      await expect(
        s.service.execute(
          {
            name: 'list_files',
            args: {},
            runId: 'run_1',
            executionId: 'exec_1',
            toolCallId: 'cancelled',
          },
          { aborted: true, onCancel: () => () => {} },
        ),
      ).rejects.toMatchObject({ code: 'TARGET_TERMINAL' });
    } finally {
      await s.service.dispose();
      s.db.close();
    }
  });
});

it.each([false, true])(
  'uses the binding digest for MCP use and the accepted version for a person probe in each direct conversation (Git %s)',
  async (git) => {
    const { root, service, db } = await directFolder(false, git);
    try {
      const server = {
        id: 'local_mcp',
        name: 'Local',
        transport: 'stdio' as const,
        exposure: 'direct' as const,
        timeoutMs: 5000,
        argv: [process.execPath, 'entry.cjs'],
      };
      const dynamic = {
        ...server,
        id: 'inline_mcp',
        argv: [process.execPath, '--print', '"ready"'],
      };
      writeFileSync(join(root, 'entry.cjs'), "process.stdout.write('one');\n");
      const config = service.configureProjectTools('default', 0, {
        checks: [],
        lspServers: [],
        mcpServers: [server, dynamic],
      });
      for (const s of [server, dynamic]) service.registerPersonalMcp('default', s);
      const project = service.sharedConfig.projectScope('default')!;
      const review = service.sharedConfig.view(project);
      service.sharedConfig.trustScope(project, review.diskHash!);
      const selection = {
        projectId: 'default',
        revision: config.revision,
        hash: config.hash,
        checkIds: [],
        lspServerIds: [],
        mcpServerIds: [server.id],
      };
      const first = await service.runtimeMcp('run_1', selection);
      expect(first.cwd).toBe(root);
      expect(first.servers[0]!.content).toMatchObject({
        source: 'repository',
        digest: review.entries['mcp:' + server.id]!.digest,
      });
      writeFileSync(join(root, 'entry.cjs'), "process.stdout.write('two');\n");
      expect((await service.runtimeMcp('run_1', selection)).servers).toEqual([]);

      const changed = await service.sessionReview('session_1');
      await service.sessionReview('session_1', { expectedHash: changed.diskHash! });
      const shared = await service.runtimeMcp('run_copy', selection);
      expect(shared.servers[0]!.content).toMatchObject({
        source: 'repository',
        digest: changed.entries['mcp:' + server.id]!.digest,
      });

      const one = (sessionId: string) =>
        service.mcpContent('default', dynamic, 'f'.repeat(64), sessionId, {
          owner: { operationId: 'probe' },
        });
      for (const id of ['session_1', 'session_copy'])
        await expect(one(id)).resolves.toMatchObject({
          source: 'repository',
          reviewRef: expect.stringMatching(/^review_/),
        });
      expect(existsSync(join(root, '.git'))).toBe(git);
    } finally {
      await service.dispose();
      db.close();
    }
  },
);

it('rejects mixed file versions during ordinary direct checkpoint capture', async () => {
  const root = temp();
  const store = new DirectCheckpointStore(join(temp(), 'checkpoint.git'));
  for (let i = 0; i < 13; i++) writeFileSync(join(root, 'p' + String(i).padStart(2, '0')), 'old');
  await expect(
    store.capture(root, false, async (dir, path) => {
      if (path === 'p12') {
        writeFileSync(join(dir, 'p00'), 'new');
        writeFileSync(join(dir, 'p12'), 'new');
      }
      const bytes = readFileSync(join(dir, path));
      return { bytes, size: bytes.length };
    }),
  ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

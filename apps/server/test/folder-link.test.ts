import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { WorkspaceService } from '../src/files/service.ts';

// docs/specs/workbench.md#문맥형-설정: a folder link takes the absolute path of a readable folder
// and says why it refuses anything else.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'corral-folder-link-'));
  dirs.push(root);
  const db = openDatabase(':memory:');
  const service = new WorkspaceService({
    db,
    clock: new FakeClock(),
    worktreeRoot: join(root, 'worktrees'),
    forbidden: [],
  });
  return { root, service, close: () => service.dispose().then(() => db.close()) };
}

it('refuses a relative path as needing the full path, without resolving it', async () => {
  const s = setup();
  try {
    await expect(s.service.bind('default', 'some/project')).rejects.toMatchObject({
      code: 'SCHEMA_INVALID',
      message: 'the folder path must be absolute',
    });
    expect(await s.service.view('default')).toBeNull();
  } finally {
    await s.close();
  }
});

it('refuses a file as not a folder and a missing path as not existing', async () => {
  const s = setup();
  try {
    const file = join(s.root, 'notes.txt');
    writeFileSync(file, 'x');
    await expect(s.service.bind('default', file)).rejects.toMatchObject({
      code: 'TARGET_NOT_FOUND',
      message: 'that path is not a folder',
    });
    await expect(s.service.bind('default', join(s.root, 'missing'))).rejects.toMatchObject({
      code: 'TARGET_NOT_FOUND',
      message: 'that folder does not exist',
    });
  } finally {
    await s.close();
  }
});

it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'refuses a folder Corral cannot read as a permission problem, not as a folder without Git',
  async () => {
    const s = setup();
    try {
      const locked = join(s.root, 'locked');
      mkdirSync(locked);
      chmodSync(locked, 0o000);
      await expect(s.service.bind('default', locked)).rejects.toMatchObject({
        code: 'CAPABILITY_DENIED',
        message: 'Corral cannot read that folder',
      });
      expect(await s.service.view('default')).toBeNull();
      chmodSync(locked, 0o700);
    } finally {
      await s.close();
    }
  },
);

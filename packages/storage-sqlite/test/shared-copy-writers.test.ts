import type Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { openDatabase } from '../src/index.ts';

function holdsTwoWriters(db: Database.Database) {
  const hold = db.prepare(`INSERT INTO workspace_access
    (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state,tree)
    VALUES(?,?,'session','/copy',1,1,'active',NULL)`);
  hold.run('run', 'writer');
  hold.run('user', 'task');
  expect(
    db
      .prepare(
        "SELECT owner_id FROM workspace_access INDEXED BY workspace_access_writer WHERE worktree_key='/copy' AND writer=1 AND state IN ('active','uncertain') ORDER BY owner_id",
      )
      .all(),
  ).toEqual([{ owner_id: 'task' }, { owner_id: 'writer' }]);
}

it('several owners hold one copy as writers', () => {
  const db = openDatabase(':memory:');
  try {
    holdsTwoWriters(db);
  } finally {
    db.close();
  }
});

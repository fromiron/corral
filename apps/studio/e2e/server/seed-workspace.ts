import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Harness } from './harness.ts';

/** Bulk fixtures write only to the harness's generated database, never lifting API limits. */
export function seedWorkspace(corral: Harness, populate: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(join(corral.workspace, '.corral-state', 'corral.db'), {
    timeout: 5_000,
  });
  try {
    db.exec('BEGIN IMMEDIATE');
    populate(db);
    db.exec('COMMIT');
  } finally {
    // Closing also rolls back an unfinished transaction if fixture construction failed.
    db.close();
  }
}

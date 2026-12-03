import Database from 'better-sqlite3';

/** Hold a separate SQLite file lock without blocking reads or transactions in the run database. */
export function acquireDatabaseLock(path: string): () => void {
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { timeout: 0 });
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db?.close();
    const code = error instanceof Database.SqliteError ? error.code : '';
    if (code === 'SQLITE_BUSY')
      throw Object.assign(new Error('workspace is already owned by another server'), {
        code: 'WORKSPACE_IN_USE',
      });
    throw Object.assign(new Error('workspace ownership could not be acquired'), {
      ...(['SQLITE_CANTOPEN', 'SQLITE_READONLY', 'SQLITE_PERM'].includes(code)
        ? { code: 'EACCES', path }
        : {}),
    });
  }
  const owner = db;
  // Closing (including process death) releases the OS lock; never unlink a lock another owner may hold.
  return () => {
    if (owner.open) owner.close();
  };
}

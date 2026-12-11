import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export function windowsPathSpelling(path: string): string {
  if (process.platform !== 'win32') return path;
  const parent = dirname(path);
  try {
    const canonical = realpathSync.native(path);
    if (canonical === path || canonical.toLowerCase() !== path.toLowerCase()) return path;
    for (let current = path; current !== dirname(current); current = dirname(current)) {
      if (lstatSync(current).isSymbolicLink()) return path;
    }
    return canonical;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && path !== parent)
      return join(windowsPathSpelling(parent), basename(path));
    return path;
  }
}

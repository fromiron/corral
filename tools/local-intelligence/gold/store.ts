import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** Gold items hold real conversation text, so they may never land inside a Git work tree. */
function privatePath(path: string): string {
  const target = resolve(path);
  let existing = target;
  while (existing !== dirname(existing) && !lstatSync(existing, { throwIfNoEntry: false }))
    existing = dirname(existing);
  const physical = join(realpathSync(existing), relative(existing, target));
  for (const base of [target, physical]) {
    for (let at = base; ; at = dirname(at)) {
      if (existsSync(join(at, '.git'))) throw new Error('gold data must stay outside a repository');
      if (at === dirname(at)) break;
    }
  }
  return physical;
}

export function assertPrivateDirectory(dir: string): string {
  const target = privatePath(dir);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  chmodSync(target, 0o700);
  return target;
}

export function writePrivate(path: string, content: string) {
  const target = privatePath(path);
  writeFileSync(target, content, { mode: 0o600 });
  chmodSync(target, 0o600);
}

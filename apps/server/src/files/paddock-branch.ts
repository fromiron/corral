import { createHash } from 'node:crypto';
import { gitText } from './git.ts';

export function paddockBranch(title: string, sessionId: string): string {
  const slug =
    title
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'session';
  return `corral/${slug}-${createHash('sha256').update(sessionId).digest('hex').slice(0, 6)}`;
}

export async function freeBranch(root: string, name: string): Promise<string> {
  const branches = (
    await gitText(root, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads'])
  ).split('\n');
  const base = branches.some((branch) => name.startsWith(branch + '/'))
    ? name.replaceAll('/', '-')
    : name;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : base + '-' + n;
    if (!branches.some((branch) => branch === candidate || branch.startsWith(candidate + '/')))
      return candidate;
  }
}

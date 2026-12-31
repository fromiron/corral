import { git } from '../files/git.ts';
import { safeRelative } from '../files/service.ts';
import { readGitBlob } from '../files/user-git.ts';

export const proofGitEnvironment = { GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' };

export async function treeText(directory: string, tree: string, path: string, runGit = git) {
  try {
    if (safeRelative(path) !== path) return null;
    const listing = await runGit(directory, ['ls-tree', '-z', tree, '--', `:(literal)${path}`], {
      maxBuffer: 4096,
      env: proofGitEnvironment,
    });
    const entry = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]+)\0$/.exec(listing.stdout.toString());
    const oid = entry?.[1];
    if (!oid || entry?.[2] !== path) return null;
    const file = await readGitBlob(directory, oid, proofGitEnvironment, runGit);
    return file.kind === 'text' ? file.text : null;
  } catch {
    return null;
  }
}

export function textLineCount(text: string) {
  return text ? text.replace(/\n$/, '').split('\n').length : 0;
}

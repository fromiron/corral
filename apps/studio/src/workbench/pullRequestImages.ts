import { useTranslations } from 'use-intl';

export const REPOSITORY_EXAMPLE = 'owner/name';
export const PROOF_HEADING = '## Proof Brief';

const BRANCH_STATES = new Set(['empty_repo', 'unmarked_conflict']);
const REASONS = new Set([
  'not_github',
  'gh_missing',
  'gh_signed_out',
  'untrusted_project',
  'repo_not_found',
  'no_push_permission',
  'unreadable',
]);

const blank = (char: string | undefined) => char === ' ' || char === '\t';

function withoutClosingHashes(text: string) {
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  let start = end;
  while (start > 0 && blank(text[start - 1])) start--;
  return end < text.length && start < end ? text.slice(0, start) : text;
}

export function hasProofSection(body: string) {
  let fence = '';
  for (const line of body.split('\n')) {
    const trimmed = line.trimEnd();
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) fence = '';
      continue;
    }
    if (mark?.[1] && !(mark[1][0] === '`' && mark[2]?.includes('`'))) {
      fence = mark[1];
      continue;
    }
    const heading = /^ {0,3}##[ \t]+(.*)$/.exec(trimmed);
    if (heading?.[1] && withoutClosingHashes(heading[1]).trim().toLowerCase() === 'proof brief')
      return true;
  }
  return false;
}

export function useImageReason() {
  const t = useTranslations('PullRequestImages');
  return (reason: string | null | undefined, branch: string | null | undefined) =>
    !reason
      ? null
      : BRANCH_STATES.has(reason)
        ? t(`branchState.${reason}`, { branch: branch ?? '' })
        : REASONS.has(reason)
          ? t(`reasons.${reason}`, { example: REPOSITORY_EXAMPLE, command: 'gh auth login' })
          : null;
}

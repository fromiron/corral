import { hasProofBriefHeading } from '@corral/contracts';
import { useTranslations } from 'use-intl';

export const REPOSITORY_EXAMPLE = 'owner/name';
export const PROOF_HEADING = '## Proof Brief';
export const hasProofSection = hasProofBriefHeading;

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

import { ApiError } from '@corral/client';
import type { useNavigate } from '@tanstack/react-router';
import type { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import type { ProjectAutomationClient } from './automation.ts';

export async function openPrReview(
  automation: Pick<ProjectAutomationClient, 'createPrReviewSession'>,
  navigate: ReturnType<typeof useNavigate>,
  projectId: string,
  number: number,
  onOpened?: () => void,
  expectedRepository?: string,
) {
  const { session } = await automation.createPrReviewSession(projectId, {
    commandId: `review_${crypto.randomUUID().replaceAll('-', '')}`,
    number,
    ...(expectedRepository ? { expectedRepository } : {}),
  });
  const origin = session.reviewPrOrigin;
  if (
    !origin ||
    origin.number !== number ||
    (expectedRepository && origin.repository.toLowerCase() !== expectedRepository.toLowerCase())
  )
    throw new ApiError(409, 'REVISION_CONFLICT', 'PR');
  projectsChanged();
  onOpened?.();
  await navigate({
    to: '/sessions/$sessionId',
    params: { sessionId: session.sessionId },
    search: {
      panel: 'pr',
      repository: origin.repository.toLowerCase(),
      pr: number,
      prView: 'brief',
    },
  });
}

export function prReviewFailure(
  failure: unknown,
  number: number,
  t: ReturnType<typeof useTranslations<'CommandPalette'>>,
  failureText: (failure: unknown, unnamed?: string) => string,
): string {
  if (failure instanceof ApiError) {
    const { code, reason, message } = failure;
    if (reason === 'gh_missing') return t('prReviewGhMissing', { number });
    if (reason === 'gh_signed_out')
      return t('prReviewGhSignedOut', { number, command: 'gh auth login' });
    if (reason === 'read_failed' || code === 'PULL_REQUEST_READ_FAILED')
      return t('prReviewReadFailed', { number });
    if (code === 'CAPABILITY_DENIED' && message.includes('same repository'))
      return t('prReviewFork');
    if (code === 'CAPABILITY_DENIED' && message.includes('GitHub origin'))
      return t('prReviewNotGithub', { remote: 'origin' });
    if (code === 'TARGET_NOT_FOUND')
      return message.includes('project folder')
        ? t('prReviewNoFolder')
        : t('prReviewUnread', { number });
    if (code === 'REVISION_CONFLICT' && message.startsWith('Comparison unavailable'))
      return t('prReviewComparison');
  }
  return failureText(failure, t('prReviewFailed', { number }));
}

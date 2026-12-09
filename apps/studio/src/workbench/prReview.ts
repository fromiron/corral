import { ApiError } from '@corral/client';
import type { useNavigate } from '@tanstack/react-router';
import type { useTranslations } from 'use-intl';
import type { ProjectAutomationClient } from './automation.ts';

export async function openPrReview(
  automation: Pick<ProjectAutomationClient, 'createPrReviewSession'>,
  navigate: ReturnType<typeof useNavigate>,
  projectId: string,
  number: number,
  onOpened?: () => void,
) {
  const { session } = await automation.createPrReviewSession(projectId, {
    commandId: `review_${crypto.randomUUID().replaceAll('-', '')}`,
    number,
  });
  onOpened?.();
  await navigate({
    to: '/sessions/$sessionId',
    params: { sessionId: session.sessionId },
    search: { panel: 'changes', brief: true },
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
    if (code === 'CAPABILITY_DENIED' && message.includes('Trust the project'))
      return t('prReviewUntrusted');
    if (code === 'TARGET_NOT_FOUND')
      return message.includes('project folder')
        ? t('prReviewNoFolder')
        : t('prReviewUnread', { number });
    if (code === 'REVISION_CONFLICT' && message.startsWith('Comparison unavailable'))
      return t('prReviewComparison');
  }
  return failureText(failure, t('prReviewFailed', { number }));
}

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
): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  if (failure instanceof ApiError) {
    if (failure.code === 'CAPABILITY_DENIED' && message.includes('same repository'))
      return t('prReviewFork');
    if (failure.code === 'CAPABILITY_DENIED' && message.includes('GitHub origin'))
      return t('prReviewNotGithub', { remote: 'origin' });
    if (failure.code === 'CAPABILITY_DENIED' && message.includes('Trust the project'))
      return t('prReviewUntrusted');
    if (failure.code === 'TARGET_NOT_FOUND')
      return message.includes('project folder')
        ? t('prReviewNoFolder')
        : t('prReviewUnread', { number });
    if (failure.code === 'REVISION_CONFLICT' && message.startsWith('Comparison unavailable'))
      return t('prReviewComparison');
  }
  return t('prReviewFailed', { number, message });
}

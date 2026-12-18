import type { ModelChoice, PlaybookSnapshot } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import type { ProfileInfo } from './useModels.ts';

export function PlaybookConditions({
  book,
  reviewer,
  profiles,
}: {
  book: PlaybookSnapshot;
  reviewer: ModelChoice | undefined;
  profiles: ProfileInfo[] | null;
}) {
  const t = useTranslations('Playbooks');
  const { checkIds, independentReview, userApproval, maxContinuations, parallelInvestigation } =
    book.content;
  const model =
    reviewer?.externalAgent?.agentId ??
    profiles?.find((m) => m.profileId === reviewer?.modelProfile)?.label ??
    reviewer?.modelProfile;
  const conditions = [
    ...checkIds,
    independentReview && (model ? `${t('review')} (${model})` : t('review')),
    userApproval && t('approval'),
    parallelInvestigation && t('investigations'),
    maxContinuations !== undefined && t('max', { count: maxContinuations }),
  ].filter(Boolean);
  return conditions.length ? (
    <p className="m-0 text-caption text-muted-foreground wrap-anywhere">
      {t('conditions')} · {conditions.join(' · ')}
    </p>
  ) : null;
}

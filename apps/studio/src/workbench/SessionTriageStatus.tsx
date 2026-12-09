import type { SessionTriageView } from '@corral/contracts';
import { useTranslations } from 'use-intl';

export function SessionTriageStatus({
  triage,
  evidenceOnly = false,
}: {
  triage?: SessionTriageView;
  evidenceOnly?: boolean;
}) {
  const t = useTranslations('SessionTriage');
  if (!triage?.reason) return null;
  if (triage.resurfaced)
    return t('resurfacedWithReason', { reason: t(`resurface.${triage.resurfaced.reason}`) });
  const reason = t(`reason.${triage.reason}`);
  return evidenceOnly ? reason : t('settledWithReason', { reason });
}

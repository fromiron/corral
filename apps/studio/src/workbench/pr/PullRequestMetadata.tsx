import { useTranslations } from 'use-intl';

const reviewStates = [
  'approved',
  'changes_requested',
  'commented',
  'pending',
  'dismissed',
  'requested',
] as const;

export function ReviewState({ state }: { state: string }) {
  const t = useTranslations('PrPanel.reviewState');
  const value = state.trim().toLowerCase();
  return t(reviewStates.find((key) => key === value) ?? 'unknown');
}

export function TruncationNotice({ reason }: { reason: string | null }) {
  const t = useTranslations('PrPanel');
  const message = reason?.trim();
  return (
    <span className="block text-warning">
      {message ? t('truncatedReason', { reason: message }) : t('truncated')}
    </span>
  );
}

import type { RunProjection } from '@corral/core';
import { useFormatter, useTranslations } from 'use-intl';
import { estimateRunCost, type ModelPrices } from './cost.ts';

export function useRunCostText(): (projection: RunProjection, prices?: ModelPrices) => string {
  const t = useTranslations('Usage');
  const format = useFormatter();
  return (projection, prices) => {
    if (!prices) return '';
    const estimate = estimateRunCost(projection, prices);
    const parts: string[] = [];
    if (estimate.pricedCalls > 0) {
      parts.push(
        t('costEstimate', {
          usd: format.number(estimate.usd, {
            style: 'currency',
            currency: 'USD',
            maximumFractionDigits: estimate.usd < 1 ? 4 : 2,
          }),
        }),
      );
    }
    if (estimate.subscriptionCalls > 0) parts.push(t('costSubscription'));
    if (estimate.unknownCalls > 0) parts.push(t('costUnknown', { count: estimate.unknownCalls }));
    if (parts.length === 0) parts.push(estimate.simulated ? t('costSimulated') : t('costNone'));
    return parts.join(' · ');
  };
}

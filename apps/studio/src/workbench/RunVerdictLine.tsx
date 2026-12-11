import type { RunVerdictSummary } from '@corral/contracts';
import { usePresenceWord } from '@corral/react/components';
import { useTranslations } from 'use-intl';

export function RunVerdictLine({
  verdict,
  showChecks = true,
  providerUnobserved = false,
}: {
  verdict: RunVerdictSummary;
  showChecks?: boolean | undefined;
  providerUnobserved?: boolean | undefined;
}) {
  const word = usePresenceWord();
  const t = useTranslations('RunVerdict');
  const parts = [word(verdict.runStatus)];
  if (verdict.unresolvedToolFailures)
    parts.push(t('unresolved', { count: verdict.unresolvedToolFailures }));
  if (verdict.retriedBeforeSuccess) parts.push(t('recovered'));
  if (verdict.changedFilesCount !== null)
    parts.push(t('changed', { count: verdict.changedFilesCount }));
  const checks = verdict.checks;
  if (showChecks) {
    if (checks.kind === 'evaluated')
      parts.push(
        checks.passed === checks.evaluatedTotal
          ? t('passed')
          : t('evaluated', { passed: checks.passed, total: checks.evaluatedTotal }),
      );
    else if (checks.kind === 'running')
      parts.push(t('running', { completed: checks.completed, total: checks.total }));
    else parts.push(t(checks.kind === 'unconfigured' ? 'unconfigured' : 'notRun'));
  }
  if (verdict.usageCompleteness === 'aggregating') parts.push(t('aggregating'));
  if (verdict.usageCompleteness === 'partial_unreported') parts.push(t('partial'));
  if (verdict.usageCompleteness === 'simulated') parts.push(t('simulated'));
  if (providerUnobserved) parts.push(t('unobserved'));
  return <span>{parts.join(' · ')}</span>;
}

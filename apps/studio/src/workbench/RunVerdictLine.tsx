import type { RunResultBundle, RunVerdictSummary } from '@corral/contracts';
import { attemptChecks } from '@corral/react';
import { usePresenceWord } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { checkCoverage } from './runResult.ts';

export function RunVerdictLine({
  verdict,
  bundle,
}: {
  verdict: RunVerdictSummary;
  bundle?: RunResultBundle | null | undefined;
}) {
  const word = usePresenceWord();
  const t = useTranslations('RunVerdict');
  const parts = [word(verdict.runStatus)];
  const results = useTranslations('RunResult');
  const notes: string[] = [];
  if (verdict.unresolvedToolFailures)
    parts.push(t('unresolved', { count: verdict.unresolvedToolFailures }));
  if (verdict.retriedBeforeSuccess) parts.push(t('recovered'));
  if (verdict.changedFilesCount !== null)
    parts.push(t('changed', { count: verdict.changedFilesCount }));
  const checks = verdict.checks;
  if (bundle) {
    const { earlier, incomplete, pass, fail, inconclusive } = checkCoverage(bundle);
    if (attemptChecks(bundle, false).kind === 'no_record') parts.push(t('noCheckRecord'));
    else {
      if (fail) notes.push(results('checks.fail', { count: fail }));
      if (inconclusive) notes.push(results('checks.open', { count: inconclusive }));
      if (incomplete) notes.push(t('incomplete', { count: incomplete }));
      if (earlier.length) notes.push(t('earlierOnly', { count: earlier.length }));
      if (checks.kind === 'running')
        parts.push(t('running', { completed: checks.completed, total: checks.total }));
      else if (notes.length) {
        if (pass) parts.push(results('checks.pass', { count: pass }));
      } else if (checks.kind === 'evaluated')
        parts.push(
          checks.passed === checks.evaluatedTotal
            ? t('passed')
            : t('evaluated', { passed: checks.passed, total: checks.evaluatedTotal }),
        );
      else parts.push(t(checks.kind === 'unconfigured' ? 'unconfigured' : 'notRun'));
    }
  }
  if (verdict.usageCompleteness === 'aggregating') parts.push(t('aggregating'));
  if (verdict.usageCompleteness === 'partial_unreported') parts.push(t('partial'));
  if (verdict.usageCompleteness === 'simulated') parts.push(t('simulated'));
  if (bundle?.observation.modelRequests.level === 'unobserved') parts.push(t('unobserved'));
  return (
    <span>
      {parts.join(' · ')}
      {notes.length ? <span className="text-warning"> · {notes.join(' · ')}</span> : null}
    </span>
  );
}

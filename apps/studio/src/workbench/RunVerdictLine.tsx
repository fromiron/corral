import type { ObservationLevel, RunResultBundle, RunVerdictSummary } from '@corral/contracts';
import { attemptChecks } from '@corral/react';
import { usePresenceWord } from '@corral/react/components';
import { Fragment, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useWorkWords } from './handoffOutcome.tsx';
import { checkCoverage, checksWaiting, missingCheckCommands, resultSummary } from './runResult.ts';

export function RunVerdictLine({
  verdict,
  bundle,
  workRound,
  compact = false,
  lead = false,
  stateShown = false,
  checksShown = false,
  modelObservation,
  noRequests,
}: {
  verdict: RunVerdictSummary;
  workRound?: number | undefined;
  compact?: boolean;
  lead?: boolean;
  stateShown?: boolean;
  checksShown?: boolean;
  modelObservation?: ObservationLevel | undefined;
  noRequests?: boolean;
  bundle?: RunResultBundle | null | undefined;
}) {
  const word = usePresenceWord();
  const t = useTranslations('RunVerdict');
  const say = useWorkWords();
  const parts: ReactNode[] = [];
  if (!compact && !stateShown) {
    parts.push(
      workRound && verdict.runStatus === 'succeeded'
        ? t('roundFinished', { round: workRound })
        : word(verdict.runStatus),
    );
  }
  const results = useTranslations('RunResult');
  const notes: string[] = [];
  const after: string[] = [];
  if (verdict.unresolvedToolFailures)
    parts.push(t('unresolved', { count: verdict.unresolvedToolFailures }));
  if (verdict.retriedBeforeSuccess) parts.push(t('recovered'));
  if (verdict.changedFilesCount !== null && !(lead && !verdict.changedFilesCount)) {
    const files = bundle && !compact ? resultSummary(bundle).files : null;
    const changed = t(
      bundle?.source === 'direct'
        ? 'changedProject'
        : bundle?.source === 'worktree' || bundle?.source === 'pr_review'
          ? 'changedWorktree'
          : 'changed',
      { count: verdict.changedFilesCount },
    );
    parts.push(
      files?.counted && files.count ? (
        <>
          {changed} <span className="text-success">+{files.additions}</span>{' '}
          <span className="text-destructive">−{files.deletions}</span>
        </>
      ) : (
        changed
      ),
    );
  }
  const checks = verdict.checks;
  if (bundle && !checksShown) {
    const { advised, earlier, incomplete, pass, fail, inconclusive } = checkCoverage(bundle);
    if (attemptChecks(bundle, false).kind === 'no_record') {
      if (!compact) parts.push(t('noCheckRecord'));
    } else {
      const missing = [...new Set(missingCheckCommands(bundle).map((entry) => entry.command))];
      if (fail) notes.push(results('checks.fail', { count: fail }));
      if (inconclusive) notes.push(results('checks.open', { count: inconclusive }));
      if (incomplete) notes.push(t('incomplete', { count: incomplete }));
      if (earlier.length) notes.push(t('earlierOnly', { count: earlier.length }));
      const aside = [...say.advised(advised), ...say.missing(missing)];
      if (checks.kind === 'running')
        parts.push(
          t(checksWaiting(bundle) ? 'queued' : 'running', {
            completed: checks.completed,
            total: checks.total,
          }),
        );
      else if (notes.length || advised.length) {
        if (pass) parts.push(results('checks.pass', { count: pass }));
      } else if (checks.kind === 'evaluated')
        parts.push(
          checks.passed === checks.evaluatedTotal
            ? t('passed')
            : t('evaluated', { passed: checks.passed, total: checks.evaluatedTotal }),
        );
      else if (!compact && !missing.length)
        parts.push(t(checks.kind === 'unconfigured' ? 'unconfigured' : 'notRun'));
      const quiet = aside.flatMap(({ alarm, text }) => (alarm ? [] : [text]));
      notes.push(...aside.flatMap(({ alarm, text }) => (alarm ? [text] : [])));
      (notes.length ? after : parts).push(...quiet);
    }
  }
  if (verdict.usageCompleteness === 'aggregating') parts.push(t('aggregating'));
  if (verdict.usageCompleteness === 'partial_unreported') parts.push(t('partial'));
  const level = bundle?.observation.modelRequests.level ?? modelObservation;
  if (verdict.usageCompleteness === 'simulated') parts.push(t('simulated'));
  else if (level === 'unobserved') parts.push(t('unobserved'));
  else if (compact && level === 'observed' && noRequests) parts.push(t('noRequests'));
  if (!parts.length && !notes.length) return null;
  return (
    <span className="min-w-0">
      {lead ? '· ' : null}
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed order of plain words
        <Fragment key={index}>
          {index ? ' · ' : null}
          {part}
        </Fragment>
      ))}
      {notes.length ? (
        <span className="text-warning">
          {parts.length ? ' · ' : null}
          {notes.join(' · ')}
        </span>
      ) : null}
      {after.map((text) => ` · ${text}`).join('')}
    </span>
  );
}

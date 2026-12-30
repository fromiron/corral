import type { ProofBriefView } from '@corral/contracts';
import { CircleAlert, CircleCheck, CircleDashed, History } from '@corral/react/icons';
import { useTranslations } from 'use-intl';

export interface CheckStanding {
  state:
    | 'unconfigured'
    | 'none'
    | 'stale'
    | 'fail'
    | 'added'
    | 'open'
    | 'uncompared'
    | 'partial'
    | 'pass';
  names: string[];
  total?: number;
  before?: 'new' | 'old' | undefined;
}

export function checkStanding(brief: Pick<ProofBriefView, 'checksCompare'>): CheckStanding {
  const { rows, structural, provenance } = brief.checksCompare;
  if (!rows.length && !structural?.changes?.added.length)
    return { state: 'unconfigured', names: [] };
  const heads = rows.map(({ name, head }) => ({
    name,
    verdict: head.verdict,
    stale: head.provenance.kind === 'stale',
  }));
  const current = heads.filter((check) => !check.stale && check.verdict !== 'not_run');
  const named = (verdict: string) =>
    current.filter((check) => check.verdict === verdict).map((check) => check.name);
  const failed = named('fail');
  if (failed.length) {
    const failing = rows.filter(
      ({ head }) => head.provenance.kind !== 'stale' && head.verdict === 'fail',
    );
    return {
      state: 'fail',
      names: failed,
      before: failing.some((row) => row.change === 'newly_failing')
        ? 'new'
        : failing.every((row) => row.change === 'unchanged')
          ? 'old'
          : undefined,
    };
  }
  if (structural?.changes?.added.length)
    return { state: 'added', names: structural.changes.added.map((finding) => finding.ruleId) };
  const open = named('inconclusive');
  if (open.length) return { state: 'open', names: open };
  const passed = named('pass');
  const earlier = provenance.kind === 'stale' && provenance.sourceKind === 'verification_report';
  if (!current.length && (earlier || heads.some((check) => check.stale)))
    return { state: 'stale', names: [] };
  if (rows.some((row) => row.change === 'comparison_unavailable'))
    return { state: 'uncompared', names: passed, total: heads.length };
  if (passed.length)
    return passed.length < heads.length
      ? { state: 'partial', names: passed, total: heads.length }
      : { state: 'pass', names: passed };
  return { state: 'none', names: [] };
}

export const CHECK_TONES: Record<CheckStanding['state'], 'quiet' | 'pass' | 'fail' | 'warn'> = {
  unconfigured: 'quiet',
  none: 'quiet',
  stale: 'warn',
  fail: 'fail',
  added: 'warn',
  open: 'warn',
  uncompared: 'warn',
  partial: 'warn',
  pass: 'pass',
};

export function standingIcon(state: CheckStanding['state']) {
  switch (state) {
    case 'pass':
      return CircleCheck;
    case 'stale':
      return History;
    case 'fail':
    case 'added':
    case 'open':
      return CircleAlert;
    default:
      return CircleDashed;
  }
}

export function useStandingLabel(standing: CheckStanding | null) {
  const t = useTranslations('ReviewEvidence');
  const tv = useTranslations('RunVerdict');
  const checks = useTranslations('RunResult.checks');
  const brief = useTranslations('ProofBrief');
  if (!standing) return null;
  const count = standing.names.length;
  switch (standing.state) {
    case 'unconfigured':
      return tv('unconfigured');
    case 'none':
      return t('notRun');
    case 'stale':
      return t('earlierChecks');
    case 'fail':
      return (
        checks('fail', { count }) + (standing.before ? ` · ${t(`failed.${standing.before}`)}` : '')
      );
    case 'added':
      return t('newFindings', { count });
    case 'open':
      return t('noVerdict', { count });
    case 'uncompared':
      return (count ? t('checksPassed', { count }) + ' · ' : '') + brief('unavailable.title');
    case 'partial':
      return tv('evaluated', { passed: count, total: standing.total ?? count });
    case 'pass':
      return tv('passed');
  }
}

import type { ProofBriefView } from '@corral/contracts';
import { Button, cn, Provenance, useProvenanceLabels } from '@corral/react/components';
import { ArrowDown, CircleAlert } from '@corral/react/icons';
import type { Ref } from 'react';
import { useTranslations } from 'use-intl';
import {
  CHECK_TONES,
  checkStanding,
  standingIcon,
  useStandingLabel,
} from '../../../workbench/briefStanding.ts';

import { touchTarget } from '../../../workbench/CheckPreparation.tsx';

const colors = {
  quiet: 'text-muted-foreground',
  pass: 'text-success',
  fail: 'text-destructive',
  warn: 'text-warning',
};

export function BriefFacts({
  brief,
  failed,
  jump,
  remoteMoved,
  compact = false,
  checksBelow = false,
  checksAtDecision = false,
}: {
  brief: ProofBriefView | null;
  failed?: boolean;
  jump?: { ref: Ref<HTMLButtonElement>; target: string; focus: () => void } | undefined;
  remoteMoved?: string | null | undefined;
  compact?: boolean;
  checksBelow?: boolean;
  checksAtDecision?: boolean;
}) {
  const t = useTranslations('ReviewEvidence');
  const criteria = useTranslations('Criteria');
  const verdict = useTranslations('Artifact.verdict');
  const checksLabel = useTranslations('RunResult.checks');
  const labels = useProvenanceLabels();
  const tb = useTranslations('ProofBrief');
  const standing = brief && !checksAtDecision ? checkStanding(brief) : null;
  const status = useStandingLabel(standing);
  const label =
    compact && standing?.state === 'pass'
      ? checksLabel('pass', { count: standing.names.length })
      : (status ?? (failed ? t('briefFailed') : tb('tab')));
  const Icon = standing ? standingIcon(standing.state) : failed ? CircleAlert : null;
  if (!brief && !failed && !jump) return null;
  if (checksAtDecision && compact && !jump && !brief?.latestVerdict) return null;
  if (
    compact &&
    checksBelow &&
    !failed &&
    !jump &&
    standing?.state === 'pass' &&
    brief?.latestVerdict !== 'revise' &&
    brief?.overallProvenance.kind !== 'stale'
  )
    return null;
  const showVerdict = !compact || !!brief?.latestVerdict;
  const showSource = !checksAtDecision && (!compact || brief?.overallProvenance.kind === 'stale');
  const tone = standing ? CHECK_TONES[standing.state] : failed ? 'fail' : 'quiet';
  const checks = (
    <span
      title={
        standing && standing.state !== 'unconfigured' && !failed
          ? t('currentChecks', { status: label })
          : undefined
      }
      className={cn(
        'inline-flex min-w-0 items-center gap-1 text-caption whitespace-normal tabular-nums wrap-anywhere',
        colors[tone],
      )}
    >
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" /> : null}
      {failed && brief && jump ? t('previous') + ' · ' : null}
      {label}
    </span>
  );
  return (
    <>
      {jump ? (
        <Button
          variant="secondary"
          size="compact"
          ref={jump.ref}
          aria-controls={jump.target}
          aria-label={
            standing
              ? t('jump', { standing: (failed ? t('previous') + ' · ' : '') + label })
              : label
          }
          className={cn('h-auto min-h-7 max-w-full py-1', touchTarget)}
          onClick={jump.focus}
        >
          {checks}
          <ArrowDown aria-hidden />
        </Button>
      ) : checksAtDecision ? null : (
        checks
      )}
      {brief && (showVerdict || showSource) ? (
        <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
          {showVerdict ? (
            <span data-testid="brief-verdict" className="text-caption">
              {brief.latestVerdict
                ? criteria('last', { verdict: verdict(brief.latestVerdict) })
                : criteria('notReviewed')}
            </span>
          ) : null}
          {showSource ? (
            <Provenance
              className="h-auto min-h-[2em] min-w-0 max-w-full whitespace-normal wrap-anywhere [&>.trim-label]:[text-box:normal]"
              provenance={brief.overallProvenance}
              labels={remoteMoved ? { ...labels, staleDetail: () => remoteMoved } : labels}
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
}

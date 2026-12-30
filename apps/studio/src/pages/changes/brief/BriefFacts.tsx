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
}: {
  brief: ProofBriefView | null;
  failed?: boolean;
  jump?: { ref: Ref<HTMLButtonElement>; target: string; focus: () => void } | undefined;
  remoteMoved?: string | null | undefined;
  compact?: boolean;
}) {
  const t = useTranslations('ReviewEvidence');
  const criteria = useTranslations('Criteria');
  const verdict = useTranslations('Artifact.verdict');
  const labels = useProvenanceLabels();
  const tb = useTranslations('ProofBrief');
  const standing = brief ? checkStanding(brief) : null;
  const label = useStandingLabel(standing) ?? (failed ? t('briefFailed') : tb('tab'));
  const Icon = standing ? standingIcon(standing.state) : failed ? CircleAlert : null;
  if (!standing && !failed && !jump) return null;
  if (
    compact &&
    !failed &&
    !jump &&
    standing?.state !== 'fail' &&
    standing?.state !== 'added' &&
    standing?.state !== 'open' &&
    brief?.latestVerdict !== 'revise' &&
    brief?.overallProvenance.kind !== 'stale'
  )
    return null;
  const tone = standing ? CHECK_TONES[standing.state] : failed ? 'fail' : 'quiet';
  const checks = (
    <span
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
      ) : compact && standing?.state === 'unconfigured' ? null : (
        checks
      )}
      {brief ? (
        <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
          {!compact || brief.latestVerdict ? (
            <span data-testid="brief-verdict" className="text-caption">
              {brief.latestVerdict
                ? criteria('last', { verdict: verdict(brief.latestVerdict) })
                : criteria('notReviewed')}
            </span>
          ) : null}
          {!compact || brief.overallProvenance.kind === 'stale' ? (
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

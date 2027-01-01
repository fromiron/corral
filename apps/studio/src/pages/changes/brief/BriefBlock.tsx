import type { ProofProvenance } from '@corral/contracts';
import {
  Banner,
  BannerActions,
  BannerDescription,
  BannerTitle,
  cn,
  fontWeights,
  Provenance,
  widthBreakpoints,
} from '@corral/react/components';
import { type ReactNode, useId } from 'react';
import { useTranslations } from 'use-intl';
import { useInEvidenceRow } from '../EvidenceRow.tsx';

type BriefBlockKind = 'criteria' | 'checks' | 'visual';
type Unavailable = Extract<ProofProvenance, { kind: 'unavailable' }>;

export const captureWidth = widthBreakpoints(17, 21, 24, 26, 30, 36, 52);
const semibold = { fontVariationSettings: fontWeights.semibold };

export function UnavailableNotice({
  provenance,
  block,
  action,
}: {
  provenance: Unavailable;
  block: BriefBlockKind;
  action?: ReactNode;
}) {
  const t = useTranslations('ProofBrief.unavailable');
  const notRun = provenance.reason === 'not_run';
  const reason = notRun
    ? t(`notRun.${block}`)
    : t(`reason.${provenance.reason as Exclude<Unavailable['reason'], 'not_run'>}`);
  const next = notRun
    ? t(`notRunNext.${block}`)
    : t(`next.${provenance.reason as Exclude<Unavailable['reason'], 'not_run'>}`);
  return (
    <Banner
      status="warning"
      role="note"
      data-testid={`unavailable-${block}`}
      data-reason={provenance.reason}
    >
      <BannerTitle>{t('title')}</BannerTitle>
      <BannerDescription>{`${reason} ${next}`}</BannerDescription>
      {action ? <BannerActions>{action}</BannerActions> : null}
    </Banner>
  );
}

export function BriefBlock({
  title,
  provenance,
  kind,
  framed = true,
  children,
}: {
  title: string;
  provenance: ProofProvenance;
  kind: BriefBlockKind;
  framed?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const layout = kind === 'visual' ? 'group/capture relative' : '@container/block';
  const width = kind === 'visual' ? captureWidth : null;
  if (useInEvidenceRow())
    return (
      <section
        aria-label={title}
        data-testid={`brief-${kind}`}
        className={cn(
          layout,
          'flex min-w-0 flex-col items-start gap-3 [&>*]:max-w-full [&>*]:self-stretch',
        )}
      >
        {width}
        <Provenance provenance={provenance} className="self-start!" />
        {children}
      </section>
    );
  return (
    <section
      aria-labelledby={id}
      data-testid={`brief-${kind}`}
      className={cn(layout, 'flex min-w-0 flex-col gap-3', framed && 'fill-group p-3')}
    >
      {width}
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h3 id={id} className="m-0 text-subtitle" style={semibold}>
          {title}
        </h3>
        <Provenance provenance={provenance} className="ml-auto" />
      </header>
      {children}
    </section>
  );
}

export function NoFinding() {
  const t = useTranslations('ProofBrief.criteria');
  return (
    <span className="text-muted-foreground">
      <span aria-hidden>—</span>
      <span className="sr-only">{t('none')}</span>
    </span>
  );
}

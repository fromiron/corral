import type { ProofProvenance } from '@corral/contracts';
import {
  Badge,
  Banner,
  BannerActions,
  BannerDescription,
  BannerTitle,
  cn,
  fontWeights,
  Tooltip,
} from '@corral/react/components';
import { Bot, Eye, History } from '@corral/react/icons';
import { type ReactNode, useId } from 'react';
import { useTranslations } from 'use-intl';

export const shortSha = (tree: string) => tree.slice(0, 7);

type BriefBlockKind = 'criteria' | 'checks' | 'visual';
type Unavailable = Extract<ProofProvenance, { kind: 'unavailable' }>;

const semibold = { fontVariationSettings: fontWeights.semibold };

export function ProvenanceBadge({
  provenance,
  className,
}: {
  provenance: ProofProvenance;
  className?: string;
}) {
  const t = useTranslations('ProofBrief.provenance');
  if (provenance.kind === 'observed')
    return (
      <Badge color="gray" data-provenance="observed" className={className}>
        <span className="inline-flex items-center gap-1">
          <Eye aria-hidden size={12} className="shrink-0" />
          <span>
            {t.rich('observed', {
              sha: shortSha(provenance.tree),
              mono: (chunks) => <span className="font-mono">{chunks}</span>,
            })}
          </span>
        </span>
      </Badge>
    );
  if (provenance.kind === 'stale') {
    const detail = t('staleDetail', {
      old: shortSha(provenance.recordedTree),
      new: shortSha(provenance.currentTree),
    });
    return (
      <Tooltip content={detail}>
        <Badge color="amber" data-provenance="stale" className={className}>
          <span className="inline-flex items-center gap-1">
            <History aria-hidden size={12} className="shrink-0" />
            <span aria-hidden>{t('stale')}</span>
            <span className="sr-only">{`${t('stale')}. ${detail}`}</span>
          </span>
        </Badge>
      </Tooltip>
    );
  }
  if (provenance.kind === 'agent_summary')
    return (
      <Tooltip content={t('agentDetail')}>
        <Badge
          color="gray"
          data-provenance="agent_summary"
          className={cn('border border-dashed border-muted-foreground/60', className)}
          style={{ backgroundColor: 'transparent' }}
        >
          <span className="inline-flex items-center gap-1">
            <Bot aria-hidden size={12} className="shrink-0" />
            <span aria-hidden>{t('agent')}</span>
            <span className="sr-only">{t('agentDetail')}</span>
          </span>
        </Badge>
      </Tooltip>
    );
  return null;
}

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
  testId,
  children,
}: {
  title: string;
  provenance: ProofProvenance;
  testId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={testId}
      className="@container/block flex min-w-0 flex-col gap-3 fill-group p-3"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <h3 id={id} className="m-0 text-subtitle" style={semibold}>
          {title}
        </h3>
        <ProvenanceBadge provenance={provenance} className="ml-auto" />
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

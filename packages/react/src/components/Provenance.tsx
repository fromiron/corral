import type { ProofProvenance } from '@corral/contracts';
import { type ReactNode, useMemo } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Bot, EyeOff, History, type LucideIcon, ScanEye } from '../icons.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';
import { Tooltip } from './ui/tooltip.tsx';

export interface ProvenanceLabels {
  observed: (sha: string) => ReactNode;
  stale: string;
  staleDetail: (recorded: string, current: string) => string;
  agentSummary: string;
  agentDetail: string;
}

export interface UnobservedProvenance {
  kind: 'unobserved';
  agent?: string | undefined;
  area?: boolean | undefined;
}

export type MarkedProvenance =
  | ProofProvenance
  | { kind: 'observed'; tree: string }
  | { kind: 'stale'; recordedTree: string; currentTree: string };

export type CatalogProvenance =
  | { kind: 'agent_reported'; version: string | null; at: string }
  | { kind: 'run_confirmed'; at: string };

interface ProvenanceProps {
  provenance: MarkedProvenance;
  labels?: ProvenanceLabels | undefined;
  className?: string | undefined;
}

export const shortTree = (tree: string) => tree.slice(0, 7);

const mono = (chunks: ReactNode) => <span className="font-mono">{chunks}</span>;

export function useProvenanceLabels(): ProvenanceLabels {
  const t = useTranslations('Provenance');
  return useMemo(
    () => ({
      observed: (sha) => t.rich('observed', { sha, mono }),
      stale: t('stale'),
      staleDetail: (recorded, current) => t('staleDetail', { old: recorded, new: current }),
      agentSummary: t('agentSummary'),
      agentDetail: t('agentDetail'),
    }),
    [t],
  );
}

export const dashedOutline = 'border border-dashed border-muted-foreground/60';
export const transparentFill = { backgroundColor: 'transparent' } as const;

export function Mark({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden className="size-3 shrink-0" />
      {children}
    </span>
  );
}

function ProvenanceMark({
  provenance,
  labels,
  className,
}: ProvenanceProps & { labels: ProvenanceLabels }) {
  if (provenance.kind === 'observed')
    return (
      <Badge color="gray" data-provenance="observed" className={className}>
        <Mark icon={ScanEye}>
          <span>{labels.observed(shortTree(provenance.tree))}</span>
        </Mark>
      </Badge>
    );
  if (provenance.kind === 'stale') {
    const detail = labels.staleDetail(
      shortTree(provenance.recordedTree),
      shortTree(provenance.currentTree),
    );
    return (
      <Tooltip content={detail}>
        <Badge color="amber" data-provenance="stale" className={className}>
          <Mark icon={History}>
            <span aria-hidden>{labels.stale}</span>
            <span className="sr-only">{`${labels.stale}. ${detail}`}</span>
          </Mark>
        </Badge>
      </Tooltip>
    );
  }
  if (provenance.kind === 'agent_summary')
    return (
      <Tooltip content={labels.agentDetail}>
        <Badge
          color="gray"
          data-provenance="agent_summary"
          className={cn(dashedOutline, className)}
          style={transparentFill}
        >
          <Mark icon={Bot}>
            <span aria-hidden>{labels.agentSummary}</span>
            <span className="sr-only">{labels.agentDetail}</span>
          </Mark>
        </Badge>
      </Tooltip>
    );
  return null;
}

function TranslatedProvenance(props: ProvenanceProps) {
  return <ProvenanceMark {...props} labels={useProvenanceLabels()} />;
}

function UnobservedMark({
  provenance,
  className,
}: {
  provenance: UnobservedProvenance;
  className?: string | undefined;
}) {
  const t = useTranslations('Provenance');
  const external = useTranslations('ExternalAgents');
  const label = t(provenance.area ? 'unobservedArea' : 'unobserved');
  const detail = provenance.agent
    ? t('unobservedDetail', { agent: provenance.agent })
    : external('unobserved');
  return (
    <Tooltip content={detail}>
      <Badge
        color="gray"
        data-provenance="unobserved"
        className={cn(dashedOutline, className)}
        style={transparentFill}
      >
        <Mark icon={EyeOff}>
          <span aria-hidden>{label}</span>
          <span className="sr-only">{`${label}. ${detail}`}</span>
        </Mark>
      </Badge>
    </Tooltip>
  );
}

function CatalogMark({
  provenance,
  className,
}: {
  provenance: CatalogProvenance;
  className?: string | undefined;
}) {
  const t = useTranslations('Provenance');
  const format = useFormatter();
  const time = format.dateTime(new Date(provenance.at), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const reported = provenance.kind === 'agent_reported';
  const label =
    provenance.kind === 'run_confirmed'
      ? t('runConfirmed', { time })
      : provenance.version
        ? t('agentReported', { version: provenance.version, time })
        : t('agentReportedAt', { time });
  const detail = t(reported ? 'agentReportedDetail' : 'runConfirmedDetail');
  return (
    <Tooltip content={detail}>
      <Badge
        color="gray"
        data-provenance={provenance.kind}
        className={cn(reported && dashedOutline, className)}
        style={reported ? transparentFill : undefined}
      >
        <Mark icon={reported ? Bot : ScanEye}>
          <span aria-hidden>{label}</span>
          <span className="sr-only">{`${label}. ${detail}`}</span>
        </Mark>
      </Badge>
    </Tooltip>
  );
}

export function Provenance({
  labels,
  provenance,
  className,
}: Omit<ProvenanceProps, 'provenance'> & {
  provenance: MarkedProvenance | UnobservedProvenance | CatalogProvenance;
}) {
  if (provenance.kind === 'unobserved')
    return <UnobservedMark provenance={provenance} className={className} />;
  if (provenance.kind === 'agent_reported' || provenance.kind === 'run_confirmed')
    return <CatalogMark provenance={provenance} className={className} />;
  return labels ? (
    <ProvenanceMark provenance={provenance} className={className} labels={labels} />
  ) : (
    <TranslatedProvenance provenance={provenance} className={className} />
  );
}

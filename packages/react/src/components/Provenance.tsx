import type { ProofProvenance } from '@corral/contracts';
import { type ReactNode, useMemo } from 'react';
import { useTranslations } from 'use-intl';
import { Bot, History, type LucideIcon, ScanEye } from '../icons.ts';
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

interface ProvenanceProps {
  provenance: ProofProvenance;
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

function Mark({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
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
          className={cn('border border-dashed border-muted-foreground/60', className)}
          style={{ backgroundColor: 'transparent' }}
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

export function Provenance({ labels, ...props }: ProvenanceProps) {
  return labels ? (
    <ProvenanceMark {...props} labels={labels} />
  ) : (
    <TranslatedProvenance {...props} />
  );
}

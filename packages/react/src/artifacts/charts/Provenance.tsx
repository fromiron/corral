import type { ProofProvenance } from '@corral/contracts';
import { AnimatePresence } from 'motion/react';
import { Badge } from '../../components/ui/badge.tsx';
import { Banner, BannerDescription, BannerTitle } from '../../components/ui/banner.tsx';
import { Bot, History, type LucideIcon, ScanEye } from '../../icons.ts';
import type { VisualBlockLabels } from './labels.ts';

type Unavailable = Extract<ProofProvenance, { kind: 'unavailable' }>;
export type ShownProvenance = Exclude<ProofProvenance, Unavailable>;

export const shortTree = (tree: string) => tree.slice(0, 7);

function Mark({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Icon aria-hidden className="size-3 shrink-0" />
      {text}
    </span>
  );
}

export function ProvenanceBadge({
  provenance,
  labels,
}: {
  provenance: ShownProvenance;
  labels: VisualBlockLabels;
}) {
  if (provenance.kind === 'observed')
    return (
      <Badge size="compact" color="gray" data-provenance="observed">
        <Mark icon={ScanEye} text={labels.observed(shortTree(provenance.tree))} />
      </Badge>
    );
  if (provenance.kind === 'stale')
    return (
      <Badge size="compact" color="amber" data-provenance="stale">
        <Mark icon={History} text={labels.stale} />
      </Badge>
    );
  return (
    <Badge
      size="compact"
      color="gray"
      data-provenance="agent_summary"
      className="border border-dashed border-border text-muted-foreground"
      style={{ backgroundColor: 'transparent', color: 'var(--muted-foreground)' }}
    >
      <Mark icon={Bot} text={labels.agentSummary} />
    </Badge>
  );
}

export function UnavailableNotice({
  provenance,
  labels,
}: {
  provenance: Unavailable;
  labels: VisualBlockLabels;
}) {
  return (
    <AnimatePresence initial={false}>
      <Banner status="warning" size="compact" role="note">
        <BannerTitle>{labels.unavailable}</BannerTitle>
        <BannerDescription>{labels.unavailableReasons[provenance.reason]}</BannerDescription>
      </Banner>
    </AnimatePresence>
  );
}

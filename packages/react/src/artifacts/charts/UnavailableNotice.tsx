import type { ProofProvenance } from '@corral/contracts';
import { AnimatePresence } from 'motion/react';
import { Banner, BannerDescription, BannerTitle } from '../../components/ui/banner.tsx';
import type { VisualBlockLabels } from './labels.ts';

type Unavailable = Extract<ProofProvenance, { kind: 'unavailable' }>;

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

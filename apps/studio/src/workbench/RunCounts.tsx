import type { RunSessionStore } from '@corral/react';
import { ObservationCounts, type ObservationSection } from '@corral/react/components';
import { useStore } from 'zustand';
import { useRunEvidence } from './runEvidence.ts';

export function RunCounts({
  session,
  runId,
  onOpen,
  failedOnly = false,
}: {
  session: RunSessionStore;
  runId: string;
  onOpen: (section: ObservationSection) => void;
  failedOnly?: boolean;
}) {
  const read = useRunEvidence(session, runId);
  const modelRequests = useStore(session, (s) =>
    s.projection?.runId === runId ? Object.keys(s.projection.modelCalls).length : 0,
  );
  return (
    <ObservationCounts
      evidence={read?.state === 'ready' ? read.evidence : null}
      modelRequests={modelRequests}
      onOpen={onOpen}
      failedOnly={failedOnly}
    />
  );
}

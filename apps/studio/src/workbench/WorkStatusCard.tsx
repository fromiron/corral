import { type WorkRow, WorkspaceStatusResult } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { Skeleton } from '@corral/react/components';
import { useServices } from '../services.tsx';
import { useWorkspaceStatus } from './assistant.ts';
import { useReading } from './reading.ts';
import { statusRows, WorkStatus } from './WorkStatus.tsx';

const NAME = 'workspace_status';

export function lastStatusRef(projection: RunProjection) {
  return (
    Object.values(projection.toolCalls).findLast(
      (call) => call.name === NAME && call.phase === 'finished' && call.resultRef,
    )?.resultRef ?? null
  );
}

const withLive = (live: ReadonlyMap<string, WorkRow>) => (row: WorkRow) => {
  const now = live.get(row.sessionId);
  return now
    ? {
        ...row,
        projectName: now.projectName,
        state: now.state,
        runId: now.runId,
        terminalId: now.terminalId,
        at: now.at,
        result: now.result,
      }
    : row;
};

export function WorkStatusCard({ runId, resultRef }: { runId: string; resultRef: string }) {
  const { transport } = useServices();
  const read = useReading(resultRef, runId, async () =>
    WorkspaceStatusResult.parse(
      JSON.parse((await transport.getArtifactText(runId, resultRef)) ?? ''),
    ),
  );
  const live = useWorkspaceStatus().value;
  if (!read.value) return read.state === 'loading' ? <Skeleton className="h-16 w-full" /> : null;
  if (!statusRows(read.value).length) return null;
  const now = withLive(new Map(live ? statusRows(live).map((row) => [row.sessionId, row]) : []));
  const group = ({ rows, more }: WorkspaceStatusResult['waiting']) => ({
    rows: rows.map(now),
    more,
  });
  return (
    <WorkStatus
      status={{
        readAt: read.value.readAt,
        waiting: group(read.value.waiting),
        finished: group(read.value.finished),
        running: group(read.value.running),
      }}
    />
  );
}

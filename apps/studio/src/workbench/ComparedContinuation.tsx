import { RunRecoveryApi } from '@corral/client';
import {
  type CompareReturnEnvelope,
  type RunRecovery,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { RunProjection, RuntimeTransport } from '@corral/core';
import { focusRingOutside, usePresenceWord } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { compareInspectionLink, inspectionTarget } from './traceInspection.ts';
import { useServerApi } from './useServerApi.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

type Step = { id: string; status: RunProjection['status'] };
type Reading = { steps: Step[]; pending: boolean; incomplete: boolean };

export async function continuationFrom(
  sourceRunId: string,
  projection: RunProjection | null,
  transport: Pick<RuntimeTransport, 'getSnapshot'>,
  api: Pick<RunRecoveryApi, 'read'> | null,
): Promise<Reading> {
  const steps: Step[] = [];
  const seen = new Set([sourceRunId]);
  let source = sourceRunId;
  let state = projection?.runId === source ? projection : null;
  for (;;) {
    let recovery: RunRecovery | null = state?.recovery ?? null;
    if (recovery?.status !== 'continued' && api) recovery = (await api.read(source)).recovery;
    if (!recovery || recovery.status !== 'continued')
      return { steps, pending: recovery?.status === 'pending', incomplete: false };
    const id = recovery.successorRunId;
    if (recovery.sourceRunId !== source || seen.has(id))
      return { steps, pending: false, incomplete: true };
    const next = (await transport.getSnapshot(id)).projection;
    if (next.runId !== id || next.recoveryOf?.sourceRunId !== source)
      return { steps, pending: false, incomplete: true };
    steps.push({ id, status: next.status });
    if (next.status !== 'interrupted')
      return { steps, pending: !TERMINAL_RUN_STATUSES.has(next.status), incomplete: false };
    seen.add(id);
    source = id;
    state = next;
  }
}

export function ComparedContinuation({
  sessionId,
  sourceRunId,
  projection,
  compare,
}: {
  sessionId: string;
  sourceRunId: string;
  projection: RunProjection | null;
  compare?: CompareReturnEnvelope;
}) {
  const { transport } = useServices();
  const api = useServerApi(RunRecoveryApi);
  const t = useTranslations('Compare');
  const status = usePresenceWord();
  const read = useWorkspaceReading(
    ['compare-continuation', sessionId, sourceRunId],
    projection?.lastSeq ?? 0,
    () => continuationFrom(sourceRunId, projection, transport, api),
    (value) => value.pending,
  );
  if (read.state === 'failed')
    return <span className="text-caption text-muted-foreground">{t('continuationUnread')}</span>;
  const value = read.value;
  if (!value) return null;
  return (
    <>
      {value.steps.map(({ id, status: word }) => {
        const target = inspectionTarget('trace', sessionId, id);
        return (
          <Link
            key={id}
            to="/sessions/$sessionId"
            params={{ sessionId }}
            search={{ panel: 'run', trace: true, run: id, ...(compare ? { compare } : {}) }}
            {...(compare ? compareInspectionLink(target, target, compare) : {})}
            className={`min-w-0 break-words rounded-sm text-caption underline pointer-coarse:min-h-11 ${focusRingOutside}`}
          >
            {t('continuedStatus', { status: status(word) })}
          </Link>
        );
      })}
      {value.incomplete ? (
        <span className="text-caption text-muted-foreground">{t('continuationUnread')}</span>
      ) : null}
    </>
  );
}

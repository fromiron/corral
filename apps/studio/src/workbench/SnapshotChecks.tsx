import {
  ApiError,
  type SnapshotVerifications,
  type SnapshotVerificationView,
  type StartSnapshotVerification,
  type VerificationResultView,
  type WorkspaceBindingView,
} from '@corral/client';
import { useFailureText } from '@corral/react';
import { Button, cn, fontWeights } from '@corral/react/components';
import { type ReactElement, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { checkTurns, useCheckTurn } from './backgroundChecks.ts';
import { touchTarget } from './CheckPreparation.tsx';
import { CheckDetails, CheckOutcome } from './CheckRecord.tsx';
import { checkTime } from './checkTime.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

const active = ({ report }: SnapshotVerificationView) =>
  report.state === 'queued' || report.state === 'running';
const unanswered = (failure: unknown) =>
  !(failure instanceof ApiError) ||
  failure.status === 0 ||
  failure.status >= 500 ||
  failure.code === 'REQUEST_OUTCOME_UNKNOWN';

export function useSnapshotChecks(sessionId: string, visible: boolean) {
  const { workspaces, mode } = useServices();
  const [asked, setAsked] = useState(0);
  const key = JSON.stringify(['snapshot-checks', sessionId]);
  const turn = useCheckTurn(key);
  const read = useWorkspaceReading(
    ['snapshot-checks', sessionId],
    visible ? `${asked}:${turn}` : 'hidden',
    async () => {
      const answer: SnapshotVerifications | undefined =
        mode === 'server' ? await workspaces?.snapshotVerifications?.(sessionId) : undefined;
      checkTurns.note(key, Boolean(answer?.records.some(active)));
      return answer ?? { target: null, records: [] };
    },
    visible ? () => false : undefined,
  );
  return {
    known: read.value !== undefined || read.state === 'failed',
    failed: read.state === 'failed',
    target: read.value?.target ?? null,
    records: read.value?.records ?? [],
    refresh: () => setAsked((count) => count + 1),
  };
}

const asResult = (record: SnapshotVerificationView): VerificationResultView => {
  const { report } = record;
  return {
    verificationId: record.verificationId,
    commandId: record.commandId,
    name: record.name,
    argv: record.argv,
    tree: record.tree,
    state: active(record)
      ? 'running'
      : report.verdict === 'pass'
        ? 'passed'
        : report.verdict === 'fail'
          ? 'failed'
          : 'error',
    exitCode: report.exitCode,
    signal: report.signal,
    timedOut: report.timedOut,
    durationMs: report.durationMs,
    output: record.output,
    startedAt: report.startedAt,
    endedAt: report.endedAt,
    stale: false,
    report,
  };
};

export function SnapshotChecks({
  sessionId,
  binding,
  snapshots: { target, records, failed, refresh },
  tools,
  controls,
  explain,
}: {
  sessionId: string;
  binding: WorkspaceBindingView | null | undefined;
  snapshots: ReturnType<typeof useSnapshotChecks>;
  tools: ReactElement | undefined;
  controls: ReactElement;
  explain(failure: unknown): string;
}) {
  const t = useTranslations('Files');
  const failureText = useFailureText();
  const { workspaces } = useServices();
  const noteId = useId();
  const [sending, setSending] = useState<string | null>(null);
  const [requests, setRequests] = useState<Record<string, StartSnapshotVerification>>({});
  const [error, setError] = useState<string | null>(null);
  const received = new Set(records.map((record) => record.report.owner.operationId));
  const waiting = Object.values(requests).filter(({ operationId }) => !received.has(operationId));
  const commands = binding?.verifyCommands ?? [];
  const start = async (commandId: string) => {
    if (!workspaces || !target || !binding) return;
    const request = waiting.find((held) => held.commandId === commandId) ?? {
      operationId: `snapshot_${crypto.randomUUID()}`,
      commandId,
      expectedBindingId: binding.bindingId,
      expectedIdentity: target.identity,
      expectedChecksRevision: binding.checksRevision,
    };
    setSending(commandId);
    setError(null);
    setRequests((held) => ({ ...held, [commandId]: request }));
    const settled = () => setRequests(({ [commandId]: _answered, ...others }) => others);
    try {
      await workspaces.startSnapshotVerification(sessionId, request);
      settled();
    } catch (failure) {
      if (!unanswered(failure)) {
        settled();
        setError(explain(failure));
        if (failure instanceof ApiError && failure.code === 'REVISION_CONFLICT')
          readWorkspaceAgain();
      }
    } finally {
      setSending(null);
      refresh();
    }
  };
  const cancel = async (verificationId: string) => {
    setError(null);
    try {
      await workspaces?.cancelVerification(sessionId, verificationId);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      refresh();
    }
  };
  const unread = failed && (target || records.length > 0) ? t('snapshot.unread') : null;
  const unconfirmed = waiting.length && !sending ? t('snapshot.unconfirmed') : null;
  return (
    <>
      {target && commands.length ? (
        <div className="flex min-w-0 flex-col gap-1.5" data-testid="snapshot-start">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {commands.map((command) => (
              <Button
                key={command.id}
                type="button"
                variant="tertiary"
                aria-describedby={noteId}
                aria-busy={sending === command.id || undefined}
                disabled={sending !== null || records.some(active)}
                className={cn(
                  'h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left wrap-anywhere',
                  touchTarget,
                )}
                onClick={() => void start(command.id)}
              >
                {commands.length === 1
                  ? t('snapshot.run')
                  : t('snapshot.runNamed', { name: command.name })}
              </Button>
            ))}
            {controls}
          </div>
          <p id={noteId} className="m-0 text-caption text-muted-foreground wrap-anywhere">
            {t('snapshot.note')}
          </p>
        </div>
      ) : null}
      {unconfirmed ? (
        <p role="alert" className="m-0 text-caption text-warning wrap-anywhere">
          {unconfirmed}
        </p>
      ) : null}
      {error || unread ? (
        <p role="alert" className="m-0 text-caption text-destructive wrap-anywhere">
          {error ?? unread}
        </p>
      ) : null}
      {records.length ? (
        <ul aria-label={t('snapshot.records')} className="flex flex-col gap-1">
          {records.map((record) => {
            const result = asResult(record);
            return (
              <li
                key={record.verificationId}
                className="flex min-w-0 flex-col gap-1 rounded-lg fill-group p-2 text-caption"
                data-testid="snapshot-result"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span
                    className="min-w-0 wrap-anywhere"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {record.name}
                  </span>
                  <CheckOutcome result={result} />
                  {active(record) ? (
                    <Button
                      variant="tertiary"
                      className={touchTarget}
                      onClick={() => void cancel(record.verificationId)}
                    >
                      {t('cancelCheck')}
                    </Button>
                  ) : null}
                  {result.endedAt ? (
                    <span className="text-muted-foreground tabular-nums">
                      {t('checkMeta', { code: result.exitCode ?? '—', ms: result.durationMs ?? 0 })}
                    </span>
                  ) : null}
                  {record.configChanged ? (
                    <span className="text-warning">{t('configChanged')}</span>
                  ) : null}
                </div>
                <time
                  dateTime={record.capturedAt}
                  className="min-w-0 text-muted-foreground tabular-nums wrap-anywhere"
                >
                  {t('snapshot.label', {
                    tree: record.tree.slice(0, 12),
                    time: checkTime(record.capturedAt),
                  })}
                </time>
                <CheckDetails
                  sessionId={sessionId}
                  result={result}
                  preparing={Boolean(
                    commands.find((command) => command.id === record.commandId)?.preparation,
                  )}
                  tools={tools}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}

import type { VerificationResultView } from '@corral/client';
import { verificationReason } from '@corral/core';
import { Button, cn, useUnconfirmedChecks } from '@corral/react/components';
import { Check, CircleDashed, X } from '@corral/react/icons';
import type { ReactElement, ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { CheckPreparation, disclosure, touchTarget } from './CheckPreparation.tsx';
import { commandLine } from './commandLine.ts';

const reasonOf = ({ report, timedOut, signal }: VerificationResultView) =>
  report ? verificationReason(report) : timedOut ? 'timed_out' : signal ? 'signal' : undefined;

export const checkFailed = (result: VerificationResultView) =>
  !reasonOf(result) &&
  (result.report ? result.report.verdict === 'fail' : result.state === 'failed');

const TONES = {
  success: [Check, 'text-success'],
  destructive: [X, 'text-destructive'],
  warning: [CircleDashed, 'text-warning'],
} as const;

function Outcome({ tone, children }: { tone: keyof typeof TONES | null; children: ReactNode }) {
  if (!tone) return <span>{children}</span>;
  const [Mark, color] = TONES[tone];
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 wrap-anywhere', color)}>
      <Mark aria-hidden className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

export function CheckOutcome({
  result,
  missingCommand,
  advisory,
}: {
  result: VerificationResultView;
  missingCommand?: string | undefined;
  advisory?: ReactNode;
}) {
  const t = useTranslations('Files');
  const unconfirmedChecks = useUnconfirmedChecks();
  const { name, report, state } = result;
  const reason = reasonOf(result);
  if (reason || report?.state === 'error')
    return (
      <Outcome tone="warning">
        {unconfirmedChecks.reason({ name, reason: reason ?? 'error', missingCommand })}
      </Outcome>
    );
  if (advisory) return <Outcome tone={null}>{advisory}</Outcome>;
  if (!report)
    return (
      <Outcome
        tone={
          state === 'passed'
            ? 'success'
            : state === 'failed'
              ? 'destructive'
              : state === 'error'
                ? 'warning'
                : null
        }
      >
        {t(`checkState.${state}`)}
      </Outcome>
    );
  return (
    <>
      {report.state === 'completed' ? null : <span>{t(`checkReportState.${report.state}`)}</span>}
      <Outcome
        tone={
          report.verdict === 'pass'
            ? 'success'
            : report.verdict === 'fail'
              ? 'destructive'
              : report.verdict === 'inconclusive'
                ? 'warning'
                : null
        }
      >
        {t(`checkVerdict.${report.verdict}`)}
      </Outcome>
    </>
  );
}

export function CheckDetails({
  sessionId,
  result,
  preparing,
  tools,
}: {
  sessionId: string;
  result: VerificationResultView;
  preparing: boolean;
  tools: ReactElement | undefined;
}) {
  const t = useTranslations('Files');
  const tk = useTranslations('Checks');
  const unconfirmedChecks = useUnconfirmedChecks();
  const { argv, output, report, tree, verificationId } = result;
  const reason = reasonOf(result);
  const preparation = report?.preparation;
  const isolated = reason === 'isolation_unconfirmed' && !preparation && preparing;
  const next = isolated
    ? t('preparation.isolated')
    : unconfirmedChecks.next(
        preparation?.state === 'failed' && (reason === 'timed_out' || reason === 'signal')
          ? 'setup_failed'
          : reason,
      );
  return (
    <>
      <code className="break-all font-mono text-muted-foreground">{commandLine(argv)}</code>
      {report || next ? (
        <details className="text-muted-foreground open:[&>summary]:mb-1.5">
          <summary className={disclosure}>{t('checkEvidence')}</summary>
          {next ? <p className="text-foreground">{next}</p> : null}
          {(reason === 'start_failed' || isolated) && tools ? (
            <Button variant="tertiary" className={cn('my-1.5', touchTarget)} render={tools}>
              {tk('openProjectTools')}
            </Button>
          ) : null}
          {preparation ? (
            <CheckPreparation
              key={sessionId}
              sessionId={sessionId}
              verificationId={verificationId}
              preparation={preparation}
            />
          ) : null}
          {report ? (
            <p>
              {t('checkFingerprint', {
                revision: report.configRevision,
                hash: report.fingerprint.slice(0, 12),
                tree: tree.slice(0, 12),
              })}
            </p>
          ) : null}
          {!reason && report?.endedAt && !report.cleanupConfirmed ? (
            <p className="text-warning">{t('checkCleanupUnknown')}</p>
          ) : null}
          {!reason && report?.targetUnchanged === false ? (
            <p className="text-warning">{t('checkTargetChanged')}</p>
          ) : null}
        </details>
      ) : null}
      {output ? (
        <details className="open:[&>summary]:mb-1.5">
          <summary className={disclosure}>{tk('output')}</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono">
            {output}
          </pre>
        </details>
      ) : null}
    </>
  );
}

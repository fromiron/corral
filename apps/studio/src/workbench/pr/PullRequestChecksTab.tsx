import { ApiError } from '@corral/client';
import type { PullRequestCheckLog, PullRequestDetail } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  AgentCard,
  AgentStatusIcon,
  Button,
  Collapse,
  CopyTextButton,
  cn,
  DisclosureChevron,
  Tooltip,
} from '@corral/react/components';
import { ExternalLink, RefreshCw } from '@corral/react/icons';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../reading.ts';
import { serverResult } from '../workspaceReading.ts';
import { type CheckRerun, rerunnableRuns } from './checkRerun.ts';

type Check = PullRequestDetail['currentChecks'][number];
type Log = Extract<PullRequestCheckLog, { lines: unknown }>;
const PREREAD = 10;
const GLYPH = { failed: 'failed', pending: 'running', passed: 'done' } as const;
const ROW =
  'focus-ring flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-body hover:bg-hover';
const labelOf = (check: Check) => [check.workflow, check.name].filter(Boolean).join(' · ');
const logKey = (detail: PullRequestDetail, jobId: string) =>
  JSON.stringify([detail.headSha, jobId]);
const waiting = new Promise<never>(() => {});
const showFirstError = (box: HTMLElement | null) => {
  const line = box?.querySelector<HTMLElement>('[data-error]') ?? box?.lastElementChild;
  if (box && line instanceof HTMLElement) box.scrollTop = Math.max(0, line.offsetTop - 74);
};

function RowBody({
  status,
  title,
  detail,
  end,
}: {
  status: Check['status'];
  title: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
}) {
  const t = useTranslations('PrPanel');
  return (
    <>
      <span className="flex h-5 items-center">
        <AgentStatusIcon status={GLYPH[status]} />
        <span className="sr-only">{t(status)}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {detail ? (
          <span className="block truncate text-caption text-muted-foreground">{detail}</span>
        ) : null}
      </span>
      <span className="flex h-5 items-center text-muted-foreground">{end}</span>
    </>
  );
}

function LinkedRow({ check, detail }: { check: Check; detail?: ReactNode }) {
  const t = useTranslations('PrPanel');
  const title = labelOf(check);
  if (!check.url)
    return (
      <div className={cn(ROW, 'hover:bg-transparent')}>
        <RowBody status={check.status} title={title} detail={detail} />
      </div>
    );
  return (
    <a className={ROW} href={check.url} target="_blank" rel="noopener noreferrer">
      <RowBody
        status={check.status}
        title={title}
        detail={detail}
        end={
          <>
            <ExternalLink aria-hidden size={14} />
            <span className="sr-only">{t('openOnGitHub')}</span>
          </>
        }
      />
    </a>
  );
}

function LogLines({ log }: { log: Log }) {
  const t = useTranslations('PrPanel');
  return (
    <section
      ref={showFirstError}
      aria-label={log.step ? t('checkLog', { step: log.step }) : t('checkLogUnnamed')}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll region takes keyboard focus
      tabIndex={0}
      className="focus-ring relative max-h-72 overflow-y-auto rounded-lg bg-muted py-1.5 font-mono text-caption"
    >
      {log.firstLine > 1 ? (
        <p className="py-1 pl-[3.25rem] font-sans text-muted-foreground">
          {t('earlierLines', { count: log.firstLine - 1 })}
        </p>
      ) : null}
      {log.lines.map((line, at) => {
        const no = log.firstLine + at;
        return (
          <div
            key={no}
            data-error={line.error || undefined}
            className={cn(
              'grid grid-cols-[3.25rem_minmax(0,1fr)] py-px pr-3',
              line.error && 'bg-destructive/10 text-destructive',
            )}
          >
            <span
              className={cn(
                'select-none pr-3 text-right tabular-nums',
                !line.error && 'text-muted-foreground',
              )}
            >
              {no}
            </span>
            <span className="min-h-4 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {line.error ? <span className="sr-only">{t('errorLine')} </span> : null}
              {line.text}
            </span>
          </div>
        );
      })}
    </section>
  );
}

function FailedCheck({
  check,
  detail,
  session,
  logs,
  ready,
  open,
  onOpen,
  onRead,
  reload,
}: {
  check: Check & { jobId: string };
  detail: PullRequestDetail;
  session: WorkSession;
  logs: Map<string, PullRequestCheckLog>;
  ready: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  onRead(): void;
  reload(): void;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('PrPanel');
  const [asked, setAsked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const wanted = ready || asked;
  const key = logKey(detail, check.jobId);
  const read = useReading(`${key}${wanted}`, String(attempt), async () => {
    if (!wanted) return waiting;
    const known = logs.get(key);
    if (known) {
      onRead();
      return known;
    }
    try {
      const log = await serverResult(
        workspaces?.pullRequestCheckLog(session.sessionId, {
          expectedRepository: detail.repository,
          number: detail.number,
          expectedHeadSha: detail.headSha,
          jobId: check.jobId,
        }),
      );
      if (!('unavailable' in log && log.unavailable === 'not_ready')) logs.set(key, log);
      return log;
    } finally {
      onRead();
    }
  });
  const value = read.state === 'ready' ? read.value : null;
  if (value && 'unavailable' in value)
    return (
      <LinkedRow
        check={check}
        detail={t(value.unavailable === 'no_log' ? 'logMissing' : 'logNotReady')}
      />
    );
  const log = value;
  const error = read.state === 'failed' ? read.error : undefined;
  const changed = error instanceof ApiError && error.code === 'REVISION_CONFLICT';
  const reason = changed
    ? 'logChanged'
    : error?.reason === 'gh_missing' || error?.reason === 'gh_signed_out'
      ? error.reason
      : 'logFailed';
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        className={ROW}
        onClick={() => {
          setAsked(true);
          onOpen(!open);
        }}
      >
        <RowBody
          status="failed"
          title={labelOf(check)}
          detail={open ? null : log?.lines.find((line) => line.error)?.text}
          end={<DisclosureChevron open={open} />}
        />
      </button>
      <Collapse open={open} hideWhenClosed>
        <div className="px-1 pb-1.5">
          <div className="-mt-1 flex min-w-0 items-center gap-1 pr-1 pl-[1.875rem] text-caption">
            <span className="min-w-0 flex-1 truncate">{log?.step}</span>
            {log ? (
              <CopyTextButton
                text={log.lines.map((line) => line.text).join('\n')}
                label={t('copyLog')}
              />
            ) : null}
            {check.url ? (
              <Tooltip content={t('openOnGitHub')}>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('openOnGitHub')}
                  render={
                    // biome-ignore lint/a11y/useAnchorContent: Button supplies the icon and label
                    <a href={check.url} target="_blank" rel="noopener noreferrer" />
                  }
                >
                  <ExternalLink aria-hidden size={14} />
                </Button>
              </Tooltip>
            ) : null}
          </div>
          {log && open ? <LogLines log={log} /> : null}
          {read.state === 'loading' ? (
            <p role="status" className="py-1 pl-[1.875rem] text-caption text-muted-foreground">
              {t('loadingLog')}
            </p>
          ) : null}
          {read.state === 'failed' ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 py-1 pl-[1.875rem] text-caption text-destructive"
            >
              {t(reason)}
              <Button
                variant="tertiary"
                onClick={changed ? reload : () => setAttempt((n) => n + 1)}
              >
                {t(changed ? 'reload' : 'retryLog')}
              </Button>
            </div>
          ) : null}
        </div>
      </Collapse>
    </div>
  );
}

export function PullRequestChecksTab({
  detail,
  session,
  logs,
  rerun,
  reload,
}: {
  detail: PullRequestDetail;
  session: WorkSession;
  logs: Map<string, PullRequestCheckLog>;
  rerun: CheckRerun;
  reload(): void;
}) {
  const t = useTranslations('PrPanel');
  const checks = detail.currentChecks;
  const failed = checks.filter((check) => check.status === 'failed');
  const readable = failed.flatMap((check) => (check.jobId ? [check.jobId] : []));
  const pending = checks.filter((check) => check.status === 'pending');
  const passed = checks.filter((check) => check.status === 'passed');
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const [readCount, setReadCount] = useState(0);
  const [passedOpen, setPassedOpen] = useState(false);
  const withoutLog = (jobId: string) => {
    const log = logs.get(logKey(detail, jobId));
    return log !== undefined && 'unavailable' in log;
  };
  const open = chosen === undefined ? readable.find((jobId) => !withoutLog(jobId)) : chosen;
  const runIds = rerunnableRuns(detail);
  if (!checks.length) return <p className="p-3 text-caption">{t('emptyChecks')}</p>;
  return (
    <div className="p-3">
      <AgentCard>
        <div className="grid p-1.5">
          {failed.map((check) => {
            const { jobId } = check;
            if (!jobId) return <LinkedRow key={JSON.stringify(check)} check={check} />;
            const turn = readable.indexOf(jobId);
            return (
              <FailedCheck
                key={jobId}
                check={{ ...check, jobId }}
                detail={detail}
                session={session}
                logs={logs}
                ready={turn < PREREAD && turn <= readCount}
                open={open === jobId}
                onOpen={(next) => setChosen(next ? jobId : null)}
                onRead={() => setReadCount((count) => Math.max(count, turn + 1))}
                reload={reload}
              />
            );
          })}
          {pending.map((check) => (
            <LinkedRow key={JSON.stringify(check)} check={check} />
          ))}
          {passed.length ? (
            <div className="min-w-0">
              <button
                type="button"
                aria-expanded={passedOpen}
                className={ROW}
                onClick={() => setPassedOpen(!passedOpen)}
              >
                <RowBody
                  status="passed"
                  title={
                    <span className="text-muted-foreground">
                      {passed.map((check) => check.name).join(', ')}
                    </span>
                  }
                  end={<DisclosureChevron open={passedOpen} />}
                />
              </button>
              <Collapse open={passedOpen} hideWhenClosed>
                <ul className="grid gap-1 pb-2 pl-[2.125rem] text-body [overflow-wrap:anywhere]">
                  {passed.map((check) => (
                    <li key={JSON.stringify(check)}>
                      {check.url ? (
                        <a
                          className="focus-ring rounded-lg text-emphasis hover:underline"
                          href={check.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {labelOf(check)}
                        </a>
                      ) : (
                        labelOf(check)
                      )}
                    </li>
                  ))}
                </ul>
              </Collapse>
            </div>
          ) : null}
        </div>
        {runIds.length ? (
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2">
            {rerun.problem ? (
              <span role="alert" className="min-w-0 text-caption text-destructive">
                {t(`rerunProblem.${rerun.problem}`)}
              </span>
            ) : null}
            <Button
              variant="tertiary"
              leadingIcon={RefreshCw}
              disabled={rerun.busy}
              onClick={() => {
                void rerun.send(detail, runIds);
              }}
            >
              {t('rerunChecks')}
            </Button>
          </footer>
        ) : null}
      </AgentCard>
    </div>
  );
}

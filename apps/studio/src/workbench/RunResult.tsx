import type { RunIntegrationRevert, RunResultBundle } from '@corral/contracts';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  MetaDot,
} from '@corral/react/components';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  FileDiff,
  LoaderCircle,
  PanelRight,
} from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import type { SessionPanel } from './panels/registry.ts';
import { FilePath, RunApply, type RunNumber } from './RunApply.tsx';
import { RunRestore, restorePointOf } from './RunRestore.tsx';
import {
  type BundleCheck,
  type CheckTone,
  checkTone,
  hasResult,
  type IntegrationState,
  latestChecks,
  resultSummary,
} from './runResult.ts';
import { useRunIntegrationRevert, useRunResultBundle } from './runResultData.ts';
import { useChecksVersion } from './workspaceEvents.ts';

const FILES_SHOWN = 8;
const QUIET = new Set(['RUN_ALREADY_ACTIVE', 'TARGET_NOT_FOUND']);

const toneClass: Record<CheckTone, string> = {
  pass: 'text-success',
  fail: 'text-destructive',
  open: 'text-warning',
  running: 'text-muted-foreground',
};

function ToneMark({ tone }: { tone: CheckTone }) {
  const Mark =
    tone === 'pass'
      ? CircleCheck
      : tone === 'fail'
        ? CircleAlert
        : tone === 'running'
          ? LoaderCircle
          : CircleDashed;
  return <Mark aria-hidden size={12} className={cn('shrink-0', toneClass[tone])} />;
}

export function useRunResult(sessionId: string | null, runId: string, settled: string) {
  const checks = useChecksVersion();
  const [retry, setRetry] = useState(0);
  const read = useRunResultBundle(sessionId, runId, `${settled}\n${checks}\n${retry}`);
  const bundle = ('value' in read ? read.value : null) ?? null;
  return {
    bundle: bundle && hasResult(bundle) ? bundle : null,
    failed: !bundle && read.state === 'failed' && !QUIET.has(read.error?.code ?? ''),
    retry: () => setRetry((count) => count + 1),
  };
}

export function countsChangedFiles(result: ReturnType<typeof useRunResult>): boolean {
  return result.bundle?.changes.kind === 'snapshot';
}

export function RunResult({
  result,
  sessionId,
  runId,
  held,
  runNumber,
  onOpenBrief,
  onOpenPanel,
}: {
  result: ReturnType<typeof useRunResult>;
  sessionId: string;
  runId: string;
  held: boolean;
  runNumber?: RunNumber | undefined;
  onOpenBrief: () => void;
  onOpenPanel: (panel: Extract<SessionPanel, 'checks' | 'changes'>) => void;
}) {
  const t = useTranslations('RunResult');
  const tf = useTranslations('Files');
  const ts = useTranslations('Sessions');
  const { workspaces } = useServices();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const id = useId();
  if (!workspaces?.runResultBundle) return null;
  const { bundle } = result;
  const point = held ? null : restorePointOf(bundle ?? undefined);
  const number = runNumber?.(runId);
  if (!bundle)
    return result.failed ? (
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption">
        <p role="alert" className="m-0 text-destructive">
          {t('readFailed')}
        </p>
        <Button variant="tertiary" onClick={result.retry}>
          {tf('retry')}
        </Button>
      </div>
    ) : null;
  return (
    <div data-testid="run-result" className="flex min-w-0 flex-col text-caption">
      <div className="flex min-w-0 items-start gap-x-3">
        <button
          type="button"
          data-testid="run-result-line"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setSeen(true);
            setOpen((value) => !value);
          }}
          className={cn(
            'flex min-w-0 cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-sm text-left text-muted-foreground hover:text-foreground',
            focusRing,
          )}
        >
          <Summary bundle={bundle} />
          <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
        </button>
        {open && (bundle.source === 'worktree' || bundle.source === 'pr_review') ? (
          <button
            type="button"
            data-testid="run-result-brief"
            onClick={onOpenBrief}
            className={cn(
              'ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground',
              focusRing,
            )}
          >
            <PanelRight aria-hidden size={12} />
            {t('openBrief')}
          </button>
        ) : null}
      </div>
      <Collapse id={id} open={open} hideWhenClosed innerClassName="pt-2">
        {seen ? (
          <div className="ml-1.5 flex min-w-0 flex-col gap-3 border-l border-border pl-3">
            <Changes bundle={bundle} />
            <Captures bundle={bundle} />
            <Checks checks={bundle.checks} />
            <Criteria criteria={bundle.criteria} />
            <Proposals bundle={bundle} />
            <ConversationReview bundle={bundle} onOpenPanel={onOpenPanel} />
            {bundle.source === 'worktree' ? (
              <RunApply
                sessionId={sessionId}
                runId={runId}
                integrations={bundle.integrations}
                held={held}
                runNumber={runNumber}
                unread={bundle.changes.kind === 'unavailable'}
                className="border-border not-first:border-t not-first:pt-3"
              />
            ) : bundle.source === 'pr_review' ? (
              <p className="m-0 border-border not-first:border-t not-first:pt-3 text-muted-foreground">
                {t('review')}
              </p>
            ) : null}
            {point ? (
              <div
                className={cn(
                  'flex min-w-0',
                  bundle.source === 'worktree' || bundle.source === 'pr_review'
                    ? null
                    : 'border-border not-first:border-t not-first:pt-3',
                )}
              >
                <RunRestore
                  sessionId={sessionId}
                  name={number ? ts('runNumber', { number }) : runId}
                  point={point}
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </Collapse>
    </div>
  );
}

function Summary({ bundle }: { bundle: RunResultBundle }) {
  const t = useTranslations('RunResult');
  const tw = useTranslations('Workbench');
  const ts = useTranslations('Sessions');
  const tc = useTranslations('Criteria');
  const tv = useTranslations('Artifact.verdict');
  const summary = resultSummary(bundle);
  const last = bundle.integrations.at(-1);
  const parts: { key: string; node: ReactNode }[] = [];
  if (summary.files)
    parts.push({
      key: 'files',
      node: (
        <>
          <FileDiff aria-hidden size={12} className="shrink-0" />
          {tw('changeCount', { count: summary.files.count })}
          {summary.files.counted && summary.files.count ? (
            <span className="tabular-nums">
              +{summary.files.additions} −{summary.files.deletions}
            </span>
          ) : null}
        </>
      ),
    });
  else if (bundle.changes.kind === 'unavailable' && bundle.changes.reason !== 'no_workspace')
    parts.push({
      key: 'files',
      node: (
        <>
          <FileDiff aria-hidden size={12} className="shrink-0" />
          {t('unread')}
        </>
      ),
    });
  if (summary.checks === 'none') parts.push({ key: 'checks', node: ts('notChecked') });
  else if (summary.checks)
    parts.push({
      key: 'checks',
      node: (
        <>
          <ToneMark tone={summary.checks.tone} />
          <span className={summary.checks.tone === 'fail' ? 'text-destructive' : undefined}>
            {t(`checks.${summary.checks.tone}`, { count: summary.checks.count })}
          </span>
        </>
      ),
    });
  if (summary.verdict)
    parts.push({ key: 'criteria', node: tc('last', { verdict: tv(summary.verdict) }) });
  else if (summary.criteria)
    parts.push({ key: 'criteria', node: t('criteria', { count: summary.criteria }) });
  if (summary.captures)
    parts.push({ key: 'captures', node: t('captures', { count: summary.captures }) });
  if (last && summary.integration)
    parts.push({
      key: 'applied',
      node:
        summary.integration === 'applied' ||
        summary.integration === 'partial' ||
        summary.integration === 'uncertain' ? (
          <Applied
            sessionId={bundle.sessionId}
            operationId={last.operationId}
            state={summary.integration}
          />
        ) : (
          <AppliedState said={summary.integration} />
        ),
    });
  if (summary.proposals)
    parts.push({ key: 'proposals', node: t('proposals', { count: summary.proposals }) });
  const { check, integration, pullRequest } = summary.review;
  if (check)
    parts.push({
      key: 'manual',
      node: (
        <>
          <ToneMark tone="fail" />
          <span className="text-destructive">{t('manualFailed', { name: check.name })}</span>
        </>
      ),
    });
  if (integration)
    parts.push({
      key: 'reviewApply',
      node: <span className="text-warning">{t(`reviewApply.${integration.state}`)}</span>,
    });
  if (pullRequest?.reason)
    parts.push({
      key: 'pullRequest',
      node: t(`pullRequest.${pullRequest.reason}`, { number: pullRequest.number }),
    });
  return parts.map((part, index) => (
    <Fragment key={part.key}>
      {index ? <MetaDot /> : null}
      <span className="inline-flex items-center gap-1 whitespace-nowrap">{part.node}</span>
    </Fragment>
  ));
}

function Applied({
  sessionId,
  operationId,
  state,
}: {
  sessionId: string;
  operationId: string;
  state: IntegrationState;
}) {
  const reverting = useRunIntegrationRevert(sessionId, operationId);
  const revert = 'value' in reverting ? reverting.value : undefined;
  return <AppliedState said={revert ? `revert_${revert.state}` : state} />;
}

function AppliedState({
  said,
}: {
  said: IntegrationState | `revert_${RunIntegrationRevert['state']}`;
}) {
  const t = useTranslations('RunResult.state');
  return (
    <span
      data-testid="run-result-applied"
      className={
        said === 'applied' || said === 'applying' || said === 'revert_reverted'
          ? undefined
          : 'text-warning'
      }
    >
      {t(said)}
    </span>
  );
}

const STATUS_MARK = { added: 'A', modified: 'M', deleted: 'D', type_changed: 'T' } as const;

function Changes({ bundle }: { bundle: RunResultBundle }) {
  const t = useTranslations('RunResult');
  const tf = useTranslations('Files');
  const [all, setAll] = useState(false);
  const { changes, sessionId, runId } = bundle;
  if (changes.kind === 'unavailable')
    return changes.reason === 'no_workspace' ? null : (
      <p className="m-0 text-muted-foreground">{t(`unavailable.${changes.reason}`)}</p>
    );
  const files =
    changes.kind === 'snapshot'
      ? changes.files.map((file) => ({
          path: file.path,
          status: file.status,
          lines:
            file.additions === null || file.deletions === null
              ? null
              : { additions: file.additions, deletions: file.deletions },
        }))
      : changes.files.map((file) => ({
          path: file.path,
          status: !file.before
            ? ('added' as const)
            : !file.after
              ? ('deleted' as const)
              : ('modified' as const),
          lines: null,
        }));
  if (!files.length && changes.kind === 'snapshot') return null;
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  const rest = files.length - shown.length;
  const row = (file: (typeof files)[number]) => (
    <>
      <span
        aria-hidden
        className={cn(
          'w-3 shrink-0 text-center font-mono',
          file.status === 'added' && 'text-success',
          file.status === 'deleted' && 'text-destructive',
          (file.status === 'modified' || file.status === 'type_changed') && 'text-muted-foreground',
        )}
      >
        {STATUS_MARK[file.status]}
      </span>
      <span className="sr-only">{tf(`status.${file.status}`)}</span>
      <FilePath path={file.path} className="flex-1" />
      {file.lines ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          +{file.lines.additions} −{file.lines.deletions}
        </span>
      ) : null}
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {files.length ? (
        <ul
          aria-label={t('group.files')}
          data-testid="run-result-files"
          className="m-0 flex list-none flex-col p-0"
        >
          {shown.map((file) => (
            <li key={file.path} className="min-w-0">
              {changes.kind === 'snapshot' ? (
                <Link
                  to="/sessions/$sessionId/review"
                  params={{ sessionId }}
                  search={{ scope: 'run', runId, file: file.path }}
                  className={cn(
                    'flex min-w-0 items-baseline gap-2 rounded-sm py-0.5 text-foreground no-underline hover:bg-muted',
                    focusRing,
                  )}
                >
                  {row(file)}
                </Link>
              ) : (
                <span className="flex min-w-0 items-baseline gap-2 py-0.5">{row(file)}</span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {rest > 0 ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={cn(
            'cursor-pointer self-start rounded-sm text-muted-foreground underline hover:text-foreground',
            focusRing,
          )}
        >
          {t('more', { count: rest })}
        </button>
      ) : null}
      {changes.kind === 'direct_commands' ? (
        <p className="m-0 text-muted-foreground">
          {changes.incomplete ? `${t('direct')} ${t('incomplete')}` : t('direct')}
        </p>
      ) : null}
    </div>
  );
}

function Captures({ bundle }: { bundle: RunResultBundle }) {
  const t = useTranslations('RunResult');
  const { workspaces } = useServices();
  if (!bundle.captures.length || !workspaces) return null;
  return (
    <ul
      aria-label={t('group.captures')}
      data-testid="run-result-captures"
      className="m-0 flex list-none flex-col gap-2 p-0"
    >
      {bundle.captures.map((pair) => (
        <li
          key={`${pair.scenarioId}:${pair.viewport.width}x${pair.viewport.height}:${pair.theme}`}
          className="grid min-w-0 grid-cols-2 gap-2"
        >
          {(['base', 'head'] as const).map((side) => (
            <figure key={side} className="relative m-0 min-w-0">
              <img
                src={workspaces.proofCaptureImageUrl(bundle.sessionId, pair[side].captureId)}
                alt={t(side === 'base' ? 'before' : 'after', { name: pair.scenarioId })}
                width={pair[side].width}
                height={pair[side].height}
                loading="lazy"
                className="h-auto max-h-48 w-full rounded-lg border border-border object-contain object-top"
              />
              <figcaption
                aria-hidden
                className="absolute top-1.5 left-1.5 rounded-sm bg-background/85 px-1 text-muted-foreground"
              >
                {t(side === 'base' ? 'side.before' : 'side.after')}
              </figcaption>
            </figure>
          ))}
        </li>
      ))}
    </ul>
  );
}

function Checks({ checks }: { checks: readonly BundleCheck[] }) {
  const t = useTranslations('RunResult');
  const tk = useTranslations('Checks');
  const rows = latestChecks(checks);
  if (!rows.length) return null;
  return (
    <ul
      aria-label={tk('title')}
      data-testid="run-result-checks"
      className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0"
    >
      {rows.map((check) => {
        const tone = checkTone(check);
        return (
          <li key={check.verificationId} className="inline-flex min-w-0 items-center gap-1">
            <ToneMark tone={tone} />
            <span className="min-w-0 break-words">{check.name}</span>
            <span className={cn(tone === 'pass' ? 'sr-only' : toneClass[tone])}>
              {t(`tone.${tone}`)}
            </span>
            {check.matchesFinalTree ? null : (
              <span className="text-muted-foreground">{t('earlier')}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Criteria({ criteria }: { criteria: RunResultBundle['criteria'] }) {
  const t = useTranslations('RunResult');
  if (!criteria.rows.length) return null;
  return (
    <ol
      aria-label={t('group.criteria')}
      data-testid="run-result-criteria"
      className="m-0 flex list-none flex-col gap-1 p-0"
    >
      {criteria.rows.map((row) => {
        const required = row.reviewFindings.filter((finding) => finding.severity === 'required');
        const advisory = row.reviewFindings.length - required.length + row.counterFindings.length;
        return (
          <li key={row.index} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="shrink-0 text-muted-foreground tabular-nums">{row.index}.</span>
            <span className="min-w-0 flex-1 basis-40">{row.text}</span>
            {required.length ? (
              <span className="text-destructive">{t('required', { count: required.length })}</span>
            ) : null}
            {advisory ? (
              <span className="text-warning">{t('advisory', { count: advisory })}</span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const recordRow = cn(
  'flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-sm py-0.5 text-left text-foreground no-underline hover:bg-muted',
  focusRing,
);
const NEEDS_HAND = new Set(['pending', 'partial', 'failed', 'conflict']);

function Proposals({ bundle }: { bundle: RunResultBundle }) {
  const t = useTranslations('RunResult');
  const tl = useTranslations('LspProposals');
  if (!bundle.proposals.length) return null;
  return (
    <ul
      aria-label={t('group.proposals')}
      data-testid="run-result-proposals"
      className="m-0 flex list-none flex-col p-0"
    >
      {bundle.proposals.map((proposal) => (
        <li key={proposal.proposalId} className="min-w-0">
          <Link
            to="/sessions/$sessionId/review"
            params={{ sessionId: bundle.sessionId }}
            className={recordRow}
          >
            <span className="min-w-0 flex-1 break-words">{proposal.title}</span>
            <span
              className={cn(
                'shrink-0',
                NEEDS_HAND.has(proposal.state) ? 'text-warning' : 'text-muted-foreground',
              )}
            >
              {tl(`states.${proposal.state}`)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const CHECK_TONE = { running: 'running', passed: 'pass', failed: 'fail', error: 'open' } as const;

function ConversationReview({
  bundle,
  onOpenPanel,
}: {
  bundle: RunResultBundle;
  onOpenPanel: (panel: Extract<SessionPanel, 'checks' | 'changes'>) => void;
}) {
  const t = useTranslations('RunResult');
  const review = bundle.sessionReview;
  if (!review || (!review.check && !review.integration && !review.pullRequest)) return null;
  const { check, integration, pullRequest } = review;
  const tone = check ? CHECK_TONE[check.state] : null;
  return (
    <ul
      aria-label={t('group.conversation')}
      data-testid="run-result-conversation"
      className="m-0 flex list-none flex-col p-0"
    >
      {check && tone ? (
        <li className="min-w-0">
          <button type="button" className={recordRow} onClick={() => onOpenPanel('checks')}>
            <ToneMark tone={tone} />
            <span className="min-w-0 break-words">
              {t('conversation.check', { name: check.name })}
            </span>
            <span className={toneClass[tone]}>{t(`tone.${tone}`)}</span>
          </button>
        </li>
      ) : null}
      {integration ? (
        <li className="min-w-0">
          <Link
            to="/sessions/$sessionId/review"
            params={{ sessionId: bundle.sessionId }}
            className={cn(recordRow, NEEDS_HAND.has(integration.state) && 'text-warning')}
          >
            {t(`reviewApply.${integration.state}`)}
          </Link>
        </li>
      ) : null}
      {pullRequest ? (
        <li className="min-w-0">
          <button type="button" className={recordRow} onClick={() => onOpenPanel('changes')}>
            {pullRequest.reason
              ? t(`pullRequest.${pullRequest.reason}`, { number: pullRequest.number })
              : t('pullRequest.open', { number: pullRequest.number })}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

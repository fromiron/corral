import type {
  ChangeOrigin,
  RunIntegrationReceipt,
  RunIntegrationRevert,
  WholeCopyApply,
  WholeCopyPlanFile,
} from '@corral/contracts';
import { useFailureText } from '@corral/react';
import {
  Button,
  cn,
  DisclosureChevron,
  focusRingOutside,
  TextAction,
} from '@corral/react/components';
import { CircleAlert, CircleCheck, TriangleAlert, Undo2 } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useCallback, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import {
  applyCommand,
  applyRefusal,
  foreignOrigins,
  isAbsent,
  type PlanView,
  planView,
  receiptView,
  revertView,
} from './runResult.ts';
import {
  useRunIntegration,
  useRunIntegrationRevert,
  useRunResultBundle,
  useSessionIntegrations,
  useWholeCopyPlan,
} from './runResultData.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

export type RunNumber = (runId: string) => number | undefined;

export type ApplyVariant = 'primary' | 'secondary';
type ReportVariant = (variant: ApplyVariant | null) => void;

function useApplyButton(variant: ApplyVariant, report: ReportVariant | undefined) {
  const ref = useCallback(
    (node: HTMLButtonElement | null) => report?.(node ? variant : null),
    [report, variant],
  );
  return { variant, ref };
}

interface ReviewedCopy {
  tree: string | null;
  revision: number;
  ready: boolean;
  refresh(): void;
}

const GONE = new Set(['copy_changed', 'snapshot_unavailable']);

export interface ApplyRow {
  operationId: string;
  state: string;
  runId?: string | null;
  revert?: { state: string } | null;
}

export function FilePath({ path, className }: { path: string; className?: string }) {
  return (
    <span dir="rtl" title={path} className={cn('min-w-0 truncate text-left font-mono', className)}>
      <bdi>{path}</bdi>
    </span>
  );
}

function PendingApply({
  slot,
  onActionVariant,
}: {
  slot: HTMLElement | null | undefined;
  onActionVariant: ReportVariant | undefined;
}) {
  const t = useTranslations('ReviewBar');
  const button = useApplyButton('secondary', onActionVariant);
  return slot
    ? createPortal(
        <Button {...button} type="button" disabled className="pointer-coarse:min-h-11">
          {t('applyPending')}
        </Button>,
        slot,
      )
    : null;
}

export function RunApply({
  sessionId,
  runId,
  integrations,
  held,
  runNumber,
  review,
  unread = false,
  listed,
  className,
  quiet = false,
  silent = false,
  actionSlot,
  onActionVariant,
}: {
  actionSlot?: HTMLElement | null | undefined;
  onActionVariant?: ReportVariant | undefined;
  sessionId: string;
  runId: string | undefined;
  integrations: readonly ApplyRow[];
  held: boolean;
  runNumber?: RunNumber | undefined;
  review?: ReviewedCopy;
  unread?: boolean;
  listed?: readonly string[] | undefined;
  className?: string;
  quiet?: boolean;
  silent?: boolean;
}) {
  const t = useTranslations('RunResult');
  const tf = useTranslations('Files');
  const tr = useTranslations('Review');
  const tb = useTranslations('ReviewBar');
  const say = useFailureText();
  const { workspaces } = useServices();
  const [again, setAgain] = useState(0);
  const plan = useWholeCopyPlan(sessionId, runId, review?.revision ?? again);
  const refresh = review?.refresh ?? (() => setAgain((value) => value + 1));
  const [recheck, setRecheck] = useState<'focus' | 'keep' | null>(null);
  const [sent, setSent] = useState<readonly string[]>([]);
  const [spent, setSpent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [unconfirmed, setUnconfirmed] = useState<WholeCopyApply | null>(null);
  const rows: ApplyRow[] = [
    ...integrations,
    ...sent
      .filter((id) => !integrations.some((integration) => integration.operationId === id))
      .map((operationId) => ({ operationId, state: 'applying', revert: null })),
  ];
  const accepted = (command: WholeCopyApply) => {
    setSent((ids) => (ids.includes(command.operationId) ? ids : [...ids, command.operationId]));
    setSpent(command.planDigest);
    setUnconfirmed(null);
    readWorkspaceAgain();
  };
  const stored = (command: WholeCopyApply) =>
    workspaces?.runIntegration?.(sessionId, command.operationId).then(
      () => 'stored' as const,
      (cause: unknown) => (isAbsent(cause) ? ('absent' as const) : ('unknown' as const)),
    ) ?? Promise.resolve('unknown' as const);
  const send = async (command: WholeCopyApply) => {
    if (!workspaces?.applyWholeCopy) return;
    setBusy(true);
    setChanged(false);
    setFailure(null);
    try {
      await workspaces.applyWholeCopy(sessionId, command);
      accepted(command);
    } catch (cause) {
      const refusal = applyRefusal(cause);
      if (refusal === 'unconfirmed') {
        if ((await stored(command)) === 'stored') accepted(command);
        else setUnconfirmed(command);
      } else {
        setUnconfirmed(null);
        if (refusal === 'changed') {
          setChanged(true);
          refresh();
        } else setFailure(cause);
      }
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (command: WholeCopyApply) => {
    setBusy(true);
    const state = await stored(command);
    if (state === 'stored') accepted(command);
    setBusy(false);
    if (state === 'absent') await send(command);
  };
  const value = plan.state === 'failed' ? undefined : plan.value;
  const refreshing = plan.state === 'loading' || review?.ready === false;
  const mismatch = Boolean(
    review?.ready && plan.state === 'ready' && plan.value.copyTree !== review.tree,
  );
  const showRecheck = mismatch || (refreshing && recheck !== null);
  const finishRecheck = (node: HTMLElement | null) => {
    if (!node || !recheck || refreshing) return;
    setRecheck(null);
    if (
      recheck === 'focus' &&
      document.activeElement === document.body &&
      plan.state === 'ready' &&
      !mismatch
    )
      actionSlot?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  };
  const settling = plan.state !== 'ready' && value?.planDigest === spent;
  const applying = integrations.some((integration) => integration.state === 'applying');
  const gone = plan.state === 'failed' ? plan.error?.reason : undefined;
  const refused =
    runId === undefined && plan.state === 'failed' && (plan.error?.status ?? 500) < 500;
  const view = value && !(unconfirmed || applying || settling) ? planView(value) : null;
  const planned = new Set(view?.conflicts.map((file) => file.path));
  const settled =
    actionSlot === undefined
      ? []
      : rows.slice(0, -1).filter((row) => !['applying', 'uncertain'].includes(row.state));
  const receipt = (row: ApplyRow) => (
    <Receipt
      key={row.operationId}
      sessionId={sessionId}
      operationId={row.operationId}
      earlierRun={row.runId && row.runId !== runId ? row.runId : undefined}
      runNumber={runNumber}
      said={row.revert}
      held={held}
      planned={planned}
    />
  );
  return (
    <section
      ref={recheck ? finishRecheck : undefined}
      aria-label={tr('integrateHeading')}
      data-testid="run-apply"
      className={cn('flex min-w-0 flex-col gap-2 empty:hidden', className)}
    >
      {settled.length ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-muted-foreground">
            {tb('earlierApplies', { count: settled.length })}
          </summary>
          <div className="flex min-w-0 flex-col gap-2 pt-2">{settled.map(receipt)}</div>
        </details>
      ) : null}
      {rows.filter((row) => !settled.includes(row)).map(receipt)}
      {unconfirmed ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="m-0 text-warning">
            {t('unconfirmed')}
          </p>
          <Button variant="tertiary" disabled={busy} onClick={() => void confirm(unconfirmed)}>
            {t('checkAgain')}
          </Button>
        </div>
      ) : null}
      {changed || showRecheck ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {changed || mismatch ? (
            <p role="status" data-testid="apply-plan-changed" className="m-0 text-warning">
              {t(mismatch ? 'planMismatch' : 'planChanged')}
            </p>
          ) : null}
          {showRecheck ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={refreshing}
              onClick={({ currentTarget }) => {
                setRecheck(currentTarget === document.activeElement ? 'focus' : 'keep');
                refresh();
              }}
            >
              {t('checkAgain')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className="m-0 text-destructive">
          {say(failure)}
        </p>
      ) : null}
      {plan.state === 'loading' && !value ? (
        <PendingApply slot={actionSlot} onActionVariant={onActionVariant} />
      ) : null}
      {unconfirmed || applying || settling ? null : value && view ? (
        <Plan
          view={view}
          bare={rows.length === 0 && !silent && actionSlot === undefined}
          actionSlot={actionSlot}
          onActionVariant={onActionVariant}
          quiet={quiet}
          disabled={busy || mismatch || refreshing}
          held={held}
          runNumber={runNumber}
          listed={listed}
          onApply={() => void send(applyCommand(value, newCommandId()))}
        />
      ) : gone && GONE.has(gone) ? (
        unread ? null : (
          <p className="m-0 text-muted-foreground">
            {t(`planGone.${gone as 'copy_changed' | 'snapshot_unavailable'}`)}
          </p>
        )
      ) : plan.state === 'failed' && !refused ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="m-0 text-destructive">
            {t('planFailed')}
          </p>
          <Button variant="tertiary" onClick={refresh}>
            {tf('retry')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function WorktreeApply({
  sessionId,
  held,
  changed,
  runNumber,
  ...tone
}: {
  review?: ReviewedCopy;
  quiet?: boolean;
  silent?: boolean;
  actionSlot?: HTMLElement | null | undefined;
  onActionVariant?: ReportVariant | undefined;
  listed?: readonly string[] | undefined;
  sessionId: string;
  held: boolean;
  changed: string | number;
  runNumber?: RunNumber | undefined;
}) {
  const read = useSessionIntegrations(sessionId, changed);
  const applies = ('value' in read ? read.value : undefined) ?? [];
  return (
    <div className="flex min-w-0 flex-col text-caption empty:hidden">
      <RunApply
        sessionId={sessionId}
        runId={undefined}
        integrations={applies
          .filter((apply) => apply.runId !== undefined)
          .map((apply) => ({ operationId: apply.integrationId, state: apply.state }))
          .reverse()}
        held={held}
        runNumber={runNumber}
        {...tone}
      />
    </div>
  );
}

export function LatestRunApply({
  sessionId,
  runId,
  held,
  changed,
  runNumber,
  ...tone
}: {
  review?: ReviewedCopy;
  quiet?: boolean;
  silent?: boolean;
  actionSlot?: HTMLElement | null | undefined;
  onActionVariant?: ReportVariant | undefined;
  listed?: readonly string[] | undefined;
  sessionId: string;
  runId: string;
  held: boolean;
  changed: string | number;
  runNumber?: RunNumber | undefined;
}) {
  const t = useTranslations('RunResult');
  const read = useRunResultBundle(sessionId, runId, changed);
  const bundle = 'value' in read ? read.value : undefined;
  const listed = useSessionIntegrations(sessionId, changed);
  const outside = (('value' in listed ? listed.value : undefined) ?? [])
    .filter(
      (apply) =>
        apply.runId !== undefined &&
        !bundle?.integrations.some((row) => row.operationId === apply.integrationId),
    )
    .map((apply) => ({
      operationId: apply.integrationId,
      state: apply.state,
      runId: apply.runId ?? null,
    }))
    .reverse();
  if (!bundle)
    return read.state === 'failed' ? (
      <p role="alert" className="m-0 text-caption text-destructive">
        {t('readFailed')}
      </p>
    ) : (
      <PendingApply slot={tone.actionSlot} onActionVariant={tone.onActionVariant} />
    );
  return bundle.source === 'worktree' ? (
    <div className="flex min-w-0 flex-col text-caption empty:hidden">
      <RunApply
        sessionId={sessionId}
        runId={runId}
        integrations={[...outside, ...bundle.integrations]}
        held={held}
        runNumber={runNumber}
        {...tone}
      />
    </div>
  ) : null;
}

function useOriginText(runNumber: RunNumber | undefined) {
  const t = useTranslations('RunResult.origin');
  return (origin: ChangeOrigin) => {
    if (origin.kind !== 'run') return t(origin.kind);
    if (origin.relation === 'selected' || origin.relation === 'inherited')
      return t(origin.relation);
    const number = runNumber?.(origin.runId);
    return number ? t('run', { number }) : t(origin.relation);
  };
}

function Plan({
  view,
  bare,
  quiet,
  disabled,
  held,
  runNumber,
  listed,
  actionSlot,
  onActionVariant,
  onApply,
}: {
  actionSlot: HTMLElement | null | undefined;
  onActionVariant: ReportVariant | undefined;
  view: PlanView;
  bare: boolean;
  quiet: boolean;
  disabled: boolean;
  held: boolean;
  runNumber: RunNumber | undefined;
  listed: readonly string[] | undefined;
  onApply: () => void;
}) {
  const t = useTranslations('RunResult');
  const tb = useTranslations('ReviewBar');
  const button = useApplyButton(quiet ? 'secondary' : 'primary', onActionVariant);
  const [ownOpen, setOwnOpen] = useState(false);
  const ownId = useId();
  const plain = [...view.foreign, ...view.own];
  const pinned = actionSlot !== undefined;
  const echoes =
    !view.conflicts.length &&
    (pinned || !view.foreign.length) &&
    listed !== undefined &&
    listed.length === plain.length &&
    plain.every((file) => listed.includes(file.path));
  if (!view.applying && !view.conflicts.length)
    return bare ? (
      <p data-testid="apply-nothing" className="m-0 text-muted-foreground">
        {t('nothing')}
      </p>
    ) : null;
  const apply = (
    <Button
      {...button}
      type="button"
      data-testid="apply-original"
      disabled={disabled || held}
      onClick={onApply}
      size={pinned ? undefined : 'row'}
      className={pinned ? 'pointer-coarse:min-h-11' : 'px-4'}
    >
      {(pinned ? tb : t)('apply', { count: view.applying })}
    </Button>
  );
  return (
    <>
      {pinned && echoes ? null : <p className="m-0 text-muted-foreground">{t('wholeWorktree')}</p>}
      {view.conflicts.length ? (
        <ul data-testid="apply-plan" className="m-0 flex list-none flex-col gap-1 p-0">
          {view.conflicts.map((file) => (
            <PlanRow key={file.path} file={file} runNumber={runNumber} marked />
          ))}
        </ul>
      ) : null}
      {plain.length && !echoes ? (
        <div className="flex min-w-0 flex-col">
          <TextAction
            aria-expanded={ownOpen}
            aria-controls={ownId}
            onClick={() => setOwnOpen((open) => !open)}
            size="inherit"
            className="self-start"
          >
            {view.foreign.length
              ? t('included', { foreign: view.foreign.length })
              : t('own', { count: plain.length })}
            <DisclosureChevron open={ownOpen} size={12} className="shrink-0 text-current" />
          </TextAction>
          <ul
            id={ownId}
            hidden={!ownOpen}
            data-testid="apply-own"
            className="m-0 flex list-none flex-col gap-1 p-0 pt-1"
          >
            {plain.map((file) => (
              <PlanRow
                key={file.path}
                file={file}
                runNumber={runNumber}
                marked={view.conflicts.length > 0}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {view.same && !(pinned && echoes) ? (
        <p className="m-0 text-muted-foreground">{t('same', { count: view.same })}</p>
      ) : null}
      {view.applying && pinned ? (
        <>
          {held ? <p className="m-0 text-muted-foreground">{t('held')}</p> : null}
          {actionSlot ? createPortal(apply, actionSlot) : null}
        </>
      ) : view.applying ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pt-1">
          {apply}
          {held ? <span className="text-muted-foreground">{t('held')}</span> : null}
        </div>
      ) : null}
    </>
  );
}

function PlanRow({
  file,
  runNumber,
  marked = false,
}: {
  file: WholeCopyPlanFile;
  runNumber: RunNumber | undefined;
  marked?: boolean;
}) {
  const t = useTranslations('RunResult');
  const origin = useOriginText(runNumber);
  const conflict = file.outcome === 'conflict';
  const origins = [...new Set(foreignOrigins(file).map(origin))];
  const said = [
    conflict ? t('conflict') : t(`action.${file.action}`),
    conflict && file.reason ? t(`reason.${file.reason}`) : null,
    origins.length ? origins.join(', ') : null,
  ].filter(Boolean);
  return (
    <li
      data-outcome={file.outcome}
      className={cn('flex min-w-0 flex-wrap items-baseline gap-x-2', conflict && 'text-warning')}
    >
      <span className="flex min-w-0 max-w-full items-baseline gap-x-2">
        {conflict ? (
          <>
            <TriangleAlert aria-hidden size={12} className="shrink-0 self-center" />
            <span className="sr-only">{t('outcome.conflict')}</span>
          </>
        ) : marked ? (
          <span aria-hidden className="w-3 shrink-0" />
        ) : null}
        <FilePath path={file.path} className="text-foreground" />
      </span>
      <span className={cn('min-w-0', !conflict && 'text-muted-foreground')}>
        {said.join(' · ')}
      </span>
    </li>
  );
}

function StateLine({
  tone,
  children,
}: {
  tone: 'done' | 'warn' | 'fail' | 'quiet';
  children: ReactNode;
}) {
  const Mark =
    tone === 'done'
      ? CircleCheck
      : tone === 'fail'
        ? CircleAlert
        : tone === 'warn'
          ? TriangleAlert
          : Undo2;
  return (
    <p role="status" className="m-0 flex min-w-0 items-baseline gap-2">
      <Mark
        aria-hidden
        size={12}
        className={cn(
          'shrink-0 translate-y-0.5',
          tone === 'done' && 'text-success',
          tone === 'warn' && 'text-warning',
          tone === 'fail' && 'text-destructive',
          tone === 'quiet' && 'text-muted-foreground',
        )}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

type OutcomeFile = { path: string; outcome: string; reason: WholeCopyPlanFile['reason'] };

function OutcomeRows({ sessionId, files }: { sessionId: string; files: readonly OutcomeFile[] }) {
  const t = useTranslations('RunResult');
  if (!files.length) return null;
  return (
    <ul data-testid="apply-outcomes" className="m-0 flex list-none flex-col gap-1 p-0 pl-5">
      {files.map((file) => (
        <li key={file.path} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          {file.outcome === 'uncertain' ? (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId }}
              search={{ panel: 'document', file: file.path, target: 'original' }}
              className={cn('flex min-w-0 max-w-full rounded-sm underline', focusRingOutside)}
            >
              <FilePath path={file.path} />
            </Link>
          ) : (
            <FilePath path={file.path} className="max-w-full" />
          )}
          <span className="min-w-0 text-muted-foreground">
            {[
              t(`outcome.${file.outcome as 'conflict'}`),
              file.reason ? t(`reason.${file.reason}`) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </li>
      ))}
    </ul>
  );
}

function receiptTone(state: RunIntegrationReceipt['state']) {
  return state === 'applied'
    ? 'done'
    : state === 'failed'
      ? 'fail'
      : state === 'applying'
        ? 'quiet'
        : 'warn';
}

function revertTone(state: RunIntegrationRevert['state']) {
  return state === 'reverted' || state === 'reverting'
    ? 'quiet'
    : state === 'failed'
      ? 'fail'
      : 'warn';
}

function Receipt({
  sessionId,
  operationId,
  earlierRun,
  runNumber,
  said,
  held,
  planned,
}: {
  sessionId: string;
  operationId: string;
  earlierRun: string | undefined;
  runNumber: RunNumber | undefined;
  said: ApplyRow['revert'];
  held: boolean;
  planned: ReadonlySet<string>;
}) {
  const t = useTranslations('RunResult');
  const tr = useTranslations('Review');
  const say = useFailureText();
  const { workspaces } = useServices();
  const read = useRunIntegration(sessionId, operationId);
  const ts = useTranslations('Sessions');
  const number = earlierRun && runNumber?.(earlierRun);
  const reverting = useRunIntegrationRevert(sessionId, operationId, said !== null);
  const [done, setDone] = useState<RunIntegrationRevert | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const receipt = 'value' in read ? read.value : undefined;
  const revert = ('value' in reverting ? reverting.value : undefined) ?? done;
  if (!receipt)
    return read.state === 'failed' ? (
      <p role="alert" className="m-0 text-destructive">
        {say(read.error ?? null, t('receiptFailed'))}
      </p>
    ) : null;
  const view = receiptView(receipt);
  const undone = revert ? revertView(revert) : null;
  const undo = async () => {
    if (!workspaces?.revertRunIntegration) return;
    setBusy(true);
    setFailure(null);
    try {
      setDone(await workspaces.revertRunIntegration(sessionId, operationId));
    } catch (cause) {
      setFailure(cause);
    } finally {
      setBusy(false);
      readWorkspaceAgain();
    }
  };
  return (
    <div
      data-testid="apply-receipt"
      data-state={revert ? `revert:${revert.state}` : receipt.state}
      className="flex min-w-0 flex-col gap-1"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {earlierRun ? (
          <span className="text-muted-foreground">
            {number ? ts('runNumber', { number }) : t('origin.earlier')}
          </span>
        ) : null}
        {revert && undone ? (
          <StateLine tone={revertTone(revert.state)}>
            {revert.state === 'partial'
              ? t('reverted.partial', { reverted: undone.reverted, kept: undone.kept.length })
              : revert.state === 'uncertain'
                ? t('reverted.uncertain', { count: undone.uncertain.length })
                : t(`reverted.${revert.state}`)}
          </StateLine>
        ) : (
          <StateLine tone={receiptTone(receipt.state)}>
            {receipt.state === 'applied'
              ? t('receipt.applied', { count: view.applied })
              : receipt.state === 'partial'
                ? t('receipt.partial', {
                    applied: view.applied,
                    missed: view.missed.length + view.uncertain.length,
                  })
                : receipt.state === 'uncertain'
                  ? t('receipt.uncertain', { count: view.uncertain.length })
                  : t(`receipt.${receipt.state}`)}
          </StateLine>
        )}
        {!revert && view.applied > 0 && receipt.state !== 'applying' ? (
          <Button
            variant="tertiary"
            data-testid="apply-revert"
            disabled={busy || held}
            onClick={() => void undo()}
          >
            <Undo2 aria-hidden />
            {tr('revert')}
          </Button>
        ) : null}
      </div>
      <OutcomeRows
        sessionId={sessionId}
        files={
          undone
            ? [...undone.uncertain, ...undone.kept]
            : receipt.state === 'applying'
              ? []
              : [...view.uncertain, ...view.missed].filter(
                  (file) => !(file.outcome === 'conflict' && planned.has(file.path)),
                )
        }
      />
      {failure ? (
        <p role="alert" className="m-0 text-destructive">
          {say(failure)}
        </p>
      ) : null}
    </div>
  );
}

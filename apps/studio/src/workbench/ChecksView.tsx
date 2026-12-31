import { ApiError, type VerificationResultView, type WorkspaceBindingView } from '@corral/client';
import { CheckPreparationRefusalReason, type TextAttachment } from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { useFailureText } from '@corral/react';

import {
  Button,
  cn,
  EmptyView,
  fontWeights,
  Tooltip,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { Info, Settings } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { INSTALL, isolationAdvice, touchTarget } from './CheckPreparation.tsx';
import { CheckDetails, CheckOutcome, checkFailed, checkIsolation } from './CheckRecord.tsx';
import { suggestedChecks } from './CheckSetup.tsx';
import { useCheckCandidates } from './checkCandidates.ts';
import { fixRequestName, fixRequestText } from './checkFixRequest.ts';
import { checkReference, holdCheck } from './checkHandoff.ts';
import { checkTime } from './checkTime.ts';
import { type AttachmentCapture, beginAttachmentCapture } from './context/bridge.ts';
import { useCheckVerdict } from './handoffOutcome.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { windowFocused } from './notifications.ts';
import { watchRefresh } from './refresh.ts';
import { checkCoverage } from './runResult.ts';
import { useRunResultBundle } from './runResultData.ts';
import { SnapshotChecks, useSnapshotChecks } from './SnapshotChecks.tsx';
import { CHECKS_CHANGED, readWorkspaceAgain, useChecksVersion } from './workspaceEvents.ts';

const refusedPreparation = (failure: unknown) =>
  failure instanceof ApiError && failure.code === 'CAPABILITY_DENIED'
    ? CheckPreparationRefusalReason.safeParse(failure.reason).data
    : undefined;

/**
 * The session's checks: the agreed commands to run, and each record with its command, result,
 * exit code, time, duration, whether it still holds for the current tree, and its output. A
 * failed check can draft a fix request into the composer; that only adds an attachment there.
 */
export function Checks({
  sessionId,
  runId,
  visible = true,
  projectId,
  binding,
  folderFailed,
  readFailureSaid = false,
  changed,
  onAttach,
  titled = true,
}: {
  sessionId: string;
  runId?: string | null;
  visible?: boolean;
  projectId?: string;
  binding: WorkspaceBindingView | null | undefined;
  folderFailed?: string | null | undefined;
  readFailureSaid?: boolean | undefined;
  changed: number;
  onAttach?(attachment: TextAttachment, capture: AttachmentCapture): void | Promise<void>;
  /** False where the host already names this view (the Checks sub-view's tab). */
  titled?: boolean;
}) {
  const t = useTranslations('Files');
  const tk = useTranslations('Checks');
  const tc = useTranslations('Context');
  const errors = useTranslations('Errors');
  const failureText = useFailureText();
  const { value: bundle } = useRunResultBundle(
    visible && runId ? sessionId : null,
    runId ?? '',
    useChecksVersion(),
  );
  const unconfirmedChecks = useUnconfirmedChecks();
  const unstarted = bundle
    ? checkCoverage(bundle).unconfirmed.filter(({ commandId }) =>
        bundle.checkQueue.some((entry) => entry.commandId === commandId),
      )
    : [];
  const word = useCheckVerdict();
  const advised = new Map(
    bundle?.checks.flatMap(({ matchesFinalTree, verificationId, advisory }) =>
      matchesFinalTree && advisory ? [[verificationId, word(advisory)] as const] : [],
    ),
  );
  const navigation = useSettingsNavigation();
  const { workspaces, mode, workspaceId } = useServices();
  const source = useMemo(
    () => ({ workspaces, workspaceId, projectId, sessionId }),
    [workspaces, workspaceId, projectId, sessionId],
  );
  const currentSource = useRef(source);
  currentSource.current = source;
  const mounted = useRef(false);
  const watcher = useRef<ReturnType<typeof watchRefresh> | null>(null);
  const previousChange = useRef(changed);
  const lastStates = useRef<{ source: typeof source; states: string } | null>(null);
  const [loaded, setLoaded] = useState<{
    source: typeof source;
    results: VerificationResultView[];
    read: boolean;
    failed: string | null;
  }>({ source, results: [], read: false, failed: null });
  const current = loaded.source === source ? loaded : null;
  const results = current?.results ?? [];
  const recordsRead = !workspaces || Boolean(current?.read);
  const recordsFailed = current?.failed ?? null;
  const missing = new Map(
    unstarted.map(({ verificationId, missingCommand }) => [verificationId, missingCommand]),
  );
  const [error, setError] = useState<{ message: string; commandId?: string | undefined } | null>(
    null,
  );
  const [attaching, setAttaching] = useState(false);
  const [attached, setAttached] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const snapshots = useSnapshotChecks(sessionId, visible);
  const candidates = useCheckCandidates(projectId, visible ? binding : null);
  const [suggestionRef] = useState(checkReference);
  const explain = (failure: unknown) => {
    const refused = refusedPreparation(failure);
    return refused === 'preparation_isolation_unsupported'
      ? isolationAdvice(t).join(' ')
      : refused
        ? t(`preparation.refused.${refused}`, INSTALL)
        : failureText(failure);
  };
  const isCurrent = () => mounted.current && currentSource.current === source;
  const checkAction = async (action: () => Promise<unknown>, commandId?: string) => {
    setError(null);
    try {
      await action();
      if (isCurrent()) watcher.current?.refresh();
    } catch (error) {
      if (isCurrent())
        setError({
          message: explain(error),
          commandId,
        });
    }
  };
  const runCheck = (commandId: string) => {
    if (!workspaces) return;
    void checkAction(() => workspaces.verify(sessionId, commandId), commandId);
  };
  const running = results.some((r) => r.state === 'running');
  useEffect(() => {
    const api = source.workspaces;
    if (!api || !visible) return;
    let ticks = 0;
    let activeCheck = false;
    const watch = watchRefresh(async (current, force) => {
      if (!force && (!windowFocused() || (!activeCheck && ++ticks < 5))) return;
      ticks = 0;
      const answer = await api.verifications(source.sessionId).then(
        (value) => ({ results: value, failed: null }),
        (cause: unknown) => ({
          results: null,
          failed: cause instanceof Error ? cause.message : String(cause),
        }),
      );
      if (!current() || currentSource.current !== source) return;
      if (answer.results) {
        activeCheck = answer.results.some((r) => r.state === 'running');
        const states = answer.results.map((r) => `${r.verificationId}:${r.state}`).join(',');
        const last = lastStates.current;
        if (last?.source === source && last.states !== states)
          window.dispatchEvent(new Event(CHECKS_CHANGED));
        lastStates.current = { source, states };
      }
      setLoaded((previous) => {
        if (answer.results) return { source, results: answer.results, read: true, failed: null };
        const kept = previous.source === source ? previous : null;
        return {
          source,
          results: kept?.results ?? [],
          read: Boolean(kept?.read),
          failed: answer.failed,
        };
      });
    }, 1000);
    watcher.current = watch;
    return () => {
      watcher.current = null;
      watch.dispose();
    };
  }, [source, visible]);
  useEffect(() => {
    if (previousChange.current !== changed) watcher.current?.refresh();
    previousChange.current = changed;
  }, [changed]);
  const keepRetryFocus = useCallback((button: HTMLButtonElement | null) => {
    const region = button?.closest<HTMLElement>('[data-checks]');
    return () => {
      if (!region || document.activeElement !== button) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const remaining = region.querySelector<HTMLElement>(
          '[data-testid="snapshot-unread"] button',
        );
        (remaining ?? region).focus({ preventScroll: true });
      });
    };
  }, []);
  const commands = binding?.verifyCommands ?? [];
  const readFailure = folderFailed
    ? t('folderReadFailed', { message: folderFailed })
    : recordsFailed
      ? t('checksReadFailed', { message: recordsFailed })
      : null;
  // A finished record of this session; its report, when present, must be the same check.
  const settled = (result: VerificationResultView) =>
    Boolean(
      onAttach &&
        workspaceId &&
        projectId &&
        mode === 'server' &&
        result.state !== 'running' &&
        (!result.report ||
          (result.report.sessionId === sessionId &&
            result.report.verificationId === result.verificationId &&
            result.report.state !== 'queued' &&
            result.report.state !== 'running')),
    );
  const canAttach = (result: VerificationResultView) => settled(result) && Boolean(result.output);
  const canDraftFix = (result: VerificationResultView) => settled(result) && checkFailed(result);
  const attach = async (result: VerificationResultView, as: 'output' | 'fix') => {
    if (!(as === 'fix' ? canDraftFix(result) : canAttach(result))) return;
    if (!workspaceId || !projectId || !onAttach || attaching) return;
    setAttaching(true);
    setAttached(null);
    setError(null);
    try {
      const capture = beginAttachmentCapture({ hostId: workspaceId, projectId, sessionId });
      const report = result.report;
      const provenance = {
        kind: 'check' as const,
        hostId: workspaceId,
        projectId,
        sessionId,
        verificationId: result.verificationId,
        commandId: result.commandId,
        tree: result.tree,
        ...(report
          ? {
              fingerprint: report.fingerprint,
              configRevision: report.configRevision,
              outputHash: report.output.hash,
              outputTruncated: report.output.truncated,
            }
          : {}),
      };
      // A fix request is written from the check rather than captured from it, so it carries no
      // source: the composer would otherwise call it changed and offer the raw output instead.
      const attachment =
        as === 'fix'
          ? createTextAttachment(
              fixRequestName(result.name),
              'text/markdown',
              fixRequestText(result),
            )
          : createTextAttachment('check-output.txt', 'text/plain', result.output, provenance);
      await onAttach(attachment, capture);
      if (isCurrent()) setAttached(result.verificationId);
    } catch {
      if (isCurrent()) setError({ message: tc('attachFailed') });
    } finally {
      if (mounted.current) setAttaching(false);
    }
  };
  // Keep manual launches in the bar when the newest record points to a settings conflict.
  const runnable = snapshots.known && !snapshots.target;
  const records = results.map(
    (result) => ({ result, isolation: checkIsolation(result, binding) }) as const,
  );
  const rowOf = new Map<string, string | null>();
  for (const { result: r, isolation } of records)
    if (
      runnable &&
      !rowOf.has(r.commandId) &&
      commands.some((command) => command.id === r.commandId)
    )
      rowOf.set(r.commandId, isolation === 'conflict' ? null : r.verificationId);
  const runButton = (command: { id: string; name: string }, onRow: boolean) => (
    <Button
      variant="tertiary"
      key={command.id}
      type="button"
      disabled={running}
      {...(onRow
        ? { 'aria-label': t('runCheck', { name: command.name }), className: touchTarget }
        : {
            className: cn(
              'h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left wrap-anywhere',
              touchTarget,
            ),
          })}
      onClick={() => runCheck(command.id)}
    >
      {onRow ? t('run') : t('runCheck', { name: command.name })}
    </Button>
  );
  // Checks are registered with the project's folder, in its settings.
  const tools =
    mode === 'server' && projectId ? (
      <Link {...navigation.link('project', projectId, 'row:checks')} />
    ) : undefined;
  const controls = (
    <span className="ml-auto flex items-center gap-0.5">
      {mode !== 'browser' && commands.length ? (
        <Tooltip content={t('isolatedChecksNote', INSTALL)}>
          <Button
            variant="ghost"
            size="icon"
            className={touchTarget}
            aria-label={t('isolatedChecksNote', INSTALL)}
          >
            <Info aria-hidden />
          </Button>
        </Tooltip>
      ) : null}
      {tools ? (
        <Tooltip content={tk('openProjectTools')}>
          <Button
            variant="ghost"
            size="icon"
            className={touchTarget}
            aria-label={tk('openProjectTools')}
            render={tools}
          >
            <Settings aria-hidden />
          </Button>
        </Tooltip>
      ) : null}
    </span>
  );
  return (
    <section
      {...(titled ? { 'aria-labelledby': 'checks-heading' } : { 'aria-label': tk('title') })}
      data-checks=""
      tabIndex={-1}
      className="flex flex-col gap-3 outline-none"
    >
      {titled ? (
        <h3
          id="checks-heading"
          className="text-body"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t('checksHeading')}
        </h3>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error.message}
        </p>
      ) : null}
      {readFailure && !readFailureSaid ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-body text-destructive">
            {readFailure}
          </p>
          <Button
            ref={keepRetryFocus}
            variant="tertiary"
            className={touchTarget}
            onClick={() => {
              if (folderFailed) readWorkspaceAgain();
              watcher.current?.refresh();
              if (snapshots.failed) snapshots.retry();
            }}
          >
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {unstarted.map((check) => {
        const { commandId, name, missingCommand, verificationId } = check;
        if (results.some((result) => result.verificationId === verificationId)) return null;
        const reason = missingCommand
          ? errors('checkCommandNotFound', { command: missingCommand })
          : unconfirmedChecks.reason(check);
        if (error?.commandId === commandId && error.message === reason) return null;
        return (
          <p key={commandId} className="m-0 break-words text-caption text-muted-foreground">
            {[name, reason].filter(Boolean).join(' · ')}
          </p>
        );
      })}
      {folderFailed || binding === undefined ? null : commands.length === 0 &&
        results.length === 0 &&
        !snapshots.records.length &&
        !unstarted.length ? (
        recordsRead && !recordsFailed && snapshots.known ? (
          <EmptyView
            data-testid="checks-empty"
            title={t('noChecks')}
            text={mode === 'browser' ? t('checksServerOnly') : undefined}
            action={
              tools
                ? {
                    label: candidates.length
                      ? tk('reviewSuggested', { count: candidates.length })
                      : tk('openProjectTools'),
                    render:
                      candidates.length && binding && projectId ? (
                        <Link
                          {...navigation.link('project', projectId, 'row:checks', suggestionRef)}
                          onClick={(event) => {
                            if (
                              event.button === 0 &&
                              !event.metaKey &&
                              !event.ctrlKey &&
                              !event.shiftKey &&
                              !event.altKey
                            )
                              holdCheck(suggestedChecks({ binding, candidates }), suggestionRef);
                          }}
                        />
                      ) : (
                        tools
                      ),
                  }
                : undefined
            }
          />
        ) : null
      ) : snapshots.target && commands.length ? null : (
        <div className="flex flex-wrap items-center gap-1">
          {commands
            .filter((command) => runnable && !rowOf.get(command.id))
            .map((command) => runButton(command, false))}
          {controls}
        </div>
      )}
      <SnapshotChecks
        key={sessionId}
        sessionId={sessionId}
        binding={binding}
        snapshots={snapshots}
        retryable={!readFailure || Boolean(readFailureSaid)}
        tools={tools}
        controls={controls}
        explain={explain}
      />
      <ul className="flex flex-col gap-1">
        {records.map(({ result: r, isolation }) => {
          return (
            <li
              key={r.verificationId}
              className="flex flex-col gap-1 rounded-lg fill-group p-2 text-caption"
              data-testid="check-result"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  className="min-w-0 wrap-anywhere"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {r.name}
                </span>
                <CheckOutcome
                  result={r}
                  isolation={isolation}
                  missingCommand={missing.get(r.verificationId)}
                  advisory={advised.get(r.verificationId)}
                />
                {r.state === 'running' && r.report?.owner.kind === 'manual' ? (
                  <Button
                    variant="tertiary"
                    className={touchTarget}
                    onClick={() =>
                      workspaces &&
                      void checkAction(() =>
                        workspaces.cancelVerification(sessionId, r.verificationId),
                      )
                    }
                  >
                    {t('cancelCheck')}
                  </Button>
                ) : null}
                {r.endedAt ? (
                  <span className="text-muted-foreground tabular-nums">
                    {t('checkMeta', { code: r.exitCode ?? '—', ms: r.durationMs ?? 0 })}
                  </span>
                ) : null}
                <time dateTime={r.startedAt} className="text-muted-foreground tabular-nums">
                  {checkTime(r.startedAt)}
                </time>
                {r.stale ? <span className="text-warning">{t('stale')}</span> : null}
                {r.configChanged && !r.stale ? (
                  <span className="text-warning">{t('configChanged')}</span>
                ) : null}
                {r.endedAt && !r.stale && !r.configChanged ? (
                  <span className="text-muted-foreground">{tk('current')}</span>
                ) : null}
                {rowOf.get(r.commandId) === r.verificationId ||
                (isolation !== 'conflict' && onAttach && workspaceId && projectId) ? (
                  <span className="ml-auto flex flex-wrap gap-1">
                    {rowOf.get(r.commandId) === r.verificationId
                      ? runButton(
                          commands.find((command) => command.id === r.commandId) ?? {
                            id: r.commandId,
                            name: r.name,
                          },
                          true,
                        )
                      : null}
                    {onAttach && workspaceId && projectId ? (
                      <>
                        {canDraftFix(r) ? (
                          <Button
                            variant="secondary"
                            className={touchTarget}
                            disabled={attaching}
                            onClick={() => void attach(r, 'fix')}
                          >
                            {tk('draftFix')}
                          </Button>
                        ) : null}
                        <Button
                          variant="tertiary"
                          className={touchTarget}
                          disabled={attaching || !canAttach(r)}
                          onClick={() => void attach(r, 'output')}
                        >
                          {t('attachCheckOutput')}
                        </Button>
                      </>
                    ) : null}
                  </span>
                ) : null}
                {attached === r.verificationId ? <span role="status">{tc('attached')}</span> : null}
              </div>
              <CheckDetails sessionId={sessionId} result={r} isolation={isolation} tools={tools} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

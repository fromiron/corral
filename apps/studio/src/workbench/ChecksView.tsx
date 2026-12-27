import type { VerificationResultView, WorkspaceBindingView } from '@corral/client';
import type { TextAttachment } from '@corral/contracts';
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
import { Check, Info, Settings, X } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { fixRequestName, fixRequestText } from './checkFixRequest.ts';
import { commandLine } from './commandLine.ts';
import { type AttachmentCapture, beginAttachmentCapture } from './context/bridge.ts';
import { useCheckVerdict } from './handoffOutcome.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { windowFocused } from './notifications.ts';
import { watchRefresh } from './refresh.ts';
import { checkCoverage } from './runResult.ts';
import { useRunResultBundle } from './runResultData.ts';
import { CHECKS_CHANGED, readWorkspaceAgain, useChecksVersion } from './workspaceEvents.ts';

const failed = (result: VerificationResultView) =>
  result.state === 'failed' ||
  result.state === 'error' ||
  result.timedOut ||
  result.report?.verdict === 'fail';

/** A check's outcome: success or failure in its colour with a matching mark, anything else plain. */
function Outcome({
  tone,
  children,
}: {
  tone: 'success' | 'destructive' | null;
  children: ReactNode;
}) {
  if (!tone) return <span>{children}</span>;
  const Mark = tone === 'success' ? Check : X;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1',
        tone === 'success' ? 'text-success' : 'text-destructive',
      )}
    >
      <Mark aria-hidden className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

/** Date and time in the interface language (the app sets `<html lang>`). */
function checkTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(globalThis.document?.documentElement.lang || undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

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
  const isCurrent = () => mounted.current && currentSource.current === source;
  const checkAction = async (action: () => Promise<unknown>, commandId?: string) => {
    setError(null);
    try {
      await action();
      if (isCurrent()) watcher.current?.refresh();
    } catch (error) {
      if (isCurrent()) setError({ message: failureText(error), commandId });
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
  const canDraftFix = (result: VerificationResultView) => settled(result) && failed(result);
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
  // A check runs from its newest row once it has one; the bar above keeps the others.
  const rowOf = new Map<string, string>();
  for (const r of results)
    if (!rowOf.has(r.commandId) && commands.some((command) => command.id === r.commandId))
      rowOf.set(r.commandId, r.verificationId);
  const runButton = (command: { id: string; name: string }, onRow: boolean) => (
    <Button
      variant="tertiary"
      key={command.id}
      type="button"
      disabled={running}
      {...(onRow ? { 'aria-label': t('runCheck', { name: command.name }) } : {})}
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
  return (
    <section
      {...(titled ? { 'aria-labelledby': 'checks-heading' } : { 'aria-label': tk('title') })}
      className="flex flex-col gap-3"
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
            variant="tertiary"
            onClick={() => {
              if (folderFailed) readWorkspaceAgain();
              watcher.current?.refresh();
            }}
          >
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {unstarted.map((check) => {
        const { commandId, name, missingCommand } = check;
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
        !unstarted.length ? (
        recordsRead && !recordsFailed ? (
          <EmptyView
            data-testid="checks-empty"
            title={t('noChecks')}
            text={mode === 'browser' ? t('checksServerOnly') : undefined}
            action={tools ? { label: tk('openProjectTools'), render: tools } : undefined}
          />
        ) : null
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          {commands
            .filter((command) => !rowOf.has(command.id))
            .map((command) => runButton(command, false))}
          <span className="ml-auto flex items-center gap-0.5">
            {mode !== 'browser' && commands.length ? (
              <Tooltip content={t('isolatedChecksNote')}>
                <Button variant="ghost" size="icon" aria-label={t('isolatedChecksNote')}>
                  <Info aria-hidden />
                </Button>
              </Tooltip>
            ) : null}
            {tools ? (
              <Tooltip content={tk('openProjectTools')}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tk('openProjectTools')}
                  render={tools}
                >
                  <Settings aria-hidden />
                </Button>
              </Tooltip>
            ) : null}
          </span>
        </div>
      )}
      <ul className="flex flex-col gap-1">
        {results.map((r) => (
          <li
            key={r.verificationId}
            className="flex flex-col gap-1 rounded-lg fill-group p-2 text-caption"
            data-testid="check-result"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span style={{ fontVariationSettings: fontWeights.semibold }}>{r.name}</span>
              {/* The outcome carries the colour: a report's verdict, or the state of a record
                  without one. How the run went is named only when it did not complete. */}
              {advised.has(r.verificationId) ? (
                <Outcome tone={null}>{advised.get(r.verificationId)}</Outcome>
              ) : r.report ? (
                <>
                  {r.report.state === 'completed' ? null : (
                    <span className={r.report.state === 'error' ? 'text-destructive' : undefined}>
                      {t(`checkReportState.${r.report.state}`)}
                    </span>
                  )}
                  <Outcome
                    tone={
                      r.report.verdict === 'pass'
                        ? 'success'
                        : r.report.verdict === 'fail'
                          ? 'destructive'
                          : null
                    }
                  >
                    {t(`checkVerdict.${r.report.verdict}`)}
                  </Outcome>
                </>
              ) : (
                <Outcome
                  tone={
                    r.state === 'passed' ? 'success' : r.state === 'running' ? null : 'destructive'
                  }
                >
                  {t(`checkState.${r.state}`)}
                </Outcome>
              )}
              {r.state === 'running' && r.report?.owner.kind === 'manual' ? (
                <Button
                  variant="tertiary"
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
              {r.timedOut ? <span className="text-destructive">{t('timedOut')}</span> : null}
              {r.stale ? <span className="text-warning">{t('stale')}</span> : null}
              {r.configChanged && !r.stale ? (
                <span className="text-warning">{t('configChanged')}</span>
              ) : null}
              {r.endedAt && !r.stale && !r.configChanged ? (
                <span className="text-muted-foreground">{tk('current')}</span>
              ) : null}
              {rowOf.get(r.commandId) === r.verificationId ||
              (onAttach && workspaceId && projectId) ? (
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
                          disabled={attaching}
                          onClick={() => void attach(r, 'fix')}
                        >
                          {tk('draftFix')}
                        </Button>
                      ) : null}
                      <Button
                        variant="tertiary"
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
            <code className="break-all font-mono text-muted-foreground">{commandLine(r.argv)}</code>
            {r.report ? (
              <details className="text-muted-foreground">
                <summary>{t('checkEvidence')}</summary>
                <p>
                  {t('checkFingerprint', {
                    revision: r.report.configRevision,
                    hash: r.report.fingerprint.slice(0, 12),
                    tree: r.tree.slice(0, 12),
                  })}
                </p>
                {!r.report.cleanupConfirmed && r.report.endedAt ? (
                  <p className="text-warning">{t('checkCleanupUnknown')}</p>
                ) : null}
                {r.report.targetUnchanged === false ? (
                  <p className="text-warning">{t('checkTargetChanged')}</p>
                ) : null}
              </details>
            ) : null}
            {r.output ? (
              <details>
                <summary className="cursor-pointer text-muted-foreground">{tk('output')}</summary>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono">
                  {r.output}
                </pre>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

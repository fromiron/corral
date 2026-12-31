import {
  type CheckRegistrationCandidate,
  type ObservedCommandAttempt,
  type ObservedRunCommand,
  type RunResultBundle,
  WORKSPACE_CHECKS_MAX,
} from '@corral/contracts';
import { cn, fontWeights, TextAction } from '@corral/react/components';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { disclosure, shownSeconds, touchTarget } from './CheckPreparation.tsx';
import { appendCheck, formatChecks } from './checkDraft.ts';
import { holdCheck } from './checkHandoff.ts';
import { checkTime } from './checkTime.ts';
import { useSettingsNavigation } from './navigation.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

export type ObservedRun = Pick<RunResultBundle, 'sessionId' | 'runId'> &
  Partial<Pick<RunResultBundle, 'observedCommands' | 'observedCommandsTruncated' | 'target'>>;

const unsuccessful = ({ outcome, exitCode }: ObservedCommandAttempt) =>
  outcome === 'signalled' ||
  outcome === 'timed_out' ||
  (outcome === 'exited' && exitCode !== null && exitCode !== 0);

function Attempt({ attempt }: { attempt: ObservedCommandAttempt }) {
  const t = useTranslations('AgentCommands');
  const tf = useTranslations('Files');
  const { outcome, exitCode, signal, durationMs, endedAt, changedDuring, differsFromEnd } = attempt;
  const said =
    outcome === 'timed_out'
      ? t('timedOut')
      : outcome === 'cancelled'
        ? t('cancelled')
        : outcome === 'signalled'
          ? signal
            ? t('signalled', { signal })
            : t('signalUnknown')
          : exitCode === null
            ? t('exitUnknown')
            : t('exited', { code: exitCode });
  const files =
    changedDuring === null && differsFromEnd === null
      ? [t('filesUnknown')]
      : changedDuring === false && differsFromEnd === false
        ? [t('sameFiles')]
        : [
            changedDuring === null
              ? t('changedDuringUnknown')
              : changedDuring && t('changedDuring'),
            differsFromEnd === null
              ? t('changedAfterUnknown')
              : differsFromEnd && t('changedAfter'),
          ].filter((fact) => fact !== false);
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground">
      <span className={cn('min-w-0 wrap-anywhere', unsuccessful(attempt) && 'text-warning')}>
        {said}
      </span>
      {durationMs === null ? null : (
        <span className="tabular-nums">
          {tf('preparation.seconds', { seconds: shownSeconds(durationMs) })}
        </span>
      )}
      <time dateTime={endedAt} className="tabular-nums">
        {checkTime(endedAt)}
      </time>
      {files.map((fact) => (
        <span key={fact} className="min-w-0 wrap-anywhere">
          {fact}
        </span>
      ))}
    </span>
  );
}

function Trace({ run, onTrace }: { run: ObservedRun; onTrace: (() => void) | undefined }) {
  const t = useTranslations('RunSummary');
  const look = cn('underline', touchTarget);
  return onTrace ? (
    <TextAction size="inherit" className={look} onClick={onTrace}>
      {t('openTrace')}
    </TextAction>
  ) : (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: run.sessionId }}
      search={{ panel: 'run', trace: true, run: run.runId }}
      className={cn('inline-flex items-center text-muted-foreground hover:text-foreground', look)}
    >
      {t('openTrace')}
    </Link>
  );
}

function Registration({
  candidate,
  target,
}: {
  candidate: CheckRegistrationCandidate;
  target: NonNullable<RunResultBundle['target']>;
}) {
  const t = useTranslations('AgentCommands');
  const { workspaces, mode } = useServices();
  const navigation = useSettingsNavigation();
  const navigate = useNavigate();
  const { projectId, bindingId } = target;
  const { value: binding } = useWorkspaceReading(['registered-checks', projectId], '', async () =>
    mode === 'server' ? ((await workspaces?.binding(projectId)) ?? null) : null,
  );
  if (!binding || binding.bindingId !== bindingId) return null;
  const added = appendCheck(formatChecks(binding.verifyCommands), candidate);
  if (added.ok)
    return (
      <TextAction
        size="inherit"
        className={cn('underline', touchTarget)}
        onClick={() => {
          const reference = holdCheck({
            projectId,
            bindingId,
            checksRevision: binding.checksRevision,
            candidates: [candidate],
          });
          void navigate(navigation.link('project', projectId, 'row:checks', reference));
        }}
      >
        {t('register')}
      </TextAction>
    );
  return added.reason === 'invalid' ? null : (
    <span className="min-w-0 text-muted-foreground wrap-anywhere">
      {added.reason === 'duplicate'
        ? t('registered')
        : t('registrationFull', { max: WORKSPACE_CHECKS_MAX })}
    </span>
  );
}

function Command({
  command,
  run,
  onTrace,
}: {
  command: ObservedRunCommand;
  run: ObservedRun;
  onTrace: (() => void) | undefined;
}) {
  const t = useTranslations('AgentCommands');
  const { cwd, display, earlier, registrationCandidate, truncated } = command;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 [&>details+*]:mt-1" data-testid="run-command">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <code className="min-w-0 font-mono text-foreground wrap-anywhere">{display}</code>
        {cwd && cwd !== '.' ? (
          <span className="min-w-0 text-muted-foreground wrap-anywhere">{t('cwd', { cwd })}</span>
        ) : null}
      </span>
      <Attempt attempt={command} />
      {earlier.length ? (
        <details className="min-w-0 open:[&>summary]:mb-1">
          <summary className={cn(disclosure, 'w-fit max-w-full wrap-anywhere')}>
            {t('earlier', { count: earlier.length })}
            {earlier.some(unsuccessful) ? (
              <>
                {' '}
                <span className="text-warning">{t('failedEarlier')}</span>
              </>
            ) : null}
          </summary>
          <ol className="m-0 flex min-w-0 list-none flex-col gap-1 p-0">
            {earlier.map((attempt) => (
              <li key={attempt.operationId} className="min-w-0">
                <Attempt attempt={attempt} />
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {truncated ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground">
          {t('olderOmitted')}
          <Trace run={run} onTrace={onTrace} />
        </span>
      ) : null}
      {registrationCandidate && run.target ? (
        <Registration candidate={registrationCandidate} target={run.target} />
      ) : null}
    </li>
  );
}

export function RunCommands({
  run,
  onTrace,
}: {
  run: ObservedRun;
  onTrace?: (() => void) | undefined;
}) {
  const t = useTranslations('AgentCommands');
  const heading = useId();
  if (!run.observedCommands?.length) return null;
  return (
    <section
      aria-labelledby={heading}
      data-testid="run-commands"
      className="flex min-w-0 flex-col gap-2 text-caption"
    >
      <div className="min-w-0">
        <h4
          id={heading}
          className="m-0 text-caption text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t('heading')}
        </h4>
        <p className="m-0 text-muted-foreground wrap-anywhere">{t('note')}</p>
      </div>
      <ul className="m-0 flex min-w-0 list-none flex-col gap-2.5 p-0">
        {run.observedCommands.map((command) => (
          <Command key={command.operationId} command={command} run={run} onTrace={onTrace} />
        ))}
      </ul>
      {run.observedCommandsTruncated ? (
        <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground">
          {t('moreOmitted')}
          <Trace run={run} onTrace={onTrace} />
        </p>
      ) : null}
    </section>
  );
}

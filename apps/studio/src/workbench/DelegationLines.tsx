import type { DelegationOrigin, SubSessionRequest } from '@corral/contracts';
import type { RunProjection, WorkSession } from '@corral/core';
import {
  cancelledByPerson,
  executionCancellable,
  executionViewPresence,
  type RunSessionStore,
  runDelegations,
  taskRestartable,
} from '@corral/react';
import {
  Button,
  CancelExecutionButton,
  cn,
  focusRing,
  fontWeights,
  RestartTaskButton,
  Tooltip,
} from '@corral/react/components';
import { ArrowUpRight, GitBranch } from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { createContext, type MouseEvent, useContext, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { captureDelegationReturn, rememberDelegationReturn } from './delegationReturn.ts';
import { PresenceMark } from './PresenceMark.tsx';

const SHOWN = 5;
const LINE = 'flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-sm text-caption';
const REVEALED =
  'opacity-0 transition-opacity duration-(--duration-fast) ease-(--ease-out-soft) motion-reduce:transition-none group-focus-within/line:opacity-100 group-hover/line:opacity-100 pointer-coarse:opacity-100';

export type LinkedDelegation = Pick<WorkSession, 'sessionId' | 'title' | 'parentSessionId'> & {
  delegationOrigin: DelegationOrigin;
  responseRunId: string | null;
};

export const DelegationNavigation = createContext<readonly LinkedDelegation[]>([]);
export const DelegationConversation = createContext<{
  canOpen: boolean;
  focus?: { runId: string; taskId: string } | undefined;
  message?: string | undefined;
}>({ canOpen: false });

export function DelegationLines({
  projection,
  runId,
  sessionId,
  label,
  session,
}: {
  projection: RunProjection;
  runId: string;
  sessionId: string;
  label: (nodeId: string) => string;
  session?: RunSessionStore | null;
}) {
  const t = useTranslations('Turn');
  const tp = useTranslations('Presence');
  const linked = useContext(DelegationNavigation).filter(
    (child) => child.parentSessionId === sessionId && child.delegationOrigin.sourceRunId === runId,
  );
  const { canOpen, focus, message } = useContext(DelegationConversation);
  const delegations = runDelegations(projection);
  if (!delegations.length) return null;
  const leadTask = projection.executions[projection.executionOrder[0] ?? '']?.taskId;
  const shown = delegations.filter(
    (delegation, index) =>
      index < SHOWN ||
      (focus?.runId === runId && focus.taskId === delegation.taskId) ||
      linked.some((child) => child.delegationOrigin.sourceTaskId === delegation.taskId),
  );
  const rest = delegations.length - shown.length;
  return (
    <ul className="flex min-w-0 flex-col">
      {shown.map((delegation) => {
        const execution = projection.executions[delegation.executionId];
        const presence = execution ? executionViewPresence(execution, projection) : null;
        const restartable = Boolean(
          session && execution && taskRestartable(projection, execution.executionId),
        );
        const state = presence
          ? [tp(presence.labelKey), presence.detailKey ? tp(presence.detailKey) : null]
              .filter(Boolean)
              .join(' · ')
          : '';
        const giver = label(delegation.giverNodeId);
        const receiver = label(delegation.nodeId);
        const passedOn = projection.executions[delegation.giverExecutionId]?.taskId !== leadTask;
        const head = passedOn ? `${giver} → ${receiver}` : receiver;
        const name = [
          delegation.label ? `${head}: ${delegation.label}` : head,
          passedOn ? null : t('delegatedBy', { giver }),
          state,
        ]
          .filter(Boolean)
          .join(' · ');
        const task = [receiver, delegation.label].filter(Boolean).join(' · ');
        const children = linked.filter(
          (child) => child.delegationOrigin.sourceTaskId === delegation.taskId,
        );
        const remember = (event: MouseEvent<HTMLAnchorElement>) => {
          if (
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          )
            rememberDelegationReturn(
              sessionId,
              captureDelegationReturn(runId, delegation.taskId, event.currentTarget, message),
            );
        };
        return (
          <li
            key={delegation.taskId}
            data-chat-part={`delegation:${delegation.taskId}`}
            className={cn(
              'group/line flex min-w-0 items-center gap-x-2',
              (canOpen || children.length > 0) && 'min-h-(--control-height-compact)',
              (children.length > 1 || restartable) && 'flex-wrap',
            )}
          >
            <Tooltip content={state} side="right">
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId }}
                search={{
                  panel: 'run' as const,
                  run: runId,
                  view: 'run',
                  execution: delegation.executionId,
                }}
                aria-label={name}
                className={cn(LINE, 'group', focusRing)}
                data-delegation-focus
              >
                <PresenceMark presence={presence} named={false} />
                <span
                  className="max-w-1/2 shrink-0 truncate text-foreground"
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {head}
                </span>
                {delegation.label ? ' ' : null}
                {delegation.label ? (
                  <span
                    dir="auto"
                    className="min-w-0 truncate text-muted-foreground group-hover:text-foreground"
                  >
                    {delegation.label}
                  </span>
                ) : null}
              </Link>
            </Tooltip>
            {children.map((child) => (
              <span key={child.sessionId} className="inline-flex shrink-0 items-center gap-2">
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: child.sessionId }}
                  search={{ compose: true }}
                  onClick={remember}
                  aria-label={t('delegatedSessionNamed', { title: child.title })}
                  className={cn(LINE, 'text-muted-foreground hover:text-foreground', focusRing)}
                >
                  {children.length > 1 ? (
                    <span className="max-w-24 truncate">{child.title}</span>
                  ) : (
                    t('delegatedSession')
                  )}
                  <ArrowUpRight aria-hidden="true" className="size-3" />
                </Link>
                {child.responseRunId ? (
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId: child.sessionId }}
                    search={{ panel: 'run', run: child.responseRunId, respond: true }}
                    onClick={remember}
                    aria-label={t('delegatedNeedsResponseNamed', { title: child.title })}
                    className={cn(
                      LINE,
                      'text-warning underline-offset-2 hover:underline',
                      focusRing,
                    )}
                  >
                    {t('delegatedNeedsResponse')}
                  </Link>
                ) : null}
              </span>
            ))}
            {execution && cancelledByPerson(projection, execution.executionId) && presence ? (
              <span data-delegation-state className="shrink-0 text-caption text-muted-foreground">
                {tp(presence.labelKey)}
              </span>
            ) : null}
            {session && execution && executionCancellable(projection, execution.executionId) ? (
              <CancelExecutionButton
                icon
                session={session}
                executionId={execution.executionId}
                name={task}
                className={cn('size-6 shrink-0', REVEALED)}
              />
            ) : null}
            {session && execution && restartable ? (
              <RestartTaskButton
                session={session}
                executionId={execution.executionId}
                name={task}
                size="compact"
                className="h-6 shrink-0"
                saidClassName="order-last basis-full pb-1 pl-4.5"
                focusAfter={(button) =>
                  button.closest('li')?.querySelector<HTMLElement>('[data-delegation-focus]') ??
                  null
                }
              />
            ) : null}
            {canOpen &&
            execution &&
            !children.some(
              (child) => child.delegationOrigin.sourceAttemptNo === execution.attemptNo,
            ) ? (
              <OpenDelegatedSession
                key={execution.executionId}
                sessionId={sessionId}
                title={delegation.label || receiver}
                origin={{
                  sourceRunId: runId,
                  sourceExecutionId: execution.executionId,
                  sourceTaskId: delegation.taskId,
                  sourceAttemptNo: execution.attemptNo,
                }}
              />
            ) : null}
          </li>
        );
      })}
      {rest > 0 ? (
        <li data-chat-part="delegation-more" className="flex min-w-0">
          <Link
            to="/sessions/$sessionId"
            params={{ sessionId }}
            search={{ panel: 'run' as const, run: runId, view: 'run' }}
            className={cn(LINE, 'text-muted-foreground hover:text-foreground', focusRing)}
          >
            <PresenceMark presence={null} />
            {t('delegationsMore', { count: rest })}
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

function OpenDelegatedSession({
  sessionId,
  title,
  origin,
}: {
  sessionId: string;
  title: string;
  origin: DelegationOrigin;
}) {
  const t = useTranslations('Turn');
  const { workspaces } = useServices();
  const { message } = useContext(DelegationConversation);
  const navigate = useNavigate();
  const pending = useRef<SubSessionRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!workspaces?.openSubSession) return null;
  const open = async (button: HTMLButtonElement) => {
    if (busy) return;
    const departure = captureDelegationReturn(
      origin.sourceRunId,
      origin.sourceTaskId,
      button,
      message,
    );
    const request = pending.current ?? {
      commandId: newCommandId(),
      title,
      delegationOrigin: origin,
    };
    pending.current = request;
    setBusy(true);
    setError(false);
    try {
      const child = await workspaces.openSubSession(sessionId, request);
      pending.current = null;
      projectsChanged();
      if (!button.isConnected) return;
      rememberDelegationReturn(sessionId, departure);
      await navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: child.sessionId },
        search: { compose: true },
      });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Tooltip content={t('openDelegatedSession')}>
        <Button
          type="button"
          size="icon-compact"
          variant="ghost"
          disabled={busy}
          aria-label={t('openDelegatedSession')}
          onClick={(event) => void open(event.currentTarget)}
        >
          <GitBranch />
        </Button>
      </Tooltip>
      {error ? (
        <span role="alert" className="ml-1 min-w-0 text-destructive">
          {t('openDelegatedFailed')}
        </span>
      ) : null}
    </>
  );
}

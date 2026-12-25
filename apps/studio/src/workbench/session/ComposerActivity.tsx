import type { WorkPhase } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import type { Presence } from '@corral/react';
import {
  ActivityBar,
  type ActivityBarLine,
  type ActivityBarRole,
  type ActivityTarget,
  Button,
  MetaDot,
} from '@corral/react/components';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useSessionMissing } from '../../sessionConnection.ts';
import { useChatRunLabelRef } from '../shownRunView.ts';
import {
  ActivityAnnouncements,
  actionLabel,
  activityPlanShown,
  ComposerPlan,
  RunLink,
  unansweredAttention,
} from '../widgets/ChatWidgets.tsx';
import { ComposerQueue, type SessionQueue } from './ComposerQueue.tsx';
import { revealPendingTray, useRespondInConversation, useTrayStore } from './pendingTrayState.ts';
import { type ActivityRole, roleSeen, useActivity } from './useActivity.ts';

const toMs = (value: string | null | undefined) => (value ? Date.parse(value) : undefined);

/**
 * The composer's activity bar, wired: what the session's run and its roles do, what waits on the
 * person, and the run's controls (features/composer-flow.md "활동 바"). It says nothing that a
 * row or card on screen already says.
 */
export function ComposerActivity({
  sessionId,
  ownActive,
  onResume,
  onViewRun,
  revealRun,
  notice = null,
  line: composerLine = null,
  work = null,
  queue,
}: {
  sessionId: string;
  /** The session's run still going, or null. */
  ownActive: RunSummary | null;
  onResume: () => void;
  onViewRun?: (runId: string, executionId?: string) => void;
  /**
   * Brings the run's item into the conversation's window when it is outside it; false when the
   * conversation has no item for that run. `null` lets the place go once the row is reached.
   */
  revealRun?: (runId: string | null) => boolean;
  /** What went wrong with a run command just pressed; the line says it where a refusal is said. */
  notice?: string | null;
  line?: ActivityBarLine | null;
  /** The request goes on after its run ended: checks, review, the wait for its result. */
  work?: { runId: string; phase: WorkPhase; paused: boolean } | null;
  queue?: SessionQueue | undefined;
}) {
  const t = useTranslations('Activity');
  const format = useFormatter();
  const twork = useTranslations('WorkResult');
  const expired = useSessionMissing();
  const tp = useTranslations('Presence');
  const tw = useTranslations('Widgets');
  const anchor = useRef<HTMLDivElement>(null);
  const [openedRun, setOpenedRun] = useState<string | null>(null);
  const current = ownActive?.runId ?? sessionId;
  const open = openedRun === current;
  if (openedRun && !open) setOpenedRun(null);
  const activity = useActivity({ ownActive, anchor, open });
  const { input, line, model, projection } = activity;
  const tray = useTrayStore();
  const respond = useRespondInConversation();
  const run = input.run;
  // A state with no words of its own (one this page does not know) is left unsaid.
  const stateOf = (presence: Presence, of: ActivityTarget) =>
    tp.has(presence.labelKey) ? { text: tp(presence.labelKey), target: of } : undefined;
  const reveal = useReveal(anchor, run, onViewRun, revealRun);
  const many = (run?.roles ?? 0) > 1;
  const showTray = () => (respond ? respond() : revealPendingTray(tray, sessionId));

  const planStatus = model?.live && model.plan.status.state === 'ready' ? model.plan.status : null;
  const [countBeforeReload, setCountBeforeReload] = useState({ runId: '', completed: 0, total: 0 });
  const counted =
    planStatus && 'completed' in planStatus && planStatus.total > 0
      ? planStatus
      : model?.live &&
          model.plan.status.state === 'loading' &&
          countBeforeReload.runId === model.runId
        ? countBeforeReload
        : null;
  if (
    model?.runId &&
    counted &&
    counted !== countBeforeReload &&
    (countBeforeReload.runId !== model.runId ||
      countBeforeReload.completed !== counted.completed ||
      countBeforeReload.total !== counted.total)
  )
    setCountBeforeReload({
      runId: model.runId,
      completed: counted.completed,
      total: counted.total,
    });
  const plan = planStatus && 'plan' in planStatus ? planStatus.plan : null;
  // Collapsed, the line names the step in progress; open, the Todo shows it.
  const step =
    plan && !open
      ? (plan.items.find((item) => item.status === 'in_progress')?.title ?? null)
      : null;
  const parts = counted ? (
    <>
      <span data-testid="activity-plan" className="shrink-0 whitespace-nowrap tabular-nums">
        {tw('planClosed', { done: counted.completed, total: counted.total })}
      </span>
      {step ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <MetaDot />
          <span data-testid="activity-step" className="min-w-0 max-w-64 truncate" title={step}>
            {step}
          </span>
        </span>
      ) : null}
    </>
  ) : null;

  /** A role's line: its activity, its name among several, its state where no row says it. */
  const roleLine = (role: ActivityRole, others: number, stateShown: boolean): ActivityBarLine => {
    const named = many ? role.name : null;
    const doing = role.activity;
    const text = doing
      ? named
        ? t('roleActivity', { name: named, activity: doing })
        : doing
      : (named ?? undefined);
    const state =
      stateShown && !doing && !others ? stateOf(role.presence, `execution:${role.id}`) : undefined;
    return {
      glyph: role.presence.glyph,
      tone: role.presence.tone,
      ...(state ? { state } : {}),
      ...(text
        ? { text: others ? `${t('rolesWorking', { count: others + 1 })} · ${text}` : text }
        : {}),
      parts,
      startedAt: toMs(role.startedAt),
    };
  };

  const closed = ((): ActivityBarLine | null => {
    if (activity.quietSince !== null && ownActive && onViewRun && !notice)
      return {
        glyph: 'running',
        tone: 'neutral',
        text: t('lastUpdate', {
          time: format.dateTime(activity.quietSince, { timeStyle: 'short' }),
        }),
        action: { label: t('viewRecord'), onClick: () => onViewRun(ownActive.runId) },
        parts,
      };
    switch (line.kind) {
      case 'none':
        return null;
      case 'disconnected':
        return {
          glyph: 'failed',
          tone: 'danger',
          warning: true,
          text: t(line.reason === 'lost' ? 'connectionLost' : 'recordLost'),
          ...(activity.retry && !expired
            ? { action: { label: t('retry'), onClick: activity.retry } }
            : {}),
        };
      case 'waiting': {
        const item = line.item;
        return {
          glyph: 'waiting',
          tone: 'warning',
          text: item
            ? `${t(`waitingFor.${item.kind}`)} · ${item.subject}`
            : t('waiting', { count: line.count }),
          action: { label: t('view'), onClick: showTray },
        };
      }
      case 'role':
        return roleLine(line.role, line.others, true);
      case 'target':
        return roleLine(line.role, 0, true);
      case 'summary': {
        if (!run) return null;
        const priorToolFailure =
          run.live &&
          model?.action.summary === 'failure' &&
          model.failedExecutionId &&
          projection?.executions[model.failedExecutionId]?.status === 'active';
        const attention =
          !priorToolFailure &&
          unansweredAttention(model) &&
          !input.visible.has(`attention:${model?.runId}`);
        if (!run.live && run.presence.kind === 'succeeded' && !attention) return null;
        const state = line.stateShown ? stateOf(run.presence, `run:${run.runId}`) : undefined;
        if (!state && !attention && !parts) return null;
        return {
          glyph: state || attention || run.presence.tone !== 'active' ? run.presence.glyph : null,
          tone: run.presence.tone,
          ...(state ? { state } : {}),
          ...(attention && model ? { text: actionLabel(model, tw), warning: true } : {}),
          parts,
          ...(attention && model
            ? {
                action: {
                  label: tw(model.failedExecutionId ? 'actionOpenFailure' : 'actionOpenRun'),
                  // The exact run's own place: its failed steps, else its record.
                  render: (
                    <RunLink model={model} executionId={model.failedExecutionId ?? undefined} />
                  ),
                },
              }
            : {}),
        };
      }
    }
  })();

  const roles: ActivityBarRole[] =
    run?.live && input.roles.length
      ? input.roles.map((role) => {
          const state = stateOf(role.presence, `execution:${role.id}`);
          return {
            id: role.id,
            name: role.name,
            ...(role.place ? { place: role.place } : {}),
            glyph: role.presence.glyph,
            tone: role.presence.tone,
            ...(state ? { state } : {}),
            stateShown: !roleSeen(input, role),
            // The spinner says a role works; any other state is written.
            working: role.presence.kind === 'working',
            ...(role.activity ? { activity: role.activity } : {}),
            startedAt: toMs(role.startedAt),
            onShow: () => reveal(role.id),
          };
        })
      : [];
  // Open, a role row that writes its state says it: the line does not write the same words again.
  const written = open
    ? new Set(
        roles.flatMap((role) =>
          role.state && role.stateShown && !role.working ? [role.state.text] : [],
        ),
      )
    : null;
  const said = ((): ActivityBarLine | null => {
    if (!closed?.state || !written?.has(closed.state.text)) return closed;
    const { state: _written, ...rest } = closed;
    return rest;
  })();
  const sending = activity.sending;
  const workLine: ActivityBarLine | null =
    work && !input.visible.has(`work:${work.runId}`)
      ? {
          glyph: work.paused || work.phase === 'awaiting_approval' ? 'waiting' : 'running',
          tone: work.paused || work.phase === 'awaiting_approval' ? 'warning' : 'neutral',
          text: twork(work.paused ? 'paused' : work.phase),
        }
      : null;
  const shownLine = (line.kind === 'waiting' ? said : null) ?? composerLine ?? workLine ?? said;
  const paused = Boolean(ownActive && projection?.status === 'paused');
  const barLine: ActivityBarLine | null = notice
    ? {
        glyph: said?.glyph ?? 'failed',
        tone: 'warning',
        warning: true,
        ...(said?.state ? { state: said.state } : {}),
        text: notice,
        ...(said?.action ? { action: said.action } : {}),
      }
    : shownLine;
  const barRef = useChatRunLabelRef(anchor, input.visible, barLine?.state?.target);
  return (
    <div
      ref={barRef}
      data-testid="activity-bar"
      data-run={work?.phase ?? (run ? run.presence.kind : 'none')}
      data-live={run?.live || work ? '' : undefined}
      data-line={line.kind}
      className={
        barLine || paused || queue
          ? 'mx-1 -mb-3 rounded-t-xl bg-subtle pb-3 @sm/composer-surface:mx-5'
          : undefined
      }
    >
      <ActivityBar
        line={barLine}
        end={
          paused ? (
            <Button variant="ghost" size="compact" disabled={sending} onClick={onResume}>
              {t('resume')}
            </Button>
          ) : null
        }
        roles={roles}
        // Only sections with something in them: an ended run with none leaves no empty panel.
        plan={activityPlanShown(model) ? <ComposerPlan key={model?.runId} /> : undefined}
        announcements={
          <>
            <ActivityAnnouncements model={model} />
            {/* A lost link is said at once; the line itself keeps saying it. */}
            <p role="alert" className="sr-only">
              {line.kind === 'disconnected'
                ? t(line.reason === 'lost' ? 'connectionLost' : 'recordLost')
                : ''}
            </p>
          </>
        }
        open={open}
        onOpenChange={(value) => setOpenedRun(value ? current : null)}
      />
      <ComposerQueue key={sessionId} queue={queue} />
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A role's row in the conversation's window: its own, else the run's row where that speaks for it. */
function roleRow(
  view: Element | null | undefined,
  executionId: string,
  run: { runId: string; lead: string | null },
) {
  return (
    view?.querySelector(`[data-chat-part="${CSS.escape(`role:${executionId}`)}"]`) ??
    (executionId === run.lead || !view?.querySelector('[data-chat-part^="role:"]')
      ? view
          ?.querySelector(`[data-presence-label="${CSS.escape(`run:${run.runId}`)}"]`)
          ?.closest('[data-chat-item]')
      : null) ??
    null
  );
}

/** Drawn on the page: not hidden, not inert, with a box. */
const drawn = (element: Element) =>
  element.getClientRects().length > 0 && !element.closest('[inert], [hidden]');

/**
 * Scrolls the row into view and gives it the focus: its first control on the page, else the row
 * itself. A row folded away inside its turn is reached by the conversation item that holds it.
 */
function goTo(found: Element) {
  const folded = !drawn(found) && found.closest('[data-chat-item]');
  const row = folded || found;
  row.scrollIntoView({ block: 'nearest' });
  const control = folded
    ? undefined
    : [row, ...row.querySelectorAll(FOCUSABLE)].find(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && element.matches(FOCUSABLE) && drawn(element),
      );
  control?.focus({ preventScroll: true });
  if (control && document.activeElement === control) return;
  if (row instanceof HTMLElement) {
    row.tabIndex = -1;
    row.focus({ preventScroll: true });
  }
}

const REVEAL_POLL_MS = 50;
const REVEAL_TRIES = 60;

/**
 * "View" on a role row (features/composer-flow.md "활동 바"): to the role's row in the
 * conversation, with focus. A row outside the conversation's window is brought in first, by
 * bringing in its run's item; only a role the conversation has no row for opens its run's record.
 */
function useReveal(
  anchor: RefObject<HTMLElement | null>,
  run: { runId: string; lead: string | null } | null,
  onViewRun?: (runId: string) => void,
  revealRun?: (runId: string | null) => boolean,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (executionId: string) => {
    if (!run) return;
    if (timer.current) clearTimeout(timer.current);
    // The conversation's rows, not the composer's own words about them.
    const view = anchor.current
      ?.closest('[data-chat-view]')
      ?.querySelector('[data-testid="chat-timeline"]');
    const row = roleRow(view, executionId, run);
    if (row) {
      goTo(row);
      return;
    }
    const runLabel = `[data-presence-label="${CSS.escape(`run:${run.runId}`)}"]`;
    // The run's item is in the window with no row for the role, or the conversation has no item
    // for the run: the run's record shows the role.
    if (view?.querySelector(runLabel) || !revealRun?.(run.runId)) {
      onViewRun?.(run.runId);
      return;
    }
    let tries = 0;
    const look = () => {
      timer.current = null;
      const found = roleRow(view, executionId, run);
      // The run's item came in without the role's row, or never came.
      const without = Boolean(view?.querySelector(runLabel)) && tries > 6;
      tries += 1;
      if (found || without || tries >= REVEAL_TRIES) {
        revealRun(null);
        if (found) goTo(found);
        else onViewRun?.(run.runId);
        return;
      }
      timer.current = setTimeout(look, REVEAL_POLL_MS);
    };
    timer.current = setTimeout(look, REVEAL_POLL_MS);
  };
}

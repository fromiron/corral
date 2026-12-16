import { type MeetingView, SECRETARY_ID } from '@corral/contracts';
import { ActivityBar, type ActivityBarLine, type ActivityBarRole } from '@corral/react/components';
import { useContext, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { CenteredEmptyContext } from './centeredEmpty.ts';
import { useMeetingModelLabel } from './MeetingParticipants.tsx';
import {
  activeMeetingRound,
  answerLabel,
  canReadStage,
  collaborationRounds,
  meetingLine,
  meetingRows,
  stageTimes,
} from './meetingActivity.ts';
import { useVisibleLabels } from './session/useActivity.ts';

/** The conversation's timeline this element's composer belongs to. */
const timelineOf = (element: Element | null) =>
  element?.closest('[data-chat-view]')?.querySelector<HTMLElement>('[data-testid="chat-timeline"]');

/** To a row in the timeline, with focus: its first control, else the row itself. */
function goTo(row: Element | null | undefined) {
  if (!(row instanceof HTMLElement)) return;
  row.scrollIntoView({ block: 'nearest' });
  const control = row.querySelector<HTMLElement>('button:not([disabled]), a[href]');
  if (control) {
    control.focus({ preventScroll: true });
    return;
  }
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
}

/**
 * A meeting's activity bar (workbench.md, the meeting's composer): the conversation's bar, told
 * what the meeting does. Closed, the first of an answer running out of view or the last replies
 * at rest, with how many wait their turn; open, a row for each
 * participant answering or waiting, and Stop while something is written. A meeting has no join
 * target and no pause.
 */
export function MeetingActivity({
  view,
  name,
  onReadStage,
  onStop,
  stopping,
}: {
  view: MeetingView;
  /** A participant's, or the secretary's, name. */
  name: (participantId: string) => string;
  onReadStage?: ((roundId: string) => void) | undefined;
  /**
   * Stops the replies running and waiting; absent while nothing runs, and while Send's place is
   * Stop, so Stop stands in one place (features/composer-flow.md "활동 바").
   */
  onStop?: (() => void) | undefined;
  /** A stop is on its way: not pressed again. */
  stopping: boolean;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const ta = useTranslations('Activity');
  const tp = useTranslations('Presence');
  const modelLabel = useMeetingModelLabel();
  // Answering, or, once its message was stopped and until it ends, stopping (features/presence.md).
  const answeringWord = (stopping: boolean) =>
    stopping ? tp('state.stopping') : t('status.running');
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const centeredEmpty = useContext(CenteredEmptyContext);
  const visible = useVisibleLabels(anchor);
  const seen = useRef(new Map<string, number>());
  const rows = meetingRows(view);
  for (const round of view.rounds)
    if (round.active && !round.collaboration)
      for (const { status, runId, startedAt } of round.answers)
        if (status === 'running' && runId && !seen.current.has(runId))
          seen.current.set(runId, startedAt ? Date.parse(startedAt) : Date.now());
  const line = meetingLine(view, { visible, open });
  const active = activeMeetingRound(view);
  const stage = active?.collaboration ? active : undefined;
  const group = stage ? collaborationRounds(view, stage) : [];
  const latest = group.findLast(canReadStage);
  const progress = stage
    ? [
        stage.stoppedAt || stopping
          ? tp('state.stopping')
          : tb(
              stage.kind === 'review'
                ? 'reviewStage'
                : stage.kind === 'synthesis'
                  ? 'synthesisStage'
                  : 'analysisStage',
            ),
        ...(stage.kind === 'synthesis'
          ? []
          : [
              tb('stageProgress', {
                answered: stage.answers.filter((a) => a.status === 'answered').length,
                total: stage.participantIds.length,
              }),
            ]),
      ].join(' · ')
    : null;
  const lastBlind = view.rounds.findLast((round) => round.blind && !round.collaboration);
  const sealed = lastBlind?.answers.some(
    (answer) => answer.status === 'waiting' || answer.status === 'running',
  )
    ? lastBlind
    : undefined;
  const revealed = lastBlind && !sealed && view.rounds.at(-1) === lastBlind;
  const revealAnswer = (runId: string) =>
    goTo(
      timelineOf(anchor.current)
        ?.querySelector(`[data-presence-label="${answerLabel(runId)}"]`)
        ?.closest('[data-chat-item]'),
    );
  const waiting = (count: number) =>
    count ? (
      <span className="shrink-0 whitespace-nowrap tabular-nums">
        {t('activity.waiting', { count })}
      </span>
    ) : undefined;

  const said = ((): ActivityBarLine | null => {
    if (stage && progress)
      return {
        glyph: 'running',
        tone: 'active',
        text: progress,
        ...stageTimes(stage),
        ...(!open && latest && onReadStage
          ? {
              action: {
                label: tb(latest.kind === 'review' ? 'readReview' : 'readAnalysis'),
                onClick: () => onReadStage(latest.roundId),
              },
            }
          : {}),
      };
    if (sealed)
      return {
        glyph: 'running',
        tone: 'active',
        text: tb('blindProgress', {
          answered: sealed.answers.filter((answer) => answer.status === 'answered').length,
          total: sealed.answers.length,
        }),
      };
    if (!line) return null;
    switch (line.kind) {
      case 'answering':
        return {
          glyph: 'running',
          tone: 'active',
          state: { text: answeringWord(line.stopping), target: answerLabel(line.runId) },
          text: name(line.participantId),
          parts: waiting(line.waiting),
          startedAt: seen.current.get(line.runId),
          action: { label: ta('view'), onClick: () => revealAnswer(line.runId) },
        };
      case 'busy':
        return { glyph: 'running', tone: 'active', parts: waiting(line.waiting) };
      case 'summary': {
        const failed = line.failed ? t('activity.failed', { count: line.failed }) : null;
        if (!line.answered && failed)
          return { glyph: 'failed', tone: 'warning', warning: true, text: failed };
        return {
          glyph: failed ? 'failed' : 'done',
          tone: failed ? 'warning' : 'success',
          text: t('activity.replies', { count: line.answered }),
          ...(failed ? { parts: <span className="shrink-0 text-warning">{failed}</span> } : {}),
        };
      }
    }
  })();

  const roles: ActivityBarRole[] = stage
    ? group.flatMap((part): ActivityBarRole[] => {
        const id = part.roundId;
        const label = tb(
          part.kind === 'all'
            ? 'analysisLabel'
            : part.kind === 'review'
              ? 'reviewLabel'
              : 'synthesisLabel',
        );
        if (part === stage)
          return [
            { id, name: label, glyph: 'running', tone: 'active', target: false, stateShown: false },
            ...part.answers.map((answer): ActivityBarRole => {
              const person = name(answer.participantId);
              const choice =
                answer.participantId === SECRETARY_ID
                  ? view.config.secretary
                  : view.config.participants.find((p) => p.participantId === answer.participantId);
              const model = choice && modelLabel(choice, person, true);
              const working = answer.status === 'running';
              const waiting = answer.status === 'waiting';
              const done = answer.status === 'answered';
              const status = !working
                ? t(`status.${answer.status}`)
                : part.stoppedAt || stopping
                  ? tp('state.stopping')
                  : tb(
                      part.kind === 'review'
                        ? 'reviewing'
                        : part.kind === 'synthesis'
                          ? 'synthesisStage'
                          : 'analyzing',
                    );
              return {
                id: id + '/' + answer.participantId,
                name: model ? `${person} · ${model}` : person,
                ...(model ? { place: ` · ${model}` } : {}),
                glyph: working
                  ? 'running'
                  : waiting
                    ? 'queued'
                    : done
                      ? 'done'
                      : answer.status === 'stopped'
                        ? 'stopped'
                        : 'failed',
                tone: working
                  ? 'active'
                  : waiting || answer.status === 'stopped'
                    ? 'neutral'
                    : done
                      ? 'success'
                      : 'danger',
                target: false,
                stateShown: true,
                state: {
                  text: status,
                  target: answer.runId
                    ? answerLabel(answer.runId)
                    : `execution:meeting-wait:${answer.participantId}`,
                },
                ...(answer.startedAt && (working || answer.endedAt)
                  ? { startedAt: Date.parse(answer.startedAt) }
                  : {}),
                ...(answer.endedAt ? { endedAt: Date.parse(answer.endedAt) } : {}),
              };
            }),
          ];
        const readable = canReadStage(part);
        const missing = part.answers.filter((a) => a.status !== 'answered').length;
        const state = readable
          ? missing
            ? t('activity.failed', { count: missing })
            : tb('stageComplete')
          : tb(part.kind === 'review' ? 'afterAnalysis' : 'afterReview');
        if (part.stoppedAt || (!readable && !part.active)) return [];
        return [
          {
            id,
            name: label,
            glyph: readable ? (missing ? 'failed' : 'done') : 'queued',
            tone: readable ? (missing ? 'warning' : 'success') : 'neutral',
            target: false,
            stateShown: true,
            state: { text: state, target: `execution:meeting-stage:${id}` },
            ...(readable && onReadStage ? { onShow: () => onReadStage(id) } : {}),
            ...stageTimes(part),
          },
        ];
      })
    : rows.map((row) => {
        const runId = row.runId;
        const base = {
          id: row.participantId,
          name: name(row.participantId),
          stateShown: true,
          target: false,
        };
        if (runId)
          return {
            ...base,
            glyph: 'running',
            tone: 'active',
            state: { text: answeringWord(row.stopping), target: answerLabel(runId) },
            working: true,
            ...(row.waiting ? { activity: t('activity.moreTurns', { count: row.waiting }) } : {}),
            startedAt: seen.current.get(runId),
            onShow: () => revealAnswer(runId),
          };
        return {
          ...base,
          glyph: 'queued',
          tone: 'neutral',
          state: {
            text:
              row.waiting > 1
                ? t('activity.waitingTurns', { count: row.waiting })
                : t('status.waiting'),
            target: `execution:meeting-wait:${row.participantId}`,
          },
        };
      });

  return (
    <div
      ref={anchor}
      data-testid="activity-bar"
      data-line={sealed ? 'blind' : (line?.kind ?? 'none')}
    >
      <p role="status" className="sr-only">
        {progress ?? (sealed ? tb('blindStarted') : revealed ? tb('blindRevealed') : '')}
      </p>
      <ActivityBar
        line={said}
        keepLine={!centeredEmpty}
        roles={roles}
        controls={
          onStop ? { paused: false, stopDisabled: stopping, disabled: stopping, onStop } : undefined
        }
        open={open}
        onOpenChange={setOpen}
      />
    </div>
  );
}

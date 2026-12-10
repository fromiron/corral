import { ApiError } from '@corral/client';
import type { ConversationGoalHead, GoalControl } from '@corral/contracts';
import type { RunSummary } from '@corral/core';
import { Button, Popover, PopoverPopup, PopoverTrigger } from '@corral/react/components';
import { Target } from '@corral/react/icons';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { registeredCommands } from '../commandRegistry.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { useGoalControl, useGoalHistory } from './goalData.ts';

type State = ConversationGoalHead['phase'] | NonNullable<ConversationGoalHead['stopReason']>;

const TONE: Partial<Record<State, string>> = {
  met: 'text-success',
  work_failed: 'text-destructive',
  judgement_unavailable: 'text-warning',
  continuation_limit: 'text-warning',
};

const stateOf = (head: ConversationGoalHead): State =>
  head.phase === 'stopped' ? (head.stopReason ?? 'stopped') : head.phase;

const HELD_RUN = ['awaiting_user', 'paused', 'interrupted'] as const;
type HeldRun = (typeof HELD_RUN)[number];
const heldRun = (status: RunSummary['status'] | undefined): status is HeldRun =>
  (HELD_RUN as readonly string[]).includes(status ?? '');

export function GoalHead({
  sessionId,
  goal: head,
  runStatus,
  revision,
  open,
  onOpenChange,
  onChange,
}: {
  sessionId: string;
  goal: ConversationGoalHead;
  runStatus?: RunSummary['status'] | undefined;
  revision: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: () => void;
}) {
  const t = useTranslations('Goal');
  const tp = useTranslations('Presence');
  const name = useId();
  const { repository } = useServices();
  const control = useGoalControl(sessionId);
  const history = useGoalHistory(sessionId, head.goalId, revision);
  const pending = useRef<GoalControl | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<GoalControl['type'] | null>(null);
  const record = history.value?.head.goalId === head.goalId ? history.value : null;
  const state = stateOf(head);
  const active = head.phase !== 'stopped';
  const [first = '', ...rest] = head.criteria;
  const rounds = (record?.events ?? []).flatMap((event) =>
    event.type === 'goal.round_finished' ? [event.payload] : [],
  );
  const send = async (type: GoalControl['type']) => {
    const command: GoalControl =
      pending.current?.type === type && pending.current.goalId === head.goalId
        ? pending.current
        : {
            type,
            commandId: newCommandId(),
            goalId: head.goalId,
            expectedGoalRevision: revision,
          };
    pending.current = command;
    leaving.current = false;
    setBusy(true);
    setRefused(null);
    try {
      try {
        await control(command);
      } catch (cause) {
        if (!(cause instanceof ApiError) || cause.code !== 'REVISION_CONFLICT') throw cause;
        const now = await repository.getSession(sessionId);
        if (
          now?.goal?.goalId === head.goalId &&
          (now.goal.phase === 'stopped') === (type === 'clear_goal')
        ) {
          pending.current = {
            ...command,
            commandId: newCommandId(),
            expectedGoalRevision: now.goalRevision ?? 0,
          };
          await control(pending.current);
        }
      }
      pending.current = null;
      if (type === 'clear_goal') {
        leaving.current = true;
        onOpenChange(false);
        void registeredCommands()
          .find((command) => command.id === 'composer:focus')
          ?.run();
      } else if ([document.body, stopButton.current].includes(document.activeElement as never))
        trigger.current?.focus();
    } catch (cause) {
      if (cause instanceof ApiError) pending.current = null;
      setRefused(type);
    } finally {
      setBusy(false);
      onChange();
    }
  };
  return (
    <section
      aria-labelledby={name}
      data-testid="goal-head"
      data-goal-state={state}
      className="shrink-0 border-border border-b"
    >
      <div className="mx-auto flex h-10 w-full max-w-(--chat-column-width) items-center gap-2 px-4 text-caption sm:px-6">
        <Target aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span id={name} className="shrink-0 text-muted-foreground">
          {t('name')}
        </span>
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverTrigger
            ref={trigger}
            data-testid="goal-text"
            render={
              <Button
                variant="ghost"
                size="compact"
                className="-mx-1 min-w-0 shrink justify-start"
              />
            }
          >
            <span className="truncate">{first}</span>
            {rest.length ? (
              <span className="shrink-0 text-muted-foreground">
                {t('more', { count: rest.length })}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverPopup
            align="start"
            width="lg"
            aria-label={t('record')}
            finalFocus={() => !leaving.current}
          >
            <div data-testid="goal-record" className="flex flex-col gap-3 text-caption">
              <ol aria-label={t('criteria')} className="m-0 flex list-decimal flex-col gap-1 pl-5">
                {head.criteria.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: criteria are an ordered list that may repeat a line
                  <li key={index} className="wrap-anywhere">
                    {line}
                  </li>
                ))}
              </ol>
              {rounds.length ? (
                <ol aria-label={t('rounds')} className="m-0 flex list-none flex-col gap-2 p-0">
                  {rounds.map((round) => (
                    <li key={`${round.roundNo}:${round.runId}`} className="flex flex-col gap-0.5">
                      <span className="flex items-baseline gap-2">
                        <span className="text-muted-foreground tabular-nums">
                          {t('round', { round: round.roundNo })}
                        </span>
                        {round.verdict ? (
                          <span className={round.verdict === 'met' ? TONE.met : undefined}>
                            {t(`verdict.${round.verdict}`)}
                          </span>
                        ) : (
                          <span className={TONE[round.stopReason ?? 'stopped']}>
                            {t(`state.${round.stopReason ?? 'stopped'}`)}
                          </span>
                        )}
                      </span>
                      {round.summary ? (
                        <span className="wrap-anywhere text-muted-foreground">{round.summary}</span>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : null}
              {active ? null : (
                <div className="flex items-center justify-end gap-3">
                  {refused === 'clear_goal' ? (
                    <p role="alert" className="m-0 mr-auto text-destructive">
                      {t('refused')}
                    </p>
                  ) : null}
                  <Button
                    variant="tertiary"
                    size="compact"
                    className="shrink-0"
                    disabled={busy}
                    onClick={() => void send('clear_goal')}
                  >
                    {t('clearLabel')}
                  </Button>
                </div>
              )}
            </div>
          </PopoverPopup>
        </Popover>
        <span
          role="img"
          aria-label={t('roundsLabel', { round: head.roundNo, total: 1 + head.maxContinuations })}
          className="ml-auto shrink-0 text-muted-foreground tabular-nums"
        >
          {t('roundOf', { round: head.roundNo, total: 1 + head.maxContinuations })}
        </span>
        <span data-testid="goal-state" className={`shrink-0 ${TONE[state] ?? ''}`}>
          {head.phase === 'working' && heldRun(runStatus)
            ? tp(`state.${runStatus}`)
            : t(`state.${state}`)}
        </span>
        {active ? (
          <Button
            ref={stopButton}
            variant="ghost"
            size="compact"
            className="-mr-2 shrink-0"
            aria-label={t('stopLabel')}
            disabled={busy}
            onClick={() => void send('stop_goal')}
          >
            {t('stop')}
          </Button>
        ) : null}
      </div>
      {active && refused === 'stop_goal' ? (
        <p
          role="alert"
          className="mx-auto m-0 w-full max-w-(--chat-column-width) px-4 pb-2 text-caption text-destructive sm:px-6"
        >
          {t('refused')}
        </p>
      ) : null}
    </section>
  );
}

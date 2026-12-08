import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { keepInput, keptInput } from '../keptInputs.ts';
import { restartableTasks, taskRestartable } from '../run/executionControl.ts';
import type { RunSessionStore } from '../run/session.ts';
import { AgentCard, Banner, BannerTitle, Button, Textarea } from './index.ts';
import { RequestCardFoot, RequestCardHead, requestCard } from './RequestCard.tsx';

const draftKey = (runId: string | null, executionId: string) =>
  `restart:${runId ?? ''}:${executionId}`;

export function useRestartTask(session: RunSessionStore, executionId: string) {
  const t = useTranslations('Reins');
  const runId = useStore(session, (state) => state.runId);
  const key = draftKey(runId, executionId);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const instruction = drafts[key] ?? keptInput<string>(key) ?? '';
  const [refused, setRefused] = useState<{ key: string; message: string } | null>(null);
  const restartable = useStore(session, (state) => taskRestartable(state.projection, executionId));
  const paused = useStore(
    session,
    (state) => state.projection?.status === 'paused' || state.projection?.status === 'pausing',
  );
  const commandPending = useStore(session, (state) => state.pendingCommandIds.length > 0);
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const pending = commandPending || sending;
  const ready = restartable && !paused && !pending && instruction.trim() !== '';
  const write = (text: string) => {
    keepInput(key, text || null);
    setDrafts((current) => ({ ...current, [key]: text }));
  };
  const send = () => {
    const { projection, runId: current, sendCommand } = session.getState();
    const execution = projection?.executions[executionId];
    if (!ready || inFlight.current || !projection || !execution || current !== runId) return;
    inFlight.current = true;
    setSending(true);
    setRefused(null);
    const settle = () => {
      inFlight.current = false;
      setSending(false);
    };
    void sendCommand({
      type: 'restart_task',
      expectedControlRevision: projection.controlRevision,
      payload: {
        taskId: execution.taskId,
        previousExecutionId: execution.executionId,
        instruction: instruction.trim(),
      },
    }).then((receipt) => {
      settle();
      if (receipt.error) setRefused({ key, message: receipt.error.message });
      else write('');
    }, settle);
  };
  return {
    restartable,
    paused,
    pending,
    ready,
    instruction,
    write,
    send,
    refused: refused?.key === key ? t('restartRefused', { message: refused.message }) : '',
  };
}

const sendOnModEnter = (send: () => void) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  send();
};

export function RestartTaskFields({
  session,
  executionId,
}: {
  session: RunSessionStore;
  executionId: string;
}) {
  const t = useTranslations('Reins');
  const id = useId();
  const restart = useRestartTask(session, executionId);
  if (!restart.restartable) return null;
  return (
    <form
      data-restart-task={executionId}
      className="flex flex-col gap-2 text-caption"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        restart.send();
      }}
    >
      <label htmlFor={id}>{t('restartInstruction')}</label>
      <Textarea
        id={id}
        value={restart.instruction}
        onChange={(event) => restart.write(event.target.value)}
        onKeyDown={sendOnModEnter(restart.send)}
      />
      {restart.paused ? <p className="text-warning">{t('resumeBeforeRestart')}</p> : null}
      <Button type="submit" disabled={!restart.ready} variant="primary" className="self-start">
        {t('restart')}
      </Button>
      {restart.refused ? (
        <Banner role="alert" status="error">
          <BannerTitle>{restart.refused}</BannerTitle>
        </Banner>
      ) : null}
    </form>
  );
}

function RestartTaskCard({
  session,
  executionId,
  onStopRun,
}: {
  session: RunSessionStore;
  executionId: string;
  onStopRun?: (() => void) | undefined;
}) {
  const t = useTranslations('Reins');
  const id = useId();
  const restart = useRestartTask(session, executionId);
  const role = useStore(session, (state) => {
    const nodeId = state.projection?.executions[executionId]?.nodeId;
    return nodeId
      ? (state.definition?.nodes.find((node) => node.id === nodeId)?.label ?? nodeId)
      : '';
  });
  const task = useStore(session, (state) => {
    const taskId = state.projection?.executions[executionId]?.taskId;
    return taskId ? (state.projection?.tasks[taskId]?.label ?? null) : null;
  });
  if (!restart.restartable) return null;
  return (
    <AgentCard data-restart-task={executionId} className="text-caption">
      <form
        aria-labelledby={`${id}-title`}
        className="flex min-w-0 flex-col"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          restart.send();
        }}
      >
        <RequestCardHead
          title={t('restartQuestion', { name: task ?? role })}
          titleId={`${id}-title`}
          owner={task ? role : undefined}
        />
        <div className={requestCard.body}>
          <label htmlFor={id} className="sr-only">
            {t('restartInstruction')}
          </label>
          <Textarea
            id={id}
            rows={2}
            placeholder={t('restartInstruction')}
            value={restart.instruction}
            onChange={(event) => restart.write(event.target.value)}
            onKeyDown={sendOnModEnter(restart.send)}
          />
          {restart.paused ? <p className="text-warning">{t('resumeBeforeRestart')}</p> : null}
        </div>
        <RequestCardFoot>
          {onStopRun ? (
            <Button type="button" variant="tertiary" onClick={onStopRun}>
              {t('stopRun')}
            </Button>
          ) : null}
          <Button type="submit" disabled={!restart.ready}>
            {t('restart')}
          </Button>
        </RequestCardFoot>
        {restart.refused ? (
          <Banner role="alert" status="error" className="mx-3 mb-3">
            <BannerTitle>{restart.refused}</BannerTitle>
          </Banner>
        ) : null}
      </form>
    </AgentCard>
  );
}

export function RestartCancelledTasks({
  session,
  onStopRun,
}: {
  session: RunSessionStore;
  onStopRun?: (() => void) | undefined;
}) {
  const waiting = useStore(session, (state) => restartableTasks(state.projection).join('\n'));
  if (!waiting) return null;
  return (
    <div data-restart-tasks className="flex flex-col gap-3">
      {waiting.split('\n').map((executionId) => (
        <RestartTaskCard
          key={executionId}
          session={session}
          executionId={executionId}
          onStopRun={onStopRun}
        />
      ))}
    </div>
  );
}

import type { CommandError } from '@corral/contracts';
import { type ComponentProps, type FormEvent, type KeyboardEvent, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { keepInput, keptInput } from '../keptInputs.ts';
import {
  restartTask,
  taskRestartable,
  useRestartUnconfirmed,
  useRestartWaits,
} from '../run/executionControl.ts';
import type { RunSessionStore } from '../run/session.ts';
import { Banner, BannerTitle, Button, cn, Textarea } from './index.ts';

const draftKey = (runId: string | null, executionId: string) =>
  `restart:${runId ?? ''}:${executionId}`;

type Said = { key: string } & ({ kind: 'paused' } | { kind: 'refused'; error: CommandError });

export function useRestartTask(session: RunSessionStore, executionId: string) {
  const t = useTranslations('Reins');
  const failure = useTranslations('Failure');
  const runId = useStore(session, (state) => state.runId);
  const key = draftKey(runId, executionId);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const instruction = drafts[key] ?? keptInput<string>(key) ?? '';
  const [said, setSaid] = useState<Said | null>(null);
  const restartable = useStore(session, (state) => taskRestartable(state.projection, executionId));
  const paused = useStore(
    session,
    (state) => state.projection?.status === 'paused' || state.projection?.status === 'pausing',
  );
  const waits = useRestartWaits(session, executionId);
  const unconfirmed = useRestartUnconfirmed(session, executionId);
  const write = (text: string) => {
    keepInput(key, text || null);
    setDrafts((current) => ({ ...current, [key]: text }));
  };
  const send = (text?: string, onAccepted?: () => void) => {
    setSaid(null);
    void restartTask(session, executionId, text).then((outcome) => {
      if (outcome.kind === 'paused') setSaid({ key, kind: 'paused' });
      if (outcome.kind !== 'sent') return;
      if (outcome.receipt.error) {
        setSaid({ key, kind: 'refused', error: outcome.receipt.error });
        return;
      }
      if (text !== undefined) write('');
      onAccepted?.();
    });
  };
  const mine = said?.key === key ? said : null;
  const refused =
    mine?.kind === 'refused'
      ? [
          t('restartRefused'),
          failure.has(`code.${mine.error.code}`) ? failure(`code.${mine.error.code}`) : null,
        ]
          .filter(Boolean)
          .join(' ')
      : '';
  return {
    restartable,
    paused,
    waits,
    instruction,
    write,
    send,
    said:
      paused && mine?.kind === 'paused'
        ? t('resumeBeforeRestart')
        : refused || (unconfirmed && !waits ? t('receiptUnconfirmed') : ''),
  };
}

export function RestartTaskButton({
  session,
  executionId,
  name,
  size,
  className,
  saidClassName,
  focusAfter,
  onRestarted,
}: {
  session: RunSessionStore;
  executionId: string;
  name: string;
  size?: ComponentProps<typeof Button>['size'];
  className?: string;
  saidClassName?: string;
  focusAfter?: (button: HTMLElement) => HTMLElement | null;
  onRestarted?: () => void;
}) {
  const t = useTranslations('Reins');
  const restart = useRestartTask(session, executionId);
  if (!restart.restartable) return null;
  return (
    <>
      <Button
        type="button"
        size={size}
        variant="tertiary"
        loading={restart.waits}
        aria-label={t('restartNamed', { name })}
        data-restart-task={executionId}
        onClick={(event) => {
          const pressed = event.currentTarget;
          const next = focusAfter?.(pressed);
          restart.send(undefined, () => {
            const active = document.activeElement;
            if (next?.isConnected && (!active || active === document.body || active === pressed))
              next.focus();
            onRestarted?.();
          });
        }}
        className={className}
      >
        {t('restart')}
      </Button>
      {restart.said ? (
        <p role="alert" className={cn('text-caption text-danger', saidClassName)}>
          {restart.said}
        </p>
      ) : null}
    </>
  );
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
  onRestarted,
}: {
  session: RunSessionStore;
  executionId: string;
  onRestarted?: () => void;
}) {
  const t = useTranslations('Reins');
  const id = useId();
  const restart = useRestartTask(session, executionId);
  if (!restart.restartable) return null;
  const directed = restart.instruction.trim() !== '';
  const send = () => restart.send(restart.instruction, onRestarted);
  return (
    <form
      data-restart-task={executionId}
      className="flex flex-col gap-2 text-caption"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        send();
      }}
    >
      <label htmlFor={id}>{t('restartInstruction')}</label>
      <Textarea
        id={id}
        value={restart.instruction}
        onChange={(event) => restart.write(event.target.value)}
        onKeyDown={sendOnModEnter(send)}
      />
      {restart.paused ? <p className="text-warning">{t('resumeBeforeRestart')}</p> : null}
      <Button
        type="submit"
        disabled={restart.paused}
        loading={restart.waits}
        variant="primary"
        className="self-start"
      >
        <span className="grid">
          {(
            [
              ['restartPlain', !directed],
              ['restartDirected', directed],
            ] as const
          ).map(([key, shown]) => (
            <span
              key={key}
              aria-hidden={shown ? undefined : true}
              className={cn('col-start-1 row-start-1', shown ? null : 'invisible')}
            >
              {t(key)}
            </span>
          ))}
        </span>
      </Button>
      {restart.said && !restart.paused ? (
        <Banner role="alert" status="error">
          <BannerTitle>{restart.said}</BannerTitle>
        </Banner>
      ) : null}
    </form>
  );
}

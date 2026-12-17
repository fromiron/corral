import type { HttpSseTransport } from '@corral/client';
import {
  REPLY_QUOTE_MAX_LENGTH,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
} from '@corral/contracts';
import { createTextAttachment, type RuntimeTransport, waitForProjection } from '@corral/core';
import {
  Badge,
  Button,
  fontWeights,
  MessageBody,
  SizeScope,
  Textarea,
} from '@corral/react/components';
import { X } from '@corral/react/icons';
import { type RefObject, useCallback, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { passageOf, ReplyBody } from '../../ReplySelection.tsx';
import { useCompositionKeys } from '../../useCompositionKeys.ts';
import { runCommand } from './commands.ts';
import { newCommandId } from './send.ts';

export interface AsideBasis {
  turns: number;
  throughRun: number | null;
}

type Asked = { question: string };
export type AsideState =
  | { phase: 'asking'; draft: string }
  | (Asked & { phase: 'waiting'; runId: string | null; stopFailed?: boolean })
  | (Asked & {
      phase: 'answered';
      runId: string;
      modelCallId: string;
      answer: string;
      basis: AsideBasis | null;
    })
  | (Asked & {
      phase: 'failed';
      runId: string | null;
      reason: 'refused' | 'ended' | 'unavailable';
      stopFailed?: boolean;
    });

type ExplainTransport = RuntimeTransport & Partial<Pick<HttpSseTransport, 'startExplain'>>;

function startedBasis(
  transport: RuntimeTransport,
  runId: string,
  runNumber: (runId: string) => number | null,
) {
  return new Promise<AsideBasis | null>((resolve) => {
    let done = false;
    let stop: (() => void) | undefined;
    const finish = (basis: AsideBasis | null) => {
      if (done) return;
      done = true;
      stop?.();
      resolve(basis);
    };
    stop = transport.subscribe(runId, 0, {
      onEvent: (event) => {
        if (event.type !== 'run.started') return;
        const conversation = event.payload.conversation;
        finish({
          turns: conversation?.turns.length ?? 0,
          throughRun: conversation ? runNumber(conversation.throughRunId) : null,
        });
      },
      onError: () => finish(null),
    });
    if (done) stop();
  });
}

export function useAside({
  sessionId,
  modelProfile,
  mode,
  runNumber,
}: {
  sessionId: string;
  modelProfile: string;
  mode: 'mock' | 'live';
  runNumber: (runId: string) => number | null;
}) {
  const services = useServices();
  const transport = services.transport as ExplainTransport;
  const available = services.mode === 'server' && typeof transport.startExplain === 'function';
  const [state, setState] = useState<AsideState | null>(null);
  const currentState = useRef<AsideState | null>(null);
  currentState.current = state;
  const putState = (
    next: AsideState | null | ((current: AsideState | null) => AsideState | null),
  ) => {
    const value = typeof next === 'function' ? next(currentState.current) : next;
    currentState.current = value;
    setState(value);
  };
  const attempt = useRef(0);
  const releaseEpoch = useRef(0);
  const active = useRef<string | null>(null);
  const cancelling = useRef(new Map<string, Promise<boolean>>());
  const queueDepth = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = (action: () => Promise<void>) => {
    const run = async () => {
      try {
        await action();
      } finally {
        queueDepth.current -= 1;
      }
    };
    if (queueDepth.current === 0) {
      queueDepth.current = 1;
      const next = run();
      queue.current = next;
      return next;
    }
    queueDepth.current += 1;
    const next = queue.current.then(run, run);
    queue.current = next;
    return next;
  };
  const cancelRun = (runId: string) => {
    const inFlight = cancelling.current.get(runId);
    if (inFlight) return inFlight;
    const pending = new Promise<boolean>((resolve) => {
      let calls = 0;
      let failed = false;
      runCommand(
        {
          services,
          newId: newCommandId,
          setError: () => {},
          onChange: () => {},
          onResult: (_runId, failure) => {
            calls += 1;
            failed = failure !== null;
          },
        },
        'cancel',
        runId,
      ).then(
        () => {
          const stopped = calls >= 2 && !failed;
          if (stopped && active.current === runId) active.current = null;
          resolve(stopped);
        },
        () => resolve(false),
      );
    }).finally(() => {
      if (cancelling.current.get(runId) === pending) cancelling.current.delete(runId);
    });
    cancelling.current.set(runId, pending);
    return pending;
  };
  const settle = (runId: string) => {
    if (active.current === runId) active.current = null;
  };
  const halt = async () => {
    const runId = active.current;
    if (!runId) return true;
    const stopped = await cancelRun(runId);
    if (!stopped)
      putState((current) =>
        current && (current.phase === 'waiting' || current.phase === 'failed')
          ? { ...current, stopFailed: true }
          : current,
      );
    return stopped;
  };
  const ask = async (question: string) => {
    const epoch = releaseEpoch.current;
    const inFlight = active.current ? cancelling.current.get(active.current) : undefined;
    if (inFlight && !(await inFlight)) return;
    if (epoch !== releaseEpoch.current) return;
    let started: { id: number; runId: string } | null = null;
    const asked = { question };
    await enqueue(async () => {
      if (epoch !== releaseEpoch.current) return;
      if (!(await halt())) return;
      if (epoch !== releaseEpoch.current) return;
      const id = ++attempt.current;
      putState({ phase: 'waiting', runId: null, ...asked });
      if (!transport.startExplain) {
        putState({ phase: 'failed', runId: null, reason: 'unavailable', ...asked });
        return;
      }
      try {
        const reply = await transport.startExplain({
          commandId: newCommandId(),
          sessionId,
          question,
          modelProfile,
          mode,
          aside: true,
        });
        const runId = reply.runId;
        if (id !== attempt.current) {
          if (runId) void cancelRun(runId);
          return;
        }
        if (!runId) {
          putState({ phase: 'failed', runId: null, reason: 'refused', ...asked });
          return;
        }
        active.current = runId;
        putState({ phase: 'waiting', runId, ...asked });
        started = { id, runId };
      } catch {
        if (id === attempt.current)
          putState({ phase: 'failed', runId: null, reason: 'unavailable', ...asked });
      }
    });
    if (!started) return;
    const { id, runId } = started as { id: number; runId: string };
    try {
      const [ended, basis] = await Promise.all([
        waitForProjection(transport, runId, (projection) =>
          TERMINAL_RUN_STATUSES.has(projection.status),
        ),
        startedBasis(transport, runId, runNumber),
      ]);
      settle(runId);
      if (id !== attempt.current) return;
      const modelCallId = Object.values(ended.executions)
        .flatMap((execution) => execution.modelCallIds)
        .at(-1);
      const output = ended.output?.artifactVersionIds[0];
      const answer =
        (await transport.getConversationTurn?.(runId))?.answer ??
        (output ? await transport.getArtifactText(runId, output) : null);
      if (id !== attempt.current) return;
      putState(
        ended.status === 'succeeded' && answer && modelCallId
          ? { phase: 'answered', runId, modelCallId, answer, basis, ...asked }
          : { phase: 'failed', runId, reason: 'ended', ...asked },
      );
    } catch {
      if (id === attempt.current)
        putState({ phase: 'failed', runId, reason: 'unavailable', ...asked });
    }
  };
  const stop = async () => {
    const epoch = releaseEpoch.current;
    const inFlight = active.current ? cancelling.current.get(active.current) : undefined;
    if (inFlight && !(await inFlight)) return;
    if (epoch !== releaseEpoch.current) return;
    await enqueue(async () => {
      if (epoch !== releaseEpoch.current) return;
      const current = currentState.current;
      if (current?.phase !== 'waiting') return;
      if (!(await halt())) return;
      if (epoch !== releaseEpoch.current) return;
      attempt.current += 1;
      putState({ phase: 'asking', draft: current.question });
    });
  };
  const close = async (onClosed?: () => void) => {
    const epoch = releaseEpoch.current;
    const inFlight = active.current ? cancelling.current.get(active.current) : undefined;
    if (inFlight && !(await inFlight)) return;
    if (epoch !== releaseEpoch.current) return;
    await enqueue(async () => {
      if (epoch !== releaseEpoch.current) return;
      if (!(await halt())) return;
      if (epoch !== releaseEpoch.current) return;
      attempt.current += 1;
      putState(null);
      onClosed?.();
    });
  };
  const open = async (question?: string) => {
    if (question?.trim()) return ask(question.trim());
    const epoch = releaseEpoch.current;
    const inFlight = active.current ? cancelling.current.get(active.current) : undefined;
    if (inFlight && !(await inFlight)) return;
    if (epoch !== releaseEpoch.current) return;
    await enqueue(async () => {
      if (epoch !== releaseEpoch.current) return;
      if (!(await halt())) return;
      if (epoch !== releaseEpoch.current) return;
      attempt.current += 1;
      putState({ phase: 'asking', draft: '' });
    });
  };
  const release = () => {
    releaseEpoch.current += 1;
    attempt.current += 1;
    if (active.current) void cancelRun(active.current);
    active.current = null;
  };
  return { available, state, setState: putState, open, ask, stop, close, release };
}

export type Aside = ReturnType<typeof useAside>;

export function AsideCard({
  aside,
  modelLabel,
  inputRef,
  onCite,
}: {
  aside: Aside;
  modelLabel: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onCite: (attachment: TextAttachment) => boolean;
}) {
  const t = useTranslations('Aside');
  const [citeFailed, setCiteFailed] = useState(false);
  const composition = useCompositionKeys();
  const focusOnOpen = useCallback((node: HTMLTextAreaElement | null) => node?.focus(), []);
  const { state } = aside;
  if (!state) return null;
  const close = () => {
    const origin = document.activeElement;
    void aside.close(() => {
      if (document.activeElement === origin) inputRef.current?.focus();
    });
  };
  const cite = () => {
    if (state.phase !== 'answered') return;
    const passage = passageOf(window.getSelection());
    const source =
      passage &&
      passage.source.runId === state.runId &&
      passage.source.modelCallId === state.modelCallId &&
      passage.text.length <= REPLY_QUOTE_MAX_LENGTH
        ? { text: passage.text, provenance: passage.source }
        : {
            text: state.answer.slice(0, REPLY_QUOTE_MAX_LENGTH),
            provenance: {
              kind: 'reply' as const,
              runId: state.runId,
              modelCallId: state.modelCallId,
              start: 0,
              end: Math.min(state.answer.length, REPLY_QUOTE_MAX_LENGTH),
              prefix: '',
              suffix: '',
            },
          };
    const added = onCite(
      createTextAttachment('quote.txt', 'text/plain', source.text, source.provenance),
    );
    setCiteFailed(!added);
    if (added) inputRef.current?.focus();
  };
  return (
    <SizeScope size="compact">
      <section
        data-slot="composer-aside"
        aria-label={t('title')}
        className="mx-1.5 mb-1 flex min-w-0 flex-col gap-2 rounded-lg border border-dashed border-border px-3 py-2"
      >
        <header className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
                {t('title')}
              </p>
              <Badge className="shrink-0">{t('readOnly')}</Badge>
            </div>
            <p className="flex min-w-0 items-baseline gap-2 text-micro text-muted-foreground">
              <span className="min-w-0 flex-1">{t('unrecorded')}</span>
              <span className="max-w-[50%] shrink-0 truncate" title={modelLabel}>
                {modelLabel}
              </span>
            </p>
          </div>
          <Button variant="ghost" size="icon" aria-label={t('close')} onClick={close}>
            <X />
          </Button>
        </header>
        {state.phase === 'asking' ? (
          <form
            className="flex min-w-0 flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (state.draft.trim()) void aside.ask(state.draft.trim());
            }}
          >
            <Textarea
              ref={focusOnOpen}
              aria-label={t('question')}
              placeholder={t('placeholder')}
              value={state.draft}
              maxLength={12_000}
              rows={2}
              onChange={(event) => aside.setState({ phase: 'asking', draft: event.target.value })}
              onFocus={composition.end}
              onCompositionStart={composition.start}
              onCompositionEnd={composition.end}
              onKeyDown={(event) => {
                if (composition.owns(event)) return;
                if (event.key !== 'Escape' && (event.key !== 'Enter' || event.shiftKey)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat) return;
                if (event.key === 'Escape') close();
                else event.currentTarget.form?.requestSubmit();
              }}
            />
            <div className="flex justify-end">
              <Button type="submit" disabled={!state.draft.trim()}>
                {t('ask')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
              {state.question}
            </p>
            {state.phase === 'waiting' ? (
              <div className="flex items-center justify-between gap-2">
                <p role="status" className="text-caption text-muted-foreground">
                  {t('waiting')}
                </p>
                <Button variant="ghost" onClick={() => void aside.stop()}>
                  {t('stop')}
                </Button>
              </div>
            ) : state.phase === 'failed' ? (
              <div className="flex items-center justify-between gap-2">
                <p role="alert" className="text-caption text-warning">
                  {t(`failed.${state.reason}`)}
                </p>
                <Button variant="ghost" onClick={() => void aside.ask(state.question)}>
                  {t('retry')}
                </Button>
              </div>
            ) : (
              <>
                <div className="max-h-60 min-w-0 overflow-y-auto text-foreground">
                  <ReplyBody runId={state.runId} modelCallId={state.modelCallId}>
                    <MessageBody text={state.answer} markdown copy={false} />
                  </ReplyBody>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 text-micro text-muted-foreground">
                    {state.basis?.throughRun
                      ? t('basis', { turns: state.basis.turns, run: state.basis.throughRun })
                      : state.basis?.turns === 0
                        ? t('basisNone')
                        : null}
                  </p>
                  <Button variant="ghost" onClick={() => void aside.open()}>
                    {t('again')}
                  </Button>
                  <Button variant="tertiary" onClick={cite}>
                    {t('cite')}
                  </Button>
                </div>
                {citeFailed ? (
                  <p role="alert" className="text-caption text-warning">
                    {t('citeFull')}
                  </p>
                ) : null}
              </>
            )}
            {(state.phase === 'waiting' || state.phase === 'failed') && state.stopFailed ? (
              <p role="alert" className="text-caption text-warning">
                {t('stopFailed')}
              </p>
            ) : null}
          </>
        )}
      </section>
    </SizeScope>
  );
}

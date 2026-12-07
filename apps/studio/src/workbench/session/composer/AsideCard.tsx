import type { HttpSseTransport } from '@corral/client';
import {
  REPLY_QUOTE_MAX_LENGTH,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
} from '@corral/contracts';
import { createTextAttachment, type RuntimeTransport, waitForProjection } from '@corral/core';
import { Button, fontWeights, MessageBody, Textarea } from '@corral/react/components';
import { X } from '@corral/react/icons';
import { type RefObject, useCallback, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { passageOf, ReplyBody } from '../../ReplySelection.tsx';
import { runCommand } from './commands.ts';
import { newCommandId } from './send.ts';

export interface AsideBasis {
  turns: number;
  throughRun: number | null;
}

type Asked = { question: string; basis: AsideBasis };
export type AsideState =
  | { phase: 'asking'; draft: string }
  | (Asked & { phase: 'waiting'; runId: string | null })
  | (Asked & { phase: 'answered'; runId: string; modelCallId: string; answer: string })
  | (Asked & {
      phase: 'failed';
      runId: string | null;
      reason: 'refused' | 'ended' | 'unavailable';
    });

type ExplainTransport = RuntimeTransport & Partial<Pick<HttpSseTransport, 'startExplain'>>;

export function useAside({
  sessionId,
  modelProfile,
  mode,
  basis,
}: {
  sessionId: string;
  modelProfile: string;
  mode: 'mock' | 'live';
  basis: () => AsideBasis;
}) {
  const services = useServices();
  const transport = services.transport as ExplainTransport;
  const available = services.mode === 'server' && typeof transport.startExplain === 'function';
  const [state, setState] = useState<AsideState | null>(null);
  const attempt = useRef(0);
  const cancelRun = (runId: string) =>
    void runCommand(
      {
        services,
        newId: newCommandId,
        setError: () => {},
        onChange: () => {},
        onResult: () => {},
      },
      'cancel',
      runId,
    );
  const ask = async (question: string) => {
    const id = ++attempt.current;
    const asked = { question, basis: basis() };
    setState({ phase: 'waiting', runId: null, ...asked });
    if (!transport.startExplain) {
      setState({ phase: 'failed', runId: null, reason: 'unavailable', ...asked });
      return;
    }
    try {
      const started = await transport.startExplain({
        commandId: newCommandId(),
        sessionId,
        question,
        modelProfile,
        mode,
        aside: true,
      });
      const runId = started.runId;
      if (id !== attempt.current) {
        if (runId) cancelRun(runId);
        return;
      }
      if (!runId) {
        setState({ phase: 'failed', runId: null, reason: 'refused', ...asked });
        return;
      }
      setState({ phase: 'waiting', runId, ...asked });
      const ended = await waitForProjection(transport, runId, (projection) =>
        TERMINAL_RUN_STATUSES.has(projection.status),
      );
      if (id !== attempt.current) return;
      const modelCallId = Object.values(ended.executions)
        .flatMap((execution) => execution.modelCallIds)
        .at(-1);
      const output = ended.output?.artifactVersionIds[0];
      const answer =
        (await transport.getConversationTurn?.(runId))?.answer ??
        (output ? await transport.getArtifactText(runId, output) : null);
      if (id !== attempt.current) return;
      setState(
        ended.status === 'succeeded' && answer && modelCallId
          ? { phase: 'answered', runId, modelCallId, answer, ...asked }
          : { phase: 'failed', runId, reason: 'ended', ...asked },
      );
    } catch {
      if (id === attempt.current)
        setState({ phase: 'failed', runId: null, reason: 'unavailable', ...asked });
    }
  };
  const stop = () => {
    if (state?.phase !== 'waiting') return;
    attempt.current += 1;
    if (state.runId) cancelRun(state.runId);
    setState({ phase: 'asking', draft: state.question });
  };
  const close = () => {
    attempt.current += 1;
    if (state?.phase === 'waiting' && state.runId) cancelRun(state.runId);
    setState(null);
  };
  const open = (question?: string) => {
    if (question?.trim()) void ask(question.trim());
    else setState({ phase: 'asking', draft: '' });
  };
  return { available, state, setState, open, ask, stop, close };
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
  const focusOnOpen = useCallback((node: HTMLTextAreaElement | null) => node?.focus(), []);
  const { state } = aside;
  if (!state) return null;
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
    <section
      data-slot="composer-aside"
      aria-label={t('title')}
      className="mx-1.5 mb-1 flex min-w-0 flex-col gap-2 rounded-lg fill-group px-3 py-2"
    >
      <header className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t('title')}
          </p>
          <p className="truncate text-micro text-muted-foreground">
            {t('readOnly')} · {modelLabel}
          </p>
        </div>
        <Button variant="ghost" size="icon" aria-label={t('close')} onClick={aside.close}>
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
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
              if (event.key === 'Escape') aside.close();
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
              <Button variant="ghost" onClick={aside.stop}>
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
              <div className="max-h-60 min-w-0 overflow-y-auto">
                <ReplyBody runId={state.runId} modelCallId={state.modelCallId}>
                  <MessageBody text={state.answer} markdown size="chat" copy={false} />
                </ReplyBody>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-micro text-muted-foreground">
                  {state.basis.throughRun
                    ? t('basis', { turns: state.basis.turns, run: state.basis.throughRun })
                    : t('basisNone')}
                </p>
                <Button variant="ghost" onClick={() => aside.open()}>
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
        </>
      )}
    </section>
  );
}

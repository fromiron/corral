import { RestCorralRepository } from '@corral/client';
import type { MeetingView } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import { useEffect, useRef, useState } from 'react';
import { useViewingConversation } from './useConversationSignals.ts';
import { useServerApi } from './useServerApi.ts';

export interface PromptSuggestion {
  id: string;
  text: string;
}

type Conversation = { session: WorkSession; runs: RunSummary[]; runsListed: boolean };
type Source = Conversation | { view: MeetingView };
const MAX_LENGTH = 120;
const RECENT = 24;

function completes(text: string | null, prefix: string): text is string {
  return (
    !!text &&
    text.length > prefix.length &&
    text.length <= MAX_LENGTH &&
    text.startsWith(prefix) &&
    /^[\p{L}\p{M}\p{N} ,.?!…。？！’'-]+$/u.test(text) &&
    !/\d{5}|\S{24}|password|secret|token|api key|비밀번호|인증번호|토큰/iu.test(text)
  );
}

function completedRun({ session, runs, runsListed }: Conversation) {
  if (!runsListed) return undefined;
  const latest = runs.at(-1);
  if (
    !latest ||
    session.archivedAt ||
    latest.status !== 'succeeded' ||
    latest.aside ||
    latest.hasPendingInteractions ||
    (latest.sessionId && latest.sessionId !== session.sessionId)
  )
    return null;
  const entry = session.entries.at(-1);
  if (!entry?.runId || (entry.state !== 'started' && entry.state !== 'sent')) return null;
  if (
    entry.runId !== latest.runId &&
    (latest.round === 1 ||
      !runs.some((run) => run.runId === entry.runId && run.requestId === latest.requestId))
  )
    return null;
  return latest.runId;
}

function completedRound(view: MeetingView) {
  const latest = view.rounds.at(-1);
  if (
    !latest ||
    latest.stoppedAt ||
    view.queued ||
    latest.active ||
    !latest.answers.some((answer) => answer.status === 'answered') ||
    latest.answers.some((answer) => answer.status === 'waiting' || answer.status === 'running')
  )
    return null;
  return latest.roundId;
}

function fromHistory(source: Source, turn: string, prefix: string): PromptSuggestion | null {
  if (prefix.length >= MAX_LENGTH || prefix.trim().length < 2) return null;
  if ('view' in source) {
    const match = source.view.rounds
      .slice(-RECENT)
      .findLast(
        (round) =>
          !round.stoppedAt &&
          !round.attachments?.length &&
          !round.images?.length &&
          !round.workResult &&
          round.selection?.reason !== 'request_minutes' &&
          completes(round.message, prefix),
      );
    return match?.message ? { id: `${turn}:${match.roundId}`, text: match.message } : null;
  }
  const match = source.session.entries
    .slice(-RECENT)
    .findLast(
      (item) =>
        item.state === 'started' &&
        !item.answerLayout &&
        !item.meetingHandoff &&
        !item.attachments?.length &&
        !item.images?.length &&
        !item.references?.length &&
        completes(item.text, prefix),
    );
  return match ? { id: `${turn}:${match.entryId}`, text: match.text } : null;
}

export function usePromptSuggestion(
  source: Source,
  options: {
    text: string;
    available: boolean;
    predict: boolean;
  },
): PromptSuggestion | null {
  const { text, available, predict } = options;
  const api = useServerApi(RestCorralRepository);
  const viewing = useViewingConversation();
  const kind = 'view' in source ? 'round' : 'run';
  const sessionId = 'view' in source ? source.view.sessionId : source.session.sessionId;
  const id = 'view' in source ? completedRound(source.view) : completedRun(source);
  const empty = available && text === '';
  const observed = useRef<{ sessionId: string; last: string | null } | null>(null);
  const [prediction, setPrediction] = useState<PromptSuggestion | null>(null);

  useEffect(() => {
    if (!api || !predict) {
      observed.current = null;
      setPrediction(null);
      return;
    }
    if (id === undefined) return;
    if (observed.current?.sessionId !== sessionId) {
      observed.current = { sessionId, last: id };
      setPrediction(null);
      return;
    }
    if (!id || !viewing || !empty || observed.current.last === id) return;
    observed.current.last = id;
    const controller = new AbortController();
    void api.promptSuggestion(sessionId, { kind, id }, controller.signal).then(
      ({ text }) => {
        if (text && !controller.signal.aborted) setPrediction({ id, text });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, predict, sessionId, kind, id, viewing, empty]);

  if (!id || !available) return null;
  if (text) return fromHistory(source, id, text);
  return predict && prediction?.id === id ? prediction : null;
}

import type { SessionEntry } from '@corral/core';
import { type SetStateAction, useState } from 'react';
import { createStore, useStore } from 'zustand';
import { type PendingStart, pendingSessionCommands, type Refusal } from './send.ts';

interface SubmissionState {
  busy: boolean;
  starting: boolean | 'cancelling';
  confirmingMessage: boolean;
  acceptedRunId: string | null;
  edited: SessionEntry | null;
  refusal: Refusal | null;
  notice: string | null;
  error: string | null;
  noticeRunId: string | null;
}

const active = new Map<string, ReturnType<typeof createSubmission>>();

function createSubmission(sessionId: string) {
  const state = createStore<SubmissionState>(() => ({
    busy: false,
    starting: false,
    confirmingMessage: false,
    acceptedRunId: null,
    edited: null,
    refusal: null,
    notice: null,
    error: null,
    noticeRunId: null,
  }));
  const submission = {
    state,
    pending: { current: pendingSessionCommands.get(sessionId) ?? null },
    pendingStart: { current: null as PendingStart | null },
    sending: { current: false },
    setSending: (busy: boolean, confirmingMessage = false) =>
      state.setState({ busy, confirmingMessage }),
    setAcceptedRun: (acceptedRunId: string | null) => state.setState({ acceptedRunId }),
    stageEdit: (edited: SessionEntry) => state.setState({ edited }),
    consumeEdit: (entry: SessionEntry) => {
      if (state.getState().edited !== entry) return false;
      state.setState({ edited: null });
      return true;
    },
    setStarting: (starting: SubmissionState['starting']) => state.setState({ starting }),
    setError: (error: string | null) => state.setState({ error }),
    clearFeedback: () => state.setState({ error: null, notice: null, noticeRunId: null }),
    setNotice: (notice: string | null, noticeRunId: string | null = null) =>
      state.setState({ notice, noticeRunId }),
    setRefusal: (next: SetStateAction<Refusal | null>) =>
      state.setState(({ refusal }) => ({
        refusal: typeof next === 'function' ? next(refusal) : next,
      })),
  };
  state.subscribe(({ busy, starting, refusal, edited, notice, error }) => {
    if (busy || starting || edited || notice || error || refusal?.network || refusal?.withdrawal)
      active.set(sessionId, submission);
    else if (active.get(sessionId) === submission) active.delete(sessionId);
  });
  return submission;
}

export function useSubmission(sessionId: string) {
  const [submission] = useState(() => active.get(sessionId) ?? createSubmission(sessionId));
  return { ...submission, ...useStore(submission.state) };
}

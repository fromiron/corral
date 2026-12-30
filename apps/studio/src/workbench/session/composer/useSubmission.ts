import type { SessionEntry, SessionLocation, WorkSession } from '@corral/core';
import { type SetStateAction, useMemo, useState } from 'react';
import { createStore, useStore } from 'zustand';
import { createPendingSessionCommands } from '../../../pendingCommands.ts';
import type { StudioServices } from '../../../services.tsx';
import type { QueueLimitError } from './queue.ts';
import { submissionRecovery } from './recovery.ts';
import type { ComposerSend, PendingStart, Refusal } from './send.ts';

interface SubmissionState {
  busy: boolean;
  starting: boolean | 'cancelling';
  confirmingMessage: boolean;
  acceptedRunId: string | null;
  edited: SessionEntry | null;
  editError: string | null;
  refusal: Refusal | null;
  notice: string | { refusal: string } | null;
  error: string | QueueLimitError | null;
  noticeRunId: string | null;
}

const active = new Map<string, ReturnType<typeof createSubmission>>();

function createSubmission(sessionId: string, recovery: ReturnType<typeof submissionRecovery>) {
  const restored = recovery.read();
  const commands = createPendingSessionCommands<ComposerSend>();
  if (restored) commands.set(sessionId, restored);
  const state = createStore<SubmissionState>(() => ({
    busy: false,
    starting: false,
    confirmingMessage: false,
    acceptedRunId: null,
    edited: null,
    editError: null,
    refusal: restored?.retry?.withdrawal
      ? { message: '', withdrawal: true }
      : restored
        ? { message: '', network: true }
        : null,
    notice: null,
    error: null,
    noticeRunId: null,
  }));
  const submission = {
    state,
    pending: { current: restored },
    remember: recovery.remember,
    store: {
      ...commands,
      delete(id: string) {
        const removed = commands.delete(id);
        if (removed) recovery.clear();
        return removed;
      },
    },
    pendingStart: { current: null as PendingStart | null },
    sending: { current: false },
    setSending: (busy: boolean, confirmingMessage = false) =>
      state.setState({ busy, confirmingMessage }),
    setAcceptedRun: (acceptedRunId: string | null) => state.setState({ acceptedRunId }),
    rememberEdit: recovery.rememberEdit,
    readEdit: recovery.readEdit,
    stageEdit: (edited: SessionEntry) => state.setState({ edited, error: null }),
    consumeEdit: (entry: SessionEntry, apply: (entry: SessionEntry) => string | null) => {
      if (state.getState().edited !== entry) return false;
      const editError = apply(entry);
      if (editError) {
        state.setState({ editError });
        return false;
      }
      recovery.rememberEdit(null);
      state.setState({ edited: null, editError: null });
      return true;
    },
    setStarting: (starting: SubmissionState['starting']) => state.setState({ starting }),
    setError: (error: SubmissionState['error']) => state.setState({ error }),
    clearFeedback: () =>
      state.setState({ error: null, editError: null, notice: null, noticeRunId: null }),
    setNotice: (notice: SubmissionState['notice'], noticeRunId: string | null = null) =>
      state.setState({ notice, noticeRunId }),
    setRefusal: (next: SetStateAction<Refusal | null>) =>
      state.setState(({ refusal }) => ({
        refusal: typeof next === 'function' ? next(refusal) : next,
      })),
  };
  state.subscribe(({ busy, starting, refusal, edited, notice, error }) => {
    if (
      busy ||
      starting ||
      edited ||
      notice ||
      error ||
      refusal?.network ||
      refusal?.withdrawal ||
      submission.pending.current
    )
      active.set(recovery.scope, submission);
    else if (active.get(recovery.scope) === submission) active.delete(recovery.scope);
  });
  return submission;
}

export function forgetSubmissions(session: SessionLocation, workspaceId?: string) {
  for (const live of [true, false]) {
    const recovery = submissionRecovery(session, {
      mode: 'server',
      live,
      ...(workspaceId ? { workspaceId } : {}),
    });
    active.delete(recovery.scope);
    recovery.clear();
    recovery.rememberEdit(null);
  }
}

export function useSubmission(session: WorkSession, services: StudioServices) {
  const [submission] = useState(() => {
    const recovery = submissionRecovery(session, services);
    return active.get(recovery.scope) ?? createSubmission(session.sessionId, recovery);
  });
  const state = useStore(submission.state);
  const recoveredEdit = useMemo(
    () => (state.edited || state.busy ? null : submission.readEdit(session.entries)),
    [state.edited, state.busy, submission, session.entries],
  );
  return { ...submission, ...state, recoveredEdit };
}

import {
  ContentHash,
  canonicalJson,
  Identifier,
  type MeetingRoundRequest,
  type MeetingView,
} from '@corral/contracts';
import { type MeetingResult, sha256Hex } from '@corral/core';
import { type RefObject, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { z } from 'zod';
import { newCommandId } from '../../../sessionActions.ts';
import { clearSentComposerDraft, composerDraftStamp } from '../../sessionDraft.ts';

const snapshot = z.strictObject({
  commandId: Identifier,
  digest: ContentHash,
  stamp: z.string().nullable(),
});
type Message = z.infer<typeof snapshot>;
type Pending = Message & {
  revision?: number;
  volatile?: boolean;
  phase: 'checking' | 'unknown' | 'missing' | 'retry';
};

function read(key: string | null): Message | null {
  if (!key) return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? snapshot.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function forget(key: string | null, commandId: string) {
  if (!key || read(key)?.commandId !== commandId) return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {}
}

function remember(key: string | null, message: Message) {
  if (!key) return true;
  try {
    window.sessionStorage.setItem(key, JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

export function received(view: MeetingView, commandId: string, mode: 'mock' | 'live') {
  return (
    (view.queued?.commandId === commandId && view.queued.mode === mode) ||
    view.rounds.some(
      (round) =>
        round.commandId === commandId &&
        round.message !== null &&
        (!round.mode || round.mode === mode),
    )
  );
}

export type MeetingMessage = Omit<Extract<MeetingRoundRequest, { kind: 'message' }>, 'commandId'>;
const digest = (request: MeetingMessage) => sha256Hex(canonicalJson(request));

export function useMeetingRecovery({
  scope,
  view,
  request,
  draftRevision,
  checkReceipt,
}: {
  scope: string | null;
  view: MeetingView;
  request: MeetingMessage;
  draftRevision: RefObject<number>;
  checkReceipt(): Promise<MeetingView | null>;
}) {
  const { sessionId } = view;
  const { mode } = request;
  const key = scope && `corral:meeting-message:v1:${scope}`;
  const [pending, setPending] = useState<Pending | null>(() => {
    const message = read(key);
    return message && { ...message, phase: 'checking' };
  });
  const [confirmed, setConfirmed] = useState(false);
  const edited = useMemo(() => !!pending && pending.digest !== digest(request), [pending, request]);
  const recorded = !!pending && received(view, pending.commandId, mode);
  const accept = useEffectEvent((message: Pending) => {
    const revision = draftRevision.current;
    const original =
      message.revision !== undefined
        ? message.revision === revision
        : message.stamp && message.stamp === composerDraftStamp(sessionId, revision);
    if (original && !edited) clearSentComposerDraft(sessionId, revision);
    forget(key, message.commandId);
    setPending(null);
    setConfirmed(true);
  });
  useEffect(() => {
    if (!pending) return;
    if (recorded) {
      accept(pending);
      return;
    }
    if (pending.phase !== 'checking') return;
    let current = true;
    void checkReceipt().then((next) => {
      if (!current) return;
      if (!next || next.sessionId !== sessionId) setPending({ ...pending, phase: 'unknown' });
      else if (received(next, pending.commandId, mode)) accept(pending);
      else setPending({ ...pending, phase: 'missing' });
    });
    return () => {
      current = false;
    };
  }, [pending, recorded, checkReceipt, mode, sessionId]);

  const check = () => {
    if (pending) setPending({ ...pending, phase: 'checking' });
  };
  const begin = () => {
    const revision = draftRevision.current;
    const message = {
      commandId: pending && !edited ? pending.commandId : newCommandId(),
      digest: digest(request),
      stamp: composerDraftStamp(sessionId, revision),
    };
    const volatile = !remember(key, message);
    if (volatile && pending && edited) forget(key, pending.commandId);
    setPending(null);
    setConfirmed(false);
    return { ...message, revision, volatile };
  };
  const finish = (message: ReturnType<typeof begin>, result: MeetingResult | null) => {
    if (result) forget(key, message.commandId);
    if (result?.ok) {
      if (pending?.phase === 'missing' && pending.commandId === message.commandId)
        setConfirmed(true);
      clearSentComposerDraft(sessionId, message.revision);
    } else setPending({ ...message, phase: !result && key ? 'checking' : 'retry' });
  };
  return {
    begin,
    finish,
    check,
    edited,
    confirmed,
    notice: pending?.phase === 'retry' ? null : pending,
  };
}

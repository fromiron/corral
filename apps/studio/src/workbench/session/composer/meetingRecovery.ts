import { ContentHash, Identifier, type MeetingView } from '@corral/contracts';
import { type MeetingResult, sha256Hex } from '@corral/core';
import { type RefObject, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { z } from 'zod';
import { newCommandId } from '../../../sessionActions.ts';
import {
  type ComposerDraft,
  clearSentComposerDraft,
  composerDraftStamp,
  serializeComposerDraft,
} from '../../sessionDraft.ts';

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

function received(view: MeetingView, commandId: string, mode: 'mock' | 'live') {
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

const digest = (draft: ComposerDraft) => sha256Hex(serializeComposerDraft(draft) ?? '');

export function useMeetingRecovery({
  scope,
  mode,
  view,
  draft,
  draftRevision,
  checkReceipt,
}: {
  scope: string | null;
  mode: 'mock' | 'live';
  view: MeetingView;
  draft: ComposerDraft;
  draftRevision: RefObject<number>;
  checkReceipt(): Promise<MeetingView | null>;
}) {
  const { sessionId } = view;
  const key = scope && `corral:meeting-message:v1:${scope}`;
  const [pending, setPending] = useState<Pending | null>(() => {
    const message = read(key);
    return message && { ...message, phase: 'checking' };
  });
  const [confirmed, setConfirmed] = useState(false);
  const edited = useMemo(() => !!pending && pending.digest !== digest(draft), [pending, draft]);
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
      digest: digest(draft),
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

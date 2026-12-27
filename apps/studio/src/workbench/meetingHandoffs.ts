import type { MeetingHandoffReceipt } from '@corral/contracts';
import { failureSentence, useFailureText } from '@corral/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import type { HandoffAction } from './HandoffRow.tsx';
import { sessionRunMode } from './modelChoice.ts';
import { watchRefresh } from './refresh.ts';
import { readComposerDraft, serializeComposerDraft } from './sessionDraft.ts';

const changed = 'corral:meeting-handoffs-changed';
export const refreshHandoffs = () => window.dispatchEvent(new Event(changed));

export function hasUnsentInput(sessionId: string) {
  try {
    void window.localStorage.length;
    return serializeComposerDraft(readComposerDraft(sessionId)) !== null;
  } catch {
    return true;
  }
}

export type MeetingHandoffs = ReturnType<typeof useMeetingHandoffs>;

export function useMeetingHandoffs(sessionId: string, onRediscuss?: () => Promise<void>) {
  const services = useServices();
  const api = services.meetingHandoffs;
  const t = useTranslations('MeetingsHandoff');
  const failureText = useFailureText();
  const [read, setRead] = useState<{ sessionId: string; receipts: MeetingHandoffReceipt[] }>({
    sessionId,
    receipts: [],
  });
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const commands = useRef(new Map<string, { commandId: string; targetHasDraft: boolean }>());
  useEffect(() => {
    if (!api) return;
    return watchRefresh(
      async (current) => {
        try {
          const { handoffs: receipts } = await api.list(sessionId);
          if (!current()) return;
          setRead((before) => {
            const next = { sessionId, receipts };
            return JSON.stringify(before) === JSON.stringify(next) ? before : next;
          });
          setReadError('');
          setFailed(false);
        } catch (failure) {
          if (!current()) return;
          setReadError(failureSentence(failure) === 'session' ? '' : failureText(failure));
          setFailed(true);
        }
      },
      3000,
      [changed],
    ).dispose;
  }, [api, sessionId, failureText]);
  const act = async (receipt: MeetingHandoffReceipt, action: HandoffAction, askedId?: string) => {
    if (!api || busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'cancel') await api.cancel(receipt.sourceSessionId, receipt.commandId);
      else {
        const key = `${action}:${receipt.commandId}:${askedId ?? ''}`;
        const command = commands.current.get(key) ?? {
          commandId: newCommandId(),
          targetHasDraft: hasUnsentInput(receipt.targetSessionId),
        };
        commands.current.set(key, command);
        if (action === 'start') {
          const found = await api.receipt(receipt.sourceSessionId, receipt.commandId);
          if (found.handoff && ['drafted', 'starting', 'uncertain'].includes(found.handoff.state)) {
            if (!command.targetHasDraft && hasUnsentInput(receipt.targetSessionId)) {
              setError(t('draftChanged'));
              return;
            }
            const next = await api.start(receipt.sourceSessionId, receipt.commandId, command);
            refreshHandoffs();
            if (['starting', 'uncertain'].includes(next.handoff.state)) return;
          }
        } else {
          const result = await api.rediscuss(receipt.sourceSessionId, receipt.commandId, {
            commandId: command.commandId,
            mode: sessionRunMode(services.mode, services.live),
            ...(askedId
              ? { ask: { participantId: askedId, question: t('askQuestion') } }
              : { question: t('resultQuestion') }),
          });
          if (!result.ok) {
            setError(result.message);
            return;
          }
          await onRediscuss?.();
        }
        commands.current.delete(key);
      }
      refreshHandoffs();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return {
    available: Boolean(api),
    receipts: read.sessionId === sessionId ? read.receipts : [],
    failed,
    readError,
    error,
    busy,
    act,
  };
}

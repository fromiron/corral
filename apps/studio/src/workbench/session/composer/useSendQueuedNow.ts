import { ApiError } from '@corral/client';
import type { Receipt } from '@corral/contracts';
import type { SessionEntry, WorkSession } from '@corral/core';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { newCommandId } from '../../../sessionActions.ts';
import { useQueueSteering } from '../../queueSteeringData.ts';

export function useSendQueuedNow(
  session: WorkSession,
  runId: string | null,
  target: { executionId: string; attemptNo: number } | null,
  refresh: () => void,
  notice: (message: string | null) => void,
) {
  const api = useQueueSteering(runId ?? '');
  const t = useTranslations('Sessions');
  const held = useRef(new Map<string, string>());
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  function available(entry: SessionEntry) {
    return Boolean(
      runId &&
        target &&
        entry.state === 'queued' &&
        session.queueSteeringOffers?.[entry.entryId]?.reason === null,
    );
  }
  async function send(entry: SessionEntry) {
    const offer = session.queueSteeringOffers?.[entry.entryId];
    if (!runId || !target || !offer || !available(entry) || pending.current) return;
    const payload = {
      entryId: entry.entryId,
      expectedEntryRevision: offer.entryRevision,
      targetExecutionId: target.executionId,
      attemptNo: target.attemptNo,
    };
    const key = JSON.stringify([runId, payload]);
    const commandId = held.current.get(key) ?? newCommandId();
    held.current.set(key, commandId);
    pending.current = true;
    setBusy(true);
    notice(null);
    const refuse = (code?: string) => {
      const stale =
        code !== undefined &&
        ['REVISION_CONFLICT', 'TARGET_TERMINAL', 'TARGET_NOT_FOUND', 'CAPABILITY_DENIED'].includes(
          code,
        );
      if (stale) held.current.delete(key);
      notice(t(stale ? 'queueSendStale' : 'queueSendFailed'));
    };
    try {
      let receipt: Receipt | null;
      try {
        receipt = await api.send(commandId, payload);
      } catch (failure) {
        if (
          failure instanceof ApiError &&
          !['STORAGE_UNAVAILABLE', 'REQUEST_OUTCOME_UNKNOWN', 'UNKNOWN'].includes(failure.code)
        )
          throw failure;
        receipt = await api.receipt(commandId);
        if (!receipt) throw failure;
      }
      if (receipt.error || receipt.status === 'rejected') refuse(receipt.error?.code);
    } catch (failure) {
      refuse(failure instanceof ApiError ? failure.code : undefined);
    } finally {
      pending.current = false;
      setBusy(false);
      refresh();
    }
  }
  return { available, send, busy };
}

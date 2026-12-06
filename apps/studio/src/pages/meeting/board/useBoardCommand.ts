import type { MeetingBoardAction, MeetingBoardRequest } from '@corral/contracts';
import { useRef, useState } from 'react';
import { useServices } from '../../../services.tsx';
import { newCommandId } from '../../../sessionActions.ts';

export function useBoardCommand(
  sessionId: string,
  revision: number,
  onChanged: () => Promise<void>,
) {
  const { meetings } = useServices();
  const pending = useRef<{ key: string; request: MeetingBoardRequest } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (action: MeetingBoardAction) => {
    if (!meetings.board) return false;
    const key = JSON.stringify(action);
    setBusy(true);
    setError('');
    try {
      if (pending.current?.key !== key) {
        const current = await meetings.view(sessionId);
        pending.current = {
          key,
          request: {
            commandId: newCommandId(),
            expectedRevision: current?.revision ?? revision,
            action,
          },
        };
      }
      const result = await meetings.board(sessionId, pending.current.request);
      pending.current = null;
      if (!result.ok) setError(result.message);
      return result.ok;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setBusy(false);
      await onChanged();
    }
  };
  const run = async (actions: readonly MeetingBoardAction[]) => {
    for (const action of actions) if (!(await send(action))) return false;
    return true;
  };
  return { available: Boolean(meetings.board), busy, error, send, run };
}

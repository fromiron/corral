import type { SteerQueuedEntryCommand } from '@corral/contracts';
import { useMemo } from 'react';
import { useServices } from '../services.tsx';

export function useQueueSteering(runId: string) {
  const { transport } = useServices();
  return useMemo(
    () => ({
      send: (commandId: string, payload: SteerQueuedEntryCommand['payload']) =>
        transport.sendCommand({
          schemaVersion: '0.1',
          commandId,
          runId,
          type: 'steer_queued_entry',
          payload,
        }),
      receipt: (commandId: string) => transport.getReceipt(runId, commandId),
    }),
    [transport, runId],
  );
}

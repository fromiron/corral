import type { AgentStartInput } from '@corral/contracts';
import type { RuntimeTransport } from '@corral/core';

// Not awaited: the pause is acknowledged at the boundary after this request, which has yet to
// run, so awaiting it here would wait on itself (features/canvas.md, the demo guide).
export function guidePause(send: RuntimeTransport['sendCommand']) {
  let armed = false;
  return {
    arm(value: boolean) {
      armed = value;
    },
    beforeReply(input: AgentStartInput) {
      if (!armed || input.nodeId !== 'write' || (input.round ?? 0) < 2) return;
      armed = false;
      void send({
        schemaVersion: '0.1',
        commandId: `guide_pause_${input.runId}`,
        runId: input.runId,
        type: 'pause',
        payload: { scope: 'run' },
      }).catch(() => undefined);
    },
  };
}

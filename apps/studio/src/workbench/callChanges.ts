import type { RunEvidence } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { fileChangeCount } from './widgets/selectors.ts';

type ToolCalls = RunProjection['toolCalls'];

export function callChanges(
  call: ToolCalls[string] | undefined,
  evidence: RunEvidence | null,
): number {
  if (!call) return 0;
  const written = fileChangeCount([call]);
  if (written || !call.effectId) return written;
  return (
    evidence?.commands.find((command) => command.effectId === call.effectId)?.changedFiles ?? 0
  );
}

export function commandCall(
  calls: ToolCalls,
  command: RunEvidence['commands'][number],
): string | undefined {
  if (!command.effectId) return undefined;
  return Object.values(calls).find((call) => call.effectId === command.effectId)?.toolCallId;
}

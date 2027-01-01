import type { EvidenceToolAction, RunEvent, RunEvidence } from '@corral/contracts';
import type { RunProjection } from '@corral/core';

export const FILE_READS = new Set(['read', 'read_file', 'read_hashline']);
export const EDITS = new Set([
  'edit',
  'edit_hashline',
  'write',
  'write_file',
  'delete_file',
  'move_file',
]);
export const SEARCHES = new Set(['search', 'grep', 'find', 'list_files']);
export const ASKS = new Set(['ask_user', 'ask']);
export const HOUSEKEEPING = new Set(['update_plan', 'load_tools', 'await_tasks']);
export const SAID_ELSEWHERE = new Set([...ASKS, ...HOUSEKEEPING]);

type ToolCalls = RunProjection['toolCalls'];
export type ToolActions = ReadonlyMap<string, EvidenceToolAction>;

export function toolActions(evidence: RunEvidence | null): ToolActions {
  return new Map((evidence?.toolActions ?? []).map((action) => [action.toolCallId, action]));
}

export function toolTargets(evidence: RunEvidence | null, calls: ToolCalls) {
  const targets = new Map<string, string>();
  for (const read of evidence?.reads ?? [])
    if (read.toolCallId) targets.set(read.toolCallId, read.path);
  for (const target of evidence?.toolPaths ?? []) targets.set(target.toolCallId, target.path);
  for (const action of evidence?.toolActions ?? [])
    if (action.target) targets.set(action.toolCallId, action.target);
  if (!evidence?.commands.length) return targets;
  const byEffect = new Map(evidence.commands.map((command) => [command.effectId, command]));
  for (const call of Object.values(calls)) {
    const command = call.effectId ? byEffect.get(call.effectId) : undefined;
    if (command)
      targets.set(call.toolCallId, [command.program, command.action].filter(Boolean).join(' '));
  }
  return targets;
}

export function failedCommands(evidence: RunEvidence | null, calls: ToolCalls) {
  const byEffect = new Map(
    (evidence?.commands ?? []).flatMap((command) =>
      command.effectId && command.exitCode && !command.noMatch
        ? [[command.effectId, command.exitCode]]
        : [],
    ),
  );
  return new Map(
    Object.values(calls).flatMap((call) => {
      const exitCode = byEffect.get(call.effectId ?? '');
      return exitCode ? [[call.toolCallId, exitCode] as const] : [];
    }),
  );
}

export function emptySearches(evidence: RunEvidence | null, calls: ToolCalls) {
  const effects = new Set(
    (evidence?.commands ?? []).flatMap((command) => (command.noMatch ? [command.effectId] : [])),
  );
  return new Set(
    Object.values(calls).flatMap((call) =>
      call.effectId && effects.has(call.effectId) ? [call.toolCallId] : [],
    ),
  );
}

export interface ToolTimes {
  from: string | null;
  to: string | null;
}

export function toolTimes(events: readonly RunEvent[]) {
  const times = new Map<string, ToolTimes>();
  for (const event of events)
    if (event.type === 'tool.requested' || event.type === 'tool.started')
      times.set(event.payload.toolCallId, { from: event.recordedAt, to: null });
    else if (event.type === 'tool.finished')
      times.set(event.payload.toolCallId, {
        from: times.get(event.payload.toolCallId)?.from ?? null,
        to: event.recordedAt,
      });
  return times;
}

export function commandOutput(body: string | null): string | null {
  try {
    const { output } = JSON.parse(body ?? '') as { output?: unknown };
    const text =
      typeof output === 'object' && output !== null ? (output as { text?: unknown }).text : output;
    return typeof text === 'string' && text.trim() ? text.trimEnd().replace(/^(\s*\n)+/, '') : null;
  } catch {
    return null;
  }
}

const EXCERPT_LINES = 4;
const STACK_FRAME = /^\s*at\s/;
const FAILURE =
  /✖|✗|✕|×|\bnot ok\b|\bFAIL(ED)?\b|\bpanicked\b|(\b\w*error\b(\s\[\w+\])?|\bfatal):/i;

export function failureExcerpt(output: string): string {
  const lines = output.split('\n').filter((line) => line.trim() && !STACK_FRAME.test(line));
  let at = lines.findLastIndex((line) => FAILURE.test(line));
  while (at > 0 && FAILURE.test(lines[at - 1] ?? '')) at--;
  return lines
    .slice(at < 0 ? -EXCERPT_LINES : at, at < 0 ? undefined : at + EXCERPT_LINES)
    .join('\n');
}

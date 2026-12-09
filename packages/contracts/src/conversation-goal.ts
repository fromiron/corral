import { z } from 'zod';
import { Identifier } from './ids.ts';

export const ConversationGoalInput = z.strictObject({
  criteria: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  expectedGoalRevision: z.int().nonnegative(),
  maxContinuations: z.int().min(0).max(20).optional(),
});
export type ConversationGoalInput = z.infer<typeof ConversationGoalInput>;
export const GoalControl = z.strictObject({
  type: z.enum(['stop_goal', 'clear_goal']),
  commandId: Identifier,
  goalId: Identifier,
  expectedGoalRevision: z.int().nonnegative(),
});
export type GoalControl = z.infer<typeof GoalControl>;
export const GoalAssessment = z.strictObject({
  verdict: z.enum(['met', 'unmet', 'undetermined']),
  summary: z.string().trim().min(1).max(2000),
});
export type GoalAssessment = z.infer<typeof GoalAssessment>;
export type GoalStopReason =
  | 'met'
  | 'continuation_limit'
  | 'judgement_unavailable'
  | 'work_failed'
  | 'stopped'
  | 'cleared';
export interface GoalJudge {
  roleId: string;
  modelProfile: string;
}
export interface ConversationGoalHead {
  goalId: string;
  criteria: string[];
  maxContinuations: number;
  roundNo: number;
  phase: 'working' | 'judging' | 'queued' | 'stopped';
  judge: GoalJudge;
  currentRunId: string | null;
  latestResultRunId: string | null;
  lastJudgement: (GoalAssessment & { runId: string; roundNo: number; judgedBy: GoalJudge }) | null;
  stopReason: GoalStopReason | null;
}

export type ParsedGoalCommand = { kind: 'show' | 'clear' } | { kind: 'set'; criteria: string[] };

export function parseGoalCommand(
  text: string,
  attachments: readonly unknown[] = [],
): ParsedGoalCommand | null {
  if (attachments.length) return null;
  const match = /^\/goal(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (!match) return null;
  const argument = (match[1] ?? '').trim();
  if (!argument) return { kind: 'show' };
  if (argument.toLowerCase() === 'clear') return { kind: 'clear' };
  return {
    kind: 'set',
    criteria: argument
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  };
}

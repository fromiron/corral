import { z } from 'zod';
import { Identifier } from './ids.ts';

export const WorkspaceRef = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session_paddock'), sessionId: Identifier }),
  z.strictObject({
    kind: z.literal('run_arm_paddock'),
    runId: Identifier,
    splitActivationId: Identifier,
    armIndex: z.int().nonnegative(),
  }),
]);
export type WorkspaceRef = z.infer<typeof WorkspaceRef>;

export const JoinWorktreeChoice = z.enum(['apply_and_continue', 'continue_without_apply']);
export type JoinWorktreeChoice = z.infer<typeof JoinWorktreeChoice>;
const gitHash = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const JoinWorktrees = z.strictObject({
  purpose: z.literal('join_worktrees'),
  splitActivationId: Identifier,
  arms: z
    .array(
      z.strictObject({
        armIndex: z.int().nonnegative(),
        firstStepLabel: z.string(),
        ref: z.string().startsWith('refs/corral/run/'),
        treeHash: gitHash,
        changedFiles: z.array(z.string()),
      }),
    )
    .min(1),
  canApply: z.boolean(),
  mergeStatus: z.enum(['clean', 'conflict', 'indeterminate']),
  mergedTreeHash: gitHash.nullable(),
  conflictFiles: z.array(z.string()),
  controlRevision: z.int().nonnegative(),
});
export type JoinWorktrees = z.infer<typeof JoinWorktrees>;

export const MaterializeJoinBranches = z.strictObject({
  armIndices: z.array(z.int().nonnegative()).min(1).max(1000).optional(),
});

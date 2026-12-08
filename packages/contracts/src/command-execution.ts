import { z } from 'zod';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';

import { SecretEnvSlots } from './secret-requests.ts';
import { WorkspaceRef } from './workspace-ref.ts';

export const ShellId = z.enum(['powershell', 'pwsh', 'cmd', 'git-bash', 'bash', 'sh']);
export type ShellId = z.infer<typeof ShellId>;
export const RunCommandArgs = z.strictObject({
  requiredSecretEnvVars: SecretEnvSlots.optional(),
  reason: z.string().max(2000).optional(),
  command: z.string().min(1).max(32000),
  shellId: ShellId.optional(),
  cwd: z.union([z.literal('.'), ResourcePath]).optional(),
  timeoutMs: z.int().min(1000).max(1800000).optional(),
  mode: z.enum(['foreground', 'service']).optional(),
});
export type RunCommandArgs = z.infer<typeof RunCommandArgs>;
export const CommandProposalArgs = z.union([
  RunCommandArgs,
  z.strictObject({ previewServiceId: Identifier }),
]);
export const RegisteredPreviewService = RunCommandArgs.omit({
  mode: true,
  requiredSecretEnvVars: true,
  reason: true,
}).extend({
  id: Identifier,
});
export interface PreviewServiceRegistration {
  id: string;
  configRevision: number;
  request: RunCommandArgs;
}
export interface CommandExecution {
  workspaceRef?: import('./workspace-ref.ts').WorkspaceRef;
  runId: string;
  executionId: string;
  attemptNo: number;
  effectId: string;
  request: RunCommandArgs;
}
/** Server-resolved launch identity; the broker must revalidate it under its writer lease. */
export const CommandPlan = z.strictObject({
  operationId: Identifier,
  hostId: Identifier,
  sessionId: Identifier,
  workspaceRef: WorkspaceRef.optional(),
  copyGeneration: z.int().nonnegative().optional(),
  requiredSecretEnvVars: SecretEnvSlots.optional(),
  workspaceBindingId: Identifier,
  worktreeId: Identifier,
  rootIdentity: ContentHash,
  /**
   * The working tree the call was planned against, compared again at launch. A Paddock a local
   * host shares has none: a person's save between plan and launch does not fail the command.
   */
  tree: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  shellId: ShellId,
  /** Reviewable source command; argv may use encoded shell transport. */
  command: z.string().min(1).max(32000).optional(),
  executable: z.string().min(1),
  argv: z.array(z.string()).min(1).max(30),
  cwd: z.union([z.literal('.'), ResourcePath]),
  environmentHash: ContentHash,
  timeoutMs: z.int().min(1000).max(1800000),
  mode: z.enum(['foreground', 'service']).optional(),
  /**
   * The launch without this call's own operation and the working tree's contents: executable and
   * its content hash, argv, shell, cwd, environment, timeout, mode, the working-copy identity, the
   * source command and the call's final arguments. "Allow for this run" matches commands by it.
   */
  launchFingerprint: ContentHash,
  /** This call exactly, operation and any tree included: what an approval names and the broker checks. */
  fingerprint: ContentHash,
});
export type CommandPlan = z.infer<typeof CommandPlan>;
export const SecretCommandReport = z.strictObject({
  operationId: Identifier,
  state: z.enum(['running', 'completed', 'failed', 'cancelled', 'uncertain']),
  exitCode: z.int().nullable(),
  cleanupConfirmed: z.boolean(),
});
export const CommandReport = z.union([
  SecretCommandReport.extend({
    signal: z.string().nullable(),
    timedOut: z.boolean(),
    output: z.strictObject({
      text: z.string().max(65536),
      bytes: z.int().min(0),
      hash: ContentHash,
      truncated: z.boolean(),
    }),
  }),
  SecretCommandReport.extend({
    signal: z.never().optional(),
    timedOut: z.never().optional(),
    output: z.never().optional(),
  }),
]);
export type CommandReport = z.infer<typeof CommandReport>;

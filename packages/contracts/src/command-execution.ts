import { z } from 'zod';
import { type DirectRequestBoundary, RestorePointUnavailable } from './checkpoints.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';

import { SecretEnvSlots } from './secret-requests.ts';
import { WorkspaceRef } from './workspace-ref.ts';

export const ShellId = z.enum(['powershell', 'pwsh', 'cmd', 'git-bash', 'bash', 'sh']);
export type ShellId = z.infer<typeof ShellId>;
export const RunCommandArgs = z.strictObject({
  requiredSecretEnvVars: SecretEnvSlots.optional(),
  renewSecretEnvVars: SecretEnvSlots.optional(),
  reason: z.string().max(2000).optional(),
  command: z.string().min(1).max(32000),
  gitArgs: z
    .array(
      z
        .string()
        .max(32000)
        .refine((arg) => !arg.includes('\0')),
    )
    .min(1)
    .max(30)
    .optional(),
  shellId: ShellId.optional(),
  cwd: z.union([z.literal('.'), ResourcePath]).optional(),
  timeoutMs: z.int().min(1000).max(1800000).optional(),
  mode: z.enum(['foreground', 'service']).optional(),
});
export type RunCommandArgs = z.infer<typeof RunCommandArgs>;
export const CommandProposalArgs = z.union([
  RunCommandArgs.refine(
    ({ requiredSecretEnvVars, renewSecretEnvVars }) =>
      !renewSecretEnvVars?.some((slot) => !requiredSecretEnvVars?.includes(slot)),
  ),
  z.strictObject({ previewServiceId: Identifier }),
]);
export const RegisteredPreviewService = RunCommandArgs.omit({
  mode: true,
  gitArgs: true,
  requiredSecretEnvVars: true,
  renewSecretEnvVars: true,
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
  requestBoundary?: DirectRequestBoundary;
  workspaceRef?: import('./workspace-ref.ts').WorkspaceRef;
  runId: string;
  executionId: string;
  attemptNo: number;
  effectId: string;
  request: RunCommandArgs;
  externalTerminal?: ExternalTerminalRequest;
}
const TerminalText = z
  .string()
  .max(4096)
  .refine((value) => !value.includes('\0'));
export const ExternalTerminalRequest = z.strictObject({
  command: TerminalText.refine((value) => value.trim().length > 0),
  args: z.array(TerminalText).max(30),
  cwd: z.union([z.literal('.'), ResourcePath]),
  env: z
    .record(
      z
        .string()
        .min(1)
        .max(256)
        .refine((name) => !name.includes('=') && !name.includes('\0')),
      TerminalText,
    )
    .refine((variables) => Object.keys(variables).length <= 64),
});
export type ExternalTerminalRequest = z.infer<typeof ExternalTerminalRequest>;
export type ExternalTerminalExecution = Omit<CommandExecution, 'request' | 'externalTerminal'> & {
  request: ExternalTerminalRequest;
};
export interface ExternalTerminalExit {
  exitCode: number | null;
  signal: string | null;
}
export interface ExternalTerminalOutput {
  output: string;
  truncated: boolean;
  exitStatus?: ExternalTerminalExit;
}
export interface ExternalTerminalHandle {
  output(): ExternalTerminalOutput;
  waitForExit(): Promise<ExternalTerminalExit>;
  kill(): Promise<void>;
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
  workspaceKind: z.enum(['project_folder', 'worktree']).optional(),
  worktreeId: Identifier,
  rootIdentity: ContentHash,
  restorePointUnavailable: RestorePointUnavailable.optional(),
  /**
   * The working tree the call was planned against, compared again at launch. A Paddock a local
   * host shares has none: a person's save between plan and launch does not fail the command.
   */
  tree: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
  shellId: z.union([ShellId, z.literal('direct')]),
  /** Reviewable source command; argv may use encoded shell transport. */
  command: z.string().min(1).max(32000).optional(),
  executable: z.string().min(1),
  argv: z.array(z.string()).max(30),
  cwd: z.union([z.literal('.'), ResourcePath]),
  environmentHash: ContentHash,
  timeoutMs: z.int().min(1000).max(1800000),
  mode: z.enum(['foreground', 'service']).optional(),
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

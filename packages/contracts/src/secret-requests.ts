import { z } from 'zod';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { WorkspaceRef } from './workspace-ref.ts';

export const SecretEnvName = z
  .string()
  .regex(/^(?!(?:PATH|LD_PRELOAD|NODE_OPTIONS|HOME|SHELL)$|DYLD_)[A-Z_][A-Z0-9_]*$/);
export const SecretEnvSlots = z
  .array(SecretEnvName)
  .min(1)
  .max(4)
  .refine((slots) => new Set(slots).size === slots.length)
  .meta({ uniqueItems: true });
export const SecretRequest = z.strictObject({
  requestId: Identifier,
  hostId: Identifier,
  runId: Identifier,
  executionId: Identifier,
  attemptNo: z.int().positive(),
  effectId: Identifier,
  operationId: Identifier,
  workspaceRef: WorkspaceRef,
  workspaceKind: z.enum(['project_folder', 'worktree']),
  copyGeneration: z.int().nonnegative(),
  planFingerprint: ContentHash,
  commandPreview: z.string().min(1).max(32000),
  shell: z.string().min(1),
  cwd: z.union([z.literal('.'), ResourcePath]),
  envSlots: SecretEnvSlots,
  reason: z.string().max(2000),
  revision: z.int().positive(),
});
export type SecretRequest = z.infer<typeof SecretRequest>;

const submission = {
  commandId: Identifier,
  requestId: Identifier,
  expectedRevision: z.int().nonnegative(),
};
export const SecretResponseSubmission = z.discriminatedUnion('decision', [
  z.strictObject({
    ...submission,
    decision: z.literal('provide'),
    values: z
      .record(
        SecretEnvName,
        z
          .string()
          .min(1)
          .regex(/^[^\0\r\n\u2028\u2029]+$/u),
      )
      .refine((values) => Object.keys(values).length >= 1 && Object.keys(values).length <= 4)
      .meta({ minProperties: 1, maxProperties: 4 }),
  }),
  z.strictObject({ ...submission, decision: z.literal('decline') }),
]);
export type SecretResponseSubmission = z.infer<typeof SecretResponseSubmission>;
export const SecretResponseRecord = z.strictObject({
  requestId: Identifier,
  envSlots: SecretEnvSlots,
  outcome: z.enum(['provided', 'declined']),
  injected: z.boolean(),
});
export type SecretResponseRecord = z.infer<typeof SecretResponseRecord>;

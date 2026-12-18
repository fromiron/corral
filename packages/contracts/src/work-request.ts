import { z } from 'zod';
import { WorkOptions } from './commands.ts';
import { RunInput } from './definition.ts';
import { Identifier } from './ids.ts';
import { PlaybookSnapshot } from './playbook.ts';

export const WorkPhase = z.enum([
  'working',
  'checking',
  'reviewing',
  'judging',
  'awaiting_approval',
  'revising',
  'stopping',
  'completed',
  'needs_revision',
  'unverified',
  'cancelled',
  'rejected',
  'failed',
]);
export type WorkPhase = z.infer<typeof WorkPhase>;
export const TERMINAL_WORK_PHASES = new Set<WorkPhase>([
  'completed',
  'needs_revision',
  'unverified',
  'cancelled',
  'rejected',
  'failed',
]);

export const WorkTarget = z.strictObject({
  runId: Identifier,
  artifactVersionId: Identifier,
  tree: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
});
export type WorkTarget = z.infer<typeof WorkTarget>;

export const WorkRequest = z
  .strictObject({
    requestId: Identifier,
    revision: z.int().nonnegative(),
    sessionId: Identifier.optional(),
    commandId: Identifier,
    input: RunInput,
    options: WorkOptions,
    playbook: PlaybookSnapshot.optional(),
    round: z.int().positive(),
    runIds: z.array(Identifier).min(1),
    currentRunId: Identifier,
    phase: WorkPhase,
    paused: z.boolean(),
    maxContinuations: z.int().min(0).max(20),
    remainingContinuations: z.int().min(0).max(20),
    target: WorkTarget.optional(),
    reason: z.string().optional(),
  })
  .refine(
    ({ round, runIds, currentRunId }) => round === runIds.length && currentRunId === runIds.at(-1),
    { path: ['currentRunId'], message: 'The active round must be the most recent run' },
  )
  .refine(
    ({ remainingContinuations, maxContinuations }) => remainingContinuations <= maxContinuations,
    {
      path: ['remainingContinuations'],
      message: 'The remaining count cannot exceed the request limit',
    },
  )
  .refine(
    ({ options, playbook }) => {
      const selection = options.playbook;
      if (!selection) return !playbook;
      if (!playbook) return false;
      if (selection.kind === 'draft')
        return playbook.scope === 'draft' && selection.content.id === playbook.id;
      const { scope, id, hash } = selection.ref;
      return scope === playbook.scope && id === playbook.id && hash === playbook.hash;
    },
    { path: ['playbook'], message: 'The playbook must match the accepted selection' },
  );
export type WorkRequest = z.infer<typeof WorkRequest>;

import { z } from 'zod';
import { ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';
import { PlaybookFileId, PlaybookLocation, PlaybookVersion } from './playbook.ts';
import { TreeHash } from './proof-brief.ts';
import { SkillKey } from './skill-quality.ts';

const ExperienceCheck = z.strictObject({ runId: Identifier, verificationId: Identifier });
export const ExperienceCandidate = z.strictObject({
  candidateId: Identifier,
  commandId: Identifier,
  name: z.string().min(1).max(80),
  recoveryCount: z.int().min(2),
  disconfirmCount: z.int().nonnegative(),
  dismissed: z.boolean(),
  evidence: z
    .array(
      z.strictObject({
        sessionId: Identifier,
        failure: ExperienceCheck,
        recovery: ExperienceCheck.nullable(),
        programs: z.array(z.string().min(1).max(40)),
      }),
    )
    .min(2),
});
export type ExperienceCandidate = z.infer<typeof ExperienceCandidate>;
export const ProposalSource = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('feedback'),
    runId: Identifier,
    instruction: z.string().trim().min(1).max(10_000),
  }),
  z.strictObject({ kind: z.literal('experience'), runId: Identifier, candidateId: Identifier }),
  z.strictObject({ kind: z.literal('intervention'), runId: Identifier, directiveId: Identifier }),
  z.strictObject({
    kind: z.literal('finding'),
    runId: Identifier,
    attemptId: Identifier,
    criterion: z.int().positive(),
  }),
]);
export const ProposalTarget = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('playbook'),
    location: PlaybookLocation,
    id: PlaybookFileId,
    expected: PlaybookVersion,
  }),
  z.strictObject({ kind: z.literal('worktree'), path: ResourcePath }),
  z.strictObject({ kind: z.literal('shared_config'), path: ResourcePath }),
  z.strictObject({ kind: z.literal('skill'), key: SkillKey }),
]);
export const CreateProposal = z.strictObject({ source: ProposalSource, target: ProposalTarget });
export type CreateProposal = z.infer<typeof CreateProposal>;
export const EditProposal = z.strictObject({
  text: z
    .string()
    .max(65536)
    .refine((text) => !text.includes('\0')),
});
export const ApplyProposal = z.strictObject({ clientRequestId: Identifier });
export interface HarnessProposal extends CreateProposal {
  proposalId: string;
  sessionId: string;
  createdAt: string;
  baseContentHash: string | null;
  baseRevision: number | null;
  text: string;
  diff: string;
  alreadyPresent: boolean;
  status: 'draft' | 'applied' | 'dismissed';
  resultRevision: string | number | null;
}
export const CreateRegressionEval = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().trim().min(1).max(200),
  source: z.strictObject({
    runId: Identifier,
    stepId: Identifier.optional(),
    baseTree: TreeHash.optional(),
    observedSha: TreeHash.optional(),
  }),
  whatWentWrong: z.string().trim().min(1).max(10000),
  passesWhen: z.string().trim().min(1).max(10000),
});
export type CreateRegressionEval = z.infer<typeof CreateRegressionEval>;
export const RegressionEval = CreateRegressionEval.extend({
  schemaVersion: z.literal(1),
  source: CreateRegressionEval.shape.source.extend({ sessionId: Identifier }),
  status: z.literal('not_run'),
  createdAt: z.iso.datetime(),
});
export type RegressionEval = z.infer<typeof RegressionEval>;

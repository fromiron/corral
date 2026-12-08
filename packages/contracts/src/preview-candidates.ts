import { z } from 'zod';
import { Identifier } from './ids.ts';

const OwnerKind = z.enum(['command', 'task', 'terminal']);
export const PortCandidate = z.strictObject({
  id: Identifier,
  ownerKind: OwnerKind,
  ownerId: Identifier,
  ownerLabel: z.string().min(1).max(200),
  port: z.int().min(1024).max(65535),
  copyGeneration: z.int().positive(),
  observedAt: z.iso.datetime(),
});
export type PortCandidate = z.infer<typeof PortCandidate>;

export const PreviewCandidateList = z.strictObject({ candidates: z.array(PortCandidate).max(8) });
export type PreviewCandidateList = z.infer<typeof PreviewCandidateList>;

export const OpenPreviewCandidate = PortCandidate.pick({
  ownerKind: true,
  copyGeneration: true,
}).extend({
  candidateId: Identifier,
});
export type OpenPreviewCandidate = z.infer<typeof OpenPreviewCandidate>;

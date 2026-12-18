import { z } from 'zod';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';

export const SkillRef = z.strictObject({ resourceHash: ContentHash, entry: ResourcePath });
export type SkillRef = z.infer<typeof SkillRef>;

export const PlaybookScope = z.enum(['builtin', 'personal', 'project', 'repository', 'draft']);
export type PlaybookScope = z.infer<typeof PlaybookScope>;
export const PlaybookRef = z.strictObject({
  scope: PlaybookScope,
  id: Identifier,
  hash: ContentHash,
});
export type PlaybookRef = z.infer<typeof PlaybookRef>;

export const PlaybookContent = z.strictObject({
  version: z.literal(1),
  id: Identifier,
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(20_000),
  skills: z.array(SkillRef).max(64),
  checkIds: z.array(Identifier).max(64),
  independentReview: z.boolean(),
  userApproval: z.boolean(),
  maxContinuations: z.int().min(0).max(20).optional(),
  parallelInvestigation: z.boolean(),
});
export type PlaybookContent = z.infer<typeof PlaybookContent>;

export const PlaybookSelection = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('saved'), ref: PlaybookRef }),
  z.strictObject({ kind: z.literal('draft'), content: PlaybookContent }),
]);
export type PlaybookSelection = z.infer<typeof PlaybookSelection>;

export const PlaybookSnapshot = PlaybookRef.extend({ content: PlaybookContent }).refine(
  (value) => value.id === value.content.id,
  { path: ['content', 'id'], message: 'Playbook identity mismatch' },
);
export type PlaybookSnapshot = z.infer<typeof PlaybookSnapshot>;

const builtin = (id: string, name: string, instructions: string): PlaybookContent => ({
  version: 1,
  id,
  name,
  instructions,
  skills: [],
  checkIds: [],
  independentReview: false,
  userApproval: false,
  parallelInvestigation: false,
});

export const BUILTIN_PLAYBOOKS: PlaybookContent[] = [
  builtin(
    'fix-bug',
    'Fix a bug',
    'Identify how to reproduce the problem and gather evidence before editing. Fix the cause and repeat the affected checks. Describe the cause, the changes, what you verified, and any remaining risk. Distinguish observed results from assumptions.',
  ),
  builtin(
    'review-changes',
    'Review changes',
    'Read the requested changes and check them against the expected behavior. Report concrete issues with locations, evidence, and user impact. Say what you could not verify. Leave the working files unchanged.',
  ),
  builtin(
    'investigate',
    'Investigate a cause',
    'Compare plausible causes with observed facts. Identify evidence that supports or contradicts each cause. Explain your conclusion, any uncertainty, and the next useful check. Leave the working files unchanged.',
  ),
];

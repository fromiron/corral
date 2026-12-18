import { z } from 'zod';
import { ContentHash, ResourcePath } from './harness.ts';
import { Identifier } from './ids.ts';

export const SkillRef = z.strictObject({ resourceHash: ContentHash, entry: ResourcePath });
export type SkillRef = z.infer<typeof SkillRef>;

export const PlaybookScope = z.enum(['builtin', 'personal', 'project', 'repository', 'draft']);
export type PlaybookScope = z.infer<typeof PlaybookScope>;
export const PlaybookRef = z.strictObject({
  scope: PlaybookScope,
  source: ContentHash.optional(),
  id: Identifier,
  hash: ContentHash,
});
export type PlaybookRef = z.infer<typeof PlaybookRef>;

export const PlaybookContent = z
  .strictObject({
    version: z.literal(1),
    id: Identifier,
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\0\r\n]*$/u),
    instructions: z
      .string()
      .overwrite((text) => text.replace(/\r\n?/g, '\n'))
      .trim()
      .min(1)
      .max(20_000)
      .regex(/^[^\0]*$/u),
    skills: z.array(SkillRef).max(64),
    checkIds: z.array(Identifier).max(64),
    independentReview: z.boolean(),
    userApproval: z.boolean(),
    maxContinuations: z.int().min(0).max(20).optional(),
    parallelInvestigation: z.boolean(),
  })
  .overwrite((content) => {
    if (content.maxContinuations === undefined) delete content.maxContinuations;
    return content;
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

export const BUILTIN_PLAYBOOKS_KO: PlaybookContent[] = [
  builtin(
    'fix-bug',
    '버그 수정',
    '먼저 문제를 재현할 조건을 찾고 근거를 확보하세요. 원인을 고친 뒤 관련 검사를 다시 실행하세요. 원인과 변경 내용, 확인한 결과와 남은 위험을 설명하세요. 관찰한 사실과 추정을 구분하세요.',
  ),
  builtin(
    'review-changes',
    '변경 검토',
    '요청한 범위의 변경을 기대한 동작과 비교하세요. 문제가 있는 위치와 근거, 사용자에게 미치는 영향을 설명하세요. 확인하지 못한 범위도 밝히세요. 파일을 수정하지 마세요.',
  ),
  builtin(
    'investigate',
    '원인 조사',
    '가능한 원인별로 관찰한 사실과 일치하거나 어긋나는 근거를 찾으세요. 결론과 불확실한 부분, 다음에 확인할 사항을 설명하세요. 파일을 수정하지 마세요.',
  ),
];

export const PlaybookFileId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,119}$/);
export const PlaybookLocation = z.strictObject({
  scope: z.enum(['personal', 'project', 'repository']),
  key: ContentHash,
});
export type PlaybookLocation = z.infer<typeof PlaybookLocation>;
export const PlaybookVersion = z.strictObject({
  revision: z.int().positive(),
  fileHash: ContentHash,
});
export type PlaybookVersion = z.infer<typeof PlaybookVersion>;
const PlaybookEdit = z.strictObject({
  sessionId: Identifier.optional(),
  target: PlaybookLocation,
  expected: PlaybookVersion.nullable(),
  content: PlaybookContent.safeExtend({ id: PlaybookFileId }),
});
export const PreviewPlaybook = PlaybookEdit.extend({
  feedback: z.string().trim().min(1).max(10_000).optional(),
});
export type PreviewPlaybook = z.infer<typeof PreviewPlaybook>;
export const SuggestPlaybook = z.strictObject({
  operationId: Identifier,
  profileId: Identifier,
  instructions: z
    .string()
    .trim()
    .max(20_000)
    .regex(/^[^\0]*$/u),
  feedback: PreviewPlaybook.shape.feedback.unwrap().regex(/^[^\0]*$/u),
});
export type SuggestPlaybook = z.infer<typeof SuggestPlaybook>;
export const SavePlaybook = PlaybookEdit.extend({ commandId: Identifier });
export type SavePlaybook = z.infer<typeof SavePlaybook>;
export const TrustPlaybook = z.strictObject({
  commandId: Identifier,
  sessionId: Identifier.optional(),
  target: PlaybookLocation.refine((target) => target.scope === 'repository'),
  id: PlaybookFileId,
  expected: PlaybookVersion,
  decisionRevision: z.int().nonnegative(),
  trusted: z.boolean(),
});
export type TrustPlaybook = z.infer<typeof TrustPlaybook>;
export interface PlaybookVersionEntry {
  snapshot: PlaybookSnapshot;
  version: PlaybookVersion;
}
export interface PlaybookFile extends PlaybookVersionEntry {
  target: PlaybookLocation;
  path: string;
  decisionRevision: number;
  trusted: boolean;
  missing: { checkIds: string[]; skills: SkillRef[] };
  text?: string;
}
export interface PlaybookIssue {
  scope: PlaybookLocation['scope'];
  path: string;
  reason: 'invalid' | 'duplicate' | 'mismatch' | 'unsafe' | 'limit';
}
export interface PlaybookCatalog {
  builtin: PlaybookSnapshot[];
  locations: PlaybookLocation[];
  files: PlaybookFile[];
  issues: PlaybookIssue[];
}
export interface PlaybookPreview {
  content: PlaybookContent;
  path: string;
  diff: string;
  alreadyPresent: boolean;
}

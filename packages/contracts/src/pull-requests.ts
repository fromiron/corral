import { z } from 'zod';
import { GitHubRepository } from './attachments.ts';
import { Identifier } from './ids.ts';
import { PrBlockDigest, PrBodyWriteState, PrOpenVia, PrSummaryOrigin } from './pr-body.ts';

const CommitSha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);

export const ReviewPrOrigin = z.strictObject({
  repository: z.string().min(1),
  number: z.int().positive(),
  headRefName: z.string().min(1),
  headSha: CommitSha,
  baseRefName: z.string().min(1),
  baseSha: CommitSha,
  mergeBase: CommitSha,
  observedAt: z.iso.datetime(),
});
export type ReviewPrOrigin = z.infer<typeof ReviewPrOrigin>;

export const CreatePrReviewSessionRequest = z.strictObject({
  expectedRepository: GitHubRepository.optional(),
  commandId: Identifier,
  number: z.int().positive(),
});
export type CreatePrReviewSessionRequest = z.infer<typeof CreatePrReviewSessionRequest>;
export const RefreshPrReviewSessionRequest = z.strictObject({ operationId: Identifier });
export type RefreshPrReviewSessionRequest = z.infer<typeof RefreshPrReviewSessionRequest>;

export const PullRequestSummary = z.strictObject({
  number: z.number().int().positive(),
  url: z.string().url(),
  title: z.string(),
  state: z.enum(['open', 'merged', 'closed']),
  isDraft: z.boolean(),
  checks: z
    .strictObject({
      passed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
    })
    .nullable(),
  review: z.enum(['approved', 'changes_requested', 'review_required']).nullable(),
  conflicting: z.boolean(),
  headSha: CommitSha.nullable(),
  baseRefName: z.string(),
  headRefName: z.string(),
});
export type PullRequestSummary = z.infer<typeof PullRequestSummary>;

export const ProjectPullRequestFilter = z.enum(['all', 'review_requested', 'mine']);
export type ProjectPullRequestFilter = z.infer<typeof ProjectPullRequestFilter>;

export const ProjectPullRequestItem = PullRequestSummary.pick({
  number: true,
  title: true,
  url: true,
  isDraft: true,
  headRefName: true,
  baseRefName: true,
  checks: true,
}).extend({
  author: z.string().nullable(),
  headRefOid: CommitSha,
  isFork: z.boolean(),
  reviewDecision: PullRequestSummary.shape.review,
  updatedAt: z.iso.datetime(),
  linkedSession: z
    .strictObject({
      sessionId: Identifier,
      title: z.string(),
      kind: z.enum(['review', 'author']),
    })
    .nullable(),
});
export type ProjectPullRequestItem = z.infer<typeof ProjectPullRequestItem>;

const projectListScope = { repository: z.string().min(1), filter: ProjectPullRequestFilter };
const projectListObservation = z.strictObject({
  kind: z.literal('ready'),
  ...projectListScope,
  observedAt: z.iso.datetime(),
  truncated: z.boolean(),
  items: z.array(ProjectPullRequestItem).max(50),
});
export const ProjectPullRequestList = z.discriminatedUnion('kind', [
  projectListObservation,
  z.strictObject({
    kind: z.enum(['gh_missing', 'gh_signed_out', 'read_failed']),
    ...projectListScope,
    lastObserved: projectListObservation.nullable(),
  }),
]);
export type ProjectPullRequestList = z.infer<typeof ProjectPullRequestList>;

export const PullRequestHead = z.strictObject({
  branch: z.string().min(1).max(255),
  commit: CommitSha,
});
export type PullRequestHead = z.infer<typeof PullRequestHead>;

export const PullRequestMergeTarget = z.strictObject({
  repository: z.string().min(1).max(512),
  number: z.int().positive(),
  copyGeneration: z.int().positive(),
  head: PullRequestHead,
  base: PullRequestHead,
});
export type PullRequestMergeTarget = z.infer<typeof PullRequestMergeTarget>;
export const PullRequestMergeCommand = z.strictObject({
  operationId: Identifier,
  target: PullRequestMergeTarget,
});
export type PullRequestMergeCommand = z.infer<typeof PullRequestMergeCommand>;
export interface MergedPullRequest {
  number: number;
  url: string;
  mergeCommit: string;
}
export interface DeletedPullRequestBranch {
  number: number;
  branch: string;
}

export const PullRequestWakeEvent = z.strictObject({
  at: z.iso.datetime(),
  number: z.number().int().positive(),
  outcome: z.enum(['woke', 'skipped', 'discarded']),
  reason: z.enum([
    'new_change',
    'pending_wake',
    'no_start',
    'newer_push',
    'base_changed',
    'pr_closed',
    'branch_changed',
    'pr_replaced',
    'session_archived',
  ]),
  headSha: CommitSha,
  nextHeadSha: CommitSha.nullable(),
  changes: z.array(z.enum(['checks_failed', 'conflicting'])),
  checks: z.array(z.string().max(120)).max(10),
});
export type PullRequestWakeEvent = z.infer<typeof PullRequestWakeEvent>;

export const SetPullRequestWatch = z.strictObject({
  enabled: z.boolean(),
  number: z.int().positive(),
});
export type SetPullRequestWatch = z.infer<typeof SetPullRequestWatch>;
export const PullRequestRemarkSource = z.strictObject({
  kind: z.enum(['comment', 'review', 'review_comment']),
  id: z.string().min(1),
  author: z.string().nullable(),
  url: z.url(),
  change: z.enum(['new', 'edited']),
  revisionAt: z.iso.datetime(),
  included: z.boolean(),
});
export type PullRequestRemarkSource = z.infer<typeof PullRequestRemarkSource>;
const commentStop = z.enum([
  'comment_limit',
  'read_failure_limit',
  'pr_closed',
  'pr_replaced',
  'branch_changed',
  'session_archived',
]);
const watchObservation = { at: z.iso.datetime(), number: z.int().positive(), headSha: CommitSha };
export const PullRequestCommentEvent = z.discriminatedUnion('kind', [
  z.strictObject({
    ...watchObservation,
    kind: z.literal('wake'),
    sources: z.array(PullRequestRemarkSource),
    entryId: Identifier,
    runId: Identifier.nullable(),
    readByRunId: Identifier.nullable(),
  }),
  z.strictObject({
    ...watchObservation,
    kind: z.literal('skipped'),
    reason: z.literal('no_start'),
    sources: z.array(PullRequestRemarkSource),
  }),
  z.strictObject({ ...watchObservation, kind: z.literal('stopped'), reason: commentStop }),
]);
export type PullRequestCommentEvent = z.infer<typeof PullRequestCommentEvent>;
export const PullRequestCommentWatch = z.strictObject({
  enabled: z.boolean(),
  number: z.int().positive().nullable(),
  stopReason: commentStop.nullable(),
  events: z.array(PullRequestCommentEvent).max(50),
});
export type PullRequestCommentWatch = z.infer<typeof PullRequestCommentWatch>;

export const PullRequestStackLayer = z.strictObject({
  branch: z.string().min(1),
  pr: z
    .strictObject({
      number: z.number().int().positive(),
      url: z.string().url(),
      isDraft: z.boolean(),
      headSha: CommitSha.nullable(),
    })
    .nullable(),
  current: z.boolean(),
  commits: z.int().nonnegative().nullable(),
  session: z
    .strictObject({
      sessionId: Identifier,
      title: z.string(),
      decision: z
        .strictObject({
          decision: z.enum(['approved', 'changes_requested']),
          stale: z.boolean(),
        })
        .nullable(),
    })
    .nullable(),
});
export type PullRequestStackLayer = z.infer<typeof PullRequestStackLayer>;

export const PullRequestStack = z.strictObject({
  status: z.enum(['linear', 'forked', 'cycle', 'broken', 'truncated']),
  root: z.string().nullable(),
  openBelow: z.boolean(),
  openAbove: z.boolean(),
  layers: z.array(PullRequestStackLayer).min(1),
  position: z.int().positive().nullable(),
  total: z.int().positive().nullable(),
  observedAt: z.iso.datetime(),
});
export type PullRequestStack = z.infer<typeof PullRequestStack>;

export const PullRequestLineage = z.strictObject({
  stack: PullRequestStack,
  parent: z
    .strictObject({ sessionId: Identifier, title: z.string(), branch: z.string().nullable() })
    .nullable(),
});
export type PullRequestLineage = z.infer<typeof PullRequestLineage>;

export const PullRequestBaseOption = z.strictObject({
  branch: z.string().min(1).max(255),
  parent: z.strictObject({ sessionId: Identifier, title: z.string() }).nullable(),
});
export type PullRequestBaseOption = z.infer<typeof PullRequestBaseOption>;

const known = { branch: z.string().optional() };
const observed = {
  head: CommitSha,
  observedAt: z.iso.datetime(),
  wakes: z.array(PullRequestWakeEvent),
  lineage: PullRequestLineage.optional(),
};

export const PullRequestView = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hidden'),
    reason: z.enum(['no_paddock', 'detached', 'not_github', 'default_branch', 'nothing_to_open']),
    ...known,
  }),
  z.strictObject({ kind: z.literal('gh_missing'), ...known }),
  z.strictObject({ kind: z.literal('gh_signed_out'), ...known }),
  z.strictObject({ kind: z.literal('read_failed'), ...known }),
  z.strictObject({
    kind: z.literal('open'),
    branch: z.string(),
    base: z.string(),
    pr: PullRequestSummary,
    push: z.boolean(),
    mergeTarget: PullRequestMergeTarget.optional(),
    sync: z.literal(true).optional(),
    reviewObservation: z.strictObject({ baseSha: CommitSha, stale: z.boolean() }).optional(),
    evidenceBlock: z
      .strictObject({ state: PrBodyWriteState, headSha: CommitSha.nullable() })
      .optional(),
    ...observed,
  }),
  z.strictObject({
    kind: z.literal('none'),
    branch: z.string(),
    base: z.string(),
    action: z.enum(['push_and_open', 'open', 'sync']).nullable(),
    previous: PullRequestSummary.nullable(),
    deleteTarget: PullRequestMergeTarget.optional(),
    baseOptions: z.array(PullRequestBaseOption).min(2).optional(),
    ...observed,
  }),
]);
export type PullRequestView = z.infer<typeof PullRequestView>;

export const PullRequestBaseBranch = z
  .string()
  .max(255)
  .regex(
    /^(?![-/.])(?!@$)(?!HEAD$)(?!.*(?:\.\.|@\{|\/\.|\/\/|\.lock(?:\/|$)|[/.]$))[^\p{Cc}\s~^:?*[\\]+$/u,
  );
export const isGitBranchName = (value: string) => PullRequestBaseBranch.safeParse(value).success;

export const PullRequestDraftRequest = z.strictObject({
  operationId: Identifier,
  base: PullRequestBaseBranch.optional(),
  via: PrOpenVia.optional(),
});
export type PullRequestDraftRequest = z.infer<typeof PullRequestDraftRequest>;

export const PullRequestImagesBranch = z
  .string()
  .regex(
    /^(?!HEAD$)(?!.*\.\.)(?!.*(?:\/\.|\.lock(?:\/|$)|\/\/|[./]$|\s))[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/,
  );
export type PullRequestImagesBranch = z.infer<typeof PullRequestImagesBranch>;

export const PullRequestImagesConfig = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('off') }),
  z.strictObject({ mode: z.literal('same_repo_branch'), branch: PullRequestImagesBranch }),
  z.strictObject({
    mode: z.literal('dedicated_repo'),
    repository: z.string().trim().min(1).max(512),
    branch: PullRequestImagesBranch,
  }),
]);
export type PullRequestImagesConfig = z.infer<typeof PullRequestImagesConfig>;

const visibility = z.enum(['public', 'private']).nullable();
export const PullRequestImagesInspection = z.strictObject({
  config: PullRequestImagesConfig,
  resolvedRepository: z.string().nullable(),
  branch: PullRequestImagesBranch.nullable(),
  visibility,
  canPush: z.boolean().nullable(),
  branchState: z.enum(['absent', 'marker_verified', 'unmarked_conflict', 'empty_repo', 'unknown']),
  errorReason: z
    .enum([
      'not_github',
      'gh_missing',
      'gh_signed_out',
      'repo_not_found',
      'no_push_permission',
      'empty_repo',
      'unmarked_conflict',
      'unreadable',
    ])
    .nullable(),
});
export type PullRequestImagesInspection = z.infer<typeof PullRequestImagesInspection>;

const captureIds = z.tuple([Identifier, Identifier]);
const proofImagesDraft = z.strictObject({
  configured: z.boolean(),
  destination: z
    .strictObject({ repository: z.string(), branch: PullRequestImagesBranch, visibility })
    .nullable(),
  eligiblePairs: z.array(
    z.strictObject({
      pairKey: z.string(),
      scenarioId: Identifier,
      scenarioRevision: z.int().positive(),
      viewport: z.strictObject({ width: z.int().positive(), height: z.int().positive() }),
      theme: z.enum(['light', 'dark']),
      baseCaptureId: Identifier,
      headCaptureId: Identifier,
      pixelDiffRatio: z.number().min(0).max(1).nullable(),
    }),
  ),
  stalePairCount: z.int().nonnegative(),
  unavailableReason: z.enum(['uncommitted', 'base_differs', 'none_captured']).nullable(),
  consentFingerprint: z.string().nullable(),
});

export const PullRequestDraft = z.strictObject({
  title: z.string(),
  body: z.string(),
  head: PullRequestHead,
  base: z.string(),
  repository: z.string(),
  mergeBase: CommitSha.nullable(),
  proofImages: proofImagesDraft.optional(),
  source: z.enum(['model', 'commits']),
  summaryOrigin: PrSummaryOrigin,
  blockDigest: PrBlockDigest.nullable(),
  inheritedFromParent: z
    .strictObject({
      commits: z.int().nonnegative().nullable(),
      parentSessionId: Identifier,
      parentTitle: z.string(),
      forkCommit: CommitSha,
      baseTree: CommitSha,
    })
    .optional(),
});
export type PullRequestDraft = z.infer<typeof PullRequestDraft>;

export const OpenPullRequest = z.strictObject({
  operationId: Identifier,
  title: z.string().trim().min(1).max(256),
  body: z.string(),
  proofImages: z
    .strictObject({ consentFingerprint: z.string().min(1), pairCaptureIds: z.array(captureIds) })
    .optional(),
  head: PullRequestHead,
  base: PullRequestBaseBranch,
  repository: z.string().min(1).max(512),
  mergeBase: CommitSha.nullable(),
  blockDigest: PrBlockDigest.optional(),
});
export type OpenPullRequest = z.infer<typeof OpenPullRequest>;

export const PullRequestPushCheck = OpenPullRequest.pick({
  head: true,
  base: true,
  repository: true,
  mergeBase: true,
});
export type PullRequestPushCheck = z.infer<typeof PullRequestPushCheck>;

export function* pullRequestSections(body: string) {
  let previous: { start: number; name: string } | undefined;
  let fence = '';
  let offset = 0;
  for (const raw of body.split('\n')) {
    const start = offset;
    offset += raw.length + 1;
    const line = raw.trimEnd();
    if (/[\r\u2028\u2029]/.test(line)) continue;
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && line.length === mark[0].length) fence = '';
      continue;
    }
    if (mark?.[1] && !(mark[1][0] === '`' && line.includes('`', mark[0].length))) {
      fence = mark[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,2})[ \t]+/.exec(line);
    if (!heading) continue;
    let end = line.length;
    while (end > heading[0].length && line[end - 1] === '#') end--;
    if (line[end - 1] !== ' ' && line[end - 1] !== '\t') end = line.length;
    if (previous) yield { ...previous, end: start };
    previous = {
      start,
      name: heading[1] === '##' ? line.slice(heading[0].length, end).trim().toLowerCase() : '',
    };
  }
  if (previous) yield { ...previous, end: body.length };
}

export function hasProofBriefHeading(body: string): boolean {
  for (const section of pullRequestSections(body)) {
    if (section.name === 'proof brief') return true;
  }
  return false;
}

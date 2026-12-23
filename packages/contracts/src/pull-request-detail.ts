import { z } from 'zod';
import { GitHubNumber, GitHubRepository } from './attachments.ts';
import { Identifier } from './ids.ts';
import { PrBodyWriteState } from './pr-body.ts';
import { ActionsId } from './pull-request-checks.ts';
import {
  PullRequestHead,
  PullRequestLineage,
  PullRequestMergeTarget,
  PullRequestSummary,
} from './pull-requests.ts';

const sha = PullRequestHead.shape.commit;
const viewer = z.string().min(1).max(256);
const count = z.int().nonnegative();
const cursor = z.string().min(1).max(4096);
export const PullRequestDetailQuery = z.strictObject({
  expectedRepository: GitHubRepository,
  number: GitHubNumber,
  expectedViewer: viewer.optional(),
});
export type PullRequestDetailQuery = z.infer<typeof PullRequestDetailQuery>;
export const PullRequestTimelineQuery = PullRequestDetailQuery.extend({
  expectedViewer: viewer,
  expectedBaseSha: sha,
  expectedHeadSha: sha,
  cursor: cursor.optional(),
});
export type PullRequestTimelineQuery = z.infer<typeof PullRequestTimelineQuery>;
export const PullRequestDiffQuery = PullRequestTimelineQuery.extend({
  cursor: z
    .string()
    .regex(/^[1-9][0-9]{0,5}$/)
    .optional(),
  file: z.string().min(1).max(4096).optional(),
});
export type PullRequestDiffQuery = z.infer<typeof PullRequestDiffQuery>;
const trees = { baseTree: sha, headTree: sha };
const commits = { baseSha: sha, headSha: sha };
export const PrComparisonIdentity = z.strictObject({
  viewer,
  copyGeneration: z.int().positive(),
  ...commits,
  mergeBase: sha,
  ...trees,
});
export type PrComparisonIdentity = z.infer<typeof PrComparisonIdentity>;
export const PrBodySync = z.strictObject({
  status: z.enum([
    'no_markers',
    'stale',
    'synced',
    'pending_input',
    'section_removed',
    'body_write_denied',
    'edited_listener',
    'cap_reached',
    'sections_disabled',
    'no_room',
    'read_failed',
  ]),
  reason: z.string().min(1),
  action: z.enum(['attach', 'refresh']).nullable(),
});
export type PrBodySync = z.infer<typeof PrBodySync>;
export const RefreshPrEvidenceBlock = z.strictObject({
  expectedRepository: GitHubRepository,
  number: GitHubNumber,
  branch: PullRequestHead.shape.branch,
  expectedHeadSha: sha,
  comparisonIdentity: PrComparisonIdentity,
  operationId: Identifier,
});
export type RefreshPrEvidenceBlock = z.infer<typeof RefreshPrEvidenceBlock>;
export const PrEvidenceBlockResult = z.strictObject({ state: PrBodyWriteState, sync: PrBodySync });
export type PrEvidenceBlockResult = z.infer<typeof PrEvidenceBlockResult>;
const read = {
  repository: GitHubRepository,
  number: GitHubNumber,
  viewer,
  ...commits,
  truncated: z.boolean(),
  reason: z.string().nullable(),
};
export const PullRequestDetail = z.strictObject({
  ...read,
  pr: PullRequestSummary,
  author: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  additions: count,
  deletions: count,
  changedFiles: count,
  observedAt: z.iso.datetime(),
  labels: z.array(z.string()),
  reviewers: z.array(z.strictObject({ name: z.string(), state: z.string() })),
  currentChecks: z.array(
    z.strictObject({
      name: z.string(),
      workflow: z.string().nullable(),
      status: z.enum(['passed', 'failed', 'pending']),
      url: z.url().nullable(),
      runId: ActionsId.nullable(),
      jobId: ActionsId.nullable(),
    }),
  ),
  body: z.string(),
  sync: PrBodySync,
  context: z.enum(['author', 'review', 'unlinked']),
  comparison: z.strictObject({
    status: z.enum(['matched', 'stale', 'unavailable']),
    reason: z.string().nullable(),
    local: z.strictObject(trees).nullable(),
    remote: z.strictObject({ ...trees, mergeBase: sha }).nullable(),
  }),
  comparisonIdentity: PrComparisonIdentity.nullable(),
  mergeTarget: PullRequestMergeTarget.optional(),
  deleteTarget: PullRequestMergeTarget.optional(),
  lineage: PullRequestLineage.optional(),
});
export type PullRequestDetail = z.infer<typeof PullRequestDetail>;
export const PullRequestTimeline = z.strictObject({
  ...read,
  nextCursor: cursor.nullable(),
  items: z
    .array(
      z.strictObject({
        kind: z.enum(['comment', 'review', 'review_comment']),
        id: z.string(),
        author: z.string().nullable(),
        createdAt: z.iso.datetime(),
        body: z.string(),
        url: z.url(),
        threadId: z.string().nullable(),
        reviewState: z.string().nullable(),
        path: z.string().nullable(),
        line: z.int().positive().nullable(),
      }),
    )
    .max(100),
});
export type PullRequestTimeline = z.infer<typeof PullRequestTimeline>;
const diffFile = z.strictObject({
  path: z.string(),
  previousPath: z.string().nullable(),
  status: z.string(),
  additions: count,
  deletions: count,
  binary: z.boolean(),
  incomplete: z.boolean(),
  reason: z.string().nullable(),
});
export const PullRequestDiff = z.strictObject({
  ...read,
  nextCursor: cursor.nullable(),
  source: z.enum(['local_copy', 'gh_diff']),
  files: z.array(diffFile).max(100),
  file: diffFile
    .extend({
      before: z.string().nullable(),
      after: z.string().nullable(),
      patch: z.string().nullable(),
    })
    .nullable(),
});
export type PullRequestDiff = z.infer<typeof PullRequestDiff>;

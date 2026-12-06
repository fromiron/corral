import { z } from 'zod';
import { Identifier } from './ids.ts';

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
});
export type PullRequestSummary = z.infer<typeof PullRequestSummary>;

export const PullRequestHead = z.strictObject({
  branch: z.string().min(1).max(255),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
export type PullRequestHead = z.infer<typeof PullRequestHead>;

export const PullRequestView = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('hidden'),
    reason: z.enum(['no_paddock', 'detached', 'not_github', 'default_branch', 'nothing_to_open']),
  }),
  z.strictObject({ kind: z.literal('gh_missing') }),
  z.strictObject({ kind: z.literal('gh_signed_out') }),
  z.strictObject({ kind: z.literal('read_failed') }),
  z.strictObject({
    kind: z.literal('open'),
    branch: z.string(),
    base: z.string(),
    pr: PullRequestSummary,
    push: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('none'),
    branch: z.string(),
    base: z.string(),
    action: z.enum(['push_and_open', 'open', 'sync']).nullable(),
    previous: PullRequestSummary.nullable(),
  }),
]);
export type PullRequestView = z.infer<typeof PullRequestView>;

export const PullRequestDraftRequest = z.strictObject({ operationId: Identifier });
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
      'untrusted_project',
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
  unavailableReason: z
    .enum(['uncommitted', 'base_differs', 'none_captured', 'untrusted_project'])
    .nullable(),
  consentFingerprint: z.string().nullable(),
});

export const PullRequestDraft = z.strictObject({
  title: z.string(),
  body: z.string(),
  head: PullRequestHead,
  base: z.string(),
  proofImages: proofImagesDraft.optional(),
  source: z.enum(['model', 'commits']),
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
});
export type OpenPullRequest = z.infer<typeof OpenPullRequest>;

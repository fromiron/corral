import { z } from 'zod';
import { GitHubNumber, GitHubRepository, TextAttachment } from './attachments.ts';
import { Identifier } from './ids.ts';
import { ProjectPullRequestItem } from './pull-requests.ts';

const view = z.enum(['issues', 'pulls']);
const state = z.enum(['open', 'closed']);
const cursor = z.string().min(1).max(1024);
export const GitHubWorkQuery = z
  .strictObject({
    kind: view,
    state: state.default('open'),
    repository: GitHubRepository.optional(),
    after: cursor.optional(),
  })
  .refine((input) => !input.after || !!input.repository);
export type GitHubWorkQuery = z.infer<typeof GitHubWorkQuery>;

export const GitHubDetailQuery = z.strictObject({
  kind: z.enum(['issue', 'pull_request']),
  number: z.coerce.number().pipe(GitHubNumber),
  repository: GitHubRepository,
  expectedViewer: z.string().min(1).max(256).optional(),
});
export type GitHubDetailQuery = z.infer<typeof GitHubDetailQuery>;

const checks = z.enum(['passed', 'failed', 'pending']).nullable();

export const GitHubWorkItem = z.strictObject({
  number: GitHubNumber,
  title: z.string(),
  updatedAt: z.iso.datetime(),
  state: z.enum(['open', 'closed', 'merged']),
  author: z.string().nullable(),
  mine: z.boolean(),
  assigned: z.boolean(),
  assignees: z.array(z.string()),
  labels: z.array(z.string()),
  comments: z.int().nonnegative(),
  pull: z
    .strictObject({
      isDraft: z.boolean(),
      isFork: z.boolean(),
      checks,
      reviewDecision: ProjectPullRequestItem.shape.reviewDecision,
      reviewRequested: z.boolean(),
      additions: z.int().nonnegative(),
      deletions: z.int().nonnegative(),
      headRefName: z.string(),
      headRefOid: ProjectPullRequestItem.shape.headRefOid,
      baseRefName: z.string(),
    })
    .nullable(),
});
export type GitHubWorkItem = z.infer<typeof GitHubWorkItem>;
export const GitHubWorkList = z.strictObject({
  kind: view,
  state,
  observedAt: z.iso.datetime(),
  viewer: z.string().nullable(),
  repositories: z.array(
    z.strictObject({
      repository: GitHubRepository,
      projects: z.array(z.strictObject({ projectId: Identifier, name: z.string() })).min(1),
      items: z.array(GitHubWorkItem).max(50),
      next: cursor.nullable(),
      failure: z
        .enum(['gh_missing', 'gh_signed_out', 'rate_limited', 'read_failed', 'timeout'])
        .nullable(),
    }),
  ),
});
export type GitHubWorkList = z.infer<typeof GitHubWorkList>;
export type GitHubWorkSource = GitHubWorkList['repositories'][number];

export const GitHubWorkDetail = z.strictObject({
  attachment: TextAttachment,
  sections: z
    .array(
      z.strictObject({
        kind: z.enum(['body', 'files', 'comments']),
        start: z.int().nonnegative(),
        end: z.int().positive(),
      }),
    )
    .max(3),
  sessions: z.array(
    z.strictObject({
      sessionId: Identifier,
      title: z.string(),
      reviewHead: ProjectPullRequestItem.shape.headRefOid.optional(),
    }),
  ),
  pull: z
    .strictObject({ checks, state: z.enum(['open', 'closed', 'merged']), isFork: z.boolean() })
    .nullable(),
  links: z
    .array(
      z.strictObject({
        repository: GitHubRepository,
        number: GitHubNumber,
        title: z.string(),
        kind: z.enum(['issue', 'pull_request']),
        state: z.enum(['open', 'closed', 'merged']),
      }),
    )
    .max(10),
  moreLinks: z.boolean(),
});
export type GitHubWorkDetail = z.infer<typeof GitHubWorkDetail>;

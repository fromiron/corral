import type { GitHubPinDeniedReason } from '@corral/contracts';
import { z } from 'zod';
import { type GhResult, type GhRunner, isGhSignedOut } from './pull-requests/gh.ts';

const sharedFields = `
  number title body
  labels(first: 100) { totalCount nodes { name } }
  comments(last: 10) { totalCount nodes { body } }
`;

const linkFields = '{ totalCount nodes { repository { nameWithOwner } number state title } }';
export const headChecksQuery =
  'commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }';
export const headChecks = z.object({
  nodes: z.array(
    z
      .object({
        commit: z.object({
          oid: z.string(),
          statusCheckRollup: z.object({ state: z.string() }).nullable(),
        }),
      })
      .nullable(),
  ),
});
const query = (work: boolean) => `query ContextPin($owner: String!, $name: String!, $number: Int!) {
  ${work ? 'viewer { id }' : ''}
  repository(owner: $owner, name: $name) {
    ${work ? 'nameWithOwner' : ''}
    issueOrPullRequest(number: $number) {
      __typename
      ... on Issue { ${sharedFields} state updatedAt
        ${work ? 'closedByPullRequestsReferences(first: 10, includeClosedPrs: true) ' + linkFields : ''}
      }
      ... on PullRequest {
        ${sharedFields} prState: state isDraft baseRefName headRefName headRefOid
        ${work ? 'closingIssuesReferences(first: 10) ' + linkFields + ' headRepository { nameWithOwner } ' + headChecksQuery : ''}
        files(first: 100) { totalCount nodes { path additions deletions } }
      }
    }
  }
}`;

const connection = <T extends z.ZodType>(node: T) =>
  z.object({ totalCount: z.int().nonnegative(), nodes: z.array(node.nullable()).nullable() });
const workRepository = z.object({ nameWithOwner: z.string() });
const related = connection(
  z.object({
    repository: workRepository,
    number: z.int().positive(),
    title: z.string(),
    state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  }),
).nullish();
const fields = {
  number: z.int(),
  title: z.string(),
  body: z.string(),
  labels: connection(z.object({ name: z.string() })).nullable(),
  comments: connection(z.object({ body: z.string() })),
};
const itemSchema = z.discriminatedUnion('__typename', [
  z.object({
    ...fields,
    __typename: z.literal('Issue'),
    state: z.enum(['OPEN', 'CLOSED']),
    updatedAt: z.iso.datetime(),
    closedByPullRequestsReferences: related,
  }),
  z.object({
    ...fields,
    __typename: z.literal('PullRequest'),
    prState: z.enum(['OPEN', 'CLOSED', 'MERGED']),
    isDraft: z.boolean(),
    closingIssuesReferences: related,
    headRepository: workRepository.nullish(),
    commits: headChecks.nullish(),
    baseRefName: z.string().min(1),
    headRefName: z.string(),
    headRefOid: z.string().regex(/^[a-f0-9]{40}$/),
    files: connection(
      z.object({ path: z.string(), additions: z.int(), deletions: z.int() }),
    ).nullable(),
  }),
]);

const envelope = z.object({
  data: z
    .object({
      viewer: z.object({ id: z.string() }).optional(),
      repository: z
        .object({ nameWithOwner: z.string().optional(), issueOrPullRequest: itemSchema.nullable() })
        .nullable(),
    })
    .nullish(),
  errors: z
    .array(
      z.object({
        type: z.string().optional(),
        message: z.string().optional(),
        path: z.array(z.union([z.string(), z.number()])).optional(),
      }),
    )
    .optional(),
});

const messages = {
  not_github: 'the work folder is not a GitHub repository',
  gh_missing: 'gh is not installed',
  gh_signed_out: 'gh is not signed in',
  rate_limited: 'GitHub rate limit reached',
  timeout: 'GitHub did not respond within 30 seconds',
  read_failed: 'GitHub could not be read',
  is_issue: 'the number refers to an issue',
  is_pull_request: 'the number refers to a pull request',
} satisfies Record<GitHubPinDeniedReason, string>;

export function denyGitHubPin(reason: GitHubPinDeniedReason) {
  return { ok: false, code: 'CAPABILITY_DENIED', reason, message: messages[reason] } as const;
}

const rateLimit = /rate[ _-]?limit|\bHTTP\s+429\b/i;
function ghFailure(result: GhResult) {
  if (result.code === 'missing') return denyGitHubPin('gh_missing');
  if (result.code === 'timeout') return denyGitHubPin('timeout');
  if (isGhSignedOut(result)) return denyGitHubPin('gh_signed_out');
  if (result.code !== 0 && rateLimit.test(result.stderr ?? ''))
    return denyGitHubPin('rate_limited');
  return null;
}
const recentItem = z.object({
  number: z.int().positive(),
  title: z.string(),
  pull_request: z.object({}).nullish(),
});
export async function recentGitHubItems(gh: GhRunner, repo: string) {
  const result = await gh([
    'api',
    `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=30`,
    '--jq',
    'map({number,title,pull_request:(.pull_request // null)})',
  ]);
  const error = ghFailure(result);
  if (error) return error;
  if (result.code !== 0) return denyGitHubPin('read_failed');
  try {
    const items = z.array(recentItem).parse(JSON.parse(result.stdout));
    return {
      ok: true as const,
      items: items.slice(0, 30).map((v) => ({
        number: v.number,
        title: v.title,
        kind: v.pull_request ? ('pull_request' as const) : ('issue' as const),
      })),
    };
  } catch {
    return denyGitHubPin('read_failed');
  }
}
export async function readGitHubPin(
  gh: GhRunner,
  owner: string,
  name: string,
  number: number,
  work = false,
) {
  const result = await gh([
    'api',
    'graphql',
    '-f',
    `query=${query(work)}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `number=${number}`,
  ]);
  const unavailable = ghFailure(result);
  if (unavailable) return unavailable;
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return denyGitHubPin('read_failed');
  }
  const response = envelope.safeParse(raw);
  if (!response.success) return denyGitHubPin('read_failed');
  const { data, errors = [] } = response.data;
  if (errors.some((error) => error.type === 'RATE_LIMITED' || rateLimit.test(error.message ?? '')))
    return denyGitHubPin('rate_limited');
  const target = data?.repository?.issueOrPullRequest;
  if (
    target === null &&
    (result.code === 0 || errors.length > 0) &&
    errors.every(
      (error) =>
        error.type === 'NOT_FOUND' &&
        error.path?.length === 2 &&
        error.path[0] === 'repository' &&
        error.path[1] === 'issueOrPullRequest',
    )
  )
    return {
      ok: false,
      code: 'TARGET_NOT_FOUND',
      message: 'no such issue or pull request',
    } as const;
  if (result.code !== 0 || errors.length || !target || target.number !== number)
    return denyGitHubPin('read_failed');
  return {
    ok: true,
    target,
    viewer: data?.viewer?.id,
    repository: data?.repository?.nameWithOwner,
  } as const;
}

import {
  type GitHubDetailQuery,
  GitHubRepository,
  GitHubWorkDetail,
  GitHubWorkItem,
  GitHubWorkList,
  type GitHubWorkQuery,
  type GitHubWorkSource,
} from '@corral/contracts';
import { type ProjectSummary, redactCredentialsAndPaths, type WorkSession } from '@corral/core';
import { z } from 'zod';
import { readGitHubAttachment } from './context-pins.ts';
import { headChecks, headChecksQuery } from './github-pin-read.ts';
import { type GhRunner, ghReadFailure } from './pull-requests/gh.ts';
import { summarizeReview } from './pull-requests/service.ts';

type Binding = { bindingId: string; root: string; originRepository: string | null };
type Dependencies = {
  gh: GhRunner;
  now(): string;
  projects(): Promise<ProjectSummary[]>;
  project(id: string): Promise<Binding | null>;
  sessions(id: string): Promise<WorkSession[]>;
};

export async function githubBinding(
  deps: Pick<Dependencies, 'project' | 'projects'>,
  projectId: string,
  repository: string,
) {
  if (!(await deps.projects()).some((p) => p.projectId === projectId && !p.archivedAt)) return null;
  const binding = await deps.project(projectId);
  return binding?.originRepository?.toLowerCase() === repository.toLowerCase() ? binding : null;
}
export const activeGithubViewer = (gh: GhRunner) => gh(['api', 'user', '--jq', '.node_id']);
const login = z.object({ login: z.string() });
const nodes = <T extends z.ZodType>(schema: T) => z.object({ nodes: z.array(schema.nullable()) });
const common = z.object({
  number: z.int().positive(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  author: login.nullable(),
  labels: nodes(z.object({ name: z.string() })).nullable(),
  assignees: nodes(login),
  comments: z.object({ totalCount: z.int().nonnegative() }),
});
const pull = common.extend({
  headRefName: z.string(),
  headRefOid: z.string(),
  baseRefName: z.string(),
  isDraft: z.boolean(),
  headRepository: z.object({ nameWithOwner: z.string() }).nullable(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  reviewDecision: z.string().nullable(),
  reviewRequests: nodes(z.object({ requestedReviewer: login.partial().nullable() })).nullable(),
  commits: headChecks,
});
const result = (isPr: boolean) =>
  z.object({
    errors: z.array(z.unknown()).max(0).optional(),
    data: z.object({
      viewer: login.extend({ id: z.string().min(1) }),
      repository: z.object({
        nameWithOwner: z.string(),
        items: z.object({
          nodes: z.array(isPr ? pull : common).max(50),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        }),
      }),
    }),
  });

function query({ kind, state }: GitHubWorkQuery) {
  const pr = kind === 'pulls';
  const states = state === 'open' ? 'OPEN' : pr ? 'CLOSED, MERGED' : 'CLOSED';
  return `query Workspace($owner: String!, $name: String!, $cursor: String) {
   viewer { id login }
   repository(owner: $owner, name: $name) {
     nameWithOwner
     items: ${pr ? 'pullRequests' : 'issues'}(states: [${states}], first: 50, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
       pageInfo { hasNextPage endCursor }
       nodes {
         number title updatedAt state author { login }
         labels(first: 30) { nodes { name } }
         assignees(first: 30) { nodes { login } }
         comments(first: 1) { totalCount }
         ${
           pr
             ? `isDraft additions deletions headRefName headRefOid baseRefName headRepository { nameWithOwner }
         reviewDecision reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } }
         ${headChecksQuery}`
             : ''
         }
       }
     }
   }
 }`;
}

function checkStatus(row: {
  headRefOid: string;
  commits?: z.infer<typeof headChecks> | null | undefined;
}) {
  const commit = row.commits?.nodes.at(-1)?.commit;
  if (!commit || commit.oid !== row.headRefOid) return null;
  switch (commit.statusCheckRollup?.state) {
    case 'SUCCESS':
      return 'passed';
    case 'FAILURE':
    case 'ERROR':
      return 'failed';
    case 'PENDING':
    case 'EXPECTED':
      return 'pending';
    default:
      return null;
  }
}
function toItem(
  row: z.infer<typeof common> | z.infer<typeof pull>,
  repository: string,
  viewer: string,
) {
  const clean = (value: string) => redactCredentialsAndPaths(value, []);
  const assignees = row.assignees.nodes.flatMap((v) => (v ? [v.login] : []));
  return GitHubWorkItem.parse({
    number: row.number,
    title: clean(row.title),
    state: row.state.toLowerCase(),
    updatedAt: row.updatedAt,
    author: row.author?.login ?? null,
    mine: row.author?.login === viewer,
    assigned: assignees.includes(viewer),
    labels: row.labels?.nodes.flatMap((v) => (v ? [clean(v.name)] : [])) ?? [],
    assignees,
    comments: row.comments.totalCount,
    pull:
      'headRefOid' in row
        ? {
            headRefOid: row.headRefOid,
            headRefName: clean(row.headRefName),
            baseRefName: clean(row.baseRefName),
            isDraft: row.isDraft,
            isFork: row.headRepository?.nameWithOwner.toLowerCase() !== repository.toLowerCase(),
            additions: row.additions,
            deletions: row.deletions,
            checks: checkStatus(row),
            reviewDecision: summarizeReview(row.reviewDecision ?? undefined),
            reviewRequested:
              row.reviewRequests?.nodes.some((v) => v?.requestedReviewer?.login === viewer) ??
              false,
          }
        : null,
  });
}

async function mapBounded<T, U>(list: T[], read: (entry: T) => Promise<U>) {
  const results: U[] = [];
  let next = 0;
  async function lane() {
    while (next < list.length) {
      const index = next++;
      results[index] = await read(list[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(list.length, 4) }, lane));
  return results;
}

type Scope = Pick<GitHubWorkSource, 'repository' | 'projects'>;
const failure = (
  scope: Scope,
  reason: NonNullable<GitHubWorkSource['failure']>,
): GitHubWorkSource => ({
  ...scope,
  items: [],
  next: null,
  failure: reason,
});

export class GitHubWork {
  private readonly pending = new Map<string, Promise<GitHubWorkList | null>>();
  private readonly deps: Dependencies;
  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  private async sources() {
    const projects = (await this.deps.projects()).filter((p) => !p.archivedAt);
    const bindings = await mapBounded(projects, async (p) => ({
      p,
      binding: await this.deps.project(p.projectId),
    }));
    const groups = new Map<string, Scope>();
    for (const { p, binding } of bindings) {
      const repository = binding?.originRepository;
      if (
        !repository ||
        !GitHubRepository.safeParse(repository).success ||
        redactCredentialsAndPaths(repository, []) !== repository
      )
        continue;
      const key = repository.toLowerCase();
      let scope = groups.get(key);
      if (!scope) {
        scope = { repository, projects: [] };
        groups.set(key, scope);
      }
      scope.projects.push({ projectId: p.projectId, name: p.name });
    }
    return groups;
  }

  async list(input: GitHubWorkQuery) {
    const key = JSON.stringify(input);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const read = this.load(input).finally(() => this.pending.delete(key));
    this.pending.set(key, read);
    return read;
  }

  private async load(input: GitHubWorkQuery) {
    const groups = await this.sources();
    const single = input.repository?.toLowerCase();
    if (single && !groups.has(single)) return null;
    const scopes = [...groups].filter(([id]) => !single || single === id).map(([, group]) => group);
    const readings = await mapBounded(scopes, async (scope) => {
      const [owner, name] = scope.repository.split('/');
      try {
        const response = await this.deps.gh([
          'api',
          'graphql',
          '-f',
          `query=${query(input)}`,
          '-f',
          `owner=${owner}`,
          '-f',
          `name=${name}`,
          ...(input.after ? ['-f', `cursor=${input.after}`] : []),
        ]);
        if (response.code !== 0) {
          const reason =
            response.code === 'timeout'
              ? 'timeout'
              : /rate limit|rate_limited/i.test(response.stderr ?? '')
                ? 'rate_limited'
                : ghReadFailure(response);
          return { scope, source: failure(scope, reason) };
        }
        const { data } = result(input.kind === 'pulls').parse(JSON.parse(response.stdout));
        if (data.repository.nameWithOwner.toLowerCase() !== scope.repository.toLowerCase())
          return { scope, source: failure(scope, 'read_failed') };
        const { pageInfo, nodes } = data.repository.items;
        const source: GitHubWorkSource = {
          ...scope,
          items: nodes.map((row) => toItem(row, scope.repository, data.viewer.login)),
          next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
          failure: null,
        };
        return { scope, source, viewer: data.viewer.id };
      } catch {
        return { scope, source: failure(scope, 'read_failed') };
      }
    });
    const account = readings.some((row) => row.viewer)
      ? await activeGithubViewer(this.deps.gh).catch(() => null)
      : null;
    const viewer = account?.code === 0 ? account.stdout.trim() : null;
    const current = readings.length ? await this.sources() : groups;
    const repositories = readings.flatMap(({ scope, source, viewer: id }) => {
      const retained = current.get(scope.repository.toLowerCase());
      if (!retained) return [];
      const projects = retained.projects.filter((p) =>
        scope.projects.some((before) => before.projectId === p.projectId),
      );
      if (!projects.length) return [];
      if (id && id !== viewer) return [failure({ ...scope, projects }, 'read_failed')];
      return [{ ...source, projects }];
    });
    return GitHubWorkList.parse({
      kind: input.kind,
      state: input.state,
      viewer,
      observedAt: this.deps.now(),
      repositories,
    });
  }

  async detail(projectId: string, input: GitHubDetailQuery) {
    const active = () => githubBinding(this.deps, projectId, input.repository);
    const binding = await active();
    if (!binding) return null;
    const [owner, name] = input.repository.split('/');
    if (!owner || !name) return null;
    const clean = (value: string) =>
      redactCredentialsAndPaths(value, [binding.root]).replace(/[\p{Cs}\0]/gu, '�');
    const result = await readGitHubAttachment(
      this.deps,
      {
        repository: input.repository,
        origin: { owner, name },
        clean,
      },
      input,
      true,
    );
    if (!result.ok) return result;
    const { viewer, repository, target } = result.read;
    if (
      !viewer ||
      (input.expectedViewer && viewer !== input.expectedViewer) ||
      repository?.toLowerCase() !== input.repository.toLowerCase()
    )
      return null;
    const pr = target.__typename === 'PullRequest';
    const refs = pr ? target.closingIssuesReferences : target.closedByPullRequestsReferences;
    const links = (refs?.nodes ?? []).slice(0, 10).flatMap((ref) =>
      ref && GitHubRepository.safeParse(ref.repository.nameWithOwner).success
        ? [
            {
              repository: ref.repository.nameWithOwner,
              number: ref.number,
              title: clean(ref.title),
              kind: pr ? 'issue' : 'pull_request',
              state: ref.state.toLowerCase(),
            },
          ]
        : [],
    );
    const sessions = (await this.deps.sessions(projectId))
      .filter(
        (s) =>
          !s.archivedAt &&
          s.projectId === projectId &&
          (s.entries.some((entry) =>
            entry.attachments?.some(
              ({ provenance: ref }) =>
                ref?.kind === input.kind &&
                ref.number === input.number &&
                ref.repository.toLowerCase() === input.repository.toLowerCase(),
            ),
          ) ||
            (input.kind === 'pull_request' &&
              s.reviewPrOrigin?.repository.toLowerCase() === input.repository.toLowerCase() &&
              s.reviewPrOrigin.number === input.number)),
      )
      .map(({ sessionId, title, reviewPrOrigin: origin }) => ({
        sessionId,
        title,
        ...(pr &&
        origin?.repository.toLowerCase() === input.repository.toLowerCase() &&
        origin.number === input.number
          ? { reviewHead: origin.headSha }
          : {}),
      }));
    const account = await activeGithubViewer(this.deps.gh).catch(() => null);
    if (
      account?.code !== 0 ||
      account.stdout.trim() !== viewer ||
      (await active())?.bindingId !== binding.bindingId
    )
      return null;
    return {
      ok: true as const,
      detail: GitHubWorkDetail.parse({
        attachment: result.attachment,
        sections: result.sections,
        sessions,
        pull: pr
          ? {
              state: target.prState.toLowerCase(),
              isFork:
                target.headRepository?.nameWithOwner.toLowerCase() !==
                input.repository.toLowerCase(),
              checks: checkStatus(target),
            }
          : null,
        links,
        moreLinks: (refs?.totalCount ?? 0) > links.length,
      }),
    };
  }
}

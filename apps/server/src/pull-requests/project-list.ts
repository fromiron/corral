import {
  type ProjectPullRequestFilter,
  ProjectPullRequestItem,
  type ProjectPullRequestList,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { gitText } from '../files/git.ts';
import { type GhResult, type GhRunner, ghReadFailure } from './gh.ts';
import { prTitle, type RawPr, summarizeChecks, summarizeReview } from './service.ts';
import { headInRepository } from './stack.ts';

const FIELDS =
  'number,title,url,isDraft,author,headRefName,headRefOid,baseRefName,headRepositoryOwner,headRepository,statusCheckRollup,reviewDecision,updatedAt';
const FILTER_ARGS: Record<ProjectPullRequestFilter, string[]> = {
  all: [],
  review_requested: ['--search', 'review-requested:@me'],
  mine: ['--author', '@me'],
};
type Observation = Extract<ProjectPullRequestList, { kind: 'ready' }>;
type Project = { bindingId: string; root: string; repository: string; projectId: string };
type Candidate = {
  sessionId: string;
  title: string;
  path: string;
  generation: number;
  reviewRepository: string | null;
  reviewNumber: number | null;
};
type Link = NonNullable<ProjectPullRequestItem['linkedSession']>;
type Dependencies = {
  db: Db;
  gh: GhRunner;
  now(): string;
  project(
    projectId: string,
  ): Promise<{ bindingId: string; root: string; originRepository: string | null } | null>;
};

function projectItem(row: RawPr & { author?: { login: string } | null }, project: Project) {
  return ProjectPullRequestItem.parse({
    number: row.number,
    title: prTitle(row.title, [project.root]),
    url: row.url,
    isDraft: row.isDraft,
    author: row.author?.login ?? null,
    headRefName: row.headRefName,
    headRefOid: row.headRefOid,
    baseRefName: row.baseRefName,
    isFork: !headInRepository(row, project.repository),
    checks: summarizeChecks(row.statusCheckRollup ?? []),
    reviewDecision: summarizeReview(row.reviewDecision),
    updatedAt: row.updatedAt,
    linkedSession: null,
  });
}

type AccountScope = {
  id: string;
  pending: Map<string, Promise<ProjectPullRequestList>>;
  observations: Map<string, Observation>;
};

export class ProjectPullRequests {
  private account?: AccountScope;

  private readonly deps: Dependencies;

  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  private async viewer() {
    const result = await this.deps
      .gh(['api', 'user', '--jq', '.id'])
      .catch((): GhResult => ({ code: 1, stdout: '' }));
    const id = result.stdout.trim();
    if (result.code !== 0 || !/^[1-9]\d*$/.test(id)) {
      this.account = undefined;
      return { failure: ghReadFailure(result) } as const;
    }
    if (this.account?.id !== id) this.account = { id, pending: new Map(), observations: new Map() };
    return { account: this.account } as const;
  }

  async list(project: Project, filter: ProjectPullRequestFilter): Promise<ProjectPullRequestList> {
    const viewer = await this.viewer();
    if (!viewer.account)
      return { kind: viewer.failure, repository: project.repository, filter, lastObserved: null };
    const { account } = viewer;
    const key = JSON.stringify([
      project.projectId,
      project.bindingId,
      project.root,
      project.repository.toLowerCase(),
      filter,
    ]);
    const pending = account.pending.get(key);
    if (pending) return pending;
    const request = this.read(project, filter, key, account).finally(() =>
      account.pending.delete(key),
    );
    account.pending.set(key, request);
    return request;
  }

  private async observe(project: Project, filter: ProjectPullRequestFilter) {
    const { repository } = project;
    const list = (args: string[], limit: string) =>
      this.deps.gh([
        'pr',
        'list',
        '--repo',
        repository,
        '--state',
        'open',
        ...args,
        '--limit',
        limit,
        '--json',
        FIELDS,
      ]);
    const result = await list(FILTER_ARGS[filter], '51');
    if (result.code !== 0) return ghReadFailure(result);
    const rows: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(rows)) return 'read_failed';
    if (!rows.length && filter !== 'all') {
      const access = await list([], '1');
      if (access.code !== 0) return ghReadFailure(access);
      if (!Array.isArray(JSON.parse(access.stdout))) return 'read_failed';
    }
    return {
      kind: 'ready',
      repository,
      filter,
      observedAt: this.deps.now(),
      truncated: rows.length > 50,
      items: rows.slice(0, 50).map((row) => projectItem(row, project)),
    } satisfies Observation;
  }

  private async read(
    project: Project,
    filter: ProjectPullRequestFilter,
    key: string,
    account: AccountScope,
  ): Promise<ProjectPullRequestList> {
    const { repository } = project;
    const result = await this.observe(project, filter).catch(() => 'read_failed' as const);
    if (result === 'gh_missing' || result === 'gh_signed_out') {
      if (this.account === account) this.account = undefined;
      return { kind: result, repository, filter, lastObserved: null };
    }
    const verified = await this.viewer();
    if (verified.account !== account)
      return { kind: verified.failure ?? 'read_failed', repository, filter, lastObserved: null };
    const observation = result === 'read_failed' ? account.observations.get(key) : result;
    if (!observation) return { kind: 'read_failed', repository, filter, lastObserved: null };
    const linked = await this.withSessions(project, observation);
    const rechecked = await this.viewer();
    const binding = await this.deps.project(project.projectId);
    if (
      rechecked.account !== account ||
      this.account !== account ||
      binding?.bindingId !== project.bindingId ||
      binding.root !== project.root ||
      binding.originRepository?.toLowerCase() !== repository.toLowerCase()
    ) {
      account.observations.delete(key);
      return { kind: rechecked.failure ?? 'read_failed', repository, filter, lastObserved: null };
    }
    if (result === 'read_failed') return { kind: result, repository, filter, lastObserved: linked };
    account.observations.set(key, result);
    return linked;
  }

  private candidates(project: Project) {
    return this.deps.db
      .prepare<[string, string], Candidate>(`
      SELECT s.id AS sessionId, s.title, w.worktree_path AS path, w.copy_generation AS generation,
        json_extract(s.review_pr_origin_json, '$.repository') AS reviewRepository,
        json_extract(s.review_pr_origin_json, '$.number') AS reviewNumber
      FROM work_sessions s JOIN session_worktrees w ON w.session_id=s.id
      WHERE s.project_id=? AND w.binding_id=? AND s.archived_at IS NULL AND w.removed_at IS NULL
      ORDER BY s.id`)
      .all(project.projectId, project.bindingId);
  }

  private async withSessions(project: Project, observed: Observation): Promise<Observation> {
    if (observed.items.every((item) => item.isFork)) return observed;
    const generations = new Map(
      this.candidates(project).map((row) => [row.sessionId, row.generation]),
    );
    if (!generations.size) return observed;
    const registered = await gitText(project.root, ['worktree', 'list', '--porcelain', '-z']).catch(
      () => '',
    );
    const branches = new Map<string, string | null>();
    for (const record of registered.split('\0\0')) {
      const [path, ...fields] = record.split('\0');
      if (!path?.startsWith('worktree ') || fields.some((field) => field.startsWith('prunable')))
        continue;
      const branch = fields.find((field) => field.startsWith('branch refs/heads/'));
      branches.set(
        path.slice('worktree '.length),
        branch?.slice('branch refs/heads/'.length) ?? null,
      );
    }
    const reviews = new Map<number, Link>();
    const authors = new Map<string, Link>();
    for (const candidate of this.candidates(project)) {
      const { sessionId, title, reviewRepository, reviewNumber } = candidate;
      const branch = branches.get(candidate.path);
      if (branch === undefined || generations.get(sessionId) !== candidate.generation) continue;
      if (reviewRepository !== null) {
        if (
          reviewRepository.toLowerCase() === project.repository.toLowerCase() &&
          reviewNumber !== null &&
          !reviews.has(reviewNumber)
        )
          reviews.set(reviewNumber, { sessionId, title, kind: 'review' });
      } else if (branch && !authors.has(branch)) {
        authors.set(branch, { sessionId, title, kind: 'author' });
      }
    }
    return {
      ...observed,
      items: observed.items.map((item) => ({
        ...item,
        linkedSession: item.isFork
          ? null
          : (reviews.get(item.number) ?? authors.get(item.headRefName) ?? null),
      })),
    };
  }
}

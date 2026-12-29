import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  type CreatePrReviewSessionRequest,
  isGitBranchName,
  PullRequestSummary,
  type PullRequestView,
  ReviewPrOrigin,
  SESSION_TITLE_MAX,
  TreeHash,
} from '@corral/contracts';
import {
  type CreatePrReviewSessionResponse,
  planSessionCreate,
  type WorkSession,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import { checkGitEnvironment, git, gitText } from '../files/git.ts';
import { WorkspaceError, type WorkspaceService } from '../files/service.ts';
import { inspectReviewTree } from '../repo-config/review-tree.ts';
import {
  type GhRunner,
  type ghReadFailure,
  parseGitHubRemote,
  prViewer,
  repositoryReadFailure,
} from './gh.ts';
import { type RawPr, summarize } from './service.ts';
import { headInRepository } from './stack.ts';

const conflict = (message: string) => new WorkspaceError('REVISION_CONFLICT', message);
const denied = (message: string) => new WorkspaceError('CAPABILITY_DENIED', message);
const missing = (message: string) => new WorkspaceError('TARGET_NOT_FOUND', message);
export class PrReadError extends Error {
  readonly kind: ReturnType<typeof ghReadFailure>;
  constructor(kind: PrReadError['kind']) {
    super('The pull request could not be read');
    this.kind = kind;
  }
}
const fields =
  'number,url,title,state,isDraft,headRepositoryOwner,headRepository,headRefName,baseRefName,headRefOid,baseRefOid,statusCheckRollup,reviewDecision,mergeable';
type Observation = { pr: PullRequestSummary; baseSha: string; observedAt: string; viewer?: string };
type Reservation = {
  session_id: string;
  binding_id: string;
  origin_json: string;
  title: string;
  created: number;
  published: number;
  request_hash: string;
};
type Refresh = {
  session_id: string;
  source_generation: number;
  origin_json: string;
  result_json: string | null;
};
type Binding = { id: string; root_path: string };
type Dependencies = {
  db: Db;
  sessions: SqliteCorralRepository;
  files: WorkspaceService;
  gh: GhRunner;
  root: string;
  now: () => string;
  newId: () => string;
};

export function lastPrReviewObservation(db: Db, id: string): Observation | null {
  const value = db
    .prepare('SELECT view_json FROM pr_review_observations WHERE session_id=?')
    .pluck()
    .get(id) as string | undefined;
  return value ? JSON.parse(value) : null;
}

export function remoteReviewDrift(origin: ReviewPrOrigin, observation: Observation | null) {
  if (!observation) return null;
  if (observation.pr.headSha !== origin.headSha) return 'head_changed';
  if (observation.pr.baseRefName !== origin.baseRefName || observation.baseSha !== origin.baseSha)
    return 'base_changed';
  return null;
}

export class PrReviewSessions {
  private readonly deps: Dependencies;
  private readonly creating = new Map<string, Promise<unknown>>();
  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  private binding(projectId: string) {
    const binding = this.deps.db
      .prepare<[string], Binding>(
        'SELECT b.id,b.root_path FROM workspace_bindings b JOIN projects p ON b.project_id=p.id WHERE p.id=? AND p.deleted_at IS NULL AND p.archived_at IS NULL',
      )
      .get(projectId);
    if (!binding) throw missing('Link a project folder first');
    return binding;
  }

  private async repository(binding: Binding) {
    const url = await gitText(binding.root_path, ['config', '--get', 'remote.origin.url']).catch(
      () => '',
    );
    const repo = parseGitHubRemote(url);
    if (!repo) throw denied('A GitHub origin is required');
    return repo.owner + '/' + repo.name;
  }

  private async observe(repository: string, number: number, root: string): Promise<Observation> {
    try {
      const result = await this.deps.gh([
        'pr',
        'view',
        String(number),
        '--repo',
        repository,
        '--json',
        fields,
      ]);
      if (result.code !== 0)
        throw new PrReadError(await repositoryReadFailure(this.deps.gh, result));
      const raw: RawPr & { baseRefOid: string } = JSON.parse(result.stdout);
      if (
        raw.number !== number ||
        raw.url?.toLowerCase() !==
          `https://github.com/${repository.toLowerCase()}/pull/${number}` ||
        !headInRepository(raw, repository)
      )
        throw denied('Only pull requests from the same repository can be reviewed');
      if (
        !raw.headRefName ||
        !isGitBranchName(raw.baseRefName) ||
        !TreeHash.safeParse(raw.headRefOid).success ||
        !TreeHash.safeParse(raw.baseRefOid).success
      )
        throw conflict('Comparison unavailable: incomplete GitHub comparison');
      const pr = PullRequestSummary.parse(summarize(raw, raw.headRefName, [root]));
      return { pr, baseSha: raw.baseRefOid, observedAt: this.deps.now() };
    } catch (error) {
      if (error instanceof WorkspaceError || error instanceof PrReadError) throw error;
      throw new PrReadError('read_failed');
    }
  }

  private async fetchOrigin(
    binding: Binding,
    repository: string,
    observation: Observation,
  ): Promise<ReviewPrOrigin> {
    const root = binding.root_path;
    const { pr, baseSha, observedAt } = observation;
    const prefix = 'refs/corral/pr-review-fetch/' + randomUUID();
    const head = prefix + '/head',
      base = prefix + '/base';
    const env = { GIT_NO_REPLACE_OBJECTS: '1' };
    try {
      for (const deepen of [0, 64, 256, 1024]) {
        if (deepen && (await gitText(root, ['rev-parse', '--is-shallow-repository'])) !== 'true')
          break;
        await git(
          root,
          [
            'fetch',
            '--atomic',
            '--no-tags',
            '--no-recurse-submodules',
            '--no-write-fetch-head',
            '--refmap=',
            ...(deepen ? ['--deepen=' + deepen] : []),
            'origin',
            `+refs/pull/${pr.number}/head:${head}`,
            `+refs/heads/${pr.baseRefName}:${base}`,
          ],
          { env },
        );
        const [headSha, fetchedBase] = await Promise.all([
          gitText(root, ['rev-parse', head + '^{commit}'], env),
          gitText(root, ['rev-parse', base + '^{commit}'], env),
        ]);
        if (headSha !== pr.headSha || fetchedBase !== baseSha)
          throw conflict('Comparison unavailable: the GitHub refs moved during fetch');
        const mergeBase = await gitText(root, ['merge-base', '--all', head, base], env).catch(
          () => '',
        );
        if (TreeHash.safeParse(mergeBase).success)
          return ReviewPrOrigin.parse({
            repository,
            number: pr.number,
            headRefName: pr.headRefName,
            headSha,
            baseRefName: pr.baseRefName,
            baseSha,
            mergeBase,
            observedAt,
          });
      }
      throw conflict('Comparison unavailable: no unique merge base within the available history');
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw conflict('Comparison unavailable: the pull request refs could not be fetched');
    } finally {
      await git(root, ['update-ref', '--stdin'], {
        input: Buffer.from(`delete ${head}\ndelete ${base}\n`),
      });
    }
  }

  private command(projectId: string, commandId: string) {
    return this.deps.db
      .prepare<[string, string], Reservation>(
        'SELECT * FROM pr_review_session_commands WHERE project_id=? AND command_id=?',
      )
      .get(projectId, commandId);
  }

  create(
    projectId: string,
    input: CreatePrReviewSessionRequest,
  ): Promise<CreatePrReviewSessionResponse> {
    const previous = this.creating.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.reserve(projectId, input));
    this.creating.set(projectId, next);
    return next.finally(() => {
      if (this.creating.get(projectId) === next) this.creating.delete(projectId);
    });
  }

  private async requirePinnedCopy(sessionId: string, bindingId: string) {
    const { files } = this.deps;
    const copy = files.copyOf(sessionId);
    if (
      !copy?.pinnedHeadTree ||
      !(await files.desktopEditorTarget(sessionId, copy.copyGeneration, bindingId)).ok
    )
      throw missing('The pinned review copy is unavailable');
  }

  private async reserve(
    projectId: string,
    { commandId, number, expectedRepository }: CreatePrReviewSessionRequest,
  ) {
    const { db, sessions } = this.deps;
    const hash = createHash('sha256')
      .update(JSON.stringify({ number, expectedRepository: expectedRepository?.toLowerCase() }))
      .digest('hex');
    const prior = this.command(projectId, commandId);
    if (prior && prior.request_hash !== hash)
      throw conflict('This command ID was used for a different PR');
    if (prior?.published) {
      const session = sessions.session(prior.session_id);
      if (!session) throw missing('The review session has been deleted');
      await this.requirePinnedCopy(session.sessionId, prior.binding_id);
      return { session, created: !!prior.created };
    }
    const binding = this.binding(projectId);
    const repository = await this.repository(binding);
    if (expectedRepository && repository.toLowerCase() !== expectedRepository.toLowerCase())
      throw conflict('The linked repository changed');
    const pending =
      prior ??
      db
        .prepare<
          [string, string, number],
          Reservation
        >(`SELECT * FROM pr_review_session_commands WHERE project_id=? AND published=0
      AND lower(json_extract(origin_json,'$.repository'))=lower(?) AND json_extract(origin_json,'$.number')=? LIMIT 1`)
        .get(projectId, repository, number);
    const active = sessions.activeReview(projectId, repository, number);
    let origin: ReviewPrOrigin, title: string, id: string;
    if (pending) {
      origin = ReviewPrOrigin.parse(JSON.parse(pending.origin_json));
      if (
        pending.binding_id !== binding.id ||
        origin.repository.toLowerCase() !== repository.toLowerCase()
      )
        throw conflict('The linked repository changed');
      title = pending.title;
      id = pending.session_id;
    } else if (active?.reviewPrOrigin) {
      origin = active.reviewPrOrigin;
      title = active.title;
      id = active.sessionId;
    } else {
      const observation = await this.observe(repository, number, binding.root_path);
      origin = await this.fetchOrigin(binding, repository, observation);
      title = (`PR #${number} · ` + observation.pr.title).slice(0, SESSION_TITLE_MAX);
      id = this.deps.newId();
    }
    if (active) await this.requirePinnedCopy(active.sessionId, binding.id);
    if (!prior)
      db.prepare(
        `INSERT INTO pr_review_session_commands(project_id,command_id,request_hash,session_id,binding_id,origin_json,title,created,published) VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        projectId,
        commandId,
        hash,
        id,
        binding.id,
        JSON.stringify(origin),
        title,
        Number(!active && !pending),
        Number(!!active),
      );
    if (active) return { session: active, created: false };
    const path = join(this.deps.root, binding.id, id);
    const env = { ...(await checkGitEnvironment(binding.root_path)), GIT_NO_REPLACE_OBJECTS: '1' };
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    if (!existsSync(path))
      await git(binding.root_path, ['worktree', 'add', '--detach', path, origin.headSha], { env });
    const registered = await gitText(
      binding.root_path,
      ['worktree', 'list', '--porcelain', '-z'],
      env,
    );
    if (
      !registered.split('\0').includes('worktree ' + path) ||
      (await gitText(path, ['rev-parse', 'HEAD'], env)) !== origin.headSha ||
      (await gitText(path, ['symbolic-ref', '-q', 'HEAD'], env).catch(() => ''))
    )
      throw conflict('The reserved review worktree no longer matches the PR');
    const pinned = await this.pin(path, id, origin);
    if (this.binding(projectId).id !== binding.id) throw conflict('The linked folder changed');
    const session = db.transaction(() => {
      const result = sessions.saveSession(
        planSessionCreate({ projectId, title }, { now: this.deps.now(), sessionId: id }),
      );
      if (!result.ok) throw conflict(result.message);
      db.prepare('UPDATE work_sessions SET review_pr_origin_json=? WHERE id=?').run(
        JSON.stringify(origin),
        id,
      );
      db.prepare(`INSERT INTO session_worktrees(session_id,binding_id,worktree_path,base_commit,comparison_base_commit,base_tree,pinned_head_tree,review_config_json,created_at,copy_generation)
        VALUES(?,?,?,?,?,?,?,?,?,1)`).run(
        id,
        binding.id,
        path,
        origin.headSha,
        origin.mergeBase,
        pinned.baseTree,
        pinned.headTree,
        pinned.config,
        this.deps.now(),
      );
      db.prepare(
        'UPDATE pr_review_session_commands SET published=1 WHERE project_id=? AND session_id=?',
      ).run(projectId, id);
      return sessions.session(id)!;
    })();
    await this.deps.files.setupNewCopy(id);
    return { session, created: prior ? !!prior.created : !pending };
  }

  private async pin(path: string, id: string, origin: ReviewPrOrigin) {
    const env = { GIT_NO_REPLACE_OBJECTS: '1' };
    const [baseTree, headTree] = await Promise.all([
      gitText(path, ['rev-parse', origin.mergeBase + '^{tree}'], env),
      gitText(path, ['rev-parse', origin.headSha + '^{tree}'], env),
    ]);
    const config = JSON.stringify(await inspectReviewTree(path, headTree));
    await git(path, ['update-ref', '--stdin'], {
      env,
      input: Buffer.from(
        [
          `update refs/corral/${id}/base ${baseTree}`,
          ...Array.from(
            new Set([origin.headSha, origin.baseSha]),
            (commit) => `update refs/corral/${id}/pr/${commit} ${commit}`,
          ),
          '',
        ].join('\n'),
      ),
    });
    return { baseTree, headTree, config };
  }

  async view(session: WorkSession, readRemote: boolean): Promise<PullRequestView> {
    const origin = session.reviewPrOrigin!;
    const { db, files } = this.deps;
    const copy = files.copyOf(session.sessionId);
    if (!copy) return { kind: 'hidden', reason: 'no_paddock' };
    const discard = () =>
      db.prepare('DELETE FROM pr_review_observations WHERE session_id=?').run(session.sessionId);
    const viewer = await prViewer(this.deps.gh);
    if (viewer.kind) {
      discard();
      return { kind: viewer.kind, branch: origin.headRefName };
    }
    let observed = lastPrReviewObservation(db, session.sessionId);
    if (observed && observed.viewer !== viewer.id) {
      discard();
      observed = null;
    }
    if (readRemote || !observed) {
      try {
        observed = await this.observe(origin.repository, origin.number, copy.root);
      } catch (error) {
        if (error instanceof PrReadError && error.kind !== 'read_failed') discard();
        return {
          kind: error instanceof PrReadError ? error.kind : 'read_failed',
          branch: origin.headRefName,
        };
      }
      const current = await prViewer(this.deps.gh);
      if (current.id !== viewer.id) {
        discard();
        return { kind: current.kind ?? 'read_failed', branch: origin.headRefName };
      }
      if (files.copyOf(session.sessionId)?.copyGeneration !== copy.copyGeneration)
        return { kind: 'read_failed' };
      db.prepare('INSERT OR REPLACE INTO pr_review_observations VALUES(?,?)').run(
        session.sessionId,
        JSON.stringify({ ...observed, viewer: viewer.id }),
      );
    }
    const { pr, baseSha, observedAt } = observed;
    return {
      kind: 'open',
      branch: origin.headRefName,
      base: origin.baseRefName,
      pr,
      head: origin.headSha,
      observedAt,
      push: false,
      wakes: [],
      reviewObservation: {
        baseSha,
        stale: remoteReviewDrift(origin, observed) !== null,
      },
    };
  }

  async refresh(id: string, operationId: string) {
    const { db, files, sessions } = this.deps;
    const copy = files.copyOf(id);
    if (!copy) throw missing('The review copy is unavailable');
    const refreshed = await files.withReviewCopy(id, async () => {
      const session = sessions.session(id);
      const previous = session?.reviewPrOrigin;
      if (!session || !previous) throw denied('Only review sessions can refresh a PR');
      const prior = db
        .prepare<[string], Refresh>('SELECT * FROM pr_review_refresh_receipts WHERE operation_id=?')
        .get(operationId);
      if (prior && prior.session_id !== id)
        throw conflict('This operation belongs to another session');
      if (prior?.result_json) {
        const result = JSON.parse(prior.result_json) as
          | { session: WorkSession; copyGeneration: number }
          | { refusal: string };
        if ('refusal' in result) throw conflict(result.refusal);
        return result;
      }
      if (session.archivedAt) throw conflict('The review session is archived');
      if (
        db
          .prepare(
            'SELECT 1 FROM pr_review_refresh_receipts WHERE session_id=? AND operation_id<>? AND result_json IS NULL',
          )
          .get(id, operationId)
      )
        throw conflict('Resume the pending review refresh first');
      const generation = files.worktreeView(id)?.copyGeneration;
      if (!generation || (prior && prior.source_generation !== generation))
        throw conflict('The review copy changed');
      const binding = this.binding(session.projectId);
      if (
        (await this.repository(binding)).toLowerCase() !== previous.repository.toLowerCase() ||
        binding.root_path !== copy.root
      )
        throw conflict('The linked repository changed');
      const env = { ...(await checkGitEnvironment(copy.worktree)), GIT_NO_REPLACE_OBJECTS: '1' };
      const checkoutState = () =>
        gitText(
          copy.worktree,
          [
            'status',
            '--porcelain=v2',
            '--branch',
            '--untracked-files=all',
            '--ignore-submodules=none',
          ],
          env,
        );
      const checkClean = async () => {
        const state = await checkoutState();
        if (
          files.hasUnsafeWorktreeOwner(id) ||
          files.setupRunning(id) ||
          state.split('\n').some((line) => !line.startsWith('# '))
        )
          throw conflict(
            'Commit or remove local changes and finish active writes before refreshing',
          );
        return state;
      };
      await checkClean();
      const origin = prior
        ? ReviewPrOrigin.parse(JSON.parse(prior.origin_json))
        : await this.fetchOrigin(
            binding,
            previous.repository,
            await this.observe(previous.repository, previous.number, copy.root),
          );
      const beforeCheckout = await checkClean();
      if (
        sessions.session(id)?.archivedAt !== null ||
        files.worktreeView(id)?.copyGeneration !== generation ||
        this.binding(session.projectId).id !== binding.id
      )
        throw conflict('The review session changed');
      if (!prior)
        db.prepare(
          'INSERT INTO pr_review_refresh_receipts(operation_id,session_id,source_generation,origin_json) VALUES(?,?,?,?)',
        ).run(operationId, id, generation, JSON.stringify(origin));
      try {
        await git(
          copy.worktree,
          ['checkout', '--no-overwrite-ignore', '--detach', origin.headSha],
          { env },
        );
      } catch (error) {
        const afterCheckout = await checkoutState().catch(() => null);
        if (
          afterCheckout !== beforeCheckout ||
          (prior && beforeCheckout !== `# branch.oid ${previous.headSha}\n# branch.head (detached)`)
        )
          throw error;
        const refusal = 'Git refused checkout and the original review copy is intact';
        db.prepare('UPDATE pr_review_refresh_receipts SET result_json=? WHERE operation_id=?').run(
          JSON.stringify({ refusal }),
          operationId,
        );
        throw conflict(refusal);
      }
      const pinned = await this.pin(copy.worktree, id, origin);
      const refreshed = db.transaction(() => {
        const saved = db
          .prepare(
            `UPDATE session_worktrees SET base_commit=?,comparison_base_commit=?,base_tree=?,pinned_head_tree=?,review_config_json=?,reviewed_tree=NULL,reviewed_at=NULL,copy_generation=copy_generation+1 WHERE session_id=? AND copy_generation=? AND removed_at IS NULL`,
          )
          .run(
            origin.headSha,
            origin.mergeBase,
            pinned.baseTree,
            pinned.headTree,
            pinned.config,
            id,
            generation,
          );
        if (saved.changes !== 1) throw conflict('The review copy changed');
        db.prepare(
          'UPDATE work_sessions SET review_pr_origin_json=?, revision=revision+1,updated_at=? WHERE id=?',
        ).run(JSON.stringify(origin), this.deps.now(), id);
        db.prepare('DELETE FROM pr_review_observations WHERE session_id=?').run(id);
        const result = { session: sessions.session(id)!, copyGeneration: generation + 1 };
        db.prepare('UPDATE pr_review_refresh_receipts SET result_json=? WHERE operation_id=?').run(
          JSON.stringify(result),
          operationId,
        );
        return result;
      })();
      files.previewCandidates.invalidate(id);
      return refreshed;
    });
    await files.setupNewCopy(id);
    return refreshed;
  }
}

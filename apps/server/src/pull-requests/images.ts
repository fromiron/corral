import { createHash } from 'node:crypto';
import {
  type ErrorCode,
  type ProofBriefView,
  type PullRequestDraft,
  PullRequestImagesConfig,
  type PullRequestImagesInspection,
} from '@corral/contracts';
import { shareableVisuals } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { z } from 'zod';
import { observedPair } from './evidence.ts';
import { type GhResult, type GhRunner, isGhSignedOut, parseGitHubRemote } from './gh.ts';

type Inspection = PullRequestImagesInspection;
type Reason = NonNullable<Inspection['errorReason']>;
type BranchTip = { tip: string; tree: string };
const markerPath = '.corral-proof-assets';
const marker = '{"schemaVersion":1,"owner":"corral-proof-assets"}\n';
const markerSha = createHash('sha1')
  .update('blob ' + Buffer.byteLength(marker) + '\0' + marker)
  .digest('hex');
const oid = z.string().regex(/^[a-f0-9]{40}$/);
const object = z.object({ sha: oid });
const commitRef = z.object({ object: z.object({ sha: oid, type: z.literal('commit') }) });
const metadata = z.object({
  default_branch: z.string().min(1),
  visibility: z.enum(['public', 'private']),
  permissions: z.object({ push: z.boolean() }).nullish(),
  full_name: z.string().optional(),
});
export class PrImagesError extends Error {
  readonly reason: string;
  readonly code: ErrorCode;
  constructor(reason: string, code: ErrorCode = 'CAPABILITY_DENIED', message = reason) {
    super(message);
    this.reason = reason;
    this.code = code;
  }
}
export const consentChanged = () =>
  new PrImagesError(
    'consent_changed',
    'REVISION_CONFLICT',
    'The capture selection or destination changed. Review the draft again.',
  );
export function repositoryName(value: string) {
  const parsed =
    parseGitHubRemote(value) ??
    (/^[\w.-]+\/[\w.-]+$/.test(value) ? parseGitHubRemote('https://github.com/' + value) : null);
  return parsed ? parsed.owner + '/' + parsed.name : null;
}
function status(result: GhResult) {
  return Number(/HTTP\s+(\d{3})/i.exec(result.stderr ?? '')?.[1]);
}
function read<T>(result: GhResult, schema: z.ZodType<T>, fallback = 'unreadable'): T {
  if (result.code !== 0)
    throw new PrImagesError(
      result.code === 'missing' ? 'gh_missing' : isGhSignedOut(result) ? 'gh_signed_out' : fallback,
    );
  try {
    return schema.parse(JSON.parse(result.stdout));
  } catch {
    throw new PrImagesError(fallback);
  }
}

function writtenSha(result: GhResult) {
  const message = result.stderr ?? '';
  if (status(result) === 409 && /repository is empty/i.test(message))
    throw new PrImagesError('empty_repo');
  if (status(result) === 403 && /write access to repository not granted/i.test(message))
    throw new PrImagesError('no_push_permission');
  return read(result, object, 'upload_failed').sha;
}

export interface ImageLinks {
  base: string;
  head: string;
}
type ImageDependencies = {
  db: Db;
  gh: GhRunner;
  now: () => string;
  project: (projectId: string) => Promise<{ originRepository: string | null } | null>;
};
export class PullRequestImages {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly deps: ImageDependencies;
  constructor(deps: ImageDependencies) {
    this.deps = deps;
  }
  config(projectId: string): PullRequestImagesConfig {
    const row = this.deps.db
      .prepare('SELECT config_json FROM project_pr_images WHERE project_id=?')
      .get(projectId) as { config_json: string } | undefined;
    return row ? PullRequestImagesConfig.parse(JSON.parse(row.config_json)) : { mode: 'off' };
  }
  save(projectId: string, input: PullRequestImagesConfig) {
    let config = PullRequestImagesConfig.parse(input);
    if (config.mode === 'dedicated_repo') {
      const repository = repositoryName(config.repository);
      if (!repository) throw new PrImagesError('not_github', 'SCHEMA_INVALID');
      config = { ...config, repository };
    }
    this.deps.db
      .prepare(
        'INSERT INTO project_pr_images(project_id,config_json,updated_at) VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET config_json=excluded.config_json,updated_at=excluded.updated_at',
      )
      .run(projectId, JSON.stringify(config), this.deps.now());
    return config;
  }
  async settings(projectId: string) {
    const project = await this.deps.project(projectId);
    return { config: this.config(projectId), originRepository: project?.originRepository ?? null };
  }
  private api(path: string, method?: string, body?: unknown) {
    const args = ['api', path, '--hostname', 'github.com'];
    if (method) args.push('--method', method, '--input', '-');
    return this.deps.gh(args, body === undefined ? undefined : JSON.stringify(body));
  }
  private async ambiguousRepositoryError(
    fallback: 'repo_not_found' | 'unreadable',
  ): Promise<Reason> {
    const auth = await this.deps.gh(['auth', 'status', '--hostname', 'github.com']);
    if (auth.code === 'missing') return 'gh_missing';
    if (auth.code === 'timeout') return 'unreadable';
    return auth.code === 0 ? fallback : 'gh_signed_out';
  }
  private async inspect(
    projectId: string,
    headBranch?: string,
  ): Promise<{ inspection: Inspection; tip: BranchTip | null }> {
    const project = await this.deps.project(projectId);
    const config = this.config(projectId);
    const repository =
      config.mode === 'same_repo_branch'
        ? (project?.originRepository ?? null)
        : config.mode === 'dedicated_repo'
          ? config.repository
          : null;
    const branch = config.mode === 'off' ? null : config.branch;
    const inspection: Inspection = {
      config,
      resolvedRepository: repository,
      branch,
      visibility: null,
      canPush: null,
      branchState: 'unknown',
      errorReason: null,
    };
    const fail = (reason: Reason) => {
      inspection.errorReason = reason;
      if (reason === 'empty_repo' || reason === 'unmarked_conflict')
        inspection.branchState = reason;
      return { inspection, tip: null };
    };
    if (!branch) return { inspection, tip: null };
    if (!repository) return fail('not_github');
    const path = 'repos/' + repository;
    try {
      const response = await this.api(path);
      if (status(response) === 404)
        return fail(await this.ambiguousRepositoryError('repo_not_found'));
      const repo = read(response, metadata);
      if (!repo.permissions) return fail(await this.ambiguousRepositoryError('unreadable'));
      const canonical = repo.full_name ? repositoryName(repo.full_name) : repository;
      if (!canonical) return fail('not_github');
      inspection.resolvedRepository = canonical;
      inspection.visibility = repo.visibility;
      inspection.canPush = repo.permissions.push;
      if (!inspection.canPush) return fail('no_push_permission');
      if (
        branch === repo.default_branch ||
        (branch === headBranch &&
          [canonical, repository].some(
            (r) => r.toLowerCase() === project?.originRepository?.toLowerCase(),
          ))
      )
        return fail('unmarked_conflict');
      const ref = await this.api(path + '/git/ref/heads/' + encodeURIComponent(branch));
      if ([404, 409].includes(status(ref))) {
        const commits = await this.api(path + '/commits?per_page=1');
        if (status(commits) === 409 || !read(commits, z.array(object)).length)
          return fail('empty_repo');
        if (status(ref) !== 404) return fail('unreadable');
        inspection.branchState = 'absent';
        return { inspection, tip: null };
      }
      const tip = read(ref, commitRef).object.sha;
      const tree = read(await this.api(path + '/git/commits/' + tip), z.object({ tree: object }))
        .tree.sha;
      const entries = read(
        await this.api(path + '/git/trees/' + tree),
        z.object({
          tree: z.array(
            z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: oid }),
          ),
        }),
      ).tree;
      if (
        !entries.some(
          (e) =>
            e.path === markerPath &&
            e.mode === '100644' &&
            e.type === 'blob' &&
            e.sha === markerSha,
        )
      )
        return fail('unmarked_conflict');
      inspection.branchState = 'marker_verified';
      return { inspection, tip: { tip, tree } };
    } catch (error) {
      if (error instanceof PrImagesError) return fail(error.reason as Reason);
      throw error;
    }
  }
  async inspectDestination(projectId: string, headBranch?: string) {
    return (await this.inspect(projectId, headBranch)).inspection;
  }
  async withDestination<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const { config, originRepository } = await this.settings(projectId);
    if (config.mode === 'off') return work();
    const repository = config.mode === 'dedicated_repo' ? config.repository : originRepository;
    const key = JSON.stringify([projectId, repository?.toLowerCase(), config.branch]);
    const result = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => {},
      () => {},
    );
    this.queues.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    }
  }
  async uploadPairs(
    projectId: string,
    headBranch: string,
    expected: Inspection,
    headTree: string,
    files: Map<string, Buffer>,
    message = 'Add Proof Brief captures for ' + headTree.slice(0, 8),
  ) {
    const path = 'repos/' + expected.resolvedRepository + '/git';
    const blobs = new Map<string, string>();
    for (let attempt = 0; attempt < 2; attempt++) {
      const { inspection, tip } = await this.inspect(projectId, headBranch);
      if (inspection.errorReason) throw new PrImagesError(inspection.errorReason);
      if (
        !inspection.branch ||
        inspection.branch !== expected.branch ||
        inspection.resolvedRepository !== expected.resolvedRepository ||
        inspection.visibility !== expected.visibility ||
        JSON.stringify(inspection.config) !== JSON.stringify(expected.config)
      )
        throw consentChanged();
      const entries = [];
      for (const [file, bytes] of files) {
        const digest = createHash('sha256').update(bytes).digest('hex');
        let sha = blobs.get(digest);
        if (!sha) {
          sha = writtenSha(
            await this.api(path + '/blobs', 'POST', {
              content: bytes.toString('base64'),
              encoding: 'base64',
            }),
          );
          blobs.set(digest, sha);
        }
        entries.push({ path: file, type: 'blob', mode: '100644', sha });
      }
      entries.push({ path: markerPath, type: 'blob', mode: '100644', content: marker });
      const tree = writtenSha(
        await this.api(path + '/trees', 'POST', {
          ...(tip ? { base_tree: tip.tree } : {}),
          tree: entries,
        }),
      );
      const commit = writtenSha(
        await this.api(path + '/commits', 'POST', {
          message,
          parents: tip ? [tip.tip] : [],
          tree,
        }),
      );
      const updated = tip
        ? await this.api(path + '/refs/heads/' + encodeURIComponent(inspection.branch), 'PATCH', {
            sha: commit,
            force: false,
          })
        : await this.api(path + '/refs', 'POST', {
            ref: 'refs/heads/' + inspection.branch,
            sha: commit,
          });
      if (updated.code === 0) return commit;
      if (isGhSignedOut(updated)) throw new PrImagesError('gh_signed_out');
      if (updated.code === 'missing') throw new PrImagesError('gh_missing');
      if (!Number.isFinite(status(updated))) {
        const ref = await this.api(path + '/ref/heads/' + encodeURIComponent(inspection.branch));
        const reason = 'upload_outcome_unknown';
        try {
          if (read(ref, commitRef).object.sha === commit) return commit;
        } catch (error) {
          if (!(error instanceof PrImagesError)) throw error;
        }
        throw new PrImagesError(
          reason,
          'REQUEST_OUTCOME_UNKNOWN',
          'Could not confirm whether the captures were published.',
        );
      }
      if (attempt || ![409, 422].includes(status(updated)))
        throw new PrImagesError('upload_failed');
    }
    throw new PrImagesError('upload_failed');
  }
  async uploadReport(
    projectId: string,
    target: { number: number; branch: string; headSha: string },
    headTree: string,
    text: string,
  ) {
    if (this.config(projectId).mode === 'off') return;
    await this.withDestination(projectId, async () => {
      const inspection = await this.inspectDestination(projectId, target.branch);
      if (inspection.errorReason) throw new PrImagesError(inspection.errorReason);
      await this.uploadPairs(
        projectId,
        target.branch,
        inspection,
        headTree,
        new Map([
          [
            `evidence/pr-${target.number}-${target.headSha.slice(0, 8)}.md`,
            Buffer.from(text + '\n'),
          ],
        ]),
        `Add evidence report for #${target.number} at ${target.headSha.slice(0, 8)}`,
      );
    });
  }
  receipt(sessionId: string, operationId: string, fingerprint: string): ImageLinks[] | null {
    const row = this.deps.db
      .prepare(
        "SELECT consent_fingerprint,urls_json FROM pull_request_upload_receipts WHERE session_id=? AND operation_id=? AND status='uploaded'",
      )
      .get(sessionId, operationId) as
      | { consent_fingerprint: string; urls_json: string }
      | undefined;
    if (!row) return null;
    if (row.consent_fingerprint !== fingerprint) throw consentChanged();
    return JSON.parse(row.urls_json) as ImageLinks[];
  }
  record(
    sessionId: string,
    operationId: string,
    fingerprint: string,
    inspection: Inspection,
    commit: string,
    urls: ImageLinks[],
  ) {
    this.deps.db
      .prepare(
        "INSERT INTO pull_request_upload_receipts(session_id,operation_id,consent_fingerprint,repository,branch,commit_sha,urls_json,status,updated_at) VALUES (?,?,?,?,?,?,?,'uploaded',?)",
      )
      .run(
        sessionId,
        operationId,
        fingerprint,
        inspection.resolvedRepository,
        inspection.branch,
        commit,
        JSON.stringify(urls),
        this.deps.now(),
      );
  }
}

type DraftImages = NonNullable<PullRequestDraft['proofImages']>;
export interface PullRequestComparison {
  repository: string;
  base: string;
  head: { branch: string; commit: string };
  mergeBase: string | null;
  baseTree: string | null;
  headTree: string;
}
export function draftImages(
  inspection: Inspection,
  brief: ProofBriefView | null | undefined,
  comparison: PullRequestComparison,
): DraftImages {
  const { baseTree, headTree } = comparison;
  const configured = inspection.config.mode !== 'off';
  const destination =
    inspection.resolvedRepository && inspection.branch
      ? {
          repository: inspection.resolvedRepository,
          branch: inspection.branch,
          visibility: inspection.visibility,
        }
      : null;
  const pairs = brief ? shareableVisuals(brief.visualCompare).pairs : [];
  const unavailableReason =
    brief && brief.headTree !== headTree
      ? 'uncommitted'
      : brief && brief.baseTree !== baseTree
        ? 'base_differs'
        : !pairs.length
          ? 'none_captured'
          : null;
  const eligiblePairs = unavailableReason
    ? []
    : pairs
        .filter((p) => observedPair(p, baseTree, headTree))
        .map((p) => ({
          pairKey: p.base.captureId + '/' + p.head.captureId,
          scenarioId: p.scenarioId,
          scenarioRevision: p.scenarioRevision,
          viewport: { width: p.viewport.width, height: p.viewport.height },
          theme: p.theme,
          baseCaptureId: p.base.captureId,
          headCaptureId: p.head.captureId,
          pixelDiffRatio: p.pixelDiffRatio ?? null,
        }));
  const consentFingerprint =
    destination && !inspection.errorReason && eligiblePairs.length
      ? createHash('sha256')
          .update(
            JSON.stringify({
              ...destination,
              pullRequest: {
                repository: comparison.repository.toLowerCase(),
                base: comparison.base,
                head: comparison.head,
                mergeBase: comparison.mergeBase,
              },
              baseTree,
              headTree,
              pairCaptureIds: eligiblePairs.map((p) => [p.baseCaptureId, p.headCaptureId]),
            }),
          )
          .digest('hex')
      : null;
  return {
    configured,
    destination,
    eligiblePairs,
    stalePairCount: pairs.length - eligiblePairs.length,
    unavailableReason,
    consentFingerprint,
  };
}

export async function prepareImages(
  sessionId: string,
  pairs: DraftImages['eligiblePairs'],
  base: string,
  head: string,
  size: (s: string, id: string) => Promise<number>,
  image: (s: string, id: string) => Promise<Buffer>,
) {
  const ids = new Set(pairs.flatMap((p) => [p.baseCaptureId, p.headCaptureId]));
  const sizes = new Map<string, number>();
  let total = 0;
  for (const id of ids) {
    const bytes = await size(sessionId, id);
    total += bytes;
    if (bytes > 8 * 1024 ** 2 || total > 32 * 1024 ** 2)
      throw new PrImagesError('image_too_large', 'SCHEMA_INVALID');
    sizes.set(id, bytes);
  }
  const files = new Map<string, Buffer>();
  const loaded = new Map<string, { hash: string; data: Buffer }>();
  for (const id of ids) {
    const data = await image(sessionId, id);
    if (data.length !== sizes.get(id)) throw consentChanged();
    loaded.set(id, { data, hash: createHash('sha256').update(data).digest('hex').slice(0, 16) });
  }
  function path(id: string, side: string) {
    const bytes = loaded.get(id)!;
    const path = `proof/${base.slice(0, 8)}-${head.slice(0, 8)}/${bytes.hash}-${side}.png`;
    files.set(path, bytes.data);
    return path;
  }
  const paths = pairs.map((p) => ({
    base: path(p.baseCaptureId, 'base'),
    head: path(p.headCaptureId, 'head'),
  }));
  return {
    files,
    links: (repository: string, commit: string) =>
      paths.map((pair) => {
        const url = (path: string) =>
          `https://github.com/${repository}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
        return { base: url(pair.base), head: url(pair.head) };
      }),
  };
}

import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PR_BODY_EDITS_PER_HEAD,
  type PrBlockInput,
  type PrBodySettings,
  type PrBodySync,
  type PrBodyWriteState,
  type PrComparisonIdentity,
  type PrEvidenceBlockResult,
  type PrProofBrief,
} from '@corral/contracts';
import { locatePrBlock } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { WorkspaceError } from '../files/service.ts';
import { blockInputHash } from './block-inputs.ts';
import { type GhResult, type GhRunner, isGhSignedOut } from './gh.ts';

export type PrBodyPlan =
  | { kind: 'write'; body: string; block: string; digest: string }
  | { kind: 'same'; digest: string }
  | { kind: 'skip'; reason: 'no_markers' | 'section_removed' | 'no_room' | 'sections_off' };

export interface PrBlockFunctions {
  locatePrBlock(body: string): { kind: 'none' | 'one' | 'broken' };
  planPrBody(request: {
    body: string;
    input: unknown;
    settings: PrBodySettings;
    headSha: string;
    prPaths: readonly string[];
    whenMissing?: 'skip' | 'insert';
  }): PrBodyPlan;
  prBlockDigest(block: string): string;
}

export interface PrBodyTarget {
  number: number;
  repo: string;
  base: string;
  branch: string;
  headSha: string;
}

interface Opened {
  summaryOrigin: PrBlockInput['summaryOrigin'];
  captures: PrProofBrief['captures'];
}

export interface PrBodyWriterDeps {
  db: Db;
  gh: GhRunner;
  now(): string;
  dataDir: string;
  block: PrBlockFunctions;
  settings(sessionId: string): Promise<PrBodySettings | null>;
  copy(sessionId: string): { worktree: string } | null;
  git(root: string, args: string[]): Promise<string>;
  input(
    sessionId: string,
    root: string,
    headSha: string,
    base: string,
    opened: Opened | null,
    mergeBase?: string,
  ): Promise<{ input: PrBlockInput | null; prPaths: string[]; headTree: string | null }>;
  report?(sessionId: string, target: PrBodyTarget, headTree: string, block: string): Promise<void>;
}

interface Row {
  head_sha: string;
  edits_at_head: number;
  block_hash: string | null;
  input_hash: string | null;
  opened_json: string | null;
  state: PrBodyWriteState;
}

const WORKFLOWS = '.github/workflows';
const WORKFLOWS_READ = 50;
const DENIED =
  /\bHTTP\s+40[34]\b|\bHTTP\s+422\b|Resource not accessible|does not have (?:the correct )?permission|must have (?:push|write|admin)|forbidden/i;

const failed = (result: GhResult) => result.code !== 0;

const reasons: Record<PrBodySync['status'], string> = {
  no_markers: 'Attach the evidence block to this pull request.',
  stale: 'Refresh the block with the current evidence.',
  synced: 'The block matches the current evidence.',
  pending_input: 'Wait for evidence for this comparison.',
  section_removed: 'The markers were damaged or repeated. Editing has stopped for this PR.',
  body_write_denied: 'GitHub denied editing this head.',
  edited_listener: 'Editing the body would rerun workflows.',
  cap_reached: 'Two edits have been made. Wait for a new head.',
  sections_disabled: 'Enable a PR body section in project settings.',
  no_room: 'Shorten the body to make room for the block.',
  read_failed: 'Reload the PR to verify the target and body.',
};
export function bodySync(status: PrBodySync['status']): PrBodySync {
  return {
    status,
    reason: reasons[status],
    action: status === 'no_markers' ? 'attach' : status === 'stale' ? 'refresh' : null,
  };
}
export interface BodyObservation {
  body: string;
  identity: PrComparisonIdentity;
}
type VerifyBody = () => Promise<BodyObservation>;
const conflict = () =>
  new WorkspaceError('REVISION_CONFLICT', 'The watched pull request changed. Reload it.');

export class PrBodyWriter {
  private readonly deps: PrBodyWriterDeps;
  private readonly busy = new Map<string, Promise<void>>();
  constructor(deps: PrBodyWriterDeps) {
    this.deps = deps;
  }

  state(
    sessionId: string,
    number: number,
    repo: string,
  ): { state: PrBodyWriteState; headSha: string } | null {
    const row = this.row(sessionId, { number, repo });
    return row ? { state: row.state, headSha: row.head_sha } : null;
  }

  opened(
    sessionId: string,
    number: number,
    opened: {
      repo: string;
      headSha: string;
      block: string | null;
      input?: PrBlockInput | null;
    } & Partial<Opened>,
  ) {
    this.save(
      sessionId,
      { number, repo: opened.repo },
      {
        head_sha: opened.headSha,
        edits_at_head: 0,
        block_hash: opened.block === null ? null : this.deps.block.prBlockDigest(opened.block),
        input_hash: blockInputHash(opened.input ?? null),
        opened_json: JSON.stringify({
          summaryOrigin: opened.summaryOrigin ?? null,
          captures: opened.captures ?? null,
        } satisfies Opened),
        state: opened.block === null ? 'no_markers' : 'written',
      },
    );
  }

  sweep(sessionId: string, target: PrBodyTarget): Promise<PrBodyWriteState | null> {
    return this.queue(sessionId, target, () => this.rewrite(sessionId, target)).catch(() => null);
  }

  insert(sessionId: string, target: Omit<PrBodyTarget, 'headSha'>, verify: VerifyBody) {
    return this.queue(sessionId, target, async () => {
      const read = await verify();
      const at = { ...target, headSha: read.identity.headSha };
      const result = await this.manual(sessionId, at, 'attach', read, verify);
      return result?.state ?? null;
    });
  }

  refresh(
    sessionId: string,
    target: PrBodyTarget,
    verify: VerifyBody,
    operationId: string,
    recoverDigest?: string,
  ) {
    return this.queue(sessionId, target, async () => {
      const read = await verify();
      if (recoverDigest) {
        const marker = locatePrBlock(read.body);
        if (marker.kind !== 'one' || this.deps.block.prBlockDigest(marker.block) !== recoverDigest)
          return null;
        const row = this.row(sessionId, target);
        if (row?.head_sha !== target.headSha || row.block_hash !== recoverDigest) {
          const next = this.nextRow(row, target);
          this.save(sessionId, target, {
            ...next,
            edits_at_head: next.edits_at_head + 1,
            block_hash: recoverDigest,
            state: 'written',
          });
        }
        return { state: 'written' as const, sync: await this.sync(sessionId, target, read) };
      }
      return this.manual(sessionId, target, 'refresh', read, verify, operationId);
    });
  }

  private queue<T>(
    sessionId: string,
    target: Pick<PrBodyTarget, 'repo' | 'number'>,
    work: () => Promise<T>,
  ) {
    const key = JSON.stringify([sessionId, target.repo.toLowerCase(), target.number]);
    const running = this.busy.get(key) ?? Promise.resolve();
    const turn = running.then(work);
    const done = turn.then(
      () => {},
      () => {},
    );
    this.busy.set(key, done);
    void done.then(() => {
      if (this.busy.get(key) === done) this.busy.delete(key);
    });
    return turn;
  }

  private row(
    sessionId: string,
    { repo, number }: Pick<PrBodyTarget, 'repo' | 'number'>,
  ): Row | null {
    return (
      this.deps.db
        .prepare<[string, string, number], Row>(
          'SELECT head_sha, edits_at_head, block_hash, input_hash, opened_json, state FROM pull_request_body_writes WHERE session_id=? AND repository=? AND number=?',
        )
        .get(sessionId, repo, number) ?? null
    );
  }

  private save(
    sessionId: string,
    { repo, number }: Pick<PrBodyTarget, 'repo' | 'number'>,
    row: Row,
  ) {
    this.deps.db
      .prepare(
        `INSERT INTO pull_request_body_writes
           (session_id, repository, number, head_sha, edits_at_head, block_hash, input_hash, opened_json, state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, repository, number) DO UPDATE SET head_sha=excluded.head_sha,
           edits_at_head=excluded.edits_at_head, block_hash=excluded.block_hash,
           input_hash=excluded.input_hash, opened_json=excluded.opened_json, state=excluded.state,
           updated_at=excluded.updated_at`,
      )
      .run(
        sessionId,
        repo.toLowerCase(),
        number,
        row.head_sha,
        row.edits_at_head,
        row.block_hash,
        row.input_hash,
        row.opened_json,
        row.state,
        this.deps.now(),
      );
    return row.state;
  }

  private openedOf(row: Row | null): Opened | null {
    if (!row?.opened_json) return null;
    try {
      return JSON.parse(row.opened_json) as Opened;
    } catch {
      return null;
    }
  }

  private async rewrite(sessionId: string, target: PrBodyTarget): Promise<PrBodyWriteState | null> {
    const stored = this.row(sessionId, target);
    const newHead = stored?.head_sha !== target.headSha;
    if (stored?.state === 'no_markers' || stored?.state === 'section_removed') return stored.state;
    if (stored && !newHead) {
      if (stored.state === 'body_write_denied' || stored.state === 'edited_listener')
        return stored.state;
      if (stored.edits_at_head >= PR_BODY_EDITS_PER_HEAD) return stored.state;
    }
    const settings = await this.deps.settings(sessionId);
    const copy = this.deps.copy(sessionId);
    if (!settings || !copy) return stored?.state ?? null;
    const row: Row = {
      head_sha: target.headSha,
      edits_at_head: newHead ? 0 : (stored?.edits_at_head ?? 0),
      block_hash: newHead ? null : (stored?.block_hash ?? null),
      input_hash: newHead ? null : (stored?.input_hash ?? null),
      opened_json: stored?.opened_json ?? null,
      state: stored?.state === 'written' ? 'written' : 'pending',
    };
    let read: Awaited<ReturnType<PrBodyWriter['view']>> = null;
    if (!stored) {
      read = await this.view(target);
      if (!read) return null;
      const located = this.deps.block.locatePrBlock(read.body).kind;
      if (located !== 'one')
        return this.save(sessionId, target, {
          ...row,
          head_sha: read.headRefOid,
          state: located === 'none' ? 'no_markers' : 'section_removed',
        });
      if (!settings.rewriteOnNewHead || read.headRefOid !== target.headSha)
        return this.save(sessionId, target, { ...row, head_sha: read.headRefOid });
    }
    if (!settings.rewriteOnNewHead) return row.state;
    const found = await this.deps.input(
      sessionId,
      copy.worktree,
      target.headSha,
      target.base,
      this.openedOf(stored),
    );
    const inputHash = blockInputHash(found.input);
    if (stored && !newHead && stored.input_hash === inputHash) return stored.state;
    if (await this.rerunsOnEdit(copy.worktree, target.headSha))
      return this.save(sessionId, target, { ...row, state: 'edited_listener' });
    const request = {
      input: found.input,
      settings,
      headSha: target.headSha,
      prPaths: found.prPaths,
    };
    const local = this.deps.block.planPrBody({ ...request, body: '', whenMissing: 'insert' });
    if (local.kind === 'skip' && local.reason === 'sections_off')
      return stored ? stored.state : this.save(sessionId, target, row);
    read ??= await this.view(target);
    if (!read || read.headRefOid !== target.headSha) return stored?.state ?? null;
    const plan = this.deps.block.planPrBody({ ...request, body: read.body });
    if (plan.kind === 'skip' && (plan.reason === 'no_markers' || plan.reason === 'section_removed'))
      return this.save(sessionId, target, { ...row, state: plan.reason });
    if (plan.kind === 'skip')
      return this.save(sessionId, target, { ...row, input_hash: inputHash });
    if (plan.kind === 'same')
      return this.save(sessionId, target, {
        ...row,
        block_hash: plan.digest,
        input_hash: inputHash,
        state: 'written',
      });
    return this.edit(sessionId, target, row, plan, {
      ...request,
      inputHash,
      headTree: found.headTree,
    });
  }

  private nextRow(stored: Row | null, target: PrBodyTarget): Row {
    const same = stored?.head_sha === target.headSha;
    return {
      head_sha: target.headSha,
      edits_at_head: same ? stored.edits_at_head : 0,
      block_hash: same ? stored.block_hash : null,
      input_hash: same ? stored.input_hash : null,
      opened_json: stored?.opened_json ?? null,
      state: same ? stored.state : 'pending',
    };
  }

  markRemoved(sessionId: string, target: PrBodyTarget) {
    const stored = this.row(sessionId, target);
    if (stored?.state !== 'section_removed')
      this.save(sessionId, target, { ...this.nextRow(stored, target), state: 'section_removed' });
  }

  private async prepare(
    sessionId: string,
    target: PrBodyTarget,
    body: string,
    identity: PrComparisonIdentity,
  ) {
    const stored = this.row(sessionId, target);
    const row = this.nextRow(stored, target);
    const stop = (status: PrBodySync['status']) => ({ row, sync: bodySync(status), write: null });
    const marker = this.deps.block.locatePrBlock(body).kind;
    if (stored?.state === 'section_removed' || marker === 'broken') {
      return stop('section_removed');
    }
    if (row.state === 'body_write_denied' || row.state === 'edited_listener')
      return stop(row.state);
    const settings = await this.deps.settings(sessionId);
    const copy = this.deps.copy(sessionId);
    if (!settings || !copy) return stop('read_failed');
    if (!settings.testing && !settings.proofBrief && !settings.evidence)
      return stop('sections_disabled');
    const opened = this.openedOf(stored);
    const found = await this.deps.input(
      sessionId,
      copy.worktree,
      target.headSha,
      target.base,
      opened,
      identity.mergeBase,
    );
    if (marker === 'one' && !found.input) return stop('pending_input');
    if (found.headTree !== identity.headTree) return stop('read_failed');
    const drawn = {
      input: found.input,
      settings,
      headSha: target.headSha,
      prPaths: found.prPaths,
      inputHash: blockInputHash(found.input),
      headTree: found.headTree,
    };
    const plan = this.deps.block.planPrBody({ ...drawn, body, whenMissing: 'insert' });
    if (plan.kind === 'skip')
      return stop(plan.reason === 'sections_off' ? 'sections_disabled' : plan.reason);
    if (plan.kind === 'same') return stop('synced');
    if (marker === 'one' && plan.block.includes('Corral evidence pending · head '))
      return stop('pending_input');
    if (
      marker === 'one' &&
      opened?.captures?.pairs.some((pair) =>
        [pair.base, pair.head].some((url) => body.includes(url) && !plan.block.includes(url)),
      )
    )
      return stop('pending_input');
    if (row.edits_at_head >= PR_BODY_EDITS_PER_HEAD) return stop('cap_reached');
    if (await this.rerunsOnEdit(copy.worktree, target.headSha)) return stop('edited_listener');
    return {
      row,
      sync: bodySync(marker === 'none' ? 'no_markers' : 'stale'),
      write: { plan, drawn },
    };
  }

  async sync(sessionId: string, target: PrBodyTarget, read: BodyObservation): Promise<PrBodySync> {
    try {
      return (await this.prepare(sessionId, target, read.body, read.identity)).sync;
    } catch {
      return bodySync('read_failed');
    }
  }

  private async manual(
    sessionId: string,
    target: PrBodyTarget,
    action: 'attach' | 'refresh',
    read: BodyObservation,
    verify: VerifyBody,
    operationId?: string,
  ): Promise<PrEvidenceBlockResult | null> {
    const { body, identity } = read;
    const { row, sync, write } = await this.prepare(sessionId, target, body, identity);
    if (!write || sync.action !== action) {
      if (
        action === 'attach' &&
        this.deps.block.locatePrBlock(body).kind === 'one' &&
        sync.status !== 'section_removed'
      ) {
        const marker = locatePrBlock(body);
        if (
          row.state !== 'written' ||
          marker.kind !== 'one' ||
          row.block_hash !== this.deps.block.prBlockDigest(marker.block)
        )
          throw conflict();
      }
      if (sync.status === 'section_removed' || sync.status === 'edited_listener')
        row.state = this.save(sessionId, target, { ...row, state: sync.status });
      if (sync.status === 'no_markers') row.state = 'no_markers';
      if (sync.status === 'synced') row.state = 'written';
      if (sync.status === 'read_failed') return null;
      return { state: row.state, sync };
    }
    const state = await this.edit(sessionId, target, row, write.plan, write.drawn, {
      verify,
      body,
      operationId,
    });
    if (state === 'pending' && operationId) return null;
    if (state === 'written' && operationId)
      return {
        state,
        sync: await this.sync(sessionId, target, { identity, body: write.plan.body }),
      };
    return {
      state,
      sync: bodySync(
        state === 'written' ? 'synced' : state === 'body_write_denied' ? state : 'read_failed',
      ),
    };
  }

  private async edit(
    sessionId: string,
    target: PrBodyTarget,
    row: Row,
    plan: Extract<PrBodyPlan, { kind: 'write' }>,
    drawn: {
      input: PrBlockInput | null;
      settings: PrBodySettings;
      headSha: string;
      prPaths: readonly string[];
      inputHash: string;
      headTree: string | null;
    },
    guard?: { verify: VerifyBody; body: string; operationId: string | undefined },
  ): Promise<PrBodyWriteState> {
    if (!guard && drawn.settings.reportCommit && drawn.headTree)
      await this.deps
        .report?.(sessionId, target, drawn.headTree, plan.block)
        .catch(() => undefined);
    await mkdir(this.deps.dataDir, { recursive: true, mode: 0o700 });
    const bodyFile = join(this.deps.dataDir, `pr-body-${randomUUID()}.md`);
    await writeFile(bodyFile, plan.body, { mode: 0o600 });
    let edited: GhResult;
    try {
      if (guard) {
        const latest = await guard.verify();
        if (latest.body !== guard.body) throw conflict();
        const current = await this.prepare(sessionId, target, latest.body, latest.identity);
        if (current.write?.plan.digest !== plan.digest) throw conflict();
        if (guard.operationId)
          this.deps.db
            .prepare(
              "UPDATE workbench_operations SET target_json=json_set(target_json,'$.blockDigest',?) WHERE operation_id=? AND kind='pr.refresh' AND state='running'",
            )
            .run(plan.digest, guard.operationId);
      }
      edited = await this.deps
        .gh(['pr', 'edit', String(target.number), '--repo', target.repo, '--body-file', bodyFile])
        .catch((): GhResult => ({ code: 'timeout', stdout: '' }));
    } finally {
      await rm(bodyFile, { force: true });
    }
    if (failed(edited)) {
      const denied =
        typeof edited.code === 'number' &&
        !isGhSignedOut(edited) &&
        DENIED.test(edited.stderr ?? '');
      if (denied) return this.save(sessionId, target, { ...row, state: 'body_write_denied' });
      if (!guard) return this.save(sessionId, target, row);
    }
    const after = guard ? await guard.verify().catch(() => null) : await this.view(target);
    const again = after ? this.deps.block.planPrBody({ ...drawn, body: after.body }) : null;
    const confirmed = again?.kind === 'same' && again.digest === plan.digest;
    if (guard && !confirmed) return 'pending';
    if (guard && confirmed && drawn.settings.reportCommit && drawn.headTree)
      await this.deps
        .report?.(sessionId, target, drawn.headTree, plan.block)
        .catch(() => undefined);
    return this.save(sessionId, target, {
      ...row,
      edits_at_head: row.edits_at_head + 1,
      block_hash: confirmed ? plan.digest : row.block_hash,
      input_hash: confirmed ? drawn.inputHash : row.input_hash,
      state: confirmed ? 'written' : 'pending',
    });
  }

  private async view(target: Pick<PrBodyTarget, 'number' | 'repo'>) {
    const result = await this.deps.gh([
      'pr',
      'view',
      String(target.number),
      '--repo',
      target.repo,
      '--json',
      'body,headRefOid',
    ]);
    if (failed(result)) return null;
    try {
      const read = JSON.parse(result.stdout) as { body?: unknown; headRefOid?: unknown };
      return typeof read.body === 'string' && typeof read.headRefOid === 'string'
        ? { body: read.body, headRefOid: read.headRefOid }
        : null;
    } catch {
      return null;
    }
  }

  private async rerunsOnEdit(root: string, headSha: string) {
    const git = (args: string[]) => this.deps.git(root, args).catch(() => '');
    const listed = await git(['ls-tree', '-r', '--name-only', '-z', headSha, '--', WORKFLOWS]);
    for (const path of listed.split('\0').filter(Boolean).slice(0, WORKFLOWS_READ)) {
      const text = await git(['show', headSha + ':' + path]);
      if (/\bpull_request(?:_target)?\b/.test(text) && /\bedited\b/.test(text)) return true;
    }
    return false;
  }
}

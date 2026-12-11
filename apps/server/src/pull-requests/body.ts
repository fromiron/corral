import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PR_BODY_EDITS_PER_HEAD,
  type PrBlockInput,
  type PrBodySettings,
  type PrBodyWriteState,
  type PrProofBrief,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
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

export class PrBodyWriter {
  private readonly deps: PrBodyWriterDeps;
  private readonly busy = new Map<string, Promise<PrBodyWriteState | null>>();
  constructor(deps: PrBodyWriterDeps) {
    this.deps = deps;
  }

  state(sessionId: string, number: number): { state: PrBodyWriteState; headSha: string } | null {
    const row = this.row(sessionId, number);
    return row ? { state: row.state, headSha: row.head_sha } : null;
  }

  opened(
    sessionId: string,
    number: number,
    opened: {
      headSha: string;
      block: string | null;
      input?: PrBlockInput | null;
    } & Partial<Opened>,
  ) {
    this.save(sessionId, number, {
      head_sha: opened.headSha,
      edits_at_head: 0,
      block_hash: opened.block === null ? null : this.deps.block.prBlockDigest(opened.block),
      input_hash: blockInputHash(opened.input ?? null),
      opened_json: JSON.stringify({
        summaryOrigin: opened.summaryOrigin ?? null,
        captures: opened.captures ?? null,
      } satisfies Opened),
      state: opened.block === null ? 'no_markers' : 'written',
    });
  }

  sweep(sessionId: string, target: PrBodyTarget): Promise<PrBodyWriteState | null> {
    return this.queue(sessionId, target.number, () => this.rewrite(sessionId, target));
  }

  insert(sessionId: string, target: Omit<PrBodyTarget, 'headSha'>) {
    return this.queue(sessionId, target.number, () => this.add(sessionId, target), true);
  }

  private queue(
    sessionId: string,
    number: number,
    work: () => Promise<PrBodyWriteState | null>,
    wait = false,
  ) {
    const key = sessionId + '#' + number;
    const running = this.busy.get(key);
    if (running && !wait) return running;
    const turn = (running ?? Promise.resolve(null)).then(work).catch(() => null);
    this.busy.set(key, turn);
    void turn.then(() => {
      if (this.busy.get(key) === turn) this.busy.delete(key);
    });
    return turn;
  }

  private row(sessionId: string, number: number): Row | null {
    return (
      this.deps.db
        .prepare<[string, number], Row>(
          'SELECT head_sha, edits_at_head, block_hash, input_hash, opened_json, state FROM pull_request_body_writes WHERE session_id=? AND number=?',
        )
        .get(sessionId, number) ?? null
    );
  }

  private save(sessionId: string, number: number, row: Row) {
    this.deps.db
      .prepare(
        `INSERT INTO pull_request_body_writes
           (session_id, number, head_sha, edits_at_head, block_hash, input_hash, opened_json, state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, number) DO UPDATE SET head_sha=excluded.head_sha,
           edits_at_head=excluded.edits_at_head, block_hash=excluded.block_hash,
           input_hash=excluded.input_hash, opened_json=excluded.opened_json, state=excluded.state,
           updated_at=excluded.updated_at`,
      )
      .run(
        sessionId,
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
    const stored = this.row(sessionId, target.number);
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
        return this.save(sessionId, target.number, {
          ...row,
          head_sha: read.headRefOid,
          state: located === 'none' ? 'no_markers' : 'section_removed',
        });
      if (!settings.rewriteOnNewHead || read.headRefOid !== target.headSha)
        return this.save(sessionId, target.number, { ...row, head_sha: read.headRefOid });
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
      return this.save(sessionId, target.number, { ...row, state: 'edited_listener' });
    const request = {
      input: found.input,
      settings,
      headSha: target.headSha,
      prPaths: found.prPaths,
    };
    const local = this.deps.block.planPrBody({ ...request, body: '', whenMissing: 'insert' });
    if (local.kind === 'skip' && local.reason === 'sections_off')
      return stored ? stored.state : this.save(sessionId, target.number, row);
    read ??= await this.view(target);
    if (!read || read.headRefOid !== target.headSha) return stored?.state ?? null;
    const plan = this.deps.block.planPrBody({ ...request, body: read.body });
    if (plan.kind === 'skip' && (plan.reason === 'no_markers' || plan.reason === 'section_removed'))
      return this.save(sessionId, target.number, { ...row, state: plan.reason });
    if (plan.kind === 'skip')
      return this.save(sessionId, target.number, { ...row, input_hash: inputHash });
    if (plan.kind === 'same')
      return this.save(sessionId, target.number, {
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

  private async add(
    sessionId: string,
    target: Omit<PrBodyTarget, 'headSha'>,
  ): Promise<PrBodyWriteState | null> {
    const stored = this.row(sessionId, target.number);
    if (stored?.state === 'section_removed') return stored.state;
    const settings = await this.deps.settings(sessionId);
    const copy = this.deps.copy(sessionId);
    const read = settings && copy ? await this.view(target) : null;
    if (!settings || !copy || !read) return stored?.state ?? null;
    const at = { ...target, headSha: read.headRefOid };
    const row: Row = {
      head_sha: at.headSha,
      edits_at_head: stored?.head_sha === at.headSha ? stored.edits_at_head : 0,
      block_hash: stored?.block_hash ?? null,
      input_hash: stored?.input_hash ?? null,
      opened_json: stored?.opened_json ?? null,
      state: 'no_markers',
    };
    if (this.deps.block.locatePrBlock(read.body).kind === 'broken')
      return this.save(sessionId, at.number, { ...row, state: 'section_removed' });
    const found = await this.deps.input(
      sessionId,
      copy.worktree,
      at.headSha,
      at.base,
      this.openedOf(stored),
    );
    const request = { input: found.input, settings, headSha: at.headSha, prPaths: found.prPaths };
    const plan = this.deps.block.planPrBody({ ...request, body: read.body, whenMissing: 'insert' });
    if (plan.kind === 'write')
      return this.edit(sessionId, at, row, plan, {
        ...request,
        inputHash: blockInputHash(found.input),
        headTree: found.headTree,
      });
    if (plan.kind === 'same')
      return this.save(sessionId, at.number, { ...row, block_hash: plan.digest, state: 'written' });
    return this.save(sessionId, at.number, {
      ...row,
      state: plan.reason === 'section_removed' ? plan.reason : row.state,
    });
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
  ): Promise<PrBodyWriteState> {
    if (drawn.settings.reportCommit && drawn.headTree)
      await this.deps
        .report?.(sessionId, target, drawn.headTree, plan.block)
        .catch(() => undefined);
    await mkdir(this.deps.dataDir, { recursive: true, mode: 0o700 });
    const bodyFile = join(this.deps.dataDir, `pr-body-${randomUUID()}.md`);
    await writeFile(bodyFile, plan.body, { mode: 0o600 });
    let edited: GhResult;
    try {
      edited = await this.deps.gh([
        'pr',
        'edit',
        String(target.number),
        '--repo',
        target.repo,
        '--body-file',
        bodyFile,
      ]);
    } finally {
      await rm(bodyFile, { force: true });
    }
    if (failed(edited)) {
      const denied =
        typeof edited.code === 'number' &&
        !isGhSignedOut(edited) &&
        DENIED.test(edited.stderr ?? '');
      return denied
        ? this.save(sessionId, target.number, { ...row, state: 'body_write_denied' })
        : this.save(sessionId, target.number, row);
    }
    const after = await this.view(target);
    const again = after ? this.deps.block.planPrBody({ ...drawn, body: after.body }) : null;
    const confirmed = again?.kind === 'same' && again.digest === plan.digest;
    return this.save(sessionId, target.number, {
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

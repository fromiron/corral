import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  type Clock,
  type ReviewDecisionRequest,
  TEXT_ATTACHMENT_MAX_BYTES,
} from '@corral/contracts';
import { type Db, ownsSessionRun, publishedWorkSessions } from '@corral/storage-sqlite';
import { SHOWN_VERIFICATION } from '../background-checks/queue-read.ts';
import { effectiveReviewDecisions } from './effective-review-decisions.ts';
import {
  digest,
  modeDetail,
  observeOriginal,
  originalMode,
  recordIntegrationBaseline,
} from './integration-files.ts';
import { ResultRefusal } from './run-result-bundle.ts';
import { safeRelative, WorkspaceError, type WorkspaceService } from './service.ts';

// Comments and decisions refer to two trees. Applying the approved tree records each file's
// outcome. Reverting undoes only what was applied and is unchanged since.

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const now = (clock: Clock) => clock.nowIso();

export interface CommentView {
  commentId: string;
  from: string;
  to: string;
  path: string;
  side: 'before' | 'after';
  startLine: number;
  endLine: number;
  quote: string;
  body: string;
  state: 'draft' | 'submitted' | 'addressed' | 'obsolete';
  batchId: string | null;
  createdAt: string;
}

const listed = (comments: CommentView[]) =>
  comments.map(
    (c, i) =>
      `${i + 1}. ${c.path} lines ${c.startLine}–${c.endLine} (${c.side === 'after' ? 'current' : 'removed'} text):\n   > ${c.quote.split('\n').join('\n   > ')}\n   ${c.body}`,
  );

export interface DecisionView {
  decisionId: string;
  from: string;
  to: string;
  decision: 'approved' | 'changes_requested';
  note: string;
  createdAt: string;
  /** The working copy changed after this decision. */
  stale: boolean;
}

export interface PlanFile {
  path: string;
  action: 'write' | 'delete';
  outcome: 'apply' | 'skip' | 'conflict';
  reason: string | null;
}

export interface IntegrationView {
  integrationId: string;
  decisionId: string;
  state: 'applying' | 'applied' | 'partial' | 'conflict' | 'reverted' | 'failed' | 'uncertain';
  createdAt: string;
  runId?: string | null;
  files: { path: string; action: string; outcome: string; detail: string | null }[];
}

/** A session's latest recorded check, decision and applying, with no text, paths or output. */
export interface SessionEvidence {
  sessionId: string;
  /** Present only when the latest check completed. */
  check: {
    name: string;
    verdict: 'pass' | 'fail' | 'inconclusive' | 'not_evaluated';
    /** An applied file write was recorded after the check started. */
    writesSince: boolean;
  } | null;
  decision: {
    decision: DecisionView['decision'];
    /** An applied file write was recorded after the decision. */
    writesSince: boolean;
  } | null;
  integration: IntegrationView['state'] | null;
}

// One statement for every session of the project: each table is read once, ranked per session,
// and only the latest row of each is kept. A write counts when it was recorded strictly later.
const SESSION_EVIDENCE = `
WITH s AS MATERIALIZED (
  SELECT id, pinned, updated_at FROM ${publishedWorkSessions} WHERE project_id = ? AND archived_at IS NULL
),
v AS (
  SELECT session_id, started_at AS at, json_extract(command_json, '$.name') AS name,
    json_extract(report_json, '$.state') AS state, json_extract(report_json, '$.verdict') AS verdict,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY started_at DESC, rowid DESC) AS n
  FROM verifications WHERE session_id IN (SELECT id FROM s) AND ${SHOWN_VERIFICATION}
),
d AS (
  SELECT session_id, created_at AS at, decision,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, rowid DESC) AS n
  FROM ${effectiveReviewDecisions} WHERE session_id IN (SELECT id FROM s)
),
i AS (
  SELECT session_id, COALESCE((SELECT r.state FROM run_integrations r WHERE r.id=integrations.id),state) AS state,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at DESC, rowid DESC) AS n
  FROM integrations WHERE session_id IN (SELECT id FROM s)
),
w AS (
  SELECT session_id, MAX(created_at) AS at FROM file_operations
  WHERE state = 'applied' AND session_id IN (SELECT id FROM s) GROUP BY session_id
)
SELECT s.id AS session_id,
  v.name AS check_name, v.state AS check_state, v.verdict AS check_verdict,
  COALESCE(w.at > v.at, 0) AS check_writes,
  d.decision AS decision, COALESCE(w.at > d.at, 0) AS decision_writes,
  i.state AS integration
FROM s
LEFT JOIN v ON v.session_id = s.id AND v.n = 1
LEFT JOIN d ON d.session_id = s.id AND d.n = 1
LEFT JOIN i ON i.session_id = s.id AND i.n = 1
LEFT JOIN w ON w.session_id = s.id
ORDER BY s.pinned DESC, s.updated_at DESC, s.id`;

/** The file in the linked folder as it is now: absent, its hash, or refused (a link). */
async function originalState(
  root: string,
  rel: string,
): Promise<{ kind: 'absent' } | { kind: 'file'; hash: string; mode: number } | { kind: 'other' }> {
  const parts = rel.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(current);
    } catch {
      return { kind: 'absent' };
    }
    if (info.isSymbolicLink()) return { kind: 'other' };
    if (index === parts.length - 1)
      return info.isFile()
        ? { kind: 'file', hash: sha256(await readFile(current)), mode: info.mode & 0o777 }
        : { kind: 'other' };
    if (!info.isDirectory()) return { kind: 'other' };
  }
  return { kind: 'absent' };
}

async function writeAtomically(
  full: string,
  bytes: Buffer,
  mode: number | undefined,
  guard: () => void,
) {
  await mkdir(dirname(full), { recursive: true });
  const temporary = join(dirname(full), `.${basename(full)}.corral-${randomUUID().slice(0, 8)}`);
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: mode ?? 0o644 });
    if (mode !== undefined) await chmod(temporary, mode);
    guard();
    await rename(temporary, full);
  } finally {
    await rm(temporary, { force: true });
  }
}

export class ReviewService {
  private readonly db: Db;
  private readonly selectEvidence;
  private readonly clock: Clock;
  private readonly files: WorkspaceService;

  constructor(options: { db: Db; clock: Clock; files: WorkspaceService }) {
    this.db = options.db;
    this.selectEvidence = this.db.prepare(SESSION_EVIDENCE);
    this.clock = options.clock;
    this.files = options.files;
    // A file whose write was planned when the server stopped has an unknown outcome.
    this.db
      .prepare(
        `UPDATE integration_files SET outcome = 'uncertain',
           detail = 'the server stopped while applying this file' WHERE outcome = 'planned' AND integration_id NOT IN (SELECT id FROM run_integrations)`,
      )
      .run();
    this.db
      .prepare(
        `UPDATE integrations SET state = 'partial', updated_at = ? WHERE state = 'applying' AND id NOT IN (SELECT id FROM run_integrations)`,
      )
      .run(now(this.clock));
  }

  private copy(sessionId: string) {
    const copy = this.files.copyOf(sessionId);
    if (!copy) throw new WorkspaceError('TARGET_NOT_FOUND', 'this session has no working copy');
    return copy;
  }

  // ── comments ────────────────────────────────────────────────────────────────

  comments(sessionId: string): CommentView[] {
    const rows = this.db
      .prepare('SELECT * FROM review_comments WHERE session_id = ? ORDER BY created_at')
      .all(sessionId) as Record<string, string | number | null>[];
    return rows.map((r) => ({
      commentId: String(r.id),
      from: String(r.from_tree),
      to: String(r.to_tree),
      path: String(r.path),
      side: r.side as CommentView['side'],
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      quote: String(r.quote),
      body: String(r.body),
      state: r.state as CommentView['state'],
      batchId: (r.batch_id as string | null) ?? null,
      createdAt: String(r.created_at),
    }));
  }

  addComment(
    sessionId: string,
    input: Omit<CommentView, 'commentId' | 'state' | 'batchId' | 'createdAt'>,
  ): CommentView {
    const path = safeRelative(input.path);
    if (!input.body.trim()) throw new WorkspaceError('SCHEMA_INVALID', 'a comment needs text');
    const id = `comment_${randomUUID().slice(0, 8)}`;
    const inserted = this.db
      .prepare(
        `INSERT INTO review_comments (id, session_id, from_tree, to_tree, path, side, start_line,
           end_line, quote, body, state, batch_id, created_at, updated_at)
         SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?
         FROM ${publishedWorkSessions} WHERE id=?`,
      )
      .run(
        id,
        input.from,
        input.to,
        path,
        input.side,
        input.startLine,
        Math.max(input.startLine, input.endLine),
        input.quote.slice(0, 2000),
        input.body.trim().slice(0, 10_000),
        now(this.clock),
        now(this.clock),
        sessionId,
      );
    if (!inserted.changes) throw new WorkspaceError('TARGET_NOT_FOUND', 'No such session.');
    return this.comments(sessionId).find((c) => c.commentId === id) as CommentView;
  }

  /** People decide when a comment is addressed or obsolete; drafts may also be deleted. */
  setCommentState(sessionId: string, commentId: string, state: CommentView['state'] | 'deleted') {
    const comment = this.comments(sessionId).find((c) => c.commentId === commentId);
    if (!comment) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such comment');
    if (state === 'deleted') {
      if (comment.state !== 'draft')
        throw new WorkspaceError('REVISION_CONFLICT', 'only drafts can be deleted');
      this.db.prepare('DELETE FROM review_comments WHERE id = ?').run(commentId);
      return;
    }
    this.db
      .prepare('UPDATE review_comments SET state = ?, updated_at = ? WHERE id = ?')
      .run(state, now(this.clock), commentId);
  }

  /** The text a batch of drafts sends: each comment with where it points and what it quotes. */
  batchText(sessionId: string, commentIds: string[]): string {
    return [
      'Review comments on the working copy. Change the files so each one is addressed:',
      ...listed(this.chosenDrafts(sessionId, commentIds)),
    ].join('\n');
  }

  async discussionText(sessionId: string, commentIds: string[]): Promise<string> {
    const chosen = this.chosenDrafts(sessionId, commentIds);
    let text = [
      'Review comments on a change that is still under review. The project folder may not contain this change yet; judge the comments by the diff below, not by the files in the folder.',
      '',
      'Comments:',
      ...listed(chosen),
      '',
      'Diff of the commented files:',
    ].join('\n');
    const compared = new Map(chosen.map((c) => [`${c.from} ${c.to} ${c.path}`, c]));
    for (const { from, to, path } of compared.values()) {
      const found = await this.files.filePatch(sessionId, from, to, path);
      if (!found) {
        text += `\n(${path}: the diff could not be read)`;
        continue;
      }
      const cut = `\n(the rest of the diff, from ${path} on, is left out)`;
      const room = TEXT_ATTACHMENT_MAX_BYTES - Buffer.byteLength(text) - Buffer.byteLength(cut) - 1;
      const patch = Buffer.from(found.patch);
      const kept =
        patch.length <= room
          ? patch
          : patch.subarray(0, patch.subarray(0, Math.max(0, room)).lastIndexOf(10) + 1);
      text += `\n${kept.toString('utf8').trimEnd()}`;
      if (found.truncated || kept.length < patch.length) return text + cut;
    }
    return text;
  }

  private chosenDrafts(sessionId: string, commentIds: string[]): CommentView[] {
    const chosen = this.comments(sessionId).filter(
      (c) => commentIds.includes(c.commentId) && c.state === 'draft',
    );
    if (chosen.length === 0) throw new WorkspaceError('SCHEMA_INVALID', 'choose draft comments');
    return chosen;
  }

  recordBatch(
    sessionId: string,
    input: {
      commandId?: string;
      commentIds: string[];
      intent: 'steer' | 'next';
      runId: string | null;
      executionId: string | null;
      text: string;
      sent: boolean;
      detail: string | null;
    },
  ): string {
    // Refused and reopened drafts cannot reliably identify the original comment set.
    const commentIds = [...new Set(input.commentIds)].sort();
    const prefix = input.commandId && `batch_${digest(input.commandId).slice(0, 32)}_`;
    const id = prefix
      ? prefix + digest({ ...input, sessionId, commentIds })
      : `batch_${randomUUID().slice(0, 8)}`;
    return this.db
      .transaction(() => {
        if (prefix) {
          const prior = this.db
            .prepare<[string], { id: string }>('SELECT id FROM feedback_batches WHERE id GLOB ?')
            .get(`${prefix}*`);
          if (prior) {
            if (prior.id !== id) throw new ResultRefusal('IDEMPOTENCY_CONFLICT');
            return prior.id;
          }
        }
        const owned = this.db
          .prepare(
            `SELECT 1 FROM ${publishedWorkSessions} s WHERE s.id = ? AND
             (SELECT COUNT(*) FROM review_comments WHERE session_id = s.id
              AND id IN (SELECT value FROM json_each(?))) = ?`,
          )
          .get(sessionId, JSON.stringify(commentIds), commentIds.length);
        if (!owned)
          throw new WorkspaceError('TARGET_NOT_FOUND', 'No such session or review comment.');
        if (!ownsSessionRun(this.db, sessionId, input.runId, input.executionId))
          throw new WorkspaceError('TARGET_NOT_FOUND', 'No such run or execution in this session.');
        this.db
          .prepare(
            `INSERT INTO feedback_batches (id, session_id, intent, run_id, execution_id, text, state,
               detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            sessionId,
            input.intent,
            input.runId,
            input.executionId,
            input.text,
            input.sent ? 'sent' : 'refused',
            input.detail,
            now(this.clock),
          );
        if (input.sent) {
          const mark = this.db.prepare(
            `UPDATE review_comments SET state = 'submitted', batch_id = ?, updated_at = ?
             WHERE id = ? AND session_id = ? AND state = 'draft'`,
          );
          for (const commentId of commentIds) mark.run(id, now(this.clock), commentId, sessionId);
        }
        return id;
      })
      .immediate();
  }

  // ── decisions ───────────────────────────────────────────────────────────────

  async decisions(sessionId: string): Promise<DecisionView[]> {
    const latest = await this.files.latestTree(sessionId);
    const rows = this.db
      .prepare(
        `SELECT * FROM ${effectiveReviewDecisions} WHERE session_id = ? ORDER BY created_at DESC, rowid DESC`,
      )
      .all(sessionId) as Record<string, string>[];
    const generation = this.files.worktreeView(sessionId)?.copyGeneration;
    return rows.map((r) => ({
      decisionId: String(r.id),
      from: String(r.from_tree),
      to: String(r.to_tree),
      decision: r.decision as DecisionView['decision'],
      note: String(r.note),
      createdAt: String(r.created_at),
      stale:
        (r.review_copy_generation != null && Number(r.review_copy_generation) !== generation) ||
        (latest !== null && latest !== r.to_tree),
    }));
  }

  async latestDecision(
    sessionId: string,
  ): Promise<{ decision: DecisionView['decision']; stale: boolean } | null> {
    const row = this.db
      .prepare(
        `SELECT decision, to_tree, review_copy_generation FROM ${effectiveReviewDecisions} WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(sessionId) as
      | {
          decision: DecisionView['decision'];
          to_tree: string;
          review_copy_generation: number | null;
        }
      | undefined;
    if (!row) return null;
    const observed = await this.files.observedTree(sessionId);
    return {
      decision: row.decision,
      stale:
        (row.review_copy_generation != null &&
          row.review_copy_generation !== this.files.worktreeView(sessionId)?.copyGeneration) ||
        (observed !== null && observed !== row.to_tree),
    };
  }

  private approvalTarget(sessionId: string) {
    const copy = this.copy(sessionId);
    return digest({
      target: this.files.workspaceTarget(sessionId),
      base: copy.baseTree,
      source: this.files.folderIdentity(copy.worktree),
      original: this.files.folderIdentity(copy.root),
    });
  }

  decide(sessionId: string, input: ReviewDecisionRequest): string {
    const copy = this.copy(sessionId);
    const { expectedCopyGeneration, expectedComparison } = input;
    const pinned = copy.reviewPrOrigin;
    if (
      (pinned && (expectedCopyGeneration === undefined || !expectedComparison)) ||
      (expectedCopyGeneration !== undefined && expectedCopyGeneration !== copy.copyGeneration) ||
      (expectedComparison &&
        (!pinned ||
          expectedComparison.headSha !== pinned.headSha ||
          expectedComparison.baseRefName !== pinned.baseRefName ||
          expectedComparison.baseSha !== pinned.baseSha ||
          expectedComparison.mergeBase !== pinned.mergeBase ||
          input.from !== copy.baseTree))
    )
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'The displayed Proof Brief comparison changed.',
      );
    const target = this.approvalTarget(sessionId);
    return this.db
      .transaction(() => {
        if (!input.runId && input.decision === 'approved') {
          const latest = this.db
            .prepare<
              [string, string, string, number],
              { id: string; decision: string; note: string }
            >(
              `SELECT id, decision, note FROM ${effectiveReviewDecisions}
           WHERE session_id=? AND from_tree=? AND to_tree=? AND review_copy_generation=?
           AND id NOT IN (SELECT decision_id FROM run_integration_decisions)
           ORDER BY rowid DESC LIMIT 1`,
            )
            .get(sessionId, input.from, input.to, copy.copyGeneration);
          if (
            latest?.decision === 'approved' &&
            latest.note === input.note &&
            latest.id.endsWith('_' + target)
          )
            return latest.id;
        }
        const id = `decision_${randomUUID()}_${target}`;
        this.db
          .prepare(
            `INSERT INTO review_decisions (id, session_id, from_tree, to_tree, decision, note, created_at, review_copy_generation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            sessionId,
            input.from,
            input.to,
            input.decision,
            input.note.slice(0, 2000),
            now(this.clock),
            copy.copyGeneration,
          );
        return id;
      })
      .immediate();
  }

  private decision(sessionId: string, decisionId: string) {
    const row = this.db
      .prepare('SELECT * FROM review_decisions WHERE id = ? AND session_id = ?')
      .get(decisionId, sessionId) as Record<string, string> | undefined;
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such decision');
    if (
      this.db.prepare('SELECT 1 FROM run_integration_decisions WHERE decision_id=?').get(decisionId)
    )
      throw new ResultRefusal('REVISION_CONFLICT', 'scope_mismatch');
    if (row.decision !== 'approved')
      throw new WorkspaceError('CAPABILITY_DENIED', 'only approved changes are applied');
    const copy = this.copy(sessionId);
    if (
      Number(row.review_copy_generation) !== copy.copyGeneration ||
      row.from_tree !== copy.baseTree ||
      !decisionId.endsWith('_' + this.approvalTarget(sessionId))
    )
      throw new WorkspaceError(
        'REVISION_CONFLICT',
        'The approved working copy or original has changed.',
      );
    return row;
  }

  // ── applying to the linked folder ───────────────────────────────────────────

  /** What applying would do, file by file, judged against the folder as it is now. */
  async plan(sessionId: string, decisionId: string): Promise<PlanFile[]> {
    const plan = await this.preparePlan(sessionId, decisionId);
    return plan.map(({ file }) => file);
  }

  private async preparePlan(sessionId: string, decisionId: string) {
    this.files.assertOriginalIntegration(sessionId);
    const copy = this.copy(sessionId);
    const decision = this.decision(sessionId, decisionId);
    // The whole session's change: from the copy's starting point to the approved tree.
    const changed = await this.files.changedFileHashes(
      copy.worktree,
      String(decision.from_tree),
      String(decision.to_tree),
    );
    const plan: { file: PlanFile; expected: string | null; after: string | null }[] = [];
    for (const { path, status, before: expected, after } of changed) {
      const action = status === 'D' ? 'delete' : 'write';
      const state = await originalState(copy.root, path);
      const current = state.kind === 'file' ? state.hash : null;
      let file: PlanFile;
      if (state.kind === 'other')
        file = { path, action, outcome: 'conflict', reason: 'not a plain file in the folder' };
      else if (current === after)
        file = { path, action, outcome: 'skip', reason: 'already like this' };
      else if (current === expected) file = { path, action, outcome: 'apply', reason: null };
      else
        file = {
          path,
          action,
          outcome: 'conflict',
          reason: 'changed in the folder since the copy was made',
        };
      plan.push({ file, expected, after });
    }
    this.decision(sessionId, decisionId);
    return plan;
  }

  async integrate(sessionId: string, decisionId: string): Promise<IntegrationView> {
    this.files.assertOriginalIntegration(sessionId);
    this.decision(sessionId, decisionId);
    return this.files.withOriginalCheckpoint(
      sessionId,
      'Before whole-file integration',
      async () => {
        const copy = this.copy(sessionId);
        const decision = this.decision(sessionId, decisionId);
        const plan = await this.preparePlan(sessionId, decisionId);
        const id = `integration_${randomUUID().slice(0, 8)}`;
        this.db
          .prepare(
            `INSERT INTO integrations (id, session_id, decision_id, from_tree, to_tree, state, created_at,
           updated_at) VALUES (?, ?, ?, ?, ?, 'applying', ?, ?)`,
          )
          .run(
            id,
            sessionId,
            decisionId,
            copy.baseTree,
            String(decision.to_tree),
            now(this.clock),
            now(this.clock),
          );
        const record = this.db.prepare(
          `INSERT INTO integration_files (integration_id, path, action, expected_hash, after_hash, outcome,
         detail) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        const settle = this.db.prepare(
          'UPDATE integration_files SET outcome = ?, detail = ? WHERE integration_id = ? AND path = ?',
        );
        for (const { file, expected, after } of plan) {
          if (file.outcome !== 'apply') {
            record.run(
              id,
              file.path,
              file.action,
              expected,
              after,
              file.outcome === 'skip' ? 'skipped' : 'conflict',
              file.reason,
            );
            continue;
          }
          record.run(id, file.path, file.action, expected, after, 'planned', null);
          let mode: number | undefined;
          const guard = () => {
            this.decision(sessionId, decisionId);
          };
          try {
            const target =
              file.action === 'write'
                ? await this.files.blob(copy.worktree, String(decision.to_tree), file.path)
                : null;
            const state = await originalState(copy.root, file.path);
            const current =
              state.kind === 'file' ? state.hash : state.kind === 'absent' ? null : 'other';
            if (current !== expected) {
              settle.run('conflict', 'changed in the folder while applying', id, file.path);
              continue;
            }
            const full = join(copy.root, file.path);
            mode = state.kind === 'file' ? state.mode : undefined;
            guard();
            if (file.action === 'delete') await unlink(full);
            else {
              if (!target || sha256(target) !== after)
                throw new Error('The approved file is unavailable.');
              await writeAtomically(full, target, mode, guard);
            }
          } catch (error) {
            settle.run(
              'failed',
              String(error instanceof Error ? error.message : error).slice(0, 200),
              id,
              file.path,
            );
            continue;
          }
          const { image } = await observeOriginal(copy.root, file.path);
          this.db.transaction(() => {
            settle.run('applied', modeDetail(mode), id, file.path);
            if (image.kind !== 'unsupported' && image.hash === after)
              recordIntegrationBaseline(
                this.db,
                id,
                sessionId,
                copy.copyGeneration,
                this.files.folderIdentity(copy.root),
                file.path,
                image,
                'apply',
              );
          })();
        }
        const outcomes = this.integrationFiles(id).map((f) => f.outcome);
        const state = outcomes.every((o) => o === 'applied' || o === 'skipped')
          ? 'applied'
          : outcomes.some((o) => o === 'applied')
            ? 'partial'
            : outcomes.some((o) => o === 'failed')
              ? 'failed'
              : 'conflict';
        this.db
          .prepare('UPDATE integrations SET state = ?, updated_at = ? WHERE id = ?')
          .run(state, now(this.clock), id);
        return this.integration(id);
      },
    );
  }

  private integrationFiles(id: string) {
    return this.db
      .prepare(
        'SELECT path, action, outcome, detail, expected_hash, after_hash FROM integration_files WHERE integration_id = ? ORDER BY path',
      )
      .all(id) as {
      path: string;
      action: string;
      outcome: string;
      detail: string | null;
      expected_hash: string | null;
      after_hash: string | null;
    }[];
  }

  integration(id: string): IntegrationView {
    const row = this.db.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as
      | Record<string, string>
      | undefined;
    if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such integration');
    const combined = this.db
      .prepare<[string], { state: IntegrationView['state']; run_id: string | null }>(
        'SELECT state, run_id FROM run_integrations WHERE id=?',
      )
      .get(id);
    return {
      integrationId: id,
      decisionId: String(row.decision_id),
      state: combined?.state ?? (row.state as IntegrationView['state']),
      createdAt: String(row.created_at),
      ...(combined ? { runId: combined.run_id } : {}),
      files: this.integrationFiles(id).map(({ path, action, outcome, detail }) => ({
        path,
        action,
        outcome:
          combined && outcome === 'planned'
            ? combined.state === 'applying'
              ? 'pending'
              : 'unattempted'
            : outcome,
        detail: outcome === 'applied' ? null : detail,
      })),
    };
  }

  integrations(sessionId: string): IntegrationView[] {
    const rows = this.db
      .prepare('SELECT id FROM integrations WHERE session_id = ? ORDER BY created_at DESC')
      .all(sessionId) as { id: string }[];
    return rows.map((r) => this.integration(r.id));
  }

  /** Undoes applied files that still hold what was applied; later edits are left alone. */
  async revert(sessionId: string, integrationId: string): Promise<IntegrationView> {
    return this.files.withOriginalCheckpoint(sessionId, 'Before integration revert', async () => {
      const copy = this.copy(sessionId);
      const row = this.db
        .prepare('SELECT * FROM integrations WHERE id = ? AND session_id = ?')
        .get(integrationId, sessionId) as Record<string, string> | undefined;
      if (!row) throw new WorkspaceError('TARGET_NOT_FOUND', 'no such integration');
      const settle = this.db.prepare(
        'UPDATE integration_files SET outcome = ?, detail = ? WHERE integration_id = ? AND path = ?',
      );
      for (const file of this.integrationFiles(integrationId)) {
        if (file.outcome !== 'applied') continue;
        const state = await originalState(copy.root, file.path);
        const current =
          state.kind === 'file' ? state.hash : state.kind === 'absent' ? null : 'other';
        if (current !== file.after_hash) {
          settle.run(
            'revert_conflict',
            'changed in the folder after it was applied',
            integrationId,
            file.path,
          );
          continue;
        }
        try {
          const base = await this.files.blob(copy.worktree, String(row.from_tree), file.path);
          const full = join(copy.root, file.path);
          const guard = () => {
            this.decision(sessionId, String(row.decision_id));
          };
          guard();
          if (base)
            await writeAtomically(
              full,
              base,
              originalMode(file.detail) ?? (state.kind === 'file' ? state.mode : undefined),
              guard,
            );
          else await unlink(full);
        } catch (error) {
          settle.run(
            'failed',
            String(error instanceof Error ? error.message : error).slice(0, 200),
            integrationId,
            file.path,
          );
          continue;
        }
        const { image } = await observeOriginal(copy.root, file.path);
        this.db.transaction(() => {
          settle.run('reverted', null, integrationId, file.path);
          if (image.kind !== 'unsupported' && image.hash === file.expected_hash)
            recordIntegrationBaseline(
              this.db,
              integrationId,
              sessionId,
              copy.copyGeneration,
              this.files.folderIdentity(copy.root),
              file.path,
              image,
              'revert',
            );
        })();
      }
      const outcomes = this.integrationFiles(integrationId).map((f) => f.outcome);
      if (outcomes.some((o) => o === 'reverted'))
        this.db
          .prepare('UPDATE integrations SET state = ?, updated_at = ? WHERE id = ?')
          .run(
            outcomes.every((o) => o !== 'applied' && o !== 'revert_conflict')
              ? 'reverted'
              : 'partial',
            now(this.clock),
            integrationId,
          );
      return this.integration(integrationId);
    });
  }

  // ── what a session already has on record ────────────────────────────────────

  /**
   * Each unarchived session's latest check, decision and applying; null for an unknown project.
   * Reads recorded rows only: no Git, no working copy, no retention clean-up, no writes.
   */
  sessionEvidence(projectId: string): SessionEvidence[] | null {
    if (!this.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) return null;
    const rows = this.selectEvidence.all(projectId) as {
      session_id: string;
      check_name: string | null;
      check_state: string | null;
      check_verdict: NonNullable<SessionEvidence['check']>['verdict'] | null;
      check_writes: number;
      decision: DecisionView['decision'] | null;
      decision_writes: number;
      integration: IntegrationView['state'] | null;
    }[];
    return rows.map((r) => ({
      sessionId: r.session_id,
      check:
        r.check_state === 'completed' && r.check_verdict
          ? {
              name: String(r.check_name),
              verdict: r.check_verdict,
              writesSince: r.check_writes === 1,
            }
          : null,
      decision: r.decision ? { decision: r.decision, writesSince: r.decision_writes === 1 } : null,
      integration: r.integration,
    }));
  }
}

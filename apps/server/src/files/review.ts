import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  type AdviceSeverity,
  type Clock,
  RecipeStopReason,
  type ReviewDecisionRequest,
} from '@corral/contracts';
import { type Db, publishedWorkSessions } from '@corral/storage-sqlite';
import { effectiveReviewDecisions } from './effective-review-decisions.ts';
import { observeOriginal, recordIntegrationBaseline } from './integration-files.ts';
import { ResultRefusal } from './run-result-bundle.ts';
import { safeRelative, WorkspaceError, type WorkspaceService } from './service.ts';

// Review comments, decisions, applying to the linked folder and reverting. Comments and
// decisions are fixed to two trees; applying writes the approved tree's immutable contents and
// records each file's outcome; reverting undoes only what was applied and is unchanged since.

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
  files: { path: string; action: string; outcome: string; detail: string | null }[];
}

export interface InboxItem {
  kind:
    | 'decision'
    | 'queued'
    | 'uncertain_write'
    | 'uncertain_terminal'
    | 'integration'
    | 'check_failed'
    | 'unreviewed'
    | 'recipe_stopped'
    | 'lsp_proposal'
    | 'advice'
    | 'pull_request';
  sessionId: string;
  sessionTitle: string;
  runId: string | null;
  detail: string | null;
  /** Present only for an uncertain terminal's read-only recovery link. */
  terminalId?: string;
  /** `advice` only: the execution row the advice was for, which the item's button opens. */
  executionId?: string;
  /** `advice` only; `detail` is the advice's first line. */
  severity?: AdviceSeverity;
}

/** An advice its target never read, or kept because the target had ended (features/inbox.md). */
export interface UnreadAdviceItem {
  /** Core `unreadAdvice` gives it; when it was left is read from the run's record by it. */
  adviceId?: string;
  targetExecutionId: string;
  severity: AdviceSeverity;
  text: string;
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
WITH s AS (
  SELECT id, pinned, updated_at FROM ${publishedWorkSessions} WHERE project_id = ? AND archived_at IS NULL
),
v AS (
  SELECT session_id, started_at AS at, json_extract(command_json, '$.name') AS name,
    json_extract(report_json, '$.state') AS state, json_extract(report_json, '$.verdict') AS verdict,
    ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY started_at DESC, rowid DESC) AS n
  FROM verifications WHERE session_id IN (SELECT id FROM s)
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
): Promise<{ kind: 'absent' } | { kind: 'file'; hash: string } | { kind: 'other' }> {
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
        ? { kind: 'file', hash: sha256(await readFile(current)) }
        : { kind: 'other' };
    if (!info.isDirectory()) return { kind: 'other' };
  }
  return { kind: 'absent' };
}

async function writeAtomically(full: string, bytes: Buffer) {
  await mkdir(dirname(full), { recursive: true });
  const temporary = join(dirname(full), `.${basename(full)}.corral-${randomUUID().slice(0, 8)}`);
  await writeFile(temporary, bytes);
  await rename(temporary, full);
}

export class ReviewService {
  private readonly db: Db;
  private readonly clock: Clock;
  private readonly files: WorkspaceService;

  constructor(options: { db: Db; clock: Clock; files: WorkspaceService }) {
    this.db = options.db;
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
    this.db
      .prepare(
        `INSERT INTO review_comments (id, session_id, from_tree, to_tree, path, side, start_line,
           end_line, quote, body, state, batch_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?)`,
      )
      .run(
        id,
        sessionId,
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
      );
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
    const chosen = this.comments(sessionId).filter(
      (c) => commentIds.includes(c.commentId) && c.state === 'draft',
    );
    if (chosen.length === 0) throw new WorkspaceError('SCHEMA_INVALID', 'choose draft comments');
    return [
      'Review comments on the working copy. Change the files so each one is addressed:',
      ...chosen.map(
        (c, i) =>
          `${i + 1}. ${c.path} lines ${c.startLine}–${c.endLine} (${c.side === 'after' ? 'current' : 'removed'} text):\n   > ${c.quote.split('\n').join('\n   > ')}\n   ${c.body}`,
      ),
    ].join('\n');
  }

  recordBatch(
    sessionId: string,
    input: {
      commentIds: string[];
      intent: 'steer' | 'next';
      runId: string | null;
      executionId: string | null;
      text: string;
      sent: boolean;
      detail: string | null;
    },
  ): string {
    const id = `batch_${randomUUID().slice(0, 8)}`;
    this.db.transaction(() => {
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
        for (const commentId of input.commentIds)
          mark.run(id, now(this.clock), commentId, sessionId);
      }
    })();
    return id;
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
    const id = `decision_${randomUUID().slice(0, 8)}`;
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
        copy.pinnedHeadTree ? copy.copyGeneration : null,
      );
    return id;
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
    return row;
  }

  // ── applying to the linked folder ───────────────────────────────────────────

  /** What applying would do, file by file, judged against the folder as it is now. */
  async plan(sessionId: string, decisionId: string): Promise<PlanFile[]> {
    this.files.assertOriginalIntegration(sessionId);
    const copy = this.copy(sessionId);
    const decision = this.decision(sessionId, decisionId);
    // The whole session's change: from the copy's starting point to the approved tree.
    const changed = await this.files.changedPaths(
      copy.worktree,
      copy.baseTree,
      String(decision.to_tree),
    );
    const plan: PlanFile[] = [];
    for (const { path, status } of changed) {
      const rel = safeRelative(path);
      const action = status === 'D' ? 'delete' : 'write';
      const base = await this.files.blob(copy.worktree, copy.baseTree, rel);
      const target = await this.files.blob(copy.worktree, String(decision.to_tree), rel);
      const now = await originalState(copy.root, rel);
      if (now.kind === 'other') {
        plan.push({
          path: rel,
          action,
          outcome: 'conflict',
          reason: 'not a plain file in the folder',
        });
        continue;
      }
      const current = now.kind === 'file' ? now.hash : null;
      const expected = base ? sha256(base) : null;
      const wanted = target ? sha256(target) : null;
      if (current === wanted)
        plan.push({ path: rel, action, outcome: 'skip', reason: 'already like this' });
      else if (current === expected)
        plan.push({ path: rel, action, outcome: 'apply', reason: null });
      else
        plan.push({
          path: rel,
          action,
          outcome: 'conflict',
          reason: 'changed in the folder since the copy was made',
        });
    }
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
        const plan = await this.plan(sessionId, decisionId);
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
        for (const file of plan) {
          const base = await this.files.blob(copy.worktree, copy.baseTree, file.path);
          const target = await this.files.blob(copy.worktree, String(decision.to_tree), file.path);
          const expected = base ? sha256(base) : null;
          const after = target ? sha256(target) : null;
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
          try {
            const state = await originalState(copy.root, file.path);
            const current =
              state.kind === 'file' ? state.hash : state.kind === 'absent' ? null : 'other';
            if (current !== expected) {
              settle.run('conflict', 'changed in the folder while applying', id, file.path);
              continue;
            }
            const full = join(copy.root, file.path);
            if (file.action === 'delete') await unlink(full);
            else await writeAtomically(full, target as Buffer);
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
            settle.run('applied', null, id, file.path);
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
      .prepare<[string], { state: IntegrationView['state'] }>(
        'SELECT state FROM run_integrations WHERE id=?',
      )
      .get(id);
    return {
      integrationId: id,
      decisionId: String(row.decision_id),
      state: combined?.state ?? (row.state as IntegrationView['state']),
      createdAt: String(row.created_at),
      files: this.integrationFiles(id).map(({ path, action, outcome, detail }) => ({
        path,
        action,
        outcome:
          combined && outcome === 'planned'
            ? combined.state === 'applying'
              ? 'pending'
              : 'unattempted'
            : outcome,
        detail,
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
          if (base) await writeAtomically(full, base);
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
    const rows = this.db.prepare(SESSION_EVIDENCE).all(projectId) as {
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

  // ── what needs a person ─────────────────────────────────────────────────────

  /** Unresolved current terminal writers only; no history, output or filesystem paths. */
  terminalAttention(): InboxItem[] {
    // The existing partial index contains held writers only, excluding released-owner history.
    const terminals = this.db
      .prepare(
        `SELECT o.operation_id,s.id AS session_id,s.title
         FROM workspace_access a INDEXED BY workspace_access_writer
         JOIN workbench_operations o ON a.owner_kind='user' AND a.owner_id=o.operation_id
         JOIN session_worktrees w ON w.session_id=a.session_id
           AND w.copy_generation=a.copy_generation AND w.removed_at IS NULL
         JOIN work_sessions s ON s.id=w.session_id AND s.archived_at IS NULL
         JOIN projects p ON p.id=s.project_id AND p.archived_at IS NULL
         JOIN workspace_bindings b ON b.id=w.binding_id AND b.project_id=s.project_id
         WHERE o.kind='terminal' AND a.writer=1
           AND a.state IN ('active','uncertain') AND a.state='uncertain'
           AND json_extract(o.target_json,'$.sessionId')=a.session_id
           AND json_extract(o.target_json,'$.copyGeneration')=a.copy_generation
           AND json_extract(o.target_json,'$.bindingId')=w.binding_id
           AND json_extract(o.target_json,'$.projectId')=s.project_id
         ORDER BY o.created_at,o.operation_id`,
      )
      .all() as { operation_id: string; session_id: string; title: string }[];
    return terminals.map((terminal) => ({
      kind: 'uncertain_terminal',
      sessionId: terminal.session_id,
      sessionTitle: terminal.title,
      runId: null,
      terminalId: terminal.operation_id,
      detail: null,
    }));
  }

  /**
   * The person opened an execution row: the advice left at it until now leaves the inbox. Opened
   * again, the time is written anew (features/inbox.md; api-contract.md).
   */
  markExecutionOpened(runId: string, executionId: string) {
    this.db
      .prepare(
        `INSERT INTO execution_views (run_id, execution_id, opened_at) VALUES (?,?,?)
         ON CONFLICT (run_id, execution_id) DO UPDATE SET opened_at = excluded.opened_at`,
      )
      .run(runId, executionId, now(this.clock));
  }

  /** When the person last opened an execution row; null when never. */
  private executionOpenedAt(runId: string, executionId: string): number | null {
    const row = this.db
      .prepare('SELECT opened_at FROM execution_views WHERE run_id = ? AND execution_id = ?')
      .get(runId, executionId) as { opened_at: string } | undefined;
    return row ? Date.parse(row.opened_at) : null;
  }

  /**
   * When an advice was left: the time its admitted event was recorded in the run's record. Null
   * when the record does not say, and it is then taken as left before any opening.
   */
  private adviceLeftAt(runId: string, adviceId: string): number | null {
    const row = this.db
      .prepare(
        `SELECT json_extract(event_json, '$.recordedAt') AS at FROM run_events
         WHERE run_id = ? AND type = 'advice.admitted'
           AND json_extract(event_json, '$.payload.adviceId') = ?`,
      )
      .get(runId, adviceId) as { at: string | null } | undefined;
    const at = row?.at ? Date.parse(row.at) : Number.NaN;
    return Number.isNaN(at) ? null : at;
  }

  /**
   * Runs that recorded any advice. Only their projections can hold an inbox advice item, so the
   * inbox reads no other run's projection.
   */
  runsWithAdvice(): Set<string> {
    const rows = this.db
      .prepare("SELECT id FROM runs WHERE json_type(projection_json, '$.advice') = 'object'")
      .all() as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }

  inbox(
    sessions: { sessionId: string; title: string; entries: { state: string; text: string }[] }[],
    runs: { runId: string; status: string; sessionId: string | null }[],
    unreadAdvice: (runId: string) => readonly UnreadAdviceItem[] = () => [],
  ): InboxItem[] {
    const items: InboxItem[] = [];
    const titleOf = new Map(sessions.map((s) => [s.sessionId, s.title]));
    items.push(...this.terminalAttention().filter((item) => titleOf.has(item.sessionId)));
    const seenSessions = new Set<string>();
    for (const run of runs) {
      const latest = run.sessionId !== null && !seenSessions.has(run.sessionId);
      if (run.sessionId) seenSessions.add(run.sessionId);
      if (run.sessionId && titleOf.has(run.sessionId))
        for (const advice of unreadAdvice(run.runId)) {
          // Opened, the row's advice leaves; an advice left after that opening is an item again.
          // One left at the very time it was opened was seen with it.
          const opened = this.executionOpenedAt(run.runId, advice.targetExecutionId);
          if (opened !== null) {
            const left = advice.adviceId ? this.adviceLeftAt(run.runId, advice.adviceId) : null;
            if (left === null || left <= opened) continue;
          }
          items.push({
            kind: 'advice',
            sessionId: run.sessionId,
            sessionTitle: titleOf.get(run.sessionId) ?? '',
            runId: run.runId,
            executionId: advice.targetExecutionId,
            severity: advice.severity,
            // Its first line that has text: a model's reply may open with blank lines.
            detail:
              advice.text
                .split('\n')
                .map((line) => line.trim())
                .find((line) => line.length > 0)
                ?.slice(0, 120) ?? null,
          });
        }
      if (latest && run.status === 'failed' && run.sessionId && titleOf.has(run.sessionId)) {
        const row = this.db
          .prepare(
            "SELECT json_extract(projection_json, '$.statusReason') AS reason FROM runs WHERE id = ?",
          )
          .get(run.runId) as { reason: string | null } | undefined;
        const reason = row?.reason?.startsWith('review_recipe:')
          ? RecipeStopReason.safeParse(row.reason.slice('review_recipe:'.length))
          : null;
        if (reason?.success)
          items.push({
            kind: 'recipe_stopped',
            sessionId: run.sessionId,
            sessionTitle: titleOf.get(run.sessionId) ?? '',
            runId: run.runId,
            detail: reason.data,
          });
      }
      if (run.status === 'awaiting_user' && run.sessionId && titleOf.has(run.sessionId))
        items.push({
          kind: 'decision',
          sessionId: run.sessionId,
          sessionTitle: titleOf.get(run.sessionId) ?? '',
          runId: run.runId,
          detail: null,
        });
    }
    for (const session of sessions) {
      const title = session.title;
      const id = session.sessionId;
      for (const entry of session.entries.filter((e) => e.state === 'queued'))
        items.push({
          kind: 'queued',
          sessionId: id,
          sessionTitle: title,
          runId: null,
          detail: entry.text.slice(0, 120),
        });
      const proposals = this.db
        .prepare("SELECT COUNT(*) AS n FROM lsp_proposals WHERE session_id=? AND state='pending'")
        .get(id) as { n: number };
      if (proposals.n > 0)
        items.push({
          kind: 'lsp_proposal',
          sessionId: id,
          sessionTitle: title,
          runId: null,
          detail: String(proposals.n),
        });
      const uncertain = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM file_operations WHERE session_id = ? AND state = 'uncertain'`,
        )
        .get(id) as { n: number };
      if (uncertain.n > 0)
        items.push({
          kind: 'uncertain_write',
          sessionId: id,
          sessionTitle: title,
          runId: null,
          detail: String(uncertain.n),
        });
      const integration = this.db
        .prepare(
          `SELECT state FROM integrations WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`,
        )
        .get(id) as { state: string } | undefined;
      if (integration && ['partial', 'conflict', 'failed'].includes(integration.state))
        items.push({
          kind: 'integration',
          sessionId: id,
          sessionTitle: title,
          runId: null,
          detail: integration.state,
        });
      const check = this.db
        .prepare(
          `SELECT state, name FROM (SELECT state, json_extract(command_json, '$.name') AS name,
             started_at FROM verifications WHERE session_id = ? ORDER BY started_at DESC LIMIT 1)`,
        )
        .get(id) as { state: string; name: string } | undefined;
      if (check && (check.state === 'failed' || check.state === 'error'))
        items.push({
          kind: 'check_failed',
          sessionId: id,
          sessionTitle: title,
          runId: null,
          detail: check.name,
        });
      const copy = this.files.copyOf(id);
      if (copy) {
        const since = this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM file_operations WHERE session_id = ? AND state = 'applied'
               AND (? IS NULL OR created_at > ?)`,
          )
          .get(id, copy.reviewedAt, copy.reviewedAt) as { n: number };
        if (since.n > 0)
          items.push({
            kind: 'unreviewed',
            sessionId: id,
            sessionTitle: title,
            runId: null,
            detail: String(since.n),
          });
      }
    }
    return items;
  }
}

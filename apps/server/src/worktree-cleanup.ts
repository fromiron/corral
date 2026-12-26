import {
  type Clock,
  DEFAULT_WORKTREE_CLEANUP,
  type ReclaimWorktree,
  type ReviewPrOrigin,
  type Scheduler,
  type WorktreeCleanupReason,
  type WorktreeCleanupReceipt,
  type WorktreeCleanupRule,
  type WorktreeCleanupRules,
  type WorktreeCleanupSettings,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { GitError, git, gitText } from './files/git.ts';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';
import { lastPrReviewObservation } from './pull-requests/review-sessions.ts';
import { readWorkspaceConfig, writeConfigFields } from './workspace.ts';

const DAY = 86_400_000;
const settingFor = {
  conversation_deleted: 'worktreeOnDelete',
  pr_merged: 'worktreeOnMerge',
  inactive: 'worktreeAfterDays',
  settled: 'worktreeSettledAfterDays',
  unchanged: 'worktreeUnchanged',
} as const;
type Copy = { projectId: string; sessionId: string; copyGeneration: number };
type Decision = { rule: WorktreeCleanupRule | null; reason?: WorktreeCleanupReason };
type CleanupInput = 'candidate' | 'conversation_deleted' | 'sweep';

function periodic(rules: WorktreeCleanupRules) {
  return (
    rules.worktreeAfterDays !== null ||
    rules.worktreeSettledAfterDays !== null ||
    rules.worktreeOnMerge ||
    rules.worktreeUnchanged
  );
}

async function onDefaultBranch(copy: string, original: string, head: string) {
  const remotes = (await gitText(original, ['remote'])).split('\n').filter(Boolean);
  let base: string;
  if (!remotes.length) {
    base = await gitText(original, ['symbolic-ref', '--quiet', 'HEAD']);
  } else {
    const remote = remotes.includes('origin') ? 'origin' : remotes[0]!;
    const listing = await gitText(original, ['ls-remote', '--symref', '--', remote, 'HEAD']);
    const ref = /^ref: (refs\/heads\/.+)\tHEAD$/m.exec(listing)?.[1];
    if (!ref) throw new Error('Default branch is unavailable');
    await git(original, [
      'fetch',
      '--no-tags',
      '--',
      remote,
      '+' + ref + ':refs/remotes/' + remote + '/' + ref.slice(11),
    ]);
    base = 'refs/remotes/' + remote + '/' + ref.slice(11);
  }
  try {
    await git(copy, ['merge-base', '--is-ancestor', head, base]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.code === 1) return false;
    throw error;
  }
}

interface CleanupOptions {
  db: Db;
  root: string;
  files: WorkspaceService;
  clock: Clock;
  timers: Scheduler;
  id: () => string;
  reportFailure: () => void;
}

export class WorktreeCleanup {
  private readonly options: CleanupOptions;
  private tail: Promise<void> = Promise.resolve();
  private cancelTimer?: () => void;
  private closed = false;

  constructor(options: CleanupOptions) {
    this.options = options;
  }

  settings(): WorktreeCleanupSettings {
    const { config, revision } = readWorkspaceConfig(this.options.root);
    return { revision, rules: config.worktreeCleanup ?? DEFAULT_WORKTREE_CLEANUP };
  }

  save(input: WorktreeCleanupSettings) {
    const saved = writeConfigFields(
      this.options.root,
      { worktreeCleanup: input.rules },
      input.revision,
    );
    if (!saved.ok)
      throw new WorkspaceError(
        saved.conflict ? 'REVISION_CONFLICT' : 'SCHEMA_INVALID',
        saved.errors.join(', '),
      );
    this.requestSweep();
    return { revision: saved.revision, rules: input.rules };
  }

  receipts(projectId: string, sessionId?: string): WorktreeCleanupReceipt[] {
    if (sessionId !== undefined) {
      const row = this.options.db
        .prepare<[string, string], { receipt_json: string }>(`
        SELECT r.receipt_json FROM session_worktrees w
        JOIN work_sessions s ON s.id=w.session_id
        JOIN worktree_cleanup_receipts r ON r.project_id=s.project_id AND r.session_id=w.session_id AND r.copy_generation=w.copy_generation
        WHERE s.project_id=? AND w.session_id=? AND w.removed_at IS NOT NULL
          AND json_extract(r.receipt_json,'$.outcome')='removed'
          AND json_extract(r.receipt_json,'$.recordedAt')>=w.removed_at
        ORDER BY r.rowid DESC LIMIT 1`)
        .get(projectId, sessionId);
      return row ? [JSON.parse(row.receipt_json) as WorktreeCleanupReceipt] : [];
    }
    return this.options.db
      .prepare<[string], { receipt_json: string }>(
        'SELECT receipt_json FROM worktree_cleanup_receipts WHERE project_id=? ORDER BY rowid DESC LIMIT 100',
      )
      .all(projectId)
      .map((row) => JSON.parse(row.receipt_json) as WorktreeCleanupReceipt);
  }

  private enqueue<T>(work: () => Promise<T>) {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  start() {
    this.requestSweep();
    const tick = () => {
      this.cancelTimer = this.options.timers.after(DAY / 24, () => {
        this.requestSweep();
        tick();
      });
    };
    tick();
  }

  async close() {
    this.closed = true;
    this.cancelTimer?.();
    await this.tail;
  }

  private requestSweep() {
    void this.enqueue(async () => {
      if (this.closed || !periodic(this.settings().rules)) return;
      const copies = this.options.db
        .prepare<[], Copy>(`
        SELECT s.project_id AS projectId,w.session_id AS sessionId,w.copy_generation AS copyGeneration
        FROM session_worktrees w JOIN work_sessions s ON s.id=w.session_id WHERE w.removed_at IS NULL
        ORDER BY s.project_id,w.session_id
      `)
        .all();
      for (const copy of copies) {
        if (this.closed || !periodic(this.settings().rules)) return;
        try {
          await this.remove(copy, this.options.id(), 'sweep');
        } catch (error) {
          if (
            !(error instanceof WorkspaceError) ||
            !['REVISION_CONFLICT', 'TARGET_NOT_FOUND'].includes(error.code)
          )
            throw error;
        }
      }
    }).catch(this.options.reportFailure);
  }

  candidate(projectId: string, sessionId: string, request: ReclaimWorktree) {
    return this.enqueue(() =>
      this.remove(
        { projectId, sessionId, copyGeneration: request.copyGeneration },
        request.commandId,
        'candidate',
      ),
    );
  }

  onDelete(copy: Copy, expectedRevision: number) {
    return this.enqueue(() =>
      this.remove(copy, this.options.id(), 'conversation_deleted', expectedRevision),
    );
  }

  private settledAt(sessionId: string, projectId: string): string | null {
    const row = this.options.db.prepare<
      [string, string],
      {
        settledAt: string | null;
        parent: string | null;
      }
    >(`
      SELECT CASE WHEN json_extract(s.triage_json,'$.settled')=1 THEN json_extract(s.triage_json,'$.settledAt') END AS settledAt,
        CASE WHEN NOT s.pinned AND s.triage_json IS NULL AND EXISTS(SELECT 1 FROM sub_session_commands sc WHERE sc.session_id=s.id)
        THEN s.parent_session_id END AS parent FROM work_sessions s WHERE s.id=? AND s.project_id=?
    `);
    const seen = new Set<string>();
    let id: string | null = sessionId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const found: ReturnType<typeof row.get> = row.get(id, projectId);
      if (found?.settledAt) return found.settledAt;
      id = found?.parent ?? null;
      if (
        id &&
        this.options.db
          .prepare(
            "SELECT 1 FROM runs WHERE session_id=? AND status NOT IN ('succeeded','failed','cancelled','interrupted') LIMIT 1",
          )
          .get(id)
      )
        return null;
    }
    return null;
  }

  private async decision(
    copy: Copy,
    path: string,
    original: string,
    rules: WorktreeCleanupRules,
  ): Promise<Decision> {
    const { sessionId, projectId, copyGeneration } = copy;
    const facts = this.options.db
      .prepare<
        { sessionId: string; copyGeneration: number },
        {
          activity: string;
          archived: string | null;
          merged: string | null;
          reviewOrigin: string | null;
        }
      >(`
      SELECT (SELECT max(at) FROM (
        SELECT w.created_at AS at UNION ALL SELECT s.created_at
        UNION ALL SELECT json_extract(value,'$.createdAt') FROM jsonb_each(s.entries_json)
        UNION ALL SELECT started_at FROM runs WHERE session_id=s.id
        UNION ALL SELECT json_extract(e.event_json,'$.recordedAt') FROM runs r JOIN run_events e ON e.run_id=r.id
          WHERE r.session_id=s.id AND e.type IN ('run.started','run.state_changed','run.completed','run.interrupted')
      )) AS activity, s.archived_at AS archived, s.review_pr_origin_json AS reviewOrigin,
      (SELECT source FROM session_triage_observations WHERE session_id=s.id AND copy_generation=w.copy_generation AND kind='pr_merged') AS merged
      FROM work_sessions s JOIN session_worktrees w ON w.session_id=s.id WHERE s.id=@sessionId AND w.copy_generation=@copyGeneration AND w.removed_at IS NULL
    `)
      .get({ sessionId, copyGeneration });
    if (!facts) throw new WorkspaceError('REVISION_CONFLICT', 'The copy generation changed');
    const now = Date.parse(this.options.clock.nowIso());
    const activity = Date.parse(facts.activity);
    if (rules.worktreeAfterDays !== null && activity < now - rules.worktreeAfterDays * DAY)
      return { rule: 'inactive' };
    const settled = this.settledAt(sessionId, projectId);
    if (
      settled &&
      rules.worktreeSettledAfterDays !== null &&
      now - Math.max(Date.parse(settled), activity) >= rules.worktreeSettledAfterDays * DAY
    )
      return { rule: 'settled' };
    let mergedHead = facts.merged?.split(':').at(-1);
    if (rules.worktreeOnMerge && facts.reviewOrigin) {
      const origin: ReviewPrOrigin = JSON.parse(facts.reviewOrigin);
      const observation = lastPrReviewObservation(this.options.db, sessionId)?.pr;
      if (
        observation?.state === 'merged' &&
        observation.number === origin.number &&
        observation.headSha === origin.headSha &&
        observation.baseRefName === origin.baseRefName
      )
        mergedHead = origin.headSha;
    }
    try {
      if (
        (rules.worktreeOnMerge && mergedHead) ||
        (rules.worktreeUnchanged && (settled || facts.archived))
      ) {
        const head = await gitText(path, ['rev-parse', '--verify', 'HEAD^{commit}']);
        if (rules.worktreeOnMerge && mergedHead === head) return { rule: 'pr_merged' };
        if (rules.worktreeUnchanged && (settled || facts.archived)) {
          return (await onDefaultBranch(path, original, head))
            ? { rule: 'unchanged' }
            : { rule: null, reason: { kind: 'new_commits' } };
        }
      }
    } catch {
      return { rule: null, reason: { kind: 'read_failed' } };
    }
    if (rules.worktreeAfterDays !== null || (settled && rules.worktreeSettledAfterDays !== null))
      return { rule: null, reason: { kind: 'not_due' } };
    return { rule: null, reason: { kind: rules.worktreeOnMerge ? 'not_merged' : 'not_settled' } };
  }

  private async remove(
    copy: Copy,
    commandId: string,
    input: CleanupInput,
    expectedRevision?: number,
  ): Promise<WorktreeCleanupReceipt> {
    const { db, files, clock } = this.options;
    const prior = db
      .prepare<[string], { receipt_json: string }>(
        'SELECT receipt_json FROM worktree_cleanup_receipts WHERE command_id=?',
      )
      .get(commandId);
    if (prior) {
      const receipt = JSON.parse(prior.receipt_json) as WorktreeCleanupReceipt;
      if (
        input !== 'candidate' ||
        receipt.rule !== 'candidate' ||
        receipt.sessionId !== copy.sessionId ||
        receipt.projectId !== copy.projectId ||
        receipt.copyGeneration !== copy.copyGeneration
      )
        throw new WorkspaceError(
          'REVISION_CONFLICT',
          'Cleanup command already used for another target',
        );
      return receipt;
    }
    const session = db
      .prepare<[string, string], { revision: number }>(
        'SELECT revision FROM work_sessions WHERE project_id=? AND id=?',
      )
      .get(copy.projectId, copy.sessionId);
    if (!session)
      throw new WorkspaceError(
        'TARGET_NOT_FOUND',
        'The conversation does not belong to this project',
      );
    let rule: WorktreeCleanupRule | null = input === 'sweep' ? null : input;
    let receipt: WorktreeCleanupReceipt | undefined;
    let selected: WorktreeCleanupRules | undefined;
    await files.removeWorktree(copy.sessionId, copy.copyGeneration, undefined, {
      decide: async (path, original) => {
        if (input === 'candidate') return [];
        const { rules } = this.settings();
        selected = rules;
        if (input === 'conversation_deleted') {
          if (
            db
              .prepare<[string], { revision: number }>(
                'SELECT revision FROM work_sessions WHERE id=?',
              )
              .get(copy.sessionId)?.revision !== expectedRevision
          )
            throw new WorkspaceError(
              'REVISION_CONFLICT',
              'The conversation changed since deletion was confirmed',
            );
          return rules.worktreeOnDelete ? [] : [{ kind: 'rule_disabled' }];
        }
        const decision = await this.decision(copy, path, original, rules);
        rule = decision.rule;
        return decision.reason ? [decision.reason] : [];
      },
      confirm: () => {
        if (!selected || !rule || rule === 'candidate') return null;
        const key = settingFor[rule];
        const current = this.settings().rules[key];
        if (current === selected[key]) return null;
        return { kind: current === false || current === null ? 'rule_disabled' : 'rule_changed' };
      },
      record: (reasons) => {
        receipt = {
          ...copy,
          commandId,
          recordedAt: clock.nowIso(),
          trigger: input === 'candidate' ? 'manual' : 'automatic',
          rule,
          outcome: reasons.length ? 'kept' : 'removed',
          reasons,
        };
        db.prepare(
          'INSERT INTO worktree_cleanup_receipts(command_id, project_id, session_id, copy_generation, receipt_json) VALUES(?,?,?,?,?)',
        ).run(
          commandId,
          copy.projectId,
          copy.sessionId,
          copy.copyGeneration,
          JSON.stringify(receipt),
        );
      },
    });
    if (!receipt)
      throw new WorkspaceError('REVISION_CONFLICT', 'The working copy changed during cleanup');
    return receipt;
  }
}

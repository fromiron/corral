import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  type Clock,
  canonicalJson,
  type FileImage,
  type RunIntegrationReceipt,
  type RunIntegrationRevert,
  type WholeCopyApply,
  type WholeCopyPlan,
  type WholeCopyPlanFile,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { withdrawApplyDecision } from './effective-review-decisions.ts';
import {
  checkoutAt,
  checkoutEnv,
  contentHash,
  digest,
  modeDetail,
  observeOriginal,
  originalMode,
  recordIntegrationBaseline,
  sameImage,
} from './integration-files.ts';
import { ResultRefusal } from './run-result-bundle.ts';
import type { WholeCopyPlanner } from './whole-copy-plan.ts';

export interface IntegrationIo {
  beforeMutation?(absoluteFile: string): void | Promise<void>;
  beforeConsent?(signal: AbortSignal): void | Promise<void>;
}
type Guard = <T>(work: () => Promise<T>, sessionId: string) => Promise<T>;
type Row = {
  id: string;
  session_id: string;
  run_id: string | null;
  request_hash: string;
  plan_json: string;
  state: RunIntegrationReceipt['state'];
  checkpoint_id: string | null;
  revert_json: string | null;
  decision_id: string;
  created_at: string;
};
type Outcome = RunIntegrationReceipt['files'][number];
class FileChanged extends Error {}
class OutcomeUnknown extends Error {}
async function install(
  root: string,
  path: string,
  current: FileImage,
  desired: FileImage,
  bytes: Buffer | null,
  admit: (before: Buffer | null, permissions?: number) => void,
  boundary?: IntegrationIo['beforeMutation'],
  restoreMode?: number,
) {
  const full = join(root, path);
  let temporary: string | undefined;
  try {
    if (desired.kind === 'file') {
      if (!bytes || contentHash(bytes) !== desired.hash) throw new Error('write_failed');
      if (!sameImage((await observeOriginal(root, path)).image, current)) throw new FileChanged();
      await mkdir(dirname(full), { recursive: true });
      temporary = join(dirname(full), '.corral-apply-' + randomUUID());
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      const creationMode = (desired.mode === '100755' ? 0o755 : 0o644) & ~process.umask();
      const permission =
        current.kind === 'file' ? await lstat(full).then((i) => i.mode & 0o777) : creationMode;
      await chmod(
        temporary,
        restoreMode ??
          (current.mode === desired.mode
            ? permission
            : (permission & 0o666) |
              (desired.mode === '100755' ? 0o100 | ((permission & 0o044) >> 2) : 0)),
      );
    }
    await boundary?.(full);
    const checked = await observeOriginal(root, path);
    if (!sameImage(checked.image, current)) throw new FileChanged();
    admit(checked.bytes, checked.permissions);
    if (desired.kind === 'absent') await unlink(full);
    else if (temporary && current.kind === 'absent') {
      try {
        await link(temporary, full);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileChanged();
        throw error;
      }
    } else if (temporary) await rename(temporary, full);
    else throw new Error('write_failed');
    if (!sameImage((await observeOriginal(root, path)).image, desired)) throw new OutcomeUnknown();
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => undefined);
  }
}
export class RunIntegrations {
  private readonly active = new Map<
    string,
    { session: string; hash: string; work: Promise<RunIntegrationReceipt> }
  >();
  readonly db: Db;
  readonly planner: WholeCopyPlanner;
  private readonly guard: Guard;
  private readonly clock: Clock;
  private readonly io: IntegrationIo;
  constructor(
    db: Db,
    planner: WholeCopyPlanner,
    guard: Guard,
    clock: Clock,
    io: IntegrationIo = {},
  ) {
    this.db = db;
    this.planner = planner;
    this.guard = guard;
    this.clock = clock;
    this.io = io;
    db.transaction(() => {
      for (const { id } of db
        .prepare<[], { id: string }>("SELECT id FROM run_integrations WHERE state='applying'")
        .all())
        this.settle(id, 'interrupted');
      for (const row of db
        .prepare<[], { id: string; revert_json: string }>(
          "SELECT id,revert_json FROM run_integrations WHERE json_extract(revert_json,'$.state')='reverting'",
        )
        .all()) {
        const rev = JSON.parse(row.revert_json) as RunIntegrationRevert;
        rev.state = rev.files.some((f) => f.outcome === 'uncertain')
          ? 'uncertain'
          : rev.files.some((f) => f.outcome === 'reverted')
            ? 'partial'
            : 'failed';
        this.finishRevert(rev);
      }
      db.prepare(
        "DELETE FROM workspace_access WHERE owner_kind='user' AND substr(owner_id,1,13)='@integration/'",
      ).run();
    })();
  }
  private row(id: string) {
    return this.db
      .prepare<[string], Row>(
        'SELECT r.*,i.created_at,i.decision_id FROM run_integrations r JOIN integrations i ON i.id=r.id WHERE r.id=?',
      )
      .get(id);
  }
  private membership(sessionId: string, id: string) {
    const row = this.row(id);
    if (!row || row.session_id !== sessionId) throw new ResultRefusal('TARGET_NOT_FOUND');
    return row;
  }
  receipt(sessionId: string, id: string): RunIntegrationReceipt {
    const r = this.membership(sessionId, id);
    const plan: WholeCopyPlan = JSON.parse(r.plan_json);
    const files = this.db
      .prepare<
        [string],
        { path: string; action: Outcome['action']; outcome: string; detail: Outcome['reason'] }
      >(
        'SELECT path,action,outcome,detail FROM integration_files WHERE integration_id=? ORDER BY path',
      )
      .all(id)
      .map((f) => ({
        path: f.path,
        action: f.action,
        outcome:
          f.outcome === 'planned'
            ? r.state === 'applying'
              ? 'pending'
              : 'unattempted'
            : (f.outcome as Outcome['outcome']),
        reason: f.outcome === 'applied' ? null : f.detail,
      }));
    return {
      operationId: id,
      integrationId: id,
      approval: { ...plan, decisionId: r.decision_id, approvedAt: r.created_at },
      beforeCheckpointId: r.checkpoint_id,
      state: r.state,
      files,
    };
  }
  async apply(sessionId: string, cmd: WholeCopyApply, signal: AbortSignal) {
    if (
      cmd.target.sessionId !== sessionId ||
      (cmd.scope.runId &&
        !this.db
          .prepare('SELECT 1 FROM runs WHERE id=? AND session_id=?')
          .get(cmd.scope.runId, sessionId))
    )
      throw new ResultRefusal('TARGET_NOT_FOUND');
    const hash = digest(cmd),
      id = cmd.operationId;
    const active = this.active.get(id),
      record = this.row(id);
    if ((active && active.session !== sessionId) || (record && record.session_id !== sessionId))
      throw new ResultRefusal('TARGET_NOT_FOUND');
    if ((active && active.hash !== hash) || (record && record.request_hash !== hash))
      throw new ResultRefusal('IDEMPOTENCY_CONFLICT');
    if (active) return { created: false, receipt: await active.work };
    if (record) return { created: false, receipt: this.receipt(sessionId, id) };
    if (cmd.scope.runId) {
      this.planner.bundles.selected(sessionId, cmd.scope.runId);
      const access = this.planner.bundles.target(sessionId, cmd.scope.runId);
      if (access && access.source !== 'worktree') throw new ResultRefusal('CAPABILITY_DENIED');
    }
    const work = this.guard(
      () =>
        this.planner.files.withIntegrationTargets(sessionId, id, async () => {
          await this.io.beforeConsent?.(signal);
          if (signal.aborted) throw new ResultRefusal('TARGET_TERMINAL');
          const plan = await this.planner.plan(sessionId, cmd.scope.runId);
          if (
            canonicalJson(cmd.target) !== canonicalJson(plan.target) ||
            cmd.copyTree !== plan.copyTree
          )
            throw new ResultRefusal('REVISION_CONFLICT', 'copy_changed');
          if (cmd.originalsHash !== plan.originalsHash)
            throw new ResultRefusal('REVISION_CONFLICT', 'original_changed');
          if (cmd.planDigest !== plan.planDigest)
            throw new ResultRefusal('REVISION_CONFLICT', 'scope_mismatch');
          if (plan.files.every((f) => f.outcome === 'skip'))
            throw new ResultRefusal('REVISION_CONFLICT', 'nothing_to_apply');
          const ws = await this.planner.files.integrationWorkspace(sessionId);
          if (
            ws.sourceIdentity !== plan.sourceIdentity ||
            canonicalJson(ws.original) !== canonicalJson(plan.original) ||
            canonicalJson(ws.target) !== canonicalJson(plan.target)
          )
            throw new ResultRefusal('REVISION_CONFLICT', 'copy_changed');
          if (signal.aborted) throw new ResultRefusal('TARGET_TERMINAL');
          this.admit(id, hash, plan);
          if (plan.files.some((f) => f.outcome === 'apply')) {
            try {
              await this.planner.files.retainIntegrationTree(ws.root, sessionId, id, plan.copyTree);
              const point = await this.planner.files.integrationCheckpoint(
                sessionId,
                'integration/' + id,
                'Before original integration',
              );
              this.db
                .prepare('UPDATE run_integrations SET checkpoint_id=? WHERE id=?')
                .run(point.checkpointId, id);
            } catch {
              this.settle(id, 'checkpoint_failed');
              return this.receipt(sessionId, id);
            }
            for (const file of plan.files) {
              if (file.outcome !== 'apply') continue;
              let permissions: number | undefined;
              let outcome: Outcome['outcome'] = 'applied',
                reason: Outcome['reason'] = null;
              try {
                const bytes =
                  file.after.kind === 'file'
                    ? await checkoutAt(
                        ws.root,
                        plan.copyTree,
                        file.path,
                        await checkoutEnv(ws.root),
                      )
                    : null;
                await install(
                  ws.root,
                  file.path,
                  file.before,
                  file.after,
                  bytes,
                  (pre, mode) =>
                    this.db.transaction(() => {
                      permissions = mode;
                      this.db
                        .prepare('INSERT INTO run_integration_preimages VALUES(?,?,?)')
                        .run(id, file.path, pre);
                      this.file(id, file.path, 'uncertain', 'interrupted');
                    })(),
                  this.io.beforeMutation,
                );
              } catch (error) {
                outcome =
                  error instanceof FileChanged
                    ? 'conflict'
                    : error instanceof OutcomeUnknown
                      ? 'uncertain'
                      : 'failed';
                reason =
                  error instanceof FileChanged
                    ? 'original_changed'
                    : error instanceof OutcomeUnknown
                      ? 'interrupted'
                      : 'write_failed';
              }
              try {
                this.db.transaction(() => {
                  this.file(
                    id,
                    file.path,
                    outcome,
                    outcome === 'applied' ? modeDetail(permissions) : reason,
                  );
                  if (outcome === 'applied')
                    recordIntegrationBaseline(
                      this.db,
                      id,
                      sessionId,
                      plan.target.copyGeneration,
                      ws.original.identity,
                      file.path,
                      file.after,
                      'apply',
                    );
                })();
              } catch {
                break;
              }
            }
          }
          this.settle(id, 'interrupted');
          return this.receipt(sessionId, id);
        }),
      sessionId,
    );
    this.active.set(id, { session: sessionId, hash, work });
    try {
      return { created: true, receipt: await work };
    } finally {
      this.active.delete(id);
    }
  }
  private admit(id: string, hash: string, plan: WholeCopyPlan) {
    const sid = plan.target.sessionId,
      decision = 'review_' + randomUUID(),
      at = this.clock.nowIso();
    this.db
      .transaction(() => {
        this.db
          .prepare(
            `INSERT INTO review_decisions(id,session_id,from_tree,to_tree,decision,note,created_at,review_copy_generation) VALUES(?,?,?,?,'approved','',?,?)`,
          )
          .run(
            decision,
            sid,
            plan.baseline ?? plan.copyTree,
            plan.copyTree,
            at,
            plan.target.copyGeneration,
          );
        this.db
          .prepare('INSERT INTO run_integration_decisions VALUES(?,?,?)')
          .run(decision, plan.scope.runId ?? null, plan.target.copyGeneration);
        this.db
          .prepare(
            "INSERT INTO integrations(id,session_id,decision_id,from_tree,to_tree,state,created_at,updated_at) VALUES(?,?,?,?,?,'applying',?,?)",
          )
          .run(id, sid, decision, plan.baseline ?? plan.copyTree, plan.copyTree, at, at);
        this.db
          .prepare(
            "INSERT INTO run_integrations(id,session_id,run_id,request_hash,plan_json,state) VALUES(?,?,?,?,?,'applying')",
          )
          .run(id, sid, plan.scope.runId ?? null, hash, canonicalJson(plan));
        const stmt = this.db.prepare(
          'INSERT INTO integration_files(integration_id,path,action,expected_hash,after_hash,outcome,detail) VALUES(?,?,?,?,?,?,?)',
        );
        for (const f of plan.files)
          stmt.run(
            id,
            f.path,
            f.action,
            f.before.hash,
            f.after.hash,
            f.outcome === 'apply' ? 'planned' : f.outcome === 'skip' ? 'skipped' : 'conflict',
            f.reason,
          );
      })
      .immediate();
  }
  private file(id: string, path: string, outcome: string, reason: string | null) {
    this.db
      .prepare('UPDATE integration_files SET outcome=?,detail=? WHERE integration_id=? AND path=?')
      .run(outcome, reason, id, path);
  }
  private settle(id: string, unattemptedReason: 'interrupted' | 'checkpoint_failed') {
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE integration_files SET detail=? WHERE integration_id=? AND outcome='planned'",
        )
        .run(unattemptedReason, id);
      const outcomes = this.db
        .prepare<[string], { outcome: string }>(
          'SELECT outcome FROM integration_files WHERE integration_id=?',
        )
        .all(id)
        .map((f) => f.outcome);
      const state = outcomes.includes('uncertain')
        ? 'uncertain'
        : outcomes.every((o) => o === 'applied' || o === 'skipped')
          ? 'applied'
          : outcomes.includes('applied')
            ? 'partial'
            : outcomes.some((o) => o === 'failed' || o === 'planned')
              ? 'failed'
              : 'conflict';
      this.db.prepare('UPDATE run_integrations SET state=? WHERE id=?').run(state, id);
      this.db
        .prepare('UPDATE integrations SET state=?,updated_at=? WHERE id=?')
        .run(state === 'uncertain' ? 'partial' : state, this.clock.nowIso(), id);
    })();
  }
  revertResult(sid: string, id: string): RunIntegrationRevert | null {
    const row = this.membership(sid, id);
    return row.revert_json ? JSON.parse(row.revert_json) : null;
  }
  private saveRevert(result: RunIntegrationRevert) {
    this.db
      .prepare('UPDATE run_integrations SET revert_json=? WHERE id=?')
      .run(canonicalJson(result), result.integrationId);
  }
  private finishRevert(result: RunIntegrationRevert) {
    this.db.transaction(() => {
      if (result.files.some((f) => f.outcome === 'reverted')) {
        const row = this.row(result.integrationId);
        if (!row) throw new ResultRefusal('TARGET_NOT_FOUND');
        result.approval = withdrawApplyDecision(
          this.db,
          row.session_id,
          result.integrationId,
          row.decision_id,
        );
      }
      this.saveRevert(result);
    })();
  }
  async revert(sessionId: string, id: string) {
    const row = this.membership(sessionId, id);
    if (row.revert_json) return JSON.parse(row.revert_json) as RunIntegrationRevert;
    if (row.state === 'applying') throw new ResultRefusal('RUN_ALREADY_ACTIVE');
    return this.guard(
      () =>
        this.planner.files.withIntegrationTargets(sessionId, 'revert/' + id, async () => {
          const receipt = this.receipt(sessionId, id),
            ws = await this.planner.files.integrationWorkspace(sessionId);
          if (!receipt.files.some((f) => f.outcome === 'applied'))
            throw new ResultRefusal('REVISION_CONFLICT', 'nothing_to_revert');
          if (
            ws.sourceIdentity !== receipt.approval.sourceIdentity ||
            canonicalJson(ws.original) !== canonicalJson(receipt.approval.original) ||
            canonicalJson(ws.target) !== canonicalJson(receipt.approval.target)
          )
            throw new ResultRefusal('REVISION_CONFLICT', 'copy_changed');
          const result: RunIntegrationRevert = {
            integrationId: id,
            state: 'reverting',
            files: receipt.files.map((f) => ({
              path: f.path,
              outcome: f.outcome === 'applied' ? 'unattempted' : 'skipped',
              reason: null,
            })),
          };
          this.saveRevert(result);
          try {
            await this.planner.files.integrationCheckpoint(
              sessionId,
              'revert/' + id,
              'Before integration revert',
            );
          } catch {
            result.state = 'failed';
            for (const f of result.files)
              if (f.outcome === 'unattempted') f.reason = 'checkpoint_failed';
            this.saveRevert(result);
            return result;
          }
          const actions = new Map(receipt.approval.files.map((f) => [f.path, f]));
          for (const f of result.files) {
            if (f.outcome !== 'unattempted') continue;
            const plan = actions.get(f.path) as WholeCopyPlanFile;
            const pre = this.db
              .prepare<[string, string], { bytes: Buffer | null; detail: string | null }>(
                'SELECT bytes, detail FROM run_integration_preimages JOIN integration_files USING(integration_id,path) WHERE integration_id=? AND path=?',
              )
              .get(id, f.path);
            try {
              if (!pre) throw new FileChanged();
              await install(
                ws.root,
                f.path,
                plan.after,
                plan.before,
                pre.bytes,
                () => {
                  f.outcome = 'uncertain';
                  f.reason = 'interrupted';
                  this.saveRevert(result);
                },
                this.io.beforeMutation,
                originalMode(pre.detail),
              );
              f.outcome = 'reverted';
              f.reason = null;
            } catch (error) {
              f.outcome =
                error instanceof FileChanged
                  ? 'conflict'
                  : error instanceof OutcomeUnknown
                    ? 'uncertain'
                    : 'failed';
              f.reason =
                error instanceof FileChanged
                  ? 'original_changed'
                  : error instanceof OutcomeUnknown
                    ? 'interrupted'
                    : 'write_failed';
            }
            this.db.transaction(() => {
              this.saveRevert(result);
              if (f.outcome === 'reverted')
                recordIntegrationBaseline(
                  this.db,
                  id,
                  sessionId,
                  ws.target.copyGeneration,
                  ws.original.identity,
                  f.path,
                  plan.before,
                  'revert',
                );
            })();
          }
          result.state = result.files.some((f) => f.outcome === 'uncertain')
            ? 'uncertain'
            : result.files.every((f) => f.outcome === 'skipped' || f.outcome === 'reverted')
              ? 'reverted'
              : result.files.some((f) => f.outcome === 'reverted')
                ? 'partial'
                : 'failed';
          this.finishRevert(result);
          return result;
        }),
      sessionId,
    );
  }
}

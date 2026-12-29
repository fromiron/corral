import { createHash } from 'node:crypto';
import {
  canonicalJson,
  type ErrorCode,
  type GitShipProgress,
  type GitShipQuery,
  type GitShipStep,
  type WorkspaceTarget,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

export type PrCommandResult<T> =
  { ok: true; value: T } | { ok: false; code: ErrorCode; reason: string; message: string };
type Recovery = { kind: 'pr.open' } | { kind: 'pr.refresh'; blockDigest: string };
export const prFailure = (
  code: ErrorCode,
  reason: string,
): Extract<PrCommandResult<never>, { ok: false }> => ({ ok: false, code, reason, message: reason });

export class PullRequestOperations {
  private readonly live = new Map<string, Promise<PrCommandResult<unknown>>>();
  private readonly db: Db;
  private readonly now: () => string;
  private readonly target: (sessionId: string) => WorkspaceTarget;
  constructor(db: Db, now: () => string, target: (sessionId: string) => WorkspaceTarget) {
    this.db = db;
    this.now = now;
    this.target = target;
  }

  ship(sessionId: string, ids: GitShipQuery): GitShipProgress {
    const lookup = this.db.prepare<[string, string, string], GitShipStep>(`
      SELECT operation_id operationId,state,json_extract(target_json,'$.copyGeneration') copyGeneration,
        CASE kind WHEN 'git.commit' THEN json_extract(result_json,'$.commit') WHEN 'git.push' THEN json_extract(result_json,'$.head')
          ELSE json_extract(result_json,'$.value.pr.headSha') END head,
        json_extract(result_json,'$.value.pr.number') number,json_extract(result_json,'$.value.pr.url') url,
        coalesce(json_extract(result_json,'$.code'),CASE WHEN state='uncertain' THEN 'REQUEST_OUTCOME_UNKNOWN' END) code,
        json_extract(result_json,'$.reason') reason
      FROM workbench_operations WHERE operation_id=? AND kind=? AND json_extract(target_json,'$.sessionId')=?
    `);
    return {
      commit: lookup.get(ids.commitId, 'git.commit', sessionId) ?? null,
      push: lookup.get(ids.pushId, 'git.push', sessionId) ?? null,
      pr: ids.prId ? (lookup.get(ids.prId, 'pr.open', sessionId) ?? null) : null,
    };
  }

  async run<T>(
    sessionId: string,
    kind: string,
    request: { operationId: string },
    send: (recovery?: Recovery) => Promise<PrCommandResult<T>>,
  ): Promise<PrCommandResult<T>> {
    const id = request.operationId;
    const hash = createHash('sha256')
      .update(canonicalJson({ sessionId, kind, request }))
      .digest('hex');
    const old = this.db
      .prepare<
        [string],
        { request_hash: string; result_json: string | null; state: string; target_json: string }
      >(
        'SELECT request_hash,result_json,state,target_json FROM workbench_operations WHERE operation_id=?',
      )
      .get(id);
    let recovery: Recovery | undefined;
    if (old) {
      if (old.request_hash !== hash) return prFailure('REVISION_CONFLICT', 'operation_changed');
      const running = this.live.get(id);
      if (running) return running as Promise<PrCommandResult<T>>;
      const interrupted = old.state === 'running' || old.state === 'uncertain';
      if (kind === 'pr.open' && interrupted) {
        recovery = { kind };
      } else if (kind === 'pr.refresh' && interrupted) {
        const digest = JSON.parse(old.target_json).blockDigest;
        if (typeof digest !== 'string')
          return prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
        recovery = { kind, blockDigest: digest };
      } else if (kind !== 'pr.open' || old.state !== 'failed') {
        return old.result_json
          ? (JSON.parse(old.result_json) as PrCommandResult<T>)
          : prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
      }
      if (
        recovery?.kind !== 'pr.refresh' &&
        canonicalJson(JSON.parse(old.target_json)) !== canonicalJson(this.target(sessionId))
      )
        return prFailure('REVISION_CONFLICT', 'branch_moved');
      this.db
        .prepare(
          "UPDATE workbench_operations SET state='running',result_json=NULL,updated_at=? WHERE operation_id=? AND state='failed'",
        )
        .run(this.now(), id);
    } else {
      const at = this.now();
      this.db
        .prepare(
          `INSERT INTO workbench_operations(operation_id,request_hash,target_json,kind,state,created_at,updated_at) VALUES(?,?,?,?,'running',?,?)`,
        )
        .run(id, hash, JSON.stringify(this.target(sessionId)), kind, at, at);
    }
    const task = send(recovery)
      .catch(() => prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown'))
      .then((result) => {
        if (recovery?.kind === 'pr.open' && !result.ok && old?.result_json)
          return JSON.parse(old.result_json) as PrCommandResult<T>;
        const state = result.ok
          ? 'succeeded'
          : result.code === 'REQUEST_OUTCOME_UNKNOWN'
            ? 'uncertain'
            : 'failed';
        this.db
          .prepare(
            'UPDATE workbench_operations SET state=?,result_json=?,updated_at=? WHERE operation_id=? AND request_hash=?',
          )
          .run(state, JSON.stringify(result), this.now(), id, hash);
        return result;
      })
      .finally(() => this.live.delete(id));
    this.live.set(id, task);
    return task;
  }
}

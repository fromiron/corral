import { createHash } from 'node:crypto';
import { canonicalJson, type ErrorCode, type WorkspaceTarget } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';

export type PrCommandResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ErrorCode; reason: string; message: string };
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

  async run<T>(
    sessionId: string,
    kind: string,
    request: { operationId: string },
    send: () => Promise<PrCommandResult<T>>,
  ): Promise<PrCommandResult<T>> {
    const id = request.operationId;
    const hash = createHash('sha256')
      .update(canonicalJson({ sessionId, kind, request }))
      .digest('hex');
    const old = this.db
      .prepare<[string], { request_hash: string; result_json: string | null }>(
        'SELECT request_hash,result_json FROM workbench_operations WHERE operation_id=?',
      )
      .get(id);
    if (old) {
      if (old.request_hash !== hash) return prFailure('REVISION_CONFLICT', 'operation_changed');
      if (old.result_json) return JSON.parse(old.result_json) as PrCommandResult<T>;
      return (
        (this.live.get(id) as Promise<PrCommandResult<T>> | undefined) ??
        prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown')
      );
    }
    const at = this.now();
    this.db
      .prepare(
        `INSERT INTO workbench_operations(operation_id,request_hash,target_json,kind,state,created_at,updated_at) VALUES(?,?,?,?,'running',?,?)`,
      )
      .run(id, hash, JSON.stringify(this.target(sessionId)), kind, at, at);
    const task = send()
      .catch(() => prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown'))
      .then((result) => {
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

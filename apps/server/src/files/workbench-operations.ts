import type { Clock, WorkbenchOperation, WorkspaceTarget } from '@corral/contracts';

export type { WorkbenchOperation, WorkspaceTarget } from '@corral/contracts';

import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { WorkspaceAccessStore } from './workspace-access.ts';

interface OperationRequest {
  operationId: string;
  target: WorkspaceTarget;
  kind: string;
  requestHash: string;
}
interface OperationRow {
  operation_id: string;
  request_hash: string;
  target_json: string;
  kind: string;
  state: WorkbenchOperation['state'];
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

/** The caller resolves trust, target identity and path before admitting an effect. */
export class WorkbenchOperations {
  private readonly access: WorkspaceAccessStore;
  private readonly db: Db;
  private readonly clock: Clock;
  /** `shares`: this host shares the copy (workbench.md 공유 개발 모드). */
  constructor(db: Db, clock: Clock, shares = false) {
    this.db = db;
    this.clock = clock;
    this.access = new WorkspaceAccessStore(db, shares);
  }

  private readonly launching = new Map<string, { cancelled: boolean; done: Promise<void> }>();

  isLaunching(operationId: string) {
    return this.launching.has(operationId);
  }

  reserveLaunch(operationId: string) {
    if (this.launching.has(operationId))
      throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'The operation is starting');
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const launch = { cancelled: false, done };
    this.launching.set(operationId, launch);
    return {
      get cancelled() {
        return launch.cancelled;
      },
      finish: () => {
        this.launching.delete(operationId);
        finish();
      },
    };
  }

  cancelLaunch(operationId: string) {
    const launch = this.launching.get(operationId);
    if (launch) launch.cancelled = true;
    return launch?.done;
  }

  get(operationId: string): WorkbenchOperation | undefined {
    const row = this.db
      .prepare('SELECT * FROM workbench_operations WHERE operation_id=?')
      .get(operationId) as OperationRow | undefined;
    return (
      row && {
        operationId: row.operation_id,
        requestHash: row.request_hash,
        target: JSON.parse(row.target_json),
        kind: row.kind,
        state: row.state,
        result: row.result_json === null ? null : JSON.parse(row.result_json),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    );
  }

  list(kind: string, sessionId?: string): WorkbenchOperation[] {
    const order = kind === 'terminal' ? 'rowid' : 'created_at,operation_id';
    const rows = (
      sessionId === undefined
        ? this.db
            .prepare(`SELECT operation_id FROM workbench_operations WHERE kind=? ORDER BY ${order}`)
            .all(kind)
        : this.db
            .prepare(
              `SELECT operation_id FROM workbench_operations WHERE kind=? AND json_extract(target_json,'$.sessionId')=? ORDER BY ${order}`,
            )
            .all(kind, sessionId)
    ) as { operation_id: string }[];
    return rows.map((row) => this.get(row.operation_id) as WorkbenchOperation);
  }

  updateRunning(operationId: string, result: unknown): boolean {
    return (
      this.db
        .prepare(
          "UPDATE workbench_operations SET result_json=?,updated_at=? WHERE operation_id=? AND state='running'",
        )
        .run(JSON.stringify(result), this.clock.nowIso(), operationId).changes === 1
    );
  }

  updatePending(operationId: string, result: unknown) {
    this.db
      .prepare(
        "UPDATE workbench_operations SET result_json=?,updated_at=? WHERE operation_id=? AND state IN ('running','uncertain')",
      )
      .run(JSON.stringify(result), this.clock.nowIso(), operationId);
  }

  /** Records recovery evidence without changing ownership or an already settled receipt. */
  updateTerminalEvidence(operationId: string, generation: string, result: unknown): boolean {
    return (
      this.db
        .prepare(
          `UPDATE workbench_operations SET result_json=?,updated_at=?
         WHERE operation_id=? AND kind='terminal' AND state IN ('running','uncertain')
           AND json_extract(result_json, '$.terminal.generation')=?`,
        )
        .run(JSON.stringify(result), this.clock.nowIso(), operationId, generation).changes === 1
    );
  }

  /** Called only after explicit OS identity reconciliation proves the PTY session is gone. */
  reconcileTerminal(operationId: string, result: unknown): WorkbenchOperation {
    return this.reconcile(operationId, ['terminal'], 'cancelled', result);
  }

  /**
   * Settles a running or uncertain receipt once its effect was read back from the host (a gone
   * process group, or Git HEAD/index), and returns the working copy.
   */
  reconcile(
    operationId: string,
    kinds: readonly string[],
    state: Exclude<WorkbenchOperation['state'], 'running' | 'uncertain'>,
    result: unknown,
  ): WorkbenchOperation {
    return this.db
      .transaction(() => {
        const prior = this.get(operationId);
        if (!prior || !kinds.includes(prior.kind))
          throw new ToolRefusal('TARGET_NOT_FOUND', 'operation receipt is unavailable');
        if (prior.state !== 'uncertain' && prior.state !== 'running') return prior;
        this.db
          .prepare(
            'UPDATE workbench_operations SET state=?,result_json=?,updated_at=? WHERE operation_id=?',
          )
          .run(state, JSON.stringify(result), this.clock.nowIso(), operationId);
        this.db
          .prepare(
            "UPDATE workspace_access SET state='released' WHERE owner_kind='user' AND owner_id=? AND state IN ('active','uncertain')",
          )
          .run(operationId);
        return this.get(operationId) as WorkbenchOperation;
      })
      .immediate();
  }

  admit(
    request: OperationRequest,
    path: string,
    initialResult: unknown = null,
  ): { admitted: boolean; receipt: WorkbenchOperation } {
    return this.db
      .transaction(() => {
        const prior = this.get(request.operationId);
        if (prior) {
          const target = request.target;
          if (
            prior.requestHash !== request.requestHash ||
            prior.kind !== request.kind ||
            prior.target.hostId !== target.hostId ||
            prior.target.projectId !== target.projectId ||
            prior.target.bindingId !== target.bindingId ||
            prior.target.sessionId !== target.sessionId ||
            prior.target.copyGeneration !== target.copyGeneration
          )
            throw new ToolRefusal('REVISION_CONFLICT', 'operation request changed');
          return { admitted: false, receipt: prior };
        }
        this.access.acquire(
          {
            kind: 'user',
            id: request.operationId,
            operation: request.kind === 'terminal' ? 'terminal' : undefined,
          },
          request.target.sessionId,
          path,
          true,
          request.target.copyGeneration,
        );
        const now = this.clock.nowIso();
        this.db
          .prepare(`INSERT INTO workbench_operations
        (operation_id,request_hash,target_json,kind,state,result_json,created_at,updated_at)
        VALUES(?,?,?,?,'running',?,?,?)`)
          .run(
            request.operationId,
            request.requestHash,
            JSON.stringify(request.target),
            request.kind,
            initialResult === null ? null : JSON.stringify(initialResult),
            now,
            now,
          );
        return { admitted: true, receipt: this.get(request.operationId) as WorkbenchOperation };
      })
      .immediate();
  }

  finish(
    operationId: string,
    state: Exclude<WorkbenchOperation['state'], 'running'>,
    result: unknown,
    uncertainResult = result,
  ): WorkbenchOperation {
    return this.db
      .transaction(() => {
        const prior = this.get(operationId);
        if (!prior) throw new ToolRefusal('TARGET_NOT_FOUND', 'operation receipt is unavailable');
        // Recovery is explicit: a late completion cannot make an uncertain effect safe.
        if (prior.state !== 'running') return prior;
        const owner = { kind: 'user' as const, id: operationId };
        if (this.access.get(owner)?.state === 'uncertain') state = 'uncertain';
        this.db
          .prepare(
            'UPDATE workbench_operations SET state=?,result_json=?,updated_at=? WHERE operation_id=?',
          )
          .run(
            state,
            JSON.stringify(state === 'uncertain' ? uncertainResult : result),
            this.clock.nowIso(),
            operationId,
          );
        this.access.release(owner, state !== 'uncertain');
        return this.get(operationId) as WorkbenchOperation;
      })
      .immediate();
  }

  recover() {
    this.db
      .transaction(() => {
        this.db
          .prepare(
            "UPDATE workbench_operations SET state='uncertain',updated_at=? WHERE state='running'",
          )
          .run(this.clock.nowIso());
        this.access.recover();
      })
      .immediate();
  }

  hasPending(): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM workbench_operations
           WHERE state='running' OR (state='uncertain' AND kind NOT IN ('pr.open','pr.merge','pr.delete-branch'))
           LIMIT 1`,
        )
        .get(),
    );
  }
}

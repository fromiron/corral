import { realpathSync } from 'node:fs';
import type { CommandError } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';

export type WorkspaceOwner = { kind: 'run' | 'user'; id: string; operation?: 'terminal' };
export interface WorkspaceAccess {
  owner_kind: WorkspaceOwner['kind'];
  owner_id: string;
  session_id: string;
  worktree_key: string;
  copy_generation: number;
  writer: number;
  state: 'active' | 'released' | 'uncertain';
  tree: string | null;
}

const exclusiveId = (id: string) => id.startsWith('@integration/') || id.startsWith('@run-end/');

type Holder = NonNullable<CommandError['owner']>;

const draftCaptures = new Map<string, Holder>();

/**
 * Durable copy reservations for Runs and human effects. A server without sharing keeps one writer
 * per copy. A local host shares the copy between human operations and one writing Run.
 * An owner whose end was never confirmed keeps new owners out until it is settled.
 */
export class WorkspaceAccessStore {
  private readonly db: Db;
  private readonly shares: boolean;
  constructor(db: Db, shares = false) {
    this.db = db;
    this.shares = shares;
  }

  userWriteBlocker(key: string, owners = this.ownersAt(key)) {
    const exclusive = owners.find((a) => a.owner_kind === 'user' && exclusiveId(a.owner_id));
    if (exclusive) return exclusive;
    return owners.find((access) =>
      this.shares ? access.state === 'uncertain' : access.writer === 1,
    );
  }

  recover() {
    this.db
      .prepare(
        "DELETE FROM workspace_access WHERE owner_kind='user' AND substr(owner_id,1,9)='@run-end/'",
      )
      .run();
    this.db.prepare("UPDATE workspace_access SET state='uncertain' WHERE state='active'").run();
  }

  get(owner: WorkspaceOwner): WorkspaceAccess | undefined {
    return this.db
      .prepare('SELECT * FROM workspace_access WHERE owner_kind=? AND owner_id=?')
      .get(owner.kind, owner.id) as WorkspaceAccess | undefined;
  }

  writerAt(key: string): WorkspaceAccess | undefined {
    return this.db
      .prepare<[string], WorkspaceAccess>(`
      SELECT * FROM workspace_access WHERE worktree_key=? AND writer=1 AND state IN ('active','uncertain')
      ORDER BY state='uncertain' DESC,rowid LIMIT 1
    `)
      .get(key);
  }

  ownersAt(key: string): WorkspaceAccess[] {
    return this.db
      .prepare<[string], WorkspaceAccess>(`
      SELECT owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state,tree FROM (
        SELECT a.*, row_number() OVER (
          PARTITION BY a.owner_kind,a.session_id,a.copy_generation,
            CASE WHEN terminal.operation_id IS NULL THEN a.owner_id END
          ORDER BY a.state='uncertain' DESC,terminal.rowid,a.rowid
        ) AS representative
        FROM workspace_access a LEFT JOIN workbench_operations terminal
          ON a.owner_kind='user' AND terminal.operation_id=a.owner_id AND terminal.kind='terminal'
        WHERE a.worktree_key=? AND a.state IN ('active','uncertain')
      ) WHERE representative=1 ORDER BY owner_kind,owner_id
    `)
      .all(key);
  }

  /** What holds the copy, as a refusal names it (api-contract.md 오류). */
  holder(access: WorkspaceAccess): Holder {
    const named = {
      id: access.owner_id,
      sessionId: access.session_id,
      state: access.state === 'uncertain' ? ('uncertain' as const) : ('active' as const),
    };
    if (access.owner_kind === 'run') return { kind: 'run', ...named };
    const operation = this.db
      .prepare('SELECT kind FROM workbench_operations WHERE operation_id=?')
      .get(access.owner_id) as { kind: string } | undefined;
    if (operation?.kind === 'task' || operation?.kind === 'terminal')
      return { kind: operation.kind, ...named };
    return { kind: 'operation', ...named, operationKind: operation?.kind ?? 'unknown' };
  }

  async captureDraft<T>(key: string, sessionId: string, id: string, capture: () => Promise<T>) {
    const writer = this.writerAt(key);
    const blocker = writer ? this.holder(writer) : draftCaptures.get(key);
    if (blocker) throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'RUN_ALREADY_ACTIVE', blocker);
    draftCaptures.set(key, {
      kind: 'operation',
      operationKind: 'branch_draft',
      id,
      sessionId,
      state: 'active',
    });
    try {
      return await capture();
    } finally {
      draftCaptures.delete(key);
    }
  }

  acquire(
    owner: WorkspaceOwner,
    sessionId: string,
    path: string,
    writer: boolean,
    copyGeneration: number,
    predecessorRunId?: string,
  ) {
    const real = realpathSync.native(path);
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    const capture = writer && draftCaptures.get(key);
    if (capture) throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'RUN_ALREADY_ACTIVE', capture);
    this.db
      .transaction(() => {
        const prior = this.get(owner);
        if (prior) {
          if (
            prior.session_id !== sessionId ||
            prior.worktree_key !== key ||
            prior.copy_generation !== copyGeneration ||
            prior.writer !== Number(writer) ||
            prior.state !== 'active'
          )
            throw new ToolRefusal('REVISION_CONFLICT', 'working copy access changed');
          return;
        }
        const source =
          owner.kind === 'run' && predecessorRunId
            ? this.get({ kind: 'run', id: predecessorRunId })
            : undefined;
        const inherit =
          source?.state === 'uncertain' &&
          source.writer === 1 &&
          source.session_id === sessionId &&
          source.copy_generation === copyGeneration &&
          source.worktree_key === key;
        const owners = this.ownersAt(key).filter(
          (row) => !(inherit && row.owner_kind === 'run' && row.owner_id === predecessorRunId),
        );
        const insert = (tree: string | null) => {
          if (inherit) {
            this.db
              .prepare(
                "UPDATE workspace_access SET owner_id=?,writer=?,state='active',tree=NULL WHERE owner_kind='run' AND owner_id=?",
              )
              .run(owner.id, Number(writer), source.owner_id);
            return;
          }
          this.db
            .prepare(`INSERT INTO workspace_access
              (owner_kind,owner_id,session_id,worktree_key,copy_generation,writer,state,tree)
              VALUES(?,?,?,?,?,?,'active',?)`)
            .run(owner.kind, owner.id, sessionId, key, copyGeneration, Number(writer), tree);
        };
        const exclusive = owner.kind === 'user' && exclusiveId(owner.id);
        const reserved = owners.find((a) =>
          exclusive
            ? a.writer === 1 || a.state === 'uncertain'
            : a.owner_kind === 'user' && exclusiveId(a.owner_id),
        );
        if (reserved)
          throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'RUN_ALREADY_ACTIVE', this.holder(reserved));
        if (this.shares) {
          const unsettled = owners.find((access) => access.state === 'uncertain');
          if (unsettled) {
            const holder = this.holder(unsettled);
            throw new ToolRefusal(
              writer ? 'RUN_ALREADY_ACTIVE' : 'RESOURCE_CAPACITY',
              `${holder.kind === 'operation' ? holder.operationKind : holder.kind} ${holder.id} has not confirmed it ended; the working copy stays protected until it is settled`,
              holder,
            );
          }
          if (owner.kind === 'run' && writer) {
            const writing = owners.find(
              (access) =>
                access.writer === 1 &&
                (access.owner_kind === 'run' || this.holder(access).operationKind === 'setup'),
            );
            if (writing)
              throw new ToolRefusal(
                'RUN_ALREADY_ACTIVE',
                writing.owner_kind === 'run'
                  ? `run ${writing.owner_id} is already writing this working copy`
                  : 'this working copy is being set up',
                this.holder(writing),
              );
          }
          // Each reader takes its own snapshot of the live copy as it starts.
          insert(null);
          return;
        }
        const writers = owners.filter((access) => access.writer === 1);
        const held = writers.find((access) => access.state === 'uncertain') ?? writers[0];
        const terminal = owner.kind === 'user' && owner.operation === 'terminal';
        const blockers = terminal
          ? writers.filter(
              (access) =>
                access.state !== 'active' ||
                access.session_id !== sessionId ||
                access.copy_generation !== copyGeneration ||
                this.holder(access).kind !== 'terminal',
            )
          : writers;
        const blocking =
          !writer || !held
            ? undefined
            : owner.kind === 'user'
              ? this.userWriteBlocker(key, blockers)
              : held;
        if (blocking) {
          const holder = this.holder(blocking);
          throw new ToolRefusal(
            'RUN_ALREADY_ACTIVE',
            holder.kind === 'terminal' && holder.state === 'uncertain'
              ? 'Terminal writer termination is unconfirmed; the working copy remains protected'
              : `working copy ${holder.kind === 'terminal' ? 'terminal ' : ''}writer ${blocking.owner_id} has not released ownership`,
            holder,
          );
        }
        if (held?.state === 'uncertain')
          throw new ToolRefusal(
            'RESOURCE_CAPACITY',
            'working copy termination is unconfirmed',
            this.holder(held),
          );
        insert(
          (!writer || terminal) && held?.copy_generation === copyGeneration ? held.tree : null,
        );
      })
      .immediate();
  }

  pin(owner: WorkspaceOwner, tree: string) {
    this.db
      .transaction(() => {
        const access = this.get(owner);
        if (access?.state !== 'active')
          throw new ToolRefusal('TARGET_TERMINAL', 'working copy access is no longer active');
        const terminal = !this.shares && owner.kind === 'user' && owner.operation === 'terminal';
        if (terminal && access.tree) tree = access.tree;
        if (access.tree && access.tree !== tree)
          throw new ToolRefusal('REVISION_CONFLICT', 'working copy input tree is already pinned');
        this.db
          .prepare('UPDATE workspace_access SET tree=? WHERE owner_kind=? AND owner_id=?')
          .run(tree, owner.kind, owner.id);
        // Readers waiting for the mutation lease must not lose this tree when its writer finishes.
        // On a shared copy each reader takes its own snapshot instead.
        if (access.writer && !this.shares)
          this.db
            .prepare(`UPDATE workspace_access SET tree=?
              WHERE worktree_key=? AND copy_generation=? AND state='active' AND tree IS NULL
                AND (writer=0 OR (?=1 AND owner_kind='user' AND owner_id IN (
                  SELECT operation_id FROM workbench_operations WHERE kind='terminal'
                )))`)
            .run(tree, access.worktree_key, access.copy_generation, Number(terminal));
      })
      .immediate();
  }

  release(owner: WorkspaceOwner, confirmed: boolean) {
    // Once uncertain, only explicit runtime recovery may return the working copy.
    this.db
      .prepare(
        "UPDATE workspace_access SET state=? WHERE owner_kind=? AND owner_id=? AND state='active'",
      )
      .run(confirmed ? 'released' : 'uncertain', owner.kind, owner.id);
  }
}

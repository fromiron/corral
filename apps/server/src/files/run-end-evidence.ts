import {
  type BundleSource,
  canonicalJson,
  type DirectPartialWrite,
  type DirectSnapshotReason,
  type RestorePointUnavailable,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
  VerificationReport,
  type WorkCheck,
  type WorkspaceRef,
  type WorkspaceTarget,
} from '@corral/contracts';
import { type RunProjection, type RunSnapshot, verificationReason } from '@corral/core';
import { type Db, directCheckpointDirectory } from '@corral/storage-sqlite';
import { proofLabel } from '../proof-brief/extra-block.ts';
import { observedFilePath } from './direct-checkpoints.ts';
import { gitText } from './git.ts';
import { digest, treeEnv, treeFiles } from './integration-files.ts';
import type { RestorePath } from './restore-paths.ts';
import type { WorkspaceService } from './service.ts';
import { readGitBlob } from './user-git.ts';

export interface RunEvidenceRow {
  run_id: string;
  session_id: string;
  source: BundleSource;
  observation_id: string;
  project_id: string;
  original_id: string | null;
  copy_identity: string | null;
  target_json: string | null;
  comparison_json: string | null;
  lineage_json: string;
  start_tree: string | null;
  end_tree: string | null;
  end_confirmed: number;
  direct_json: string | null;
  owner_unconfirmed: number;
}
export async function retainedRunStart(db: Db, row: RunEvidenceRow, root: string | null) {
  if (!root || !row.start_tree) return null;
  const saved = db
    .prepare(
      "SELECT 1 FROM run_snapshots WHERE run_id=? AND session_id=? AND phase='start' AND tree=?",
    )
    .get(row.run_id, row.session_id, row.start_tree);
  if (!saved) return null;
  const actual = await gitText(
    root,
    ['rev-parse', '--verify', `refs/corral/${row.session_id}/runs/${row.run_id}/start^{tree}`],
    treeEnv,
  ).catch(() => null);
  return actual === row.start_tree ? actual : null;
}

export type DirectPaths = {
  incomplete: boolean;
  files: RestorePath[];
  restorePointUnavailable?: RestorePointUnavailable;
};
export function readDirectObservations(db: Db, row: RunEvidenceRow): DirectPaths {
  const commands = db
    .prepare<
      [string, string],
      {
        changes: string | null;
        confirmed: number | null;
        unavailable: RestorePointUnavailable | null;
        identity: string | null;
      }
    >(`SELECT json_extract(c.owner_json,'$.directChanges') changes,
    json_extract(c.report_json,'$.cleanupConfirmed') confirmed,json_extract(c.plan_json,'$.restorePointUnavailable') unavailable,
    json_extract(p.manifest_json,'$.direct.rootIdentity') identity FROM command_operations c
    LEFT JOIN file_checkpoints p ON p.id=json_extract(c.owner_json,'$.directCheckpointId')
    WHERE c.session_id=? AND c.run_id=? ORDER BY c.rowid`)
    .all(row.session_id, row.run_id);
  const paths = new Map<string, RestorePath>(),
    gaps = new Set<string>();
  const unavailable = commands.find((c) => c.unavailable)?.unavailable;
  if (unavailable) return { incomplete: true, files: [], restorePointUnavailable: unavailable };
  for (const c of commands) {
    if (!c.changes || !c.confirmed || c.identity !== row.original_id)
      return { incomplete: true, files: [] };
    for (const entry of JSON.parse(c.changes) as RestorePath[]) {
      const prior = paths.get(entry.path);
      if (prior && canonicalJson(prior.after) !== canonicalJson(entry.before)) gaps.add(entry.path);
      paths.set(entry.path, { ...entry, before: prior ? prior.before : entry.before });
    }
  }
  return {
    incomplete: gaps.size > 0,
    files: [...paths.values()]
      .filter((f) => !gaps.has(f.path))
      .sort((a, b) => order(a.path, b.path)),
  };
}
const order = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export type DirectRunSnapshot =
  | { kind: 'snapshot'; from: string; to: string; partial: DirectPartialWrite[] }
  | { kind: 'unavailable'; reason: DirectSnapshotReason };
export function readDirectRunSnapshot(
  db: Db,
  sessionId: string,
  runId: string | null,
): DirectRunSnapshot {
  const commands = db
    .prepare<
      [string, string | null, string | null],
      {
        beforeTree: string;
        afterTree: string | null;
        createdAt: string;
        updatedAt: string;
        confirmed: number | null;
        unavailable: RestorePointUnavailable | null;
      }
    >(`SELECT before_tree beforeTree,after_tree afterTree,created_at createdAt,updated_at updatedAt,
    json_extract(report_json,'$.cleanupConfirmed') confirmed,json_extract(plan_json,'$.restorePointUnavailable') unavailable
    FROM command_operations WHERE session_id=? AND (? IS NULL OR run_id=?)
    AND json_extract(plan_json,'$.workspaceKind')='project_folder' ORDER BY rowid`)
    .all(sessionId, runId, runId);
  const first = commands[0],
    last = commands.at(-1);
  if (!first || !last) return { kind: 'unavailable', reason: 'no_command' };
  const unavailable = commands.find((c) => c.unavailable)?.unavailable;
  if (unavailable) return { kind: 'unavailable', reason: unavailable };
  if (!last.confirmed || !last.afterTree) return { kind: 'unavailable', reason: 'not_confirmed' };
  const writes = db
    .prepare<
      [string, string | null, string | null],
      {
        kind: 'write' | 'delete' | 'move';
        path: string;
        toPath: string | null;
        beforeHash: string | null;
        afterHash: string | null;
        createdAt: string;
        updatedAt: string;
      }
    >(`SELECT kind,path,to_path toPath,before_hash beforeHash,after_hash afterHash,created_at createdAt,updated_at updatedAt
    FROM file_operations WHERE session_id=? AND (? IS NULL OR run_id=?) AND state='applied'
    ORDER BY created_at,rowid`)
    .all(sessionId, runId, runId);
  const before = new Map<string, string | null>(),
    after = new Map<string, string | null>();
  for (const w of writes) {
    if (w.updatedAt <= first.createdAt) {
      if (!before.has(w.path)) before.set(w.path, w.beforeHash);
      if (w.toPath && !before.has(w.toPath)) before.set(w.toPath, null);
    }
    if (w.createdAt >= last.updatedAt) {
      after.set(w.path, w.kind === 'write' ? w.afterHash : null);
      if (w.toPath) after.set(w.toPath, w.afterHash);
    }
  }
  const listed = (paths: Map<string, string | null>, at: DirectPartialWrite['at']) =>
    [...paths]
      .sort(([a], [b]) => order(a, b))
      .map(([path, hash]): DirectPartialWrite => ({ path, at, hash }));
  return {
    kind: 'snapshot',
    from: first.beforeTree,
    to: last.afterTree,
    partial: [...listed(before, 'before_first_command'), ...listed(after, 'after_last_command')],
  };
}
export type TargetValidation<T> =
  { status: 'current'; value: T } | { status: 'target_changed' | 'unavailable' };
type Point = {
  kind: 'before_run' | 'after_run';
  checkpointId: string;
  manifestHash: string;
  ref: string;
  tree: string;
};
export interface EndTarget {
  mode: BundleSource;
  projectId: string;
  sessionId: string;
  hostId: string | null;
  bindingId: string | null;
  identity: string | null;
  originalIdentity: string | null;
  copyGeneration: number | null;
  workspaceRef: WorkspaceRef | null;
  review: RunResultBundle['reviewComparison'];
}
type Check = Pick<
  VerificationReport,
  'verificationId' | 'commandId' | 'configRevision' | 'fingerprint' | 'tree' | 'verdict'
> & {
  executionId: string;
  attemptNo: number;
  effectId: string;
  workspaceRef: WorkspaceRef;
  copyGeneration: number;
};
export interface RunEndObservation {
  observationId: string | null;
  sessionId: string;
  runId: string;
  target: EndTarget | null;
  baseTree: string | null;
  endTree: string | null;
  availability: 'available' | 'partial' | 'unavailable';
  reason: 'not_finished' | 'not_recorded' | 'snapshot_missing' | 'direct_incomplete' | null;
  before: Point | null;
  after: Point | null;
  observedPaths: RestorePath[];
  checks: Check[];
}
type ChangeReason =
  | 'file_limit'
  | 'byte_limit'
  | 'excluded'
  | 'unsupported'
  | 'blob_unavailable'
  | 'snapshot_missing'
  | 'baseline_unavailable'
  | 'direct_unobserved'
  | 'path_unobserved';
type PinnedFile = {
  evidenceId: string;
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'unchanged';
  beforeHash: string | null;
  afterHash: string | null;
  beforeMode: string | null;
  afterMode: string | null;
  beforeText: string | null;
  afterText: string | null;
  complete: boolean;
};
type Changes = {
  status: 'complete' | 'truncated' | 'unavailable';
  reason: ChangeReason | null;
  files: PinnedFile[];
};
const unavailable = (reason: ChangeReason): Changes => ({
  status: 'unavailable',
  reason,
  files: [],
});
export function qualifiedEndCheck(
  db: Db,
  row: RunEvidenceRow | undefined,
  projection: RunProjection,
  tree: string | null,
  r: VerificationReport,
): Check | null {
  const owner = r.owner;
  if (
    !row ||
    !tree ||
    r.sessionId !== row.session_id ||
    owner.kind !== 'execution' ||
    owner.runId !== row.run_id ||
    r.state !== 'completed' ||
    verificationReason(r) ||
    !['pass', 'fail'].includes(r.verdict) ||
    !r.cleanupConfirmed ||
    r.targetUnchanged !== true ||
    r.tree !== tree
  )
    return null;
  const execution = projection.executions[owner.executionId],
    effect = projection.effects[owner.effectId];
  if (
    !execution ||
    execution.attemptNo !== owner.attemptNo ||
    (execution.workspaceRef && execution.workspaceRef.sessionId !== row.session_id) ||
    effect?.status !== 'settled' ||
    effect.scope !== owner.executionId ||
    effect.kind !== 'tool' ||
    effect.outcome !== 'succeeded'
  )
    return null;
  if (
    !Object.values(projection.toolCalls).some(
      (c) =>
        c.executionId === owner.executionId &&
        c.effectId === owner.effectId &&
        c.name === 'run_check' &&
        c.phase === 'finished' &&
        c.resultRef,
    )
  )
    return null;
  const binding = boundCheckTarget(db, row, projection, r);
  if (!binding) return null;
  return {
    verificationId: r.verificationId,
    commandId: r.commandId,
    configRevision: r.configRevision,
    fingerprint: r.fingerprint,
    tree: r.tree,
    verdict: r.verdict,
    executionId: owner.executionId,
    attemptNo: owner.attemptNo,
    effectId: owner.effectId,
    ...binding,
  };
}

export function boundCheckTarget(
  db: Db,
  row: RunEvidenceRow,
  projection: RunProjection,
  r: VerificationReport,
) {
  const { owner } = r;
  if (owner.kind !== 'execution' || owner.runId !== row.run_id || r.sessionId !== row.session_id)
    return null;
  const execution = projection.executions[owner.executionId];
  if (!execution || execution.attemptNo !== owner.attemptNo) return null;
  const target = row.target_json && (JSON.parse(row.target_json) as WorkspaceTarget);
  if (!target || !row.copy_identity) return null;
  const recorded = db
    .prepare<
      [string, string],
      { generation: number; workspace_json: string; copy_identity: string }
    >(
      'SELECT generation,workspace_json,copy_identity FROM result_check_targets WHERE verification_id=? AND run_id=?',
    )
    .get(r.verificationId, owner.runId);
  if (
    !recorded ||
    recorded.generation !== target.copyGeneration ||
    recorded.copy_identity !== row.copy_identity
  )
    return null;
  const workspaceRef = { kind: 'session_paddock' as const, sessionId: row.session_id };
  if (
    canonicalJson(JSON.parse(recorded.workspace_json)) !== canonicalJson(workspaceRef) ||
    canonicalJson(execution.workspaceRef ?? workspaceRef) !== canonicalJson(workspaceRef)
  )
    return null;
  return { workspaceRef, copyGeneration: target.copyGeneration };
}

export class RunEndEvidence {
  private readonly db: Db;
  private readonly files: WorkspaceService;
  private readonly copiesRoot: string;
  constructor(db: Db, files: WorkspaceService, copiesRoot: string) {
    this.db = db;
    this.files = files;
    this.copiesRoot = copiesRoot;
  }
  failedCheckOutput(check: WorkCheck) {
    if (check.verdict !== 'fail' || !check.verificationId) return;
    return this.db
      .prepare<[string, string, string], { text: string }>(
        `SELECT json_extract(report_json,'$.output.text') text FROM verifications
       WHERE id=? AND command_id=? AND json_extract(report_json,'$.owner.kind')='execution'
         AND json_extract(report_json,'$.owner.runId')=?`,
      )
      .get(check.verificationId, check.commandId, check.runId)?.text;
  }

  selectedChecks(
    projection: RunProjection,
    tree: string | null,
    selection: NonNullable<RunSnapshot['checks']>,
    final: boolean,
  ): WorkCheck[] {
    const { runId } = projection;
    const row = this.db
      .prepare<[string], RunEvidenceRow>('SELECT * FROM result_run_targets WHERE run_id=?')
      .get(runId);
    const reports = this.db
      .prepare<[string], { report: string; name: string }>(
        `SELECT json_extract(command_json,'$.name') name, json_set(report_json,'$.output.text','') report FROM verifications
       WHERE json_extract(report_json,'$.owner.kind')='execution'
         AND json_extract(report_json,'$.owner.runId')=? AND id=json_extract(report_json,'$.verificationId') ORDER BY rowid`,
      )
      .all(runId);
    const latest = new Map<string, { report: VerificationReport; name: string }>();
    for (const record of reports) {
      const parsed = VerificationReport.safeParse(JSON.parse(record.report));
      if (parsed.success && parsed.data.owner.kind === 'execution')
        latest.set(parsed.data.commandId, { report: parsed.data, name: record.name });
    }
    return selection.checkIds.map((commandId): WorkCheck => {
      const entry = latest.get(commandId);
      const r = entry?.report;
      const missing = {
        runId,
        commandId,
        ...(entry?.name && r?.configRevision === selection.revision ? { name: entry.name } : {}),
        verdict: 'unverified',
      } as const;
      const host = Object.values(projection.executions).findLast(
        (e) => e.purpose === 'check' && projection.tasks[e.taskId]?.checkId === commandId,
      );
      if (
        host &&
        host.status !== 'succeeded' &&
        (r?.owner.kind !== 'execution' ||
          r.owner.executionId !== host.executionId ||
          r.owner.attemptNo !== host.attemptNo)
      )
        return {
          ...missing,
          executionId: host.executionId,
          reason: host.status === 'cancelled' ? 'cancelled' : (host.error ?? 'not_run'),
        };
      if (!r || r.owner.kind !== 'execution') return { ...missing, reason: 'not_run' };
      const result = {
        ...missing,
        verificationId: r.verificationId,
        executionId: r.owner.executionId,
        tree: r.tree,
        configRevision: r.configRevision,
        fingerprint: r.fingerprint,
      };
      if (r.configRevision !== selection.revision)
        return { ...result, reason: 'configuration_changed' };
      const reason = verificationReason(r);
      if (reason) return { ...result, reason };
      if (host && host.status !== 'succeeded')
        return {
          ...result,
          reason: host.status === 'cancelled' ? 'cancelled' : (host.error ?? 'not_run'),
        };
      if (r.state !== 'completed') return { ...result, reason: r.state };
      if (r.verdict === 'inconclusive') return { ...result, reason: 'inconclusive' };
      if (!tree || (final && (!row?.end_confirmed || row.end_tree !== tree || !row.start_tree)))
        return { ...result, reason: 'snapshot_missing' };
      if (r.targetUnchanged !== true) return { ...result, reason: 'target_unconfirmed' };
      if (r.tree !== tree) return { ...result, reason: 'checked_earlier_tree' };
      const check = qualifiedEndCheck(this.db, row, projection, tree, r);
      if (!check || (r.verdict !== 'pass' && r.verdict !== 'fail'))
        return { ...result, reason: 'unverified' };
      return { ...result, verdict: r.verdict };
    });
  }

  private observation(id: string) {
    return this.db
      .prepare<[string], RunEvidenceRow>('SELECT * FROM result_run_targets WHERE observation_id=?')
      .get(id);
  }
  private retained(root: string, ref: string) {
    return gitText(root, ['rev-parse', '--verify', ref + '^{tree}'], treeEnv).catch(() => null);
  }
  private async point(
    row: RunEvidenceRow,
    kind: Point['kind'],
    tree: string | null,
    root: string | null,
  ): Promise<Point | null> {
    if (!root) return null;
    const point = this.files
      .checkpoints(row.session_id)
      .find(
        (p) =>
          p.kind === kind &&
          p.runId === row.run_id &&
          p.state === 'ready' &&
          p.manifestHash &&
          (row.source === 'direct'
            ? p.direct?.rootIdentity === row.original_id
            : p.tree === tree && (p.target ?? 'working_copy') === 'working_copy'),
      );
    if (!point?.tree || !point.manifestHash) return null;
    const { state: _state, pinned: _pinned, manifestHash, ...manifest } = point;
    const ref = this.files.checkpointRef(row.session_id, point.checkpointId);
    if (digest(manifest) !== manifestHash || (await this.retained(root, ref)) !== point.tree)
      return null;
    return { kind, checkpointId: point.checkpointId, manifestHash, ref, tree: point.tree };
  }
  async readRunEndEvidence({
    sessionId,
    runId,
  }: {
    sessionId: string;
    runId: string;
  }): Promise<RunEndObservation> {
    await this.files.waitRunEnd(runId)?.catch(() => null);
    const row = this.db
      .prepare<[string, string], RunEvidenceRow>(
        'SELECT * FROM result_run_targets WHERE session_id=? AND run_id=?',
      )
      .get(sessionId, runId);
    const stored = this.db
      .prepare<[string, string], { projection_json: string }>(
        'SELECT projection_json FROM runs WHERE session_id=? AND id=?',
      )
      .get(sessionId, runId);
    const result: RunEndObservation = {
      observationId: row?.observation_id ?? null,
      sessionId,
      runId,
      target: null,
      baseTree: null,
      endTree: null,
      availability: 'unavailable',
      reason: 'not_recorded',
      before: null,
      after: null,
      observedPaths: [],
      checks: [],
    };
    if (!row || !stored) return result;
    const target = row.target_json ? JSON.parse(row.target_json) : null;
    result.target = {
      mode: row.source,
      projectId: row.project_id,
      sessionId,
      hostId: target?.hostId ?? null,
      bindingId: target?.bindingId ?? null,
      identity: row.copy_identity ?? row.original_id,
      originalIdentity: row.original_id,
      copyGeneration: target?.copyGeneration ?? null,
      workspaceRef: row.copy_identity ? { kind: 'session_paddock', sessionId } : null,
      review: row.comparison_json ? JSON.parse(row.comparison_json) : null,
    };
    const projection = JSON.parse(stored.projection_json) as RunProjection;
    const root =
      row.source === 'direct'
        ? directCheckpointDirectory(this.copiesRoot, sessionId)
        : row.copy_identity
          ? this.files.retainedDirectory(sessionId, row.original_id)
          : null;
    result.baseTree = await retainedRunStart(this.db, row, root);
    result.before = await this.point(row, 'before_run', result.baseTree, root);
    if (!TERMINAL_RUN_STATUSES.has(projection.status)) {
      result.reason = 'not_finished';
      return result;
    }
    if (!row.end_confirmed) {
      result.reason = 'snapshot_missing';
      return result;
    }
    if (row.source === 'none') return { ...result, availability: 'available', reason: null };
    if (row.source === 'direct') {
      const direct: DirectPaths = row.direct_json
        ? JSON.parse(row.direct_json)
        : { incomplete: true, files: [] };
      return {
        ...result,
        availability: direct.incomplete ? 'partial' : 'available',
        reason: direct.incomplete ? 'direct_incomplete' : null,
        observedPaths: direct.files,
      };
    }
    const sealed = await this.files.sealedRunEnd(sessionId, runId);
    if (sealed) {
      result.endTree = sealed.tree;
      if (sealed.checkpointId && sealed.manifestHash)
        result.after = {
          kind: 'after_run',
          checkpointId: sealed.checkpointId,
          manifestHash: sealed.manifestHash,
          ref: this.files.checkpointRef(sessionId, sealed.checkpointId),
          tree: sealed.tree,
        };
    }
    const end = result.endTree;
    if (!result.baseTree || !end) {
      result.reason = 'snapshot_missing';
      return result;
    }
    result.availability = 'available';
    result.reason = null;
    const reports = this.db
      .prepare<
        [string, string, string],
        { report: string }
      >(`SELECT json_set(report_json,'$.output.text','') report FROM verifications
      WHERE session_id=? AND tree=? AND json_extract(report_json,'$.owner.kind')='execution'
        AND json_extract(report_json,'$.owner.runId')=? AND id=json_extract(report_json,'$.verificationId') ORDER BY rowid`)
      .all(sessionId, end, runId);
    for (const record of reports) {
      const parsed = VerificationReport.safeParse(JSON.parse(record.report));
      if (parsed.success) {
        const check = qualifiedEndCheck(this.db, row, projection, end, parsed.data);
        if (check) result.checks.push(check);
      }
    }
    return result;
  }
  private async pinnedBase(row: RunEvidenceRow, root: string, tree: string) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) return false;
    const sealed = this.db
      .prepare<
        [string, string, string, string, string],
        { run_id: string; phase: string }
      >(`SELECT r.run_id,s.phase FROM result_run_targets r JOIN run_snapshots s ON s.run_id=r.run_id AND s.session_id=r.session_id
      WHERE r.session_id=? AND r.copy_identity=? AND r.target_json=? AND s.tree=?
      AND s.rowid<=(SELECT boundary.rowid FROM run_snapshots boundary WHERE boundary.run_id=? AND boundary.phase='end')
      AND ((s.phase='start' AND r.start_tree=s.tree) OR (s.phase='end' AND r.end_tree=s.tree AND r.end_confirmed=1))`)
      .all(row.session_id, row.copy_identity!, row.target_json!, tree, row.run_id);
    for (const s of sealed)
      if (
        (await this.retained(root, `refs/corral/${row.session_id}/runs/${s.run_id}/${s.phase}`)) ===
        tree
      )
        return true;
    const points = this.db
      .prepare<[string, string, number, string, string], { id: string }>(
        `SELECT p.id FROM result_checkpoint_targets t JOIN file_checkpoints p ON p.id=t.checkpoint_id WHERE p.session_id=? AND t.copy_identity=? AND t.generation=? AND p.state='ready' AND json_extract(p.manifest_json,'$.tree')=?
        AND p.rowid<=(SELECT MIN(boundary.rowid) FROM file_checkpoints boundary WHERE boundary.run_id=? AND boundary.kind='after_run')`,
      )
      .all(
        row.session_id,
        row.copy_identity!,
        JSON.parse(row.target_json!).copyGeneration,
        tree,
        row.run_id,
      );
    for (const p of points)
      if ((await this.retained(root, this.files.checkpointRef(row.session_id, p.id))) === tree)
        return true;
    return false;
  }
  async readPinnedChanges(input: {
    observationId: string;
    maxFiles: number;
    maxBytes: number;
    fromTree?: string;
    paths?: readonly string[];
  }): Promise<Changes> {
    const row = this.observation(input.observationId);
    if (!row) return unavailable('snapshot_missing');
    const observation = await this.readRunEndEvidence({
      sessionId: row.session_id,
      runId: row.run_id,
    });
    if (observation.availability === 'unavailable' || row.source === 'none')
      return unavailable('snapshot_missing');
    let root: string,
      paths: RestorePath[],
      reason: ChangeReason | null = null;
    const names = input.paths && [...new Set(input.paths)];
    if (row.source === 'direct') {
      if (input.fromTree) return unavailable('baseline_unavailable');
      root = directCheckpointDirectory(this.copiesRoot, row.session_id);
      paths = observation.observedPaths.filter((p) =>
        names ? names.includes(p.path) : canonicalJson(p.before) !== canonicalJson(p.after),
      );
      if (
        !names ||
        observation.availability === 'partial' ||
        names?.some((path) => !paths.some((f) => f.path === path))
      )
        reason = 'direct_unobserved';
    } else {
      const repository = this.files.retainedDirectory(row.session_id, row.original_id);
      if (!repository || !observation.baseTree || !observation.endTree)
        return unavailable('snapshot_missing');
      root = repository;
      const base = input.fromTree ?? observation.baseTree;
      if (base !== observation.baseTree && !(await this.pinnedBase(row, root, base)))
        return unavailable('baseline_unavailable');
      try {
        const [before, after] = await Promise.all([
          treeFiles(root, base),
          treeFiles(root, observation.endTree),
        ]);
        paths = [];
        for (const name of names ?? new Set([...before.keys(), ...after.keys()])) {
          const a = before.get(name) ?? null,
            b = after.get(name) ?? null;
          if (!a && !b) {
            reason = 'path_unobserved';
            continue;
          }
          if (names || a?.mode !== b?.mode || a?.oid !== b?.oid)
            paths.push({ path: name, before: a, after: b });
        }
      } catch {
        return unavailable('snapshot_missing');
      }
    }
    const limit = (n: number, max: number) =>
      Number.isFinite(n) ? Math.max(0, Math.min(max, Math.floor(n))) : 0;
    const maxFiles = limit(input.maxFiles, 32);
    let remaining = limit(input.maxBytes, 65536);
    const files: PinnedFile[] = [];
    for (const p of paths.sort((a, b) => order(a.path, b.path))) {
      if (!observedFilePath(p.path) || proofLabel(p.path) !== p.path) {
        reason ??= 'excluded';
        continue;
      }
      if (files.length >= maxFiles) {
        reason ??= 'file_limit';
        break;
      }
      let complete = true;
      const excerpt = async (entry: RestorePath['before']): Promise<string | null> => {
        if (!entry) return null;
        if (entry.mode !== '100644' && entry.mode !== '100755') {
          reason ??= 'unsupported';
          complete = false;
          return null;
        }
        const blob = await readGitBlob(root, entry.oid, treeEnv).catch(() => null);
        if (blob?.kind !== 'text') {
          reason ??= blob?.kind === 'binary' ? 'unsupported' : 'blob_unavailable';
          complete = false;
          return null;
        }
        const text = proofLabel(blob.text, { preserveLines: true });
        const bytes = Buffer.from(text);
        if (bytes.length <= remaining) {
          remaining -= bytes.length;
          return text;
        }
        let cut = remaining;
        while (cut > 0 && (bytes[cut]! & 0xc0) === 0x80) cut--;
        remaining -= cut;
        reason ??= 'byte_limit';
        complete = false;
        return bytes.subarray(0, cut).toString();
      };
      const equal = canonicalJson(p.before) === canonicalJson(p.after);
      const beforeText = equal ? null : await excerpt(p.before),
        afterText = await excerpt(p.after);
      files.push({
        evidenceId: 'change_' + digest([input.observationId, input.fromTree ?? row.start_tree, p]),
        path: p.path,
        status: equal ? 'unchanged' : !p.before ? 'added' : !p.after ? 'deleted' : 'modified',
        beforeHash: p.before?.oid ?? null,
        afterHash: p.after?.oid ?? null,
        beforeMode: p.before?.mode ?? null,
        afterMode: p.after?.mode ?? null,
        beforeText,
        afterText,
        complete,
      });
    }
    return { status: reason ? 'truncated' : 'complete', reason, files };
  }
  async withCurrentRunEndTarget<T>(
    observationId: string,
    commit: (db: Db) => T,
  ): Promise<TargetValidation<T>> {
    const row = this.observation(observationId);
    if (!row?.end_confirmed) return { status: 'unavailable' };
    const observation = await this.readRunEndEvidence({
      sessionId: row.session_id,
      runId: row.run_id,
    });
    if (observation.availability === 'unavailable') return { status: 'unavailable' };
    return this.files.guardRunEndTarget(row, observation.observedPaths, commit);
  }
}

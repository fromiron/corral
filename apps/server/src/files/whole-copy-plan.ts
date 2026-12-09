import {
  type BundleLineage,
  type ChangeOrigin,
  canonicalJson,
  type FileImage,
  type WholeCopyPlan,
  type WholeCopyPlanFile,
  type WorkspaceTarget,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { gitText } from './git.ts';
import {
  digest,
  observeOriginal,
  sameImage,
  treeEnv,
  treeFiles,
  treeImage,
} from './integration-files.ts';
import { type ResultBundles, ResultRefusal } from './run-result-bundle.ts';
import type { WorkspaceService } from './service.ts';

type CopyRow = {
  common_tree: string | null;
  initial_tree: string;
  original_id: string;
  lineage_json: string;
};
type ConfirmedFile = { sessionId: string; generation: number; through: number; image: FileImage };
export class WholeCopyPlanner {
  readonly db: Db;
  readonly files: WorkspaceService;
  readonly bundles: ResultBundles;
  constructor(db: Db, files: WorkspaceService, bundles: ResultBundles) {
    this.db = db;
    this.files = files;
    this.bundles = bundles;
  }
  copy(sessionId: string, generation: number) {
    return this.db
      .prepare<[string, number], CopyRow>(
        'SELECT * FROM result_copy_lineage WHERE session_id=? AND generation=?',
      )
      .get(sessionId, generation);
  }
  private async origins(
    root: string,
    selected: string,
    target: WorkspaceTarget,
    lineage: BundleLineage[],
    currentTree: string,
    initial: string,
    paths: Set<string>,
    confirmed: Map<string, ConfirmedFile>,
  ) {
    const result = new Map<string, ChangeOrigin[]>();
    const diffs = new Map<string, string[]>();
    const verifiedPaths = new Map<string, Awaited<ReturnType<typeof treeFiles>>>();
    const hashes = new Map<string, string>();
    const mark = async (
      from: string,
      to: string,
      origin: ChangeOrigin,
      segment: number,
      begin: number,
      end: number,
    ) => {
      if (from === to) return;
      const key = from + ':' + to;
      let names = diffs.get(key);
      if (!names) {
        try {
          names = (await this.files.changedPaths(root, from, to, treeEnv)).map((f) => f.path);
          diffs.set(key, names);
        } catch {
          names = [...paths];
          origin = { kind: 'unknown' };
        }
      }
      for (const path of names)
        if (paths.has(path)) {
          const proof = confirmed.get(path);
          if (proof && proof.through > 0) {
            const appliedAt = segments.findIndex(
              (s) => s.sessionId === proof.sessionId && s.copyGeneration === proof.generation,
            );
            if (segment < appliedAt || (segment === appliedAt && end <= proof.through)) continue;
            if (segment === appliedAt && begin <= proof.through) {
              let observed = verifiedPaths.get(to);
              if (!observed) {
                observed = await treeFiles(root, to).catch(() => undefined);
                if (observed) verifiedPaths.set(to, observed);
              }
              if (
                observed &&
                sameImage(await treeImage(root, observed.get(path), hashes), proof.image)
              )
                continue;
            }
          }
          const list = result.get(path) ?? [];
          if (!list.some((o) => canonicalJson(o) === canonicalJson(origin))) list.push(origin);
          result.set(path, list);
        }
    };
    const selectedOrder = this.db
      .prepare<[string], { n: number }>('SELECT rowid n FROM result_run_targets WHERE run_id=?')
      .get(selected)!.n;
    const segments = [
      ...lineage,
      {
        sessionId: target.sessionId,
        copyGeneration: target.copyGeneration,
        throughObservation: Number.MAX_SAFE_INTEGER,
        throughBaseline: Number.MAX_SAFE_INTEGER,
      },
    ];
    for (const [index, segment] of segments.entries()) {
      const info = this.copy(segment.sessionId, segment.copyGeneration);
      let previous = info?.initial_tree ?? initial;
      let previousRow = 0;
      let unknown =
        !info ||
        Boolean(
          this.db
            .prepare<[string, number, number], { n: number }>(`SELECT 1 n FROM result_run_targets r
        WHERE session_id=? AND json_extract(target_json,'$.copyGeneration')=? AND (r.start_tree IS NULL OR r.end_tree IS NULL)
        AND COALESCE((SELECT MIN(s.rowid) FROM run_snapshots s WHERE s.run_id=r.run_id),0)<=? LIMIT 1`)
            .get(segment.sessionId, segment.copyGeneration, segment.throughObservation),
        );
      const next = segments[index + 1],
        last = next ? this.copy(next.sessionId, next.copyGeneration)?.initial_tree : currentTree;
      const rows = this.db
        .prepare<
          [string, number, number],
          {
            phase: string;
            tree: string;
            runId: string;
            ord: number;
            observation: number;
            startRow: number;
            start_tree: string | null;
            end_tree: string | null;
          }
        >(
          `SELECT s.phase,s.tree,s.run_id runId,r.rowid ord,s.rowid observation,(SELECT p.rowid FROM run_snapshots p WHERE p.run_id=s.run_id AND p.phase='start') startRow,r.start_tree,r.end_tree FROM run_snapshots s JOIN result_run_targets r ON r.run_id=s.run_id AND r.session_id=s.session_id WHERE s.session_id=? AND json_extract(r.target_json,'$.copyGeneration')=? AND s.rowid<=? ORDER BY s.rowid`,
        )
        .all(segment.sessionId, segment.copyGeneration, segment.throughObservation);
      const active = new Set<string>();
      for (const observation of rows) {
        const { phase, tree, runId, ord } = observation;
        if (phase === 'start') {
          if (tree !== observation.start_tree) {
            unknown = true;
            continue;
          }
          if (!active.size)
            await mark(
              previous,
              tree,
              { kind: unknown ? 'unknown' : 'outside_run' },
              index,
              previousRow,
              observation.observation,
            );
          active.add(runId);
        } else {
          if (!active.delete(runId) || tree !== observation.end_tree || !observation.start_tree) {
            unknown = true;
            continue;
          }
          await mark(
            observation.start_tree,
            tree,
            {
              kind: 'run',
              sessionId: segment.sessionId,
              runId,
              relation: next
                ? 'inherited'
                : runId === selected
                  ? 'selected'
                  : ord < selectedOrder
                    ? 'earlier'
                    : 'later',
            },
            index,
            observation.startRow,
            observation.observation,
          );
        }
        previous = tree;
        previousRow = observation.observation;
      }
      if (last)
        await mark(
          previous,
          last,
          { kind: active.size || unknown ? 'unknown' : 'outside_run' },
          index,
          previousRow,
          Number.MAX_SAFE_INTEGER,
        );
    }
    return result;
  }
  async plan(sessionId: string, runId: string): Promise<WholeCopyPlan> {
    this.bundles.selected(sessionId, runId);
    await this.files.waitRunEnd(runId)?.catch(() => null);
    const recorded = this.bundles.target(sessionId, runId);
    if (!recorded) throw new ResultRefusal('REVISION_CONFLICT', 'snapshot_unavailable');
    if (recorded.source !== 'worktree') throw new ResultRefusal('CAPABILITY_DENIED');
    const ws = await this.files.integrationWorkspace(sessionId);
    if (
      recorded.target_json !== canonicalJson(ws.target) ||
      recorded.original_id !== ws.original.identity ||
      recorded.copy_identity !== ws.sourceIdentity
    )
      throw new ResultRefusal('REVISION_CONFLICT', 'copy_changed');
    if (!(await this.bundles.interval(recorded)))
      throw new ResultRefusal('REVISION_CONFLICT', 'snapshot_unavailable');
    const copy = this.copy(sessionId, ws.target.copyGeneration);
    const common =
      copy?.original_id === ws.original.identity &&
      copy.common_tree &&
      (await gitText(
        ws.root,
        [
          'rev-parse',
          '--verify',
          `refs/corral/${sessionId}/generations/${ws.target.copyGeneration}/common^{tree}`,
        ],
        treeEnv,
      ).catch(() => null)) === copy.common_tree
        ? copy.common_tree
        : null;
    const copyTree = await this.files.currentTree(sessionId);
    if (!copyTree) throw new ResultRefusal('REVISION_CONFLICT', 'copy_changed');
    const head = await treeFiles(ws.root, copyTree);
    const base = await treeFiles(ws.root, common ?? ws.baseTree).catch(() => null);
    const lineage: BundleLineage[] = JSON.parse(recorded.lineage_json);
    const confirmed = new Map<string, ConfirmedFile>();
    const receipts = this.db
      .prepare<
        [string],
        {
          session_id: string;
          generation: number;
          seq: number;
          through_observation: number;
          path: string;
          image_json: string;
        }
      >(
        `SELECT session_id,generation,seq,through_observation,path,image_json FROM run_integration_baselines WHERE original_id=? ORDER BY seq`,
      )
      .all(ws.original.identity);
    for (const r of receipts)
      if (
        (r.session_id === sessionId && r.generation === ws.target.copyGeneration) ||
        lineage.some(
          (o) =>
            o.sessionId === r.session_id &&
            o.copyGeneration === r.generation &&
            r.seq <= o.throughBaseline,
        )
      )
        confirmed.set(r.path, {
          sessionId: r.session_id,
          generation: r.generation,
          through: r.through_observation,
          image: JSON.parse(r.image_json),
        });
    const candidates = new Set([...head.keys(), ...(base?.keys() ?? []), ...confirmed.keys()]);
    for (const path of candidates)
      if (
        common &&
        !confirmed.has(path) &&
        base &&
        head.get(path)?.oid === base.get(path)?.oid &&
        head.get(path)?.mode === base.get(path)?.mode
      )
        candidates.delete(path);
    const origins = await this.origins(
      ws.root,
      runId,
      ws.target,
      lineage,
      copyTree,
      ws.baseTree,
      candidates,
      confirmed,
    );
    const documents = this.db
      .prepare<
        [string, number],
        { operation_id: string; result_json: string; target_json: string }
      >(
        `SELECT operation_id,result_json,target_json FROM workbench_operations WHERE state='succeeded' AND kind IN ('document.save','document.delete','document.rename') AND json_extract(target_json,'$.sessionId')=? AND json_extract(target_json,'$.copyGeneration')=? ORDER BY rowid`,
      )
      .all(sessionId, ws.target.copyGeneration);
    const restores = this.db
      .prepare<[string, number], { id: string; result_json: string; manifest_json: string }>(
        `SELECT r.id,r.result_json,p.manifest_json FROM checkpoint_restores r JOIN result_restore_targets t ON t.operation_id=r.id JOIN file_checkpoints p ON p.id=json_extract(r.result_json,'$.checkpointId') WHERE r.session_id=? AND t.generation=? AND json_extract(r.result_json,'$.state')='applied' ORDER BY r.rowid`,
      )
      .all(sessionId, ws.target.copyGeneration);
    const operations = new Map<
      string,
      { id: string; before: string | null; after: string | null }[]
    >();
    const add = (path: string, id: string, before: string | null, after: string | null) => {
      const list = operations.get(path) ?? [];
      list.push({ id, before, after });
      operations.set(path, list);
    };
    for (const record of documents) {
      if (canonicalJson(JSON.parse(record.target_json)) !== canonicalJson(ws.target)) continue;
      const r = JSON.parse(record.result_json);
      if (r.kind === 'saved') add(r.path, record.operation_id, r.intent.baseHash, r.sha256);
      if (r.kind === 'deleted' || r.kind === 'renamed')
        add(r.path, record.operation_id, r.intent.baseHash, null);
      if (r.kind === 'renamed') add(r.toPath, record.operation_id, null, r.sha256);
    }
    const restored = new Map<string, { id: string; before: FileImage; after: FileImage }[]>(),
      hunks = new Set<string>();
    for (const r of restores) {
      const receipt = JSON.parse(r.result_json);
      const point = JSON.parse(r.manifest_json);
      if (receipt.target === 'original') {
        if (point.hunk?.action === 'apply_original') hunks.add(point.hunk.path);
        continue;
      }
      if (point.checkpointId === 'sub_' + sessionId) continue;
      const from = await treeFiles(ws.root, receipt.from).catch(() => null),
        to = await treeFiles(ws.root, receipt.to).catch(() => null);
      if (!from || !to) continue;
      const cache = new Map<string, string>();
      for (const path of candidates) {
        if (
          from.get(path)?.mode === to.get(path)?.mode &&
          from.get(path)?.oid === to.get(path)?.oid
        )
          continue;
        const list = restored.get(path) ?? [];
        list.push({
          id: r.id,
          before: await treeImage(ws.root, from.get(path), cache),
          after: await treeImage(ws.root, to.get(path), cache),
        });
        restored.set(path, list);
      }
    }
    const files: WholeCopyPlanFile[] = [];
    const cache = new Map<string, string>();
    for (const path of [...candidates].sort((a, b) =>
      Buffer.compare(Buffer.from(a), Buffer.from(b)),
    )) {
      const after = await treeImage(ws.root, head.get(path), cache);
      const baseline =
        confirmed.get(path)?.image ??
        (common && base ? await treeImage(ws.root, base.get(path), cache) : null);
      if (
        confirmed.has(path) &&
        sameImage(after, baseline) &&
        head.get(path)?.oid === base?.get(path)?.oid &&
        head.get(path)?.mode === base?.get(path)?.mode
      )
        continue;
      const { image: before } = await observeOriginal(ws.root, path);
      const outcome =
        after.kind === 'unsupported' || before.kind === 'unsupported'
          ? 'conflict'
          : sameImage(before, after)
            ? 'skip'
            : sameImage(baseline, after)
              ? null
              : sameImage(baseline, before)
                ? 'apply'
                : 'conflict';
      if (!outcome) continue;
      const reason =
        outcome !== 'conflict'
          ? null
          : after.kind === 'unsupported' || before.kind === 'unsupported'
            ? 'unsupported'
            : !baseline || hunks.has(path)
              ? 'baseline_unknown'
              : 'original_changed';
      const evidence: ChangeOrigin[] = origins.get(path) ?? [{ kind: 'unknown' }];
      if (
        baseline &&
        after.kind !== 'unsupported' &&
        (baseline.kind !== 'file' || after.kind !== 'file' || baseline.mode === after.mode)
      ) {
        for (const op of operations.get(path) ?? [])
          if (op.before === baseline.hash && op.after === after.hash)
            evidence.push({ kind: 'person', operationId: op.id });
      }
      for (const op of restored.get(path) ?? [])
        if (sameImage(op.before, baseline) && sameImage(op.after, after))
          evidence.push({ kind: 'restore', operationId: op.id });
      files.push({
        path,
        action: after.kind === 'absent' ? 'delete' : 'write',
        baseline,
        before,
        after,
        outcome,
        reason,
        origins: evidence,
      });
    }
    const originalsHash = digest(files.map((f) => ({ path: f.path, ...f.before })));
    const shown = {
      scope: { kind: 'whole_copy' as const, runId },
      target: ws.target,
      original: ws.original,
      sourceIdentity: ws.sourceIdentity,
      baseline: common,
      copyTree,
      originalsHash,
      files,
    };
    return { ...shown, planDigest: digest(shown) };
  }
}

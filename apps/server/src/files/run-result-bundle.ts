import {
  type BundleLineage,
  type BundleSource,
  canonicalJson,
  type ErrorCode,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
  VerificationReport,
  VisualCompareBlock,
  type WorkspaceTarget,
} from '@corral/contracts';
import type { RunStore } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { criteriaMatrix, reviewInputs } from '../proof-brief/assemble.ts';
import { gitText } from './git.ts';
import type { JoinPath } from './join-apply.ts';
import type { WorkspaceService } from './service.ts';

export class ResultRefusal extends Error {
  readonly code: ErrorCode;
  readonly reason?: string;
  constructor(code: ErrorCode, reason?: string) {
    super(code);
    this.code = code;
    this.reason = reason;
  }
}
export interface RunTargetRecord {
  run_id: string;
  session_id: string;
  source: BundleSource;
  target_json: string | null;
  original_id: string | null;
  lineage_json: string;
  comparison_json: string | null;
  start_tree: string | null;
  end_tree: string | null;
}
export class ResultBundles {
  readonly db: Db;
  readonly files: WorkspaceService;
  readonly store: RunStore;
  private readonly image: (sessionId: string, id: string) => Promise<Buffer>;
  constructor(
    db: Db,
    files: WorkspaceService,
    store: RunStore,
    image: (sessionId: string, id: string) => Promise<Buffer>,
  ) {
    this.db = db;
    this.files = files;
    this.store = store;
    this.image = image;
  }
  selected(sessionId: string, runId: string) {
    const run = this.store.getRun(runId);
    if (!run || run.sessionId !== sessionId) throw new ResultRefusal('TARGET_NOT_FOUND');
    if (!TERMINAL_RUN_STATUSES.has(run.projection.status))
      throw new ResultRefusal('RUN_ALREADY_ACTIVE');
    return run;
  }
  target(sessionId: string, runId: string) {
    return this.db
      .prepare<[string, string], RunTargetRecord>(
        'SELECT * FROM result_run_targets WHERE run_id=? AND session_id=?',
      )
      .get(runId, sessionId);
  }
  async interval(row: RunTargetRecord) {
    const root = this.files.retainedDirectory(row.session_id, row.original_id);
    if (!root || !row.start_tree || !row.end_tree) return null;
    const phases = this.db
      .prepare<[string, string], { phase: string; tree: string }>(
        'SELECT phase,tree FROM run_snapshots WHERE run_id=? AND session_id=?',
      )
      .all(row.run_id, row.session_id);
    const ref = `refs/corral/${row.session_id}/runs/${row.run_id}`;
    for (const [phase, tree] of [
      ['start', row.start_tree],
      ['end', row.end_tree],
    ] as const) {
      if (
        !phases.some((p) => p.phase === phase && p.tree === tree) ||
        (await gitText(
          root,
          ['--no-replace-objects', 'rev-parse', '--verify', ref + '/' + phase + '^{tree}'],
          { GIT_NO_LAZY_FETCH: '1' },
        ).catch(() => null)) !== tree
      )
        return null;
    }
    return { root, from: row.start_tree, to: row.end_tree };
  }
  private direct(sessionId: string, runId: string): RunResultBundle['changes'] {
    const rows = this.db
      .prepare<
        [string, string],
        { document: string | null; confirmed: number | null; unavailable: string | null }
      >(`SELECT json_extract(owner_json,'$.directChanges') document,
      json_extract(report_json,'$.cleanupConfirmed') confirmed,json_extract(plan_json,'$.restorePointUnavailable') unavailable
      FROM command_operations WHERE session_id=? AND run_id=? ORDER BY rowid`)
      .all(sessionId, runId);
    const paths = new Map<string, JoinPath>(),
      gaps = new Set<string>();
    for (const row of rows) {
      if (!row.document || !row.confirmed || row.unavailable)
        return { kind: 'direct_commands', incomplete: true, files: [] };
      for (const entry of JSON.parse(row.document) as JoinPath[]) {
        const previous = paths.get(entry.path);
        if (previous && canonicalJson(previous.after) !== canonicalJson(entry.before))
          gaps.add(entry.path);
        paths.set(entry.path, { ...entry, before: previous ? previous.before : entry.before });
      }
    }
    return {
      kind: 'direct_commands',
      incomplete: gaps.size > 0,
      files: [...paths.values()]
        .filter((p) => !gaps.has(p.path) && canonicalJson(p.before) !== canonicalJson(p.after))
        .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
    };
  }
  async read(sessionId: string, runId: string): Promise<RunResultBundle> {
    const run = this.selected(sessionId, runId);
    await this.files.waitRunEnd(runId)?.catch(() => null);
    const row = this.target(sessionId, runId);
    const interval = row && (await this.interval(row));
    const source = row?.source ?? null;
    const changes: RunResultBundle['changes'] =
      source === 'direct'
        ? this.direct(sessionId, runId)
        : interval
          ? {
              kind: 'snapshot',
              from: interval.from,
              to: interval.to,
              files: await this.files.recordedTreeChanges(
                sessionId,
                runId,
                interval.root,
                interval.from,
                interval.to,
              ),
            }
          : {
              kind: 'unavailable',
              reason: source === 'none' || !source ? 'no_workspace' : 'snapshot_missing',
            };
    const reports = this.db
      .prepare<
        [string, string, string | null],
        { name: string; report: string }
      >(`SELECT json_extract(command_json,'$.name') name,json_set(report_json,'$.output.text','') report
      FROM verifications WHERE session_id=? AND report_json IS NOT NULL AND
      (json_extract(report_json,'$.owner.runId')=? OR (json_extract(report_json,'$.owner.kind')='manual' AND tree=?)) ORDER BY rowid`)
      .all(sessionId, runId, interval?.to ?? null)
      .flatMap((r) => {
        const v = VerificationReport.safeParse(JSON.parse(r.report));
        return v.success ? [{ name: r.name, report: v.data }] : [];
      });
    const checks = reports.map(({ name, report: r }) => ({
      name,
      verificationId: r.verificationId,
      commandId: r.commandId,
      configRevision: r.configRevision,
      fingerprint: r.fingerprint,
      tree: r.tree,
      state: r.state,
      verdict: r.verdict,
      match: r.owner.kind === 'manual' ? ('end_tree' as const) : ('run' as const),
      matchesFinalTree: r.tree === interval?.to,
    }));
    const { projection, snapshot } = run;
    const candidates = new Set(
      (projection.output?.artifactVersionIds ?? []).map(
        (id) => projection.reviews[id]?.targetVersionId ?? id,
      ),
    );
    const candidateVersionId = candidates.size === 1 ? ([...candidates][0] ?? null) : null;
    const criteria = reviewInputs(
      projection,
      snapshot.definition,
      snapshot.criteriaVersionId,
      (id) => this.store.getArtifactText(runId, id),
      new Set(candidateVersionId ? [candidateVersionId] : []),
    );
    const matrix = criteriaMatrix(
      criteria.lines,
      criteria.findings,
      criteria.verdict,
      interval?.to ?? '',
      reports,
      criteria.itemMap,
    );
    const captures: RunResultBundle['captures'] = [];
    if (interval) {
      const saved = this.db
        .prepare<[string], { block_json: string }>(
          'SELECT block_json FROM proof_captures WHERE session_id=? ORDER BY id',
        )
        .all(sessionId);
      for (const capture of saved) {
        const block = VisualCompareBlock.safeParse(JSON.parse(capture.block_json));
        if (!block.success) continue;
        for (const pair of block.data.pairs) {
          if (
            pair.baseTree !== interval.from ||
            pair.headTree !== interval.to ||
            pair.base.provenance.kind !== 'observed' ||
            pair.base.provenance.tree !== interval.from ||
            pair.head.provenance.kind !== 'observed' ||
            pair.head.provenance.tree !== interval.to
          )
            continue;
          if (
            await Promise.all(
              [pair.base, pair.head].map((side) => this.image(sessionId, side.captureId)),
            ).then(
              () => true,
              () => false,
            )
          )
            captures.push(pair);
        }
      }
    }
    const points = this.files
      .checkpoints(sessionId)
      .filter(
        (p) =>
          p.runId === runId &&
          p.state === 'ready' &&
          p.manifestHash &&
          (source === 'direct'
            ? p.target === 'original'
            : (p.target ?? 'working_copy') === 'working_copy'),
      );
    const point = (p: (typeof points)[number]) => ({
      checkpointId: p.checkpointId,
      manifestHash: p.manifestHash!,
      target: p.target ?? ('working_copy' as const),
    });
    const before = points.find(
      (p) => p.kind === 'before_run' && (source === 'direct' || p.tree === row?.start_tree),
    );
    const integrations = this.db
      .prepare<[string, string], RunResultBundle['integrations'][number]>(
        'SELECT id AS operationId,run_id AS runId,state FROM run_integrations WHERE session_id=? AND run_id=? ORDER BY rowid',
      )
      .all(sessionId, runId);
    const advice = Object.values(projection.advice ?? {}).map((a) => {
      const event = this.store.readEvents(runId, a.acceptedSeq - 1, 1)[0];
      const read = this.db
        .prepare<[string, string], { opened_at: string }>(
          'SELECT opened_at FROM execution_views WHERE run_id=? AND execution_id=?',
        )
        .get(runId, a.targetExecutionId);
      return {
        adviceId: a.adviceId,
        targetExecutionId: a.targetExecutionId,
        severity: a.severity,
        delivery: a.delivery,
        directiveStatus: a.directiveId
          ? (projection.directives[a.directiveId]?.status ?? null)
          : null,
        personRead: Boolean(
          read && event && Date.parse(read.opened_at) >= Date.parse(event.recordedAt),
        ),
      };
    });
    return {
      sessionId,
      runId,
      status: projection.status as RunResultBundle['status'],
      source,
      target: row?.target_json ? (JSON.parse(row.target_json) as RunResultBundle['target']) : null,
      lineage: row ? (JSON.parse(row.lineage_json) as BundleLineage[]) : [],
      reviewComparison: row?.comparison_json ? JSON.parse(row.comparison_json) : null,
      changes,
      checks,
      criteria: {
        versionId: criteria.version ?? null,
        candidateVersionId,
        rows: matrix.rows,
        latestVerdict: matrix.latestVerdict,
      },
      captures,
      restorePoint: before ? point(before) : null,
      requestRestorePoints: points.flatMap((p) =>
        p.kind === 'before_request' && p.direct?.request
          ? [{ ...point(p), request: p.direct.request }]
          : [],
      ),
      integrations,
      advice,
    };
  }
}

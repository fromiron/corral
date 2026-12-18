import {
  type BundleLineage,
  type ErrorCode,
  ModelAttempt,
  type RunEvidence,
  type RunResultBundle,
  type SessionResultReview,
  TERMINAL_RUN_STATUSES,
  VerificationReport,
  VisualCompareBlock,
} from '@corral/contracts';
import { type RunStore, runChecks, runVerdict } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { groupOf, usageOf } from '../attempt-groups/read.ts';
import { readCheckQueue } from '../background-checks/queue-read.ts';
import { checkClaims } from '../evidence/claims.ts';
import { meetingCriteriaSource } from '../meeting-handoffs.ts';
import { criteriaMatrix, reviewInputs } from '../proof-brief/assemble.ts';
import { reviewGuidePaths } from '../proof-brief/review-guide-content.ts';
import { readWatchedPullRequest } from '../pull-requests/watch.ts';
import { git } from './git.ts';
import { treeEnv } from './integration-files.ts';
import {
  boundCheckTarget,
  qualifiedEndCheck,
  type RunEvidenceRow,
  retainedRunStart,
} from './run-end-evidence.ts';
import type { WorkspaceService } from './service.ts';
import { readGitBlob } from './user-git.ts';

export class ResultRefusal extends Error {
  readonly code: ErrorCode;
  readonly reason?: string;
  constructor(code: ErrorCode, reason?: string) {
    super(code);
    this.code = code;
    this.reason = reason;
  }
}
export class ResultBundles {
  readonly db: Db;
  readonly files: WorkspaceService;
  readonly store: RunStore;
  private readonly image: (sessionId: string, id: string) => Promise<Buffer>;
  private readonly evidence: (runId: string) => Pick<RunEvidence, 'levels' | 'retention'>;
  private readonly waitForCheckQueue: (runId: string) => Promise<void> | undefined;
  constructor(
    db: Db,
    files: WorkspaceService,
    store: RunStore,
    image: (sessionId: string, id: string) => Promise<Buffer>,
    evidence: (runId: string) => Pick<RunEvidence, 'levels' | 'retention'>,
    waitForCheckQueue: (runId: string) => Promise<void> | undefined,
  ) {
    this.db = db;
    this.files = files;
    this.store = store;
    this.image = image;
    this.evidence = evidence;
    this.waitForCheckQueue = waitForCheckQueue;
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
      .prepare<[string, string], RunEvidenceRow>(
        'SELECT * FROM result_run_targets WHERE run_id=? AND session_id=?',
      )
      .get(runId, sessionId);
  }
  async interval(row: RunEvidenceRow) {
    const root = this.files.retainedDirectory(row.session_id, row.original_id);
    if (!root || !row.start_tree || !row.end_tree) return null;
    const seal = await this.files.sealedRunEnd(row.session_id, row.run_id);
    const start = await retainedRunStart(this.db, row, root);
    if (!seal || !start) return null;
    return { root, from: row.start_tree, to: row.end_tree };
  }
  async changesSinceCheck(sessionId: string, runId: string, verificationId: string, path?: string) {
    const { projection } = this.selected(sessionId, runId);
    const entry = this.db
      .prepare<[string, string], { report: string }>(`
      SELECT json_set(report_json,'$.output.text','') AS report FROM verifications
      WHERE id=? AND session_id=? AND report_json IS NOT NULL AND
        json_extract(report_json,'$.tree')=tree AND
        json_extract(report_json,'$.commandId')=command_id`)
      .get(verificationId, sessionId);
    const report = entry && VerificationReport.safeParse(JSON.parse(entry.report)).data;
    if (
      !report ||
      report.verificationId !== verificationId ||
      report.sessionId !== sessionId ||
      report.owner.kind !== 'execution' ||
      report.owner.runId !== runId ||
      report.state !== 'completed'
    )
      throw new ResultRefusal('TARGET_NOT_FOUND');
    await this.files.waitRunEnd(runId)?.catch(() => null);
    const row = this.target(sessionId, runId);
    if (!row || !boundCheckTarget(this.db, row, projection, report))
      throw new ResultRefusal('TARGET_NOT_FOUND');
    const interval = await this.interval(row);
    if (!interval) throw new ResultRefusal('REVISION_CONFLICT', 'snapshot_missing');
    const { root, to } = interval;
    const from = report.tree;
    if (from === to) throw new ResultRefusal('TARGET_NOT_FOUND');
    const files = await this.files
      .recordedTreeChanges(null, null, root, from, to, path ? { path } : {})
      .catch(() => null);
    if (!files) throw new ResultRefusal('REVISION_CONFLICT', 'snapshot_missing');
    if (path === undefined) return { from, to, files };
    const file = files.find((change) => change.path === path);
    if (!file) throw new ResultRefusal('TARGET_NOT_FOUND');
    const sides = await Promise.all([
      readGitBlob(root, file.beforeBlob, treeEnv),
      readGitBlob(root, file.afterBlob, treeEnv),
    ]).catch(() => null);
    if (!sides) throw new ResultRefusal('REVISION_CONFLICT', 'snapshot_missing');
    return { before: sides[0], after: sides[1] };
  }
  private async guideFiles(sessionId: string) {
    const copy = this.files.copyOf(sessionId);
    if (!copy) return null;
    const head = copy.pinnedHeadTree ?? (await this.files.treeAsItStands(sessionId, 'linux-bwrap'));
    if (!head) return null;
    if (head === copy.baseTree)
      return !copy.pinnedHeadTree && copy.reviewedTree && copy.reviewedTree !== head ? 0 : null;
    return (await reviewGuidePaths(copy.worktree, copy.baseTree, head, git)).length;
  }
  private async sessionReview(
    sessionId: string,
    runId: string,
    source: RunResultBundle['source'],
  ): Promise<SessionResultReview | null> {
    const latest = this.db
      .prepare<[string], { id: string }>(`
      SELECT id FROM runs WHERE session_id=? AND NOT coalesce(json_extract(snapshot_json,'$.aside'),0)
      AND status IN ('succeeded','failed','cancelled','interrupted')
      ORDER BY started_at DESC, rowid DESC LIMIT 1
    `)
      .get(sessionId);
    if (latest?.id !== runId) return null;
    const check = this.db
      .prepare<[string], NonNullable<SessionResultReview['check']>>(`
      SELECT id AS verificationId, json_extract(command_json,'$.name') AS name, tree, state
      FROM verifications WHERE session_id=? AND (report_json IS NULL OR json_extract(report_json,'$.owner.kind')='manual')
      ORDER BY started_at DESC, rowid DESC LIMIT 1
    `)
      .get(sessionId);
    const integration = this.db
      .prepare<[string], NonNullable<SessionResultReview['integration']>>(`
      SELECT i.id AS integrationId, i.state FROM integrations i WHERE i.session_id=?
        AND NOT EXISTS (SELECT 1 FROM run_integrations r WHERE r.id=i.id)
      ORDER BY i.created_at DESC, i.rowid DESC LIMIT 1
    `)
      .get(sessionId);
    return {
      guideFiles:
        source === 'worktree' || source === 'pr_review'
          ? await this.guideFiles(sessionId).catch(() => null)
          : null,
      check: check ?? null,
      integration: integration ?? null,
      pullRequest: readWatchedPullRequest(this.db, sessionId),
    };
  }
  async read(sessionId: string, runId: string): Promise<RunResultBundle> {
    const run = this.selected(sessionId, runId);
    await this.files.waitRunEnd(runId)?.catch(() => null);
    const row = this.target(sessionId, runId);
    const interval = row && (await this.interval(row));
    const source = row?.source ?? null;
    const files = interval
      ? await this.files
          .recordedTreeChanges(sessionId, runId, interval.root, interval.from, interval.to)
          .catch(() => null)
      : null;
    if (interval && files)
      await this.files.markRunPulledIn(runId, interval.from, interval.to, files);
    const changes: RunResultBundle['changes'] =
      source === 'direct'
        ? await this.files.directRunChanges(sessionId, runId)
        : interval && files
          ? { kind: 'snapshot', from: interval.from, to: interval.to, files }
          : {
              kind: 'unavailable',
              reason: source === 'none' || !source ? 'no_workspace' : 'snapshot_missing',
            };
    await this.waitForCheckQueue(runId);
    const checkQueue = readCheckQueue(this.db, sessionId, runId, interval?.to ?? null);
    const reports = this.db
      .prepare<
        { sessionId: string; runId: string; tree: string | null },
        { name: string; report: string }
      >(`SELECT json_extract(command_json,'$.name') name,json_set(report_json,'$.output.text','') report
      FROM verifications WHERE session_id=@sessionId AND report_json IS NOT NULL AND
      ((json_extract(report_json,'$.owner.kind')='execution' AND json_extract(report_json,'$.owner.runId')=@runId)
        OR (json_extract(report_json,'$.owner.kind')='manual' AND tree=@tree)
        OR id IN (SELECT verification_id FROM background_checks
          WHERE session_id=@sessionId AND tree=@tree AND state='done')) ORDER BY ended_at NULLS LAST, rowid`)
      .all({ sessionId, runId, tree: interval?.to ?? null })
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
      match:
        r.owner.kind === 'execution' && r.owner.runId === runId
          ? ('run' as const)
          : ('end_tree' as const),
      matchesFinalTree: r.tree === interval?.to,
      qualifiesForRunEnd: Boolean(
        qualifiedEndCheck(this.db, row, run.projection, interval?.to ?? null, r),
      ),
    }));
    const { projection, snapshot } = run;
    const configured =
      Boolean(snapshot.checks?.checkIds.length) ||
      Object.values(snapshot.harnesses ?? {}).some(
        (harness) => harness.projectTools?.checkIds.length,
      ) ||
      Boolean(
        row &&
          this.db
            .prepare<[string, string], { count: number }>(
              `SELECT json_array_length(config_json,'$.checks') AS count FROM project_tool_revisions
         WHERE project_id=? AND json_extract(config_json,'$.createdAt')<=?
         ORDER BY revision DESC LIMIT 1`,
            )
            .get(row.project_id, snapshot.startedAt)?.count,
      );
    const attempts = this.db
      .prepare<[string], { record: string }>(
        `SELECT record_json AS record FROM model_attempts WHERE json_extract(record_json,'$.intent.owner.runId')=?`,
      )
      .all(runId)
      .map(({ record }) => ModelAttempt.parse(JSON.parse(record)));
    const candidates = new Set(projection.output?.artifactVersionIds ?? []);
    const candidateVersionId = candidates.size === 1 ? ([...candidates][0] ?? null) : null;
    const work = this.store.getWorkRequest(snapshot.requestId);
    const earlier = new Set(work?.runIds.slice(0, projection.round - 1));
    const earlierReviews = work?.reviews?.filter(
      (r) => r.status === 'submitted' && earlier.has(r.target.runId),
    ).length;
    const criteria = reviewInputs(
      projection,
      snapshot.input,
      snapshot.criteriaVersionId,
      (id) => this.store.getArtifactText(runId, id),
      work,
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
        .prepare<[string], { block_json: string; scenario_id: string; scenario_revision: number }>(
          'SELECT block_json,scenario_id,scenario_revision FROM proof_captures WHERE session_id=? ORDER BY id',
        )
        .all(sessionId);
      for (const capture of saved) {
        const block = VisualCompareBlock.safeParse(JSON.parse(capture.block_json));
        if (!block.success) continue;
        for (const pair of block.data.pairs) {
          if (
            pair.scenarioId !== capture.scenario_id ||
            pair.scenarioRevision !== capture.scenario_revision ||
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
            ? p.target === 'original' && p.direct?.rootIdentity === row?.original_id
            : (source === 'worktree' || source === 'pr_review') &&
              (p.target ?? 'working_copy') === 'working_copy'),
      );
    const point = (p: (typeof points)[number]) => ({
      checkpointId: p.checkpointId,
      manifestHash: p.manifestHash!,
      target: p.target ?? ('working_copy' as const),
    });
    const before = points.find(
      (p) => p.kind === 'before_run' && (source === 'direct' || p.tree === row?.start_tree),
    );
    const latestRestore =
      before &&
      this.db
        .prepare<[string, string, string], { result_json: string }>(`
        SELECT result_json FROM checkpoint_restores WHERE session_id=?
          AND json_extract(result_json,'$.checkpointId')=?
          AND coalesce(json_extract(result_json,'$.target'),'working_copy')=?
        ORDER BY rowid DESC LIMIT 1`)
        .get(sessionId, before.checkpointId, before.target ?? 'working_copy');
    type Integration = RunResultBundle['integrations'][number];
    const integrations = this.db
      .prepare<
        [string, string],
        Omit<Integration, 'revert'> & {
          revertState: NonNullable<Integration['revert']>['state'] | null;
        }
      >(
        `SELECT id AS operationId,run_id AS runId,state,json_extract(revert_json,'$.state') AS revertState
        FROM run_integrations WHERE session_id=? AND run_id=? ORDER BY rowid`,
      )
      .all(sessionId, runId)
      .map(({ revertState, ...integration }) => ({
        ...integration,
        revert: revertState ? { state: revertState } : null,
      }));
    const proposals = this.db
      .prepare<[string, string], RunResultBundle['proposals'][number]>(`
      SELECT id AS proposalId, json_extract(summary_json,'$.executionId') AS executionId,
        json_extract(summary_json,'$.title') AS title, content_hash AS hash, state FROM lsp_proposals
      WHERE session_id=? AND json_extract(summary_json,'$.runId')=? ORDER BY created_at, rowid
    `)
      .all(sessionId, runId);
    const evidence = this.evidence(runId);
    const ownerUnconfirmed = row?.owner_unconfirmed === 1;
    const claimed = checkClaims({
      db: this.db,
      sessionId,
      runId,
      projection,
      endTree: changes.kind === 'snapshot' ? changes.to : (interval?.to ?? null),
      changes,
      ownerUnconfirmed,
    });
    const advice = Object.values(projection.advice ?? {}).map((a) => {
      const event = this.store.readEvents(runId, a.acceptedSeq - 1, 1)[0];
      const read = this.db
        .prepare<[string, string], { opened_at: string }>(
          'SELECT opened_at FROM execution_views WHERE run_id=? AND execution_id=?',
        )
        .get(runId, a.targetExecutionId);
      const directive = a.directiveId ? projection.directives[a.directiveId] : null;
      return {
        adviceId: a.adviceId,
        targetExecutionId: a.targetExecutionId,
        severity: a.severity,
        delivery: a.delivery,
        directiveStatus: directive?.status ?? null,
        note: a.note ?? directive?.text ?? null,
        personRead: Boolean(
          read && event && Date.parse(read.opened_at) >= Date.parse(event.recordedAt),
        ),
      };
    });
    return {
      sessionId,
      runId,
      status: projection.status as RunResultBundle['status'],
      verdict: runVerdict(projection, {
        checks: runChecks(checks, checkQueue, configured),
        changedFilesCount:
          changes.kind === 'snapshot'
            ? new Set([
                ...changes.files.map((file) => file.path),
                ...(changes.partial ?? []).map((file) => file.path),
              ]).size
            : null,
        attempts,
        evidenceAuthority: attempts.length
          ? 'host_verified'
          : evidence.levels.tools.level === 'driver_reported'
            ? 'driver_reported'
            : changes.kind === 'snapshot'
              ? 'host_verified'
              : 'unobserved',
      }),
      source,
      target: row?.target_json ? (JSON.parse(row.target_json) as RunResultBundle['target']) : null,
      lineage: row ? (JSON.parse(row.lineage_json) as BundleLineage[]) : [],
      reviewComparison: row?.comparison_json ? JSON.parse(row.comparison_json) : null,
      ownerUnconfirmed,
      changes,
      checks,
      criteria: {
        source: meetingCriteriaSource(this.db, projection.meetingHandoff, matrix.rows),
        versionId: criteria.version ?? null,
        candidateVersionId,
        rows: matrix.rows,
        latestVerdict: matrix.latestVerdict,
        ...(earlierReviews ? { earlierReviews } : {}),
        ...(criteria.review ? { review: criteria.review } : {}),
        ...(work?.currentRunId === runId && work.phase === 'reviewing'
          ? { reviewPending: true as const }
          : {}),
      },
      captures,
      restorePoint: before
        ? {
            ...point(before),
            latestRestore: latestRestore ? JSON.parse(latestRestore.result_json) : null,
          }
        : null,
      requestRestorePoints: points.flatMap((p) =>
        p.kind === 'before_request' && p.direct?.request
          ? [{ ...point(p), request: p.direct.request }]
          : [],
      ),
      integrations,
      proposals,
      sessionReview: await this.sessionReview(sessionId, runId, source),
      advice,
      observation: evidence.levels,
      retention: evidence.retention,
      checkQueue,
      claimReport: claimed.claimReport,
      claims: claimed.claims,
      group: groupOf(this.db, sessionId, runId),
      usage: usageOf(projection),
    };
  }
}

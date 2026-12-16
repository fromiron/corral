import { createHash } from 'node:crypto';
import {
  AgentPreset,
  type AttemptGroupMember,
  type CheckQueueEntry,
  canonicalJson,
  type Fact,
  PrAttempt,
  type PrAttemptRow,
  PrBlockInput,
  type PrClaim,
  type PrDriver,
  PrFile,
  type PrFileOrigin,
  type PrHowItRan,
  type ProofBriefView,
  type ProofProvenance,
  PrProofBrief,
  PrTesting,
  ResourcePath,
  type RunResultBundle,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { type RunSnapshot, shareableVisuals } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { groupFor } from '../attempt-groups/read.ts';
import { readCheckQueue } from '../background-checks/queue-read.ts';
import { observedPair, type RecordedChecks } from './evidence.ts';

const FILES_KEPT = 2000;
const CHECKS_KEPT = 200;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

type Opened = Pick<PrBlockInput, 'summaryOrigin'> & {
  captures: PrProofBrief['captures'];
};

export interface StoredBlockInput {
  runId: string;
  endTree: string;
  input: PrBlockInput;
  inputHash: string;
  recordedAt: string;
}

export interface PrBlockInputDeps {
  db: Db;
  bundle(sessionId: string, runId: string): Promise<RunResultBundle>;
  checks(sessionId: string): RecordedChecks;
  git(root: string, args: string[]): Promise<string>;
  proof?(sessionId: string): Promise<ProofBriefView | null>;
  fileOrigins?(
    sessionId: string,
    runId: string,
    paths: readonly string[],
  ): Map<string, PrFileOrigin>;
  howItRan?(sessionId: string, runId: string, recorded: PrHowItRan): PrHowItRan;
}

export const blockInputHash = (input: unknown) =>
  createHash('sha256').update(canonicalJson(input)).digest('hex');

const VERDICT = { pass: 'passed', fail: 'failed', inconclusive: 'inconclusive' } as const;
const settled = (verdict: string | null): verdict is keyof typeof VERDICT =>
  verdict !== null && verdict in VERDICT;
const QUEUE_VERDICT = { waiting: 'queued', running: 'running', skipped: 'skipped' } as const;

export function testingFact(
  checks: RecordedChecks,
  tree: string,
  queue: readonly CheckQueueEntry[],
): Fact<PrTesting> {
  const names = new Map<string, string>();
  for (const check of checks.registered) names.set(check.id, check.name);
  for (const run of checks.runsNewestFirst)
    if (!names.has(run.commandId)) names.set(run.commandId, run.name);
  for (const entry of queue)
    if (!names.has(entry.commandId)) names.set(entry.commandId, entry.name);
  const value = {
    tree,
    checks: [...names].slice(0, CHECKS_KEPT).flatMap(([id, name]): PrTesting['checks'] => {
      const label = name.trim().slice(0, 500);
      if (!label) return [];
      const own = checks.runsNewestFirst.filter((run) => run.commandId === id);
      const done = own.filter((run) => run.state === 'completed' && settled(run.verdict));
      const verdict = done.find((run) => run.tree === tree)?.verdict ?? null;
      const last = done.find((run) => run.tree !== tree);
      const elsewhere = last && settled(last.verdict) ? VERDICT[last.verdict] : null;
      if (settled(verdict)) return [{ label, verdict: VERDICT[verdict], elsewhere: null }];
      const queued = queue.findLast((entry) => entry.commandId === id);
      if (queued) return [{ label, verdict: QUEUE_VERDICT[queued.state], elsewhere }];
      const here = own.find((run) => run.tree === tree);
      if (here && (here.state === null || here.state === 'running'))
        return [{ label, verdict: 'running', elsewhere }];
      if (here?.state === 'queued') return [{ label, verdict: 'queued', elsewhere }];
      return [{ label, verdict: 'not_run' as const, elsewhere }];
    }),
  };
  const parsed = PrTesting.safeParse(value);
  return parsed.success
    ? { state: 'ready', value: parsed.data }
    : { state: 'missing', reason: 'unavailable' };
}

const status = (provenance: ProofProvenance, tree: string) =>
  provenance.kind === 'unavailable'
    ? { kind: provenance.kind, reason: provenance.reason }
    : provenance.kind === 'observed' && provenance.tree !== tree
      ? { kind: 'stale' as const }
      : { kind: provenance.kind };

export function proofBriefFact(view: ProofBriefView | null): Fact<PrProofBrief> {
  if (!view) return { state: 'missing', reason: 'not_recorded' };
  const { baseTree, headTree, criteriaMatrix, checksCompare } = view;
  const visualCompare = shareableVisuals(view.visualCompare);
  const count = (key: 'reviewFindings' | 'counterFindings') =>
    criteriaMatrix.rows.reduce((sum, row) => sum + row[key].length, 0);
  const side = (value: (typeof checksCompare.rows)[number]['head'], tree: string) =>
    value.verdict === 'not_run'
      ? ('not_run' as const)
      : value.provenance.kind === 'observed' && value.provenance.tree === tree
        ? value.verdict
        : ('stale' as const);
  const parsed = PrProofBrief.safeParse({
    brief: { baseTree, headTree },
    comparison: { baseTree, headTree },
    criteria: {
      count: criteriaMatrix.rows.length,
      reviewFindings: count('reviewFindings'),
      counterFindings: count('counterFindings'),
      status: status(criteriaMatrix.provenance, headTree),
    },
    checks: checksCompare.rows.slice(0, CHECKS_KEPT).flatMap((row) => {
      const label = row.name.trim().slice(0, 500);
      return label
        ? [
            {
              label,
              base: side(row.base, baseTree),
              head: side(row.head, headTree),
              change: row.change,
            },
          ]
        : [];
    }),
    visual: {
      status: status(visualCompare.provenance, headTree),
      scenarios: (visualCompare.scenarioStatuses ?? []).map((scenario) => ({
        scenarioId: scenario.scenarioId,
        status: status(scenario.provenance, headTree),
      })),
      pairs: visualCompare.pairs.map((pair) => ({
        scenarioId: pair.scenarioId,
        scenarioRevision: pair.scenarioRevision,
        width: pair.viewport.width,
        height: pair.viewport.height,
        theme: pair.theme,
        observed: observedPair(pair, baseTree, headTree),
      })),
    },
    captures: null,
  });
  return parsed.success
    ? { state: 'ready', value: parsed.data }
    : { state: 'missing', reason: 'unavailable' };
}

const ORIGIN: Record<string, PrFileOrigin> = {
  managed_agent: 'write_tool',
  pulled_in: 'outside_run',
};

function attemptLabel(index: number): string {
  const suffix = String.fromCharCode(65 + (index % 26));
  return index < 26 ? suffix : String.fromCharCode(64 + Math.floor(index / 26)) + suffix;
}

function checkCounts(testing: Fact<PrTesting> | null): PrAttemptRow['checks'] {
  if (testing?.state !== 'ready') return null;
  const checks = testing.value.checks;
  const count = (...verdicts: PrTesting['checks'][number]['verdict'][]) =>
    checks.filter((check) => verdicts.includes(check.verdict)).length;
  return {
    passed: count('passed'),
    failed: count('failed'),
    inconclusive: count('inconclusive'),
    running: count('running', 'queued'),
    notRun: count('skipped', 'not_run'),
  };
}

function claimFacts(bundle: RunResultBundle): Fact<PrClaim[]> {
  if (bundle.claimReport !== 'present')
    return {
      state: 'missing',
      reason: bundle.claimReport === 'unavailable' ? 'unavailable' : 'not_reported',
    };
  const names = new Map(bundle.checks.map((check) => [check.verificationId, check.name]));
  return {
    state: 'ready',
    value: bundle.claims.slice(0, 8).map(({ kind, status, cites }) => ({
      kind,
      status,
      backedBy: [
        ...new Set(
          cites.flatMap(({ evidenceId, outcome }) => {
            const name =
              evidenceId && outcome === 'pass_end' ? names.get(evidenceId)?.trim() : null;
            return name ? [name.slice(0, 500)] : [];
          }),
        ),
      ].slice(0, 3),
    })),
  };
}

function fileFacts(
  changes: {
    path: string;
    status: PrFile['status'];
    origin: PrFileOrigin;
    afterAttempt: boolean;
  }[],
  attempt: string | null = null,
): PrFile[] {
  return changes.slice(0, FILES_KEPT).flatMap((change) => {
    const hasAuthor = ['write_tool', 'command', 'agent_reported'].includes(change.origin);
    const parsed = PrFile.safeParse({ ...change, attempt: hasAuthor ? attempt : null });
    return parsed.success ? [parsed.data] : [];
  });
}

interface Row {
  run_id: string;
  end_tree: string;
  input_json: string;
  input_hash: string;
  recorded_at: string;
}

export class PrBlockInputs {
  private readonly deps: PrBlockInputDeps;
  constructor(deps: PrBlockInputDeps) {
    this.deps = deps;
  }

  async record(runId: string, sessionId: string): Promise<void> {
    try {
      const bundle = await this.deps.bundle(sessionId, runId);
      if (bundle.changes.kind !== 'snapshot') return;
      const endTree = bundle.changes.to;
      const recordedAt = this.finishedAt(runId);
      if (!recordedAt) return;
      const testing = this.testing(sessionId, endTree);
      const attempt = await this.attempts(bundle);
      const origins = this.deps.fileOrigins?.(
        sessionId,
        runId,
        bundle.changes.files.map((file) => file.path),
      );
      const recorded: PrHowItRan = {
        driver: this.runFacts(sessionId, runId)?.driver ?? { kind: 'corral' },
        levels: bundle.observation,
        ...this.counts(runId),
      };
      const input = PrBlockInput.parse({
        v: 1,
        asOf: recordedAt,
        testing,
        proofBrief: proofBriefFact((await this.deps.proof?.(sessionId).catch(() => null)) ?? null),
        attempt,
        files: {
          state: 'ready',
          value: fileFacts(
            bundle.changes.files.map((file) => ({
              path: file.path,
              status: file.status,
              origin: origins?.get(file.path) ?? ORIGIN[file.provenance] ?? 'unknown',
              afterAttempt: false,
            })),
            attempt.state === 'ready' ? attempt.value.this.label : null,
          ),
        },
        claims: claimFacts(bundle),
        howItRan: {
          state: 'ready',
          value: this.deps.howItRan?.(sessionId, runId, recorded) ?? recorded,
        },
        summaryOrigin: null,
      } satisfies PrBlockInput);
      this.deps.db
        .prepare(
          `INSERT INTO pr_block_inputs (session_id, end_tree, run_id, input_json, input_hash, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id, end_tree) DO UPDATE SET run_id=excluded.run_id,
             input_json=excluded.input_json, input_hash=excluded.input_hash,
             recorded_at=excluded.recorded_at`,
        )
        .run(sessionId, endTree, runId, JSON.stringify(input), blockInputHash(input), recordedAt);
    } catch {
      return;
    }
  }

  forTree(sessionId: string, tree: string): PrBlockInput | null {
    const stored = this.read(
      this.deps.db
        .prepare<[string, string], Row>(
          'SELECT * FROM pr_block_inputs WHERE session_id=? AND end_tree=?',
        )
        .get(sessionId, tree),
    );
    return stored ? this.current(sessionId, stored.input, tree) : null;
  }

  async forHead(
    sessionId: string,
    root: string,
    headSha: string,
    base: string,
    opened: Opened | null = null,
    verifiedMergeBase?: string,
  ): Promise<{ input: PrBlockInput | null; prPaths: string[]; headTree: string | null }> {
    const git = (args: string[]) =>
      this.deps.git(root, args).then(
        (text) => text.trim(),
        () => '',
      );
    const headTree = await git(['rev-parse', '--verify', '--quiet', headSha + '^{tree}']);
    if (!SHA.test(headTree)) return { input: null, prPaths: [], headTree: null };
    const mergeBase =
      verifiedMergeBase ||
      (await git(['merge-base', 'refs/remotes/origin/' + base, headSha])) ||
      (await git(['merge-base', 'refs/heads/' + base, headSha]));
    const names = async (from: string) =>
      (await git(['diff', '--name-only', '--no-renames', '-z', from, headSha]))
        .split('\0')
        .filter(Boolean);
    const prPaths = SHA.test(mergeBase) ? await names(mergeBase) : [];
    const baseTree = SHA.test(mergeBase)
      ? await git(['rev-parse', '--verify', '--quiet', mergeBase + '^{tree}'])
      : '';
    const exact = this.forTree(sessionId, headTree);
    const found = exact ?? (await this.afterLatest(sessionId, headTree, names));
    if (!found) return { input: null, prPaths, headTree };
    const proofBrief =
      found.proofBrief.state === 'ready'
        ? {
            state: 'ready' as const,
            value: {
              ...found.proofBrief.value,
              comparison: { baseTree: SHA.test(baseTree) ? baseTree : null, headTree },
              captures: opened?.captures ?? null,
            },
          }
        : found.proofBrief;
    const input = PrBlockInput.safeParse({
      ...found,
      proofBrief,
      summaryOrigin: opened?.summaryOrigin ?? null,
    });
    return { input: input.success ? input.data : null, prPaths, headTree };
  }

  private async afterLatest(
    sessionId: string,
    headTree: string,
    names: (from: string) => Promise<string[]>,
  ): Promise<PrBlockInput | null> {
    const latest = this.read(
      this.deps.db
        .prepare<[string], Row>(
          'SELECT * FROM pr_block_inputs WHERE session_id=? ORDER BY recorded_at DESC, rowid DESC LIMIT 1',
        )
        .get(sessionId),
    );
    if (!latest) return null;
    const later = new Set(await names(latest.endTree));
    if (!later.size) return null;
    const files = latest.input.files;
    const attempt = latest.input.attempt;
    const known = files.state === 'ready' ? files.value : [];
    const kept = known.map((file) =>
      later.has(file.path)
        ? { ...file, origin: 'unknown' as const, attempt: null, afterAttempt: true }
        : file,
    );
    const seen = new Set(known.map((file) => file.path));
    const added = fileFacts(
      [...later]
        .filter((path) => !seen.has(path))
        .map((path) => ({
          path,
          status: 'modified' as const,
          origin: 'unknown' as const,
          afterAttempt: true,
        })),
    );
    return this.current(
      sessionId,
      {
        ...latest.input,
        attempt:
          attempt.state === 'ready'
            ? {
                state: 'ready',
                value: {
                  ...attempt.value,
                  headVsEnd: {
                    same: false,
                    reasons: ['unknown'],
                    paths: [...later]
                      .filter((path) => ResourcePath.safeParse(path).success)
                      .slice(0, 3),
                  },
                },
              }
            : attempt,
        files: { state: 'ready', value: [...kept, ...added].slice(0, FILES_KEPT) },
      },
      headTree,
    );
  }

  private testing(sessionId: string, tree: string) {
    return testingFact(
      this.deps.checks(sessionId),
      tree,
      readCheckQueue(this.deps.db, sessionId, null, tree),
    );
  }

  private current(sessionId: string, input: PrBlockInput, tree: string): PrBlockInput {
    try {
      const testing = this.testing(sessionId, tree);
      const attempt = input.attempt;
      const checks =
        attempt.state === 'ready' && attempt.value.endTree === tree ? checkCounts(testing) : null;
      return {
        ...input,
        testing,
        attempt:
          attempt.state === 'ready' && checks
            ? { ...attempt, value: { ...attempt.value, this: { ...attempt.value.this, checks } } }
            : attempt,
      };
    } catch {
      return input.testing.state === 'ready' && input.testing.value.tree !== tree
        ? { ...input, testing: { state: 'missing', reason: 'unavailable' } }
        : input;
    }
  }

  private async attempts(own: RunResultBundle): Promise<Fact<PrAttempt>> {
    const group = groupFor(this.deps.db, own.sessionId, own.runId);
    const selected = group?.members.find((member) => member.runId === own.runId);
    if (!group || !selected) return { state: 'missing', reason: 'no_group' };
    const others = group.members.filter((member) => member !== selected).slice(0, 25);
    const changes = own.changes.kind === 'snapshot' ? own.changes : null;
    const startTree = group.startTree ?? changes?.from ?? null;
    const recordedStart = this.deps.db.prepare<[string, string], { start_tree: string | null }>(
      'SELECT start_tree FROM result_run_targets WHERE run_id=? AND session_id=?',
    );
    const sameStartTree =
      startTree !== null &&
      group.members.every((member) =>
        member.runId && member.sessionId
          ? recordedStart.get(member.runId, member.sessionId)?.start_tree === startTree
          : group.origin === 'multi_model',
      );
    const parsed = PrAttempt.safeParse({
      this: await this.attemptRow(selected, own),
      others: await Promise.all(others.map((member) => this.attemptRow(member))),
      group: {
        total: group.members.length,
        origin: group.origin,
        sameRequest: group.requestHash !== null || group.origin === 'rerun',
        sameStartTree,
        startTree,
      },
      endTree: changes?.to ?? null,
      headVsEnd: { same: true },
    });
    return parsed.success
      ? { state: 'ready', value: parsed.data }
      : { state: 'missing', reason: 'unavailable' };
  }

  private async attemptRow(
    member: AttemptGroupMember,
    own?: RunResultBundle,
  ): Promise<PrAttemptRow> {
    const row =
      member.runId && member.sessionId
        ? this.runFacts(member.sessionId, member.runId, member.modelProfile)
        : undefined;
    const status = own?.status ?? row?.status ?? 'not_started';
    const bundle =
      own ??
      (member.sessionId && member.runId && row && TERMINAL_RUN_STATUSES.has(row.status)
        ? await this.deps.bundle(member.sessionId, member.runId).catch(() => null)
        : null);
    const changes = bundle?.changes.kind === 'snapshot' ? bundle.changes : null;
    const testing =
      changes && bundle
        ? testingFact(
            {
              registered: [],
              runsNewestFirst: [...bundle.checks].reverse(),
            },
            changes.to,
            bundle.checkQueue,
          )
        : null;
    const proposed = row ? undefined : member.externalAgent;
    const model =
      row?.driver.kind === 'acp'
        ? row.model
        : proposed
          ? proposed.modelId
          : (row?.model ?? member.modelProfile);
    return {
      label: attemptLabel(member.index),
      model: model?.trim().slice(0, 500) || null,
      driver:
        row?.driver ?? (proposed ? { kind: 'acp', preset: proposed.preset } : { kind: 'corral' }),
      runId: member.runId,
      status,
      checks: checkCounts(testing),
      files: changes?.files.length ?? null,
      claims:
        bundle?.claimReport === 'present'
          ? {
              contradicted: bundle.claims.filter((claim) => claim.status === 'contradicted').length,
              unbacked: bundle.claims.filter((claim) => claim.status === 'unbacked').length,
            }
          : null,
    };
  }

  private runFacts(
    sessionId: string,
    runId: string,
    profile: string | null = null,
  ): { status: RunStatus; model: string | null; driver: PrDriver } | undefined {
    const row = this.deps.db
      .prepare<
        [string | null, string, string],
        {
          status: RunStatus;
          snapshot: string;
          model: string | null;
        }
      >(`
        SELECT r.status, r.snapshot_json snapshot,
               (SELECT json_extract(m.value, '$.modelId') FROM json_each(r.projection_json, '$.modelProfiles') m
                ORDER BY (m.key IS ?) DESC LIMIT 1) model
        FROM runs r WHERE r.id=? AND r.session_id=?
      `)
      .get(profile, runId, sessionId);
    if (!row) return;
    const { continuationTarget, definition } = JSON.parse(row.snapshot) as RunSnapshot;
    const external = continuationTarget?.kind === 'external_acp' ? continuationTarget : null;
    const primary = external && definition?.nodes.find((node) => node.id === external.nodeId);
    const roles = definition?.roles ?? [];
    const role =
      primary?.type === 'agent'
        ? roles.find((candidate) => candidate.id === primary.roleId)
        : !continuationTarget && roles.length === 1
          ? roles[0]
          : undefined;
    const agentId = external?.key ?? role?.externalAgentId;
    if (!agentId) return { status: row.status, model: row.model, driver: { kind: 'corral' } };
    const knownPreset =
      external?.externalAgentPreset ??
      this.deps.db
        .prepare<[string]>(
          "SELECT json_extract(agent_json, '$.preset') FROM external_agents WHERE agent_id=?",
        )
        .pluck()
        .get(agentId);
    const preset = AgentPreset.safeParse(knownPreset);
    return {
      status: row.status,
      model: role?.externalAgentConfig?.model.value ?? null,
      driver: { kind: 'acp', preset: preset.success ? preset.data : null },
    };
  }

  private read(row: Row | undefined): StoredBlockInput | null {
    if (!row) return null;
    try {
      const input = PrBlockInput.safeParse(JSON.parse(row.input_json));
      return input.success
        ? {
            runId: row.run_id,
            endTree: row.end_tree,
            input: input.data,
            inputHash: row.input_hash,
            recordedAt: row.recorded_at,
          }
        : null;
    } catch {
      return null;
    }
  }

  private finishedAt(runId: string): string | null {
    const row = this.deps.db
      .prepare<[string], { at: string | null }>(
        "SELECT max(json_extract(event_json,'$.recordedAt')) AS at FROM run_events WHERE run_id=?",
      )
      .get(runId);
    return row?.at ?? null;
  }

  private counts(
    runId: string,
  ): Pick<PrHowItRan, 'toolCalls' | 'permissionAnswers' | 'waitedOnPerson'> {
    const grouped = (type: string, basis: string, mode: string) =>
      this.deps.db
        .prepare<
          [string, string, string, string],
          { basis: string | null; mode: string | null; count: number }
        >(
          `SELECT json_extract(event_json, ?) AS basis, json_extract(event_json, ?) AS mode, count(*) AS count
           FROM run_events WHERE run_id=? AND type=? GROUP BY 1, 2 ORDER BY 1, 2`,
        )
        .all(basis, mode, runId, type)
        .flatMap((row) =>
          row.basis ? [{ basis: row.basis, mode: row.mode, count: row.count }] : [],
        );
    const waited = this.deps.db
      .prepare<[string], { count: number }>(
        "SELECT count(*) AS count FROM run_events WHERE run_id=? AND type IN ('approval.requested','user_input.requested')",
      )
      .get(runId);
    return {
      toolCalls: grouped(
        'tool.authorized',
        '$.payload.basis.kind',
        '$.payload.basis.mode',
      ) as PrHowItRan['toolCalls'],
      permissionAnswers: grouped(
        'external.permission_answered',
        '$.payload.basis',
        '$.payload.mode',
      ) as PrHowItRan['permissionAnswers'],
      waitedOnPerson: waited?.count ?? 0,
    };
  }
}

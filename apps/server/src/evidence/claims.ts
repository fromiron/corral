import { basename, win32 } from 'node:path';
import {
  type ClaimCiteOutcome,
  type ClaimKind,
  type ClaimStatus,
  CommandReport,
  ReportClaimsArgs,
  ResourcePath,
  type RunClaim,
  type RunClaimCite,
  type RunClaims,
  type RunResultBundle,
} from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { type Db, SqliteEvidenceStore } from '@corral/storage-sqlite';
import { parseJson } from '../proof-brief/fences.ts';

interface ClaimInputs {
  db: Db;
  sessionId: string;
  runId: string;
  projection: RunProjection;
  endTree: string | null;
  changes: RunResultBundle['changes'];
  ownerUnconfirmed: boolean;
}

interface CommandEvidence {
  beforeTree: string;
  afterTree: string | null;
  command: string | null;
  executable: string;
  report: string | null;
}

interface CheckEvidence {
  id: string;
  name: string;
  commandId: string;
  configRevision: number;
  tree: string;
  state: string | null;
  verdict: string | null;
  cleanupConfirmed: number | null;
  targetUnchanged: number | null;
  output: string | null;
}

type ClaimCite = ReportClaimsArgs['claims'][number]['cites'][number];
type CiteEvidence = Pick<RunClaimCite, 'outcome' | 'evidenceId' | 'evidenceName'> & {
  output?: string | null;
};

const checkFields = `v.id, json_extract(v.command_json,'$.name') name, v.command_id commandId,
  json_extract(v.report_json,'$.configRevision') configRevision, v.tree,
  json_extract(v.report_json,'$.state') state, json_extract(v.report_json,'$.verdict') verdict,
  json_extract(v.report_json,'$.cleanupConfirmed') cleanupConfirmed,
  json_extract(v.report_json,'$.targetUnchanged') targetUnchanged,
  json_extract(v.report_json,'$.output.text') output`;

const lookupCommand = ({ db, sessionId, runId }: ClaimInputs, id: string) =>
  db
    .prepare<[string, string, string], CommandEvidence>(
      `SELECT before_tree beforeTree, after_tree afterTree,
        json_extract(plan_json,'$.command') command, json_extract(plan_json,'$.executable') executable,
        report_json report FROM command_operations WHERE id=? AND session_id=? AND run_id=?`,
    )
    .get(id, sessionId, runId);

const lookupCheck = ({ db, sessionId, runId }: ClaimInputs, id: string) =>
  db
    .prepare<[string, string, string], CheckEvidence>(
      `SELECT ${checkFields} FROM verifications v WHERE v.id=? AND v.session_id=? AND json_extract(v.report_json,'$.owner.base') IS NOT 1
        AND json_extract(v.report_json,'$.owner.kind') IS NOT 'direct_snapshot'
        AND (json_extract(v.report_json,'$.owner.kind')='manual' OR
          json_extract(v.report_json,'$.owner.runId')=?)`,
    )
    .get(id, sessionId, runId);

function replacementCheck({ db, sessionId, runId, endTree }: ClaimInputs, original: CheckEvidence) {
  return db
    .prepare<
      {
        sessionId: string;
        runId: string;
        endTree: string | null;
        commandId: string;
        revision: number;
      },
      CheckEvidence
    >(
      `SELECT ${checkFields} FROM verifications v WHERE v.session_id=@sessionId AND v.tree=@endTree
        AND json_extract(v.report_json,'$.owner.kind') IS NOT 'direct_snapshot'
        AND v.command_id=@commandId AND json_extract(v.report_json,'$.configRevision')=@revision
        AND json_extract(v.report_json,'$.state')='completed'
        AND json_extract(v.report_json,'$.verdict') IN ('pass','fail')
        AND json_extract(v.report_json,'$.cleanupConfirmed')=1
        AND json_extract(v.report_json,'$.targetUnchanged')=1
        AND (json_extract(v.report_json,'$.owner.kind')='manual' OR EXISTS (
          SELECT 1 FROM background_checks q WHERE q.verification_id=v.id AND q.session_id=@sessionId
            AND q.run_id=@runId AND q.tree=@endTree AND q.command_id=@commandId
            AND q.config_revision=@revision AND q.state='done'))
        ORDER BY v.rowid DESC LIMIT 1`,
    )
    .get({
      sessionId,
      runId,
      endTree,
      commandId: original.commandId,
      revision: original.configRevision,
    });
}

function pendingCheck(
  { db, sessionId, runId, endTree }: ClaimInputs,
  { commandId, configRevision }: CheckEvidence,
) {
  return db
    .prepare(
      `SELECT 1 FROM background_checks WHERE session_id=? AND run_id=? AND tree=?
        AND command_id=? AND config_revision=? AND state IN ('waiting','running') LIMIT 1`,
    )
    .get(sessionId, runId, endTree, commandId, configRevision);
}

function claimStatus(cites: RunClaimCite[]): ClaimStatus {
  if (cites.some(({ outcome }) => outcome === 'fail_end')) return 'contradicted';
  if (cites.some(({ outcome }) => outcome === 'pass_end')) return 'backed';
  if (cites.some(({ outcome }) => ['no_verdict', 'pending', 'no_end'].includes(outcome)))
    return 'not_checkable';
  return 'unbacked';
}

function commandEvidence(
  ref: string,
  command: CommandEvidence,
  endTree: string | null,
): CiteEvidence {
  const program = command.command
    ?.trim()
    .split(/\s+/)
    .find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
  const evidenceName = win32.basename(basename(program ?? command.executable));
  const parsed = CommandReport.safeParse(parseJson(command.report ?? ''));
  const report = parsed.data;
  let outcome: ClaimCiteOutcome;
  if (!endTree) outcome = 'no_end';
  else if (
    !command.afterTree ||
    !report?.cleanupConfirmed ||
    report.exitCode === null ||
    report.timedOut ||
    report.signal ||
    (report.state !== 'completed' && report.state !== 'failed')
  )
    outcome = 'no_verdict';
  else if (command.afterTree !== endTree) outcome = 'earlier_snapshot';
  else if (report.exitCode !== 0) outcome = 'fail_end';
  else outcome = command.beforeTree === endTree ? 'pass_end' : 'earlier_snapshot';
  return { outcome, evidenceId: ref, evidenceName, output: report?.output?.text };
}

function checkVerdict(check: CheckEvidence, endTree: string | null): ClaimCiteOutcome {
  if (!endTree) return 'no_end';
  if (check.tree !== endTree) return 'earlier_snapshot';
  if (check.state !== 'completed' || !check.cleanupConfirmed || !check.targetUnchanged)
    return 'no_verdict';
  if (check.verdict === 'pass') return 'pass_end';
  return check.verdict === 'fail' ? 'fail_end' : 'no_verdict';
}

function checkEvidence(inputs: ClaimInputs, original: CheckEvidence): CiteEvidence {
  const originalVerdict = checkVerdict(original, inputs.endTree);
  if (originalVerdict === 'pass_end' || originalVerdict === 'fail_end' || !inputs.endTree)
    return {
      outcome: originalVerdict,
      evidenceId: original.id,
      evidenceName: original.name,
      output: original.output,
    };
  const replacement = replacementCheck(inputs, original);
  if (replacement)
    return {
      outcome: checkVerdict(replacement, inputs.endTree),
      evidenceId: replacement.id,
      evidenceName: replacement.name,
      output: replacement.output,
    };
  return {
    outcome: pendingCheck(inputs, original) ? 'pending' : originalVerdict,
    evidenceId: original.id,
    evidenceName: original.name,
    output: original.output,
  };
}

function citeEvidence(
  inputs: ClaimInputs,
  reads: ReadonlySet<string>,
  kind: ClaimKind,
  ref: string,
): CiteEvidence {
  const command = lookupCommand(inputs, ref);
  const acceptsCheck = kind !== 'files' && kind !== 'other';
  if (command) {
    const evidence = commandEvidence(ref, command, inputs.endTree);
    return acceptsCheck ? evidence : { ...evidence, outcome: 'wrong_kind' };
  }
  const check = lookupCheck(inputs, ref);
  if (check)
    return acceptsCheck
      ? checkEvidence(inputs, check)
      : { outcome: 'wrong_kind', evidenceId: ref, evidenceName: check.name, output: check.output };
  const { changes } = inputs;
  const changed = changes.kind === 'snapshot' && changes.files.some((file) => file.path === ref);
  const read = reads.has(ref);
  if (
    !changed &&
    !read &&
    (/^(?:command_|verify_)[a-f0-9]{32}$/.test(ref) || !ResourcePath.safeParse(ref).success)
  )
    return { outcome: 'not_found', evidenceId: null };
  if (kind !== 'files')
    return { outcome: changed || read ? 'wrong_kind' : 'not_found', evidenceId: null };
  const evidence = changed || read ? { evidenceId: ref, evidenceName: ref } : { evidenceId: null };
  if (changes.kind !== 'snapshot' || changes.partial?.length || inputs.ownerUnconfirmed)
    return { ...evidence, outcome: 'no_end' };
  return { ...evidence, outcome: changed ? 'pass_end' : read ? 'no_verdict' : 'fail_end' };
}

function citeView(
  inputs: ClaimInputs,
  reads: ReadonlySet<string>,
  kind: ClaimKind,
  { ref, lines }: ClaimCite,
): RunClaimCite {
  const { output, ...evidence } = citeEvidence(inputs, reads, kind, ref);
  const lineCount = output?.replace(/\n$/, '').split('\n').length ?? 0;
  return {
    ref,
    ...evidence,
    lines: lines ?? null,
    linesValid: lines && output != null ? output.length > 0 && lines.to <= lineCount : null,
  };
}

export function checkClaims(inputs: ClaimInputs): RunClaims {
  const { db, runId, projection } = inputs;
  const lastCalls = new Map<string, RunProjection['toolCalls'][string]>();
  for (const call of Object.values(projection.toolCalls)) {
    if (call.name !== 'report_claims' || call.phase !== 'finished' || call.reason !== null)
      continue;
    const previous = lastCalls.get(call.executionId);
    if (!previous || (call.completedSeq ?? 0) >= (previous.completedSeq ?? 0))
      lastCalls.set(call.executionId, call);
  }
  if (!lastCalls.size)
    return { claimReport: projection.claimReportOffered ? 'missing' : 'not_offered', claims: [] };

  const store = new SqliteEvidenceStore(db);
  const reads = new Set(store.reads(runId).map(({ path }) => path));
  const claims: RunClaim[] = [];
  let unreadable = false;
  for (const { executionId, toolCallId } of lastCalls.values()) {
    const stored = store.toolArgs(runId, toolCallId);
    const args = ReportClaimsArgs.safeParse(parseJson(stored?.json ?? ''));
    if (!args.success || stored?.truncated) {
      unreadable = true;
      continue;
    }
    for (const [index, claim] of args.data.claims.entries()) {
      const cites = claim.cites.map((cite) => citeView(inputs, reads, claim.kind, cite));
      claims.push({
        claimId: `${toolCallId}:${index + 1}`,
        executionId,
        toolCallId,
        kind: claim.kind,
        text: claim.text,
        status: claimStatus(cites),
        cites,
      });
    }
  }
  return { claimReport: unreadable ? 'unavailable' : 'present', claims };
}

import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import {
  CheckRegistrationCandidate,
  type CommandExecution,
  canonicalJson,
  type EvidenceCommand,
  OBSERVED_COMMAND_LIMITS,
  ObservedCommandAttempt,
  type ObservedRunCommand,
  ResourcePath,
  type RunResultBundle,
  ShellId,
} from '@corral/contracts';
import { type RunProjection, redactCredentials, redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { unsafeVerification, verificationScriptKind } from '../files/check-candidates.ts';
import type { RunEvidenceRow } from '../files/run-end-evidence.ts';

type Owner = Pick<CommandExecution, 'runId' | 'executionId' | 'attemptNo' | 'effectId'>;

export function commandOperationId({ runId, executionId, attemptNo, effectId }: Owner) {
  const identity = canonicalJson({ runId, executionId, attemptNo, effectId });
  return `command_${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
}

interface CommandRow {
  id: string;
  state: string;
  beforeTree: string;
  afterTree: string | null;
  createdAt: string;
  endedAt: string;
  executionId: string;
  effectId: string;
  command: string | null;
  secret: number;
  exitCode: number | null;
}

interface ObservationRow extends CommandRow {
  attemptNo: number;
  ownerRun: string;
  ownerSession: string;
  ownerHost: string;
  planSession: string;
  planHost: string;
  planId: string;
  refSession: string | null;
  worktreeId: string;
  workspaceKind: string;
  bindingId: string;
  rootIdentity: string;
  generation: number;
  tree: string | null;
  captureUnavailable: number;
  shell: string;
  mode: string | null;
  cwd: string;
  reportId: string;
  reportState: string;
  confirmed: number;
  signal: string | null;
  timedOut: number;
}

const observationFields = `
  json_extract(owner_json,'$.attemptNo') attemptNo,
  json_extract(owner_json,'$.runId') ownerRun,
  json_extract(owner_json,'$.sessionId') ownerSession,
  json_extract(owner_json,'$.hostId') ownerHost,
  json_extract(plan_json,'$.sessionId') planSession,
  json_extract(plan_json,'$.hostId') planHost,
  json_extract(plan_json,'$.operationId') planId,
  json_extract(plan_json,'$.workspaceRef.sessionId') refSession,
  json_extract(plan_json,'$.worktreeId') worktreeId,
  json_extract(plan_json,'$.workspaceKind') workspaceKind,
  json_extract(plan_json,'$.workspaceBindingId') bindingId,
  json_extract(plan_json,'$.rootIdentity') rootIdentity,
  json_extract(plan_json,'$.copyGeneration') generation,
  json_extract(plan_json,'$.tree') tree,
  json_type(plan_json,'$.restorePointUnavailable') IS NOT NULL captureUnavailable,
  json_extract(plan_json,'$.shellId') shell,
  json_extract(plan_json,'$.mode') mode,
  json_extract(plan_json,'$.cwd') cwd,
  json_extract(report_json,'$.operationId') reportId,
  json_extract(report_json,'$.state') reportState,
  json_extract(report_json,'$.cleanupConfirmed') confirmed,
  json_extract(report_json,'$.signal') signal,
  json_extract(report_json,'$.timedOut') timedOut`;

const evidenceFields = `
  json_extract(plan_json,'$.executable') executable,
  CASE WHEN json_type(owner_json,'$.directChanges')='array'
    THEN json_array_length(owner_json,'$.directChanges') END directCount`;

function commandRows<T extends CommandRow>(
  db: Db,
  sessionId: string,
  runId: string,
  fields: string,
) {
  return db
    .prepare<[string, string], T>(`
    SELECT id,state,before_tree beforeTree,after_tree afterTree,created_at createdAt,updated_at endedAt,
      json_extract(owner_json,'$.executionId') executionId,
      json_extract(owner_json,'$.effectId') effectId,
      json_extract(plan_json,'$.command') command,
      json_type(plan_json,'$.requiredSecretEnvVars') IS NOT NULL secret,
      json_extract(report_json,'$.exitCode') exitCode, ${fields}
    FROM command_operations
    WHERE session_id=? AND run_id=? AND json_valid(owner_json) AND json_valid(plan_json)
      AND (report_json IS NULL OR json_valid(report_json))
    ORDER BY created_at DESC, rowid DESC`)
    .iterate(sessionId, runId);
}

function elapsed(row: CommandRow) {
  if (row.state === 'running' || row.state === 'uncertain') return null;
  const ms = Date.parse(row.endedAt) - Date.parse(row.createdAt);
  return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
}

function commandAction(program: string, words: string[]) {
  const prefix = words.slice(0, 3).join(' ');
  const verbs =
    program === 'git'
      ? /^(?:status|log|branch|diff|show|add|commit|push|pull|fetch|ls-remote|rev-parse|switch|worktree|remote|config)\b(?= |$)/
      : program === 'gh'
        ? /^(?:pr (?:list|view|create|checks|status)|repo view|auth status)\b(?= |$)/
        : ['pnpm', 'npm', 'yarn', 'bun'].includes(program)
          ? /^(?:(?:run |exec )?(?:test|build|lint|format|typecheck|vitest(?: run)?|biome(?: check| format)?|tsc|install|dev))(?= |$)/
          : null;
  return verbs?.exec(prefix)?.[0];
}

export async function evidenceCommands(
  db: Db,
  sessionId: string,
  runId: string,
  changedFiles: (before: string, after: string) => Promise<number | null>,
): Promise<EvidenceCommand[]> {
  type Row = CommandRow & { executable: string; directCount: number | null };
  const rows = [...commandRows<Row>(db, sessionId, runId, evidenceFields)].reverse();
  return Promise.all(
    rows.map(async (row) => {
      const words = row.command?.trim().split(/\s+/) ?? [];
      const start = words.findIndex((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
      const program = basename(words[start] ?? row.executable);
      const action =
        !row.secret && start !== -1 ? commandAction(program, words.slice(start + 1)) : undefined;
      return {
        operationId: row.id,
        program,
        ...(action ? { action } : {}),
        exitCode: row.exitCode,
        durationMs: elapsed(row),
        changedFiles:
          !row.beforeTree || !row.afterTree || row.state === 'uncertain' || row.state === 'running'
            ? null
            : (row.directCount ?? (await changedFiles(row.beforeTree, row.afterTree))),
        executionId: row.executionId,
        effectId: row.effectId,
      };
    }),
  );
}

type Kind = ObservedRunCommand['kind'];
function invocation(argv: string[]): { kind: Kind; name: string; parts: number } | null {
  const [program, action, script] = argv;
  if (program && ['pnpm', 'npm', 'yarn', 'bun'].includes(program)) {
    const name = action === 'run' ? script : action;
    const kind = name && verificationScriptKind(name);
    if (kind && name && (program !== 'npm' || action === 'run' || name === 'test'))
      return { kind, name, parts: action === 'run' ? 3 : 2 };
    const runner = action === 'exec' ? 2 : 1;
    if (argv[runner] === 'vitest' || argv[runner] === 'jest') return invocation(argv.slice(runner));
  }
  if (program === 'cargo' && (action === 'test' || action === 'check'))
    return { kind: action, name: action, parts: 2 };
  if (
    (program === 'node' && action === '--test') ||
    (program === 'go' && action === 'test') ||
    (program === 'vitest' && (action === 'run' || action === '--run'))
  )
    return { kind: 'test', name: 'test', parts: 2 };
  if (program === 'jest' || program === 'pytest') return { kind: 'test', name: 'test', parts: 1 };
  return null;
}

const credentialOption =
  /(?:^|\s)(?:--?[^\s=]*(?:auth|token|secret|pass|pwd|credential|key|cookie|bearer|header|login|session|user|cert|jwt|env)|-[pHu])/i;
const literal = /^[\p{L}\p{N} ._:=,/+@-]+$/u;
function describe(row: ObservationRow) {
  const source = row.command;
  if (
    typeof source !== 'string' ||
    !source ||
    source.length > 32000 ||
    row.secret ||
    !literal.test(source) ||
    unsafeVerification.test(source) ||
    credentialOption.test(source) ||
    source.includes(':/') ||
    redactCredentials(source) !== source
  )
    return null;
  const words = source.trim().split(/ +/);
  const start = words.findIndex(
    (word) => !/^(?:CI=(?:1|true)|NODE_ENV=test|FORCE_COLOR=[01])$/.test(word),
  );
  if (start < 0 || words.slice(start).some((word) => word.includes('=') && !word.startsWith('--')))
    return null;
  const verification = invocation(words.slice(start));
  if (!verification) return null;
  const portable = redactPortableText(source);
  const display =
    portable.length > OBSERVED_COMMAND_LIMITS.display
      ? `${portable.slice(0, OBSERVED_COMMAND_LIMITS.display - 1)}…`
      : portable;
  const cwd =
    row.cwd === '.' ||
    (ResourcePath.safeParse(row.cwd).success &&
      !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(row.cwd) &&
      redactPortableText(row.cwd) === row.cwd)
      ? row.cwd
      : null;
  const candidate =
    cwd === '.' &&
    display === source &&
    start === 0 &&
    words.length === verification.parts &&
    source === words.join(' ')
      ? CheckRegistrationCandidate.safeParse({ name: verification.name, argv: words }).data
      : undefined;
  return {
    display,
    cwd,
    kind: verification.kind,
    ...(candidate ? { registrationCandidate: candidate } : {}),
  };
}

const tree = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
function snapshotFacts(
  row: ObservationRow,
  target: RunResultBundle['target'],
  evidence: RunEvidenceRow | undefined,
  end: string | null,
) {
  const direct = evidence?.source === 'direct';
  const compatible =
    target &&
    evidence &&
    target.sessionId === evidence.session_id &&
    target.projectId === evidence.project_id &&
    target.bindingId === row.bindingId &&
    (direct
      ? 'kind' in target &&
        target.identity === evidence.original_id &&
        row.workspaceKind === 'project_folder' &&
        row.rootIdentity === evidence.original_id &&
        row.generation === 0
      : (evidence.source === 'worktree' || evidence.source === 'pr_review') &&
        'copyGeneration' in target &&
        row.workspaceKind === 'worktree' &&
        row.rootIdentity === evidence.copy_identity &&
        row.generation === target.copyGeneration);
  const after = row.afterTree;
  if (!compatible || row.confirmed !== 1 || row.captureUnavailable || !after || !tree.test(after))
    return { changedDuring: null, differsFromEnd: null };
  return {
    changedDuring:
      tree.test(row.beforeTree) &&
      row.beforeTree.length === after.length &&
      (!row.tree || row.tree === row.beforeTree)
        ? row.beforeTree !== after
        : null,
    differsFromEnd:
      !direct &&
      evidence.owner_unconfirmed === 0 &&
      evidence.end_confirmed === 1 &&
      end &&
      end === evidence.end_tree &&
      end.length === after.length
        ? after !== end
        : null,
  };
}

function ownsCommand(
  row: ObservationRow,
  sessionId: string,
  projection: RunProjection,
  calls: Map<string, string>,
) {
  const execution = projection.executions[row.executionId];
  const effect = projection.effects[row.effectId];
  return (
    row.ownerRun === projection.runId &&
    row.ownerSession === sessionId &&
    row.planSession === sessionId &&
    row.ownerHost === row.planHost &&
    row.worktreeId === `worktree_${sessionId}` &&
    (row.refSession === null || row.refSession === sessionId) &&
    row.id === row.planId &&
    row.id === row.reportId &&
    row.state === row.reportState &&
    execution?.executionId === row.executionId &&
    execution.attemptNo === row.attemptNo &&
    (!execution.workspaceRef || execution.workspaceRef.sessionId === sessionId) &&
    effect?.effectId === row.effectId &&
    effect.kind === 'tool' &&
    effect.scope === row.executionId &&
    effect.epoch === row.attemptNo &&
    effect.status === 'settled' &&
    calls.get(row.effectId) === row.executionId &&
    row.id ===
      commandOperationId({
        runId: projection.runId,
        executionId: row.executionId,
        attemptNo: row.attemptNo,
        effectId: row.effectId,
      })
  );
}

export function observedCommands(
  db: Db,
  sessionId: string,
  projection: RunProjection,
  evidence: RunEvidenceRow | undefined,
  target: RunResultBundle['target'],
  end: string | null,
): Pick<RunResultBundle, 'observedCommands' | 'observedCommandsTruncated'> {
  const calls = new Map<string, string>();
  for (const call of Object.values(projection.toolCalls)) {
    if (
      call.effectId &&
      call.name === 'run_command' &&
      (call.phase === 'finished' || call.phase === 'failed')
    )
      calls.set(call.effectId, call.executionId);
  }
  if (!calls.size) return {};
  const groups = new Map<string, ObservedRunCommand>();
  let truncated = false;
  for (const row of commandRows<ObservationRow>(
    db,
    sessionId,
    projection.runId,
    observationFields,
  )) {
    if (
      row.state === 'running' ||
      row.state === 'uncertain' ||
      (row.mode !== null && row.mode !== 'foreground') ||
      !ShellId.safeParse(row.shell).success ||
      ((row.exitCode === null || row.exitCode < 0) && !row.signal && row.timedOut !== 1) ||
      !ownsCommand(row, sessionId, projection, calls)
    )
      continue;
    const description = describe(row);
    if (!description) continue;
    const attempt = ObservedCommandAttempt.safeParse({
      operationId: row.id,
      outcome: row.timedOut
        ? 'timed_out'
        : row.state === 'cancelled'
          ? 'cancelled'
          : row.signal
            ? 'signalled'
            : 'exited',
      exitCode: row.exitCode,
      signal: row.signal,
      durationMs: elapsed(row),
      endedAt: row.endedAt,
      ...snapshotFacts(row, target, evidence, end),
    }).data;
    if (!attempt) continue;
    const key = JSON.stringify([
      row.command,
      row.cwd,
      row.shell,
      row.bindingId,
      row.rootIdentity,
      row.generation,
      row.executionId,
      row.attemptNo,
    ]);
    const current = groups.get(key);
    if (current) {
      if (current.earlier.length < OBSERVED_COMMAND_LIMITS.earlier) current.earlier.push(attempt);
      else {
        current.truncated = true;
        delete current.registrationCandidate;
      }
    } else if (groups.size < OBSERVED_COMMAND_LIMITS.groups) {
      groups.set(key, { ...attempt, ...description, earlier: [], truncated: false });
    } else truncated = true;
  }
  return groups.size
    ? {
        observedCommands: [...groups.values()],
        ...(truncated ? { observedCommandsTruncated: true } : {}),
      }
    : {};
}

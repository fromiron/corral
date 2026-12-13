import {
  ContentHash,
  type CreateProposal,
  canonicalJson,
  type ExperienceCandidate,
  Identifier,
  RegisteredCheck,
  WorkspaceRef,
} from '@corral/contracts';
import { redactPortableText } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { hashValue } from '../repo-config/content.ts';
import { missing } from '../repo-config/routes.ts';

type Observation = ExperienceCandidate['evidence'][number];
type Check = {
  sessionId: string;
  runId: string;
  verificationId: string;
  command: string;
  fingerprint: string;
  revision: number;
  generation: number;
  ownerKind: 'execution' | 'background';
  runCopyIdentity: string | null;
  checkWorkspace: string | null;
  checkGeneration: number | null;
  checkCopyIdentity: string | null;
  state: 'passed' | 'failed';
  started: string;
  ended: string;
};
type Binding = { id: string; root: string };
type Source = Extract<CreateProposal['source'], { kind: 'experience' }>;

const checks = `SELECT s.id sessionId, r.id runId, v.id verificationId, v.command_json command,
  json_extract(v.report_json,'$.fingerprint') fingerprint,
  json_extract(v.report_json,'$.configRevision') revision,
  coalesce(json_extract(t.target_json,'$.copyGeneration'),0) generation,
  json_extract(v.report_json,'$.owner.kind') ownerKind,
  t.copy_identity runCopyIdentity,
  ct.workspace_json checkWorkspace,
  ct.generation checkGeneration,
  ct.copy_identity checkCopyIdentity,
  v.state, v.started_at started, v.ended_at ended
  FROM work_sessions s JOIN verifications v ON v.session_id=s.id
  JOIN runs r ON r.id=json_extract(v.report_json,'$.owner.runId')
    AND r.session_id=s.id AND r.project_id=s.project_id
  JOIN result_run_targets t ON t.run_id=r.id AND t.session_id=s.id AND t.project_id=s.project_id
  LEFT JOIN result_check_targets ct ON ct.verification_id=v.id AND ct.run_id=r.id
  WHERE s.project_id=@projectId AND t.original_id=@identity
    AND t.owner_unconfirmed=0
    AND json_extract(t.target_json,'$.bindingId')=@bindingId
    AND json_extract(t.target_json,'$.sessionId')=s.id
    AND json_extract(t.target_json,'$.projectId')=s.project_id
    AND json_extract(v.report_json,'$.owner.kind') IN ('execution','background')
    AND json_extract(v.report_json,'$.sessionId')=s.id
    AND json_extract(v.report_json,'$.verificationId')=v.id
    AND json_extract(v.report_json,'$.commandId')=v.command_id
    AND json_extract(v.command_json,'$.id')=v.command_id
    AND json_extract(v.report_json,'$.state')='completed'
    AND json_extract(v.report_json,'$.cleanupConfirmed')=1
    AND v.ended_at IS NOT NULL AND v.state IN ('passed','failed')
    AND json_extract(v.report_json,'$.verdict')=CASE v.state WHEN 'passed' THEN 'pass' ELSE 'fail' END
  ORDER BY v.started_at,v.rowid`;

const programs = `SELECT json_extract(plan_json,'$.executable') program FROM command_operations
  WHERE session_id=@sessionId AND run_id IN (@failure,@recovery)
    AND json_extract(plan_json,'$.workspaceBindingId')=@bindingId
    AND state='completed' AND json_extract(report_json,'$.cleanupConfirmed')=1
    AND created_at>=@after AND updated_at<=@before
  UNION SELECT json_extract(command_json,'$.argv[0]') FROM verifications
  WHERE session_id=@sessionId AND json_extract(report_json,'$.owner.runId') IN (@failure,@recovery)
    AND id NOT IN (@failedCheck,@passedCheck) AND state IN ('passed','failed') AND started_at>=@after AND ended_at<=@before`;

function programNames(values: string[]) {
  const known =
    /^(?:node|npm|pnpm|yarn|bun|deno|npx|tsc|vitest|jest|biome|eslint|git|make|cargo|go|python3?|pytest|pip|uv|gradle|mvn|dotnet)(?:\.exe)?$/i;
  return [
    ...new Set(
      values
        .map((value) => value?.split(/[\\/]/).at(-1) ?? '')
        .filter((value) => known.test(value)),
    ),
  ].sort();
}

function safe(value: string) {
  return (
    !/(?:sk-|rt-|bearer\b|github_pat_|gh[pousr]_|npm_|pypi-|glpat-|xox[baprs]-|(?:akia|asia|aida|aroa|anpa)[0-9a-z]{12,}|aiza[0-9a-z_-]{16}|ya29\.|eyj[a-z0-9_-]{8,}|[a-z]+_[a-z0-9]{16,}|[a-z0-9]{24,})/i.test(
      value,
    ) &&
    !/\b[A-Z0-9]{16,}\b/.test(value) &&
    redactPortableText(value) === value
  );
}

function safeCommandId(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$/.test(value) && safe(value);
}

function safeLabel(value: string) {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 48 &&
    !trimmed.includes('--') &&
    !/\b(?:ignore|disregard|override|forget|bypass|execute|system|prompt|instructions?)\b/i.test(
      trimmed,
    ) &&
    safe(trimmed) &&
    /^[\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+){0,1}$/u.test(trimmed)
  );
}

function workspaceKeyOf(check: Check): string | null {
  const sessionPaddock = canonicalJson({ kind: 'session_paddock', sessionId: check.sessionId });
  if (check.ownerKind === 'background') return sessionPaddock;
  if (
    check.runCopyIdentity === null ||
    check.checkWorkspace === null ||
    check.checkGeneration === null ||
    check.checkCopyIdentity === null ||
    check.checkGeneration !== check.generation ||
    check.checkCopyIdentity !== check.runCopyIdentity
  )
    return null;
  try {
    const parsed = WorkspaceRef.safeParse(JSON.parse(check.checkWorkspace));
    if (!parsed.success) return null;
    const ref = parsed.data;
    if (ref.kind === 'session_paddock' && ref.sessionId !== check.sessionId) return null;
    if (ref.kind === 'run_arm_paddock' && ref.runId !== check.runId) return null;
    return canonicalJson(ref);
  } catch {
    return null;
  }
}

export class ProjectExperience {
  private readonly db: Db;
  private readonly identity: (root: string) => string;
  private readonly now: () => string;
  constructor(db: Db, identity: (root: string) => string, now: () => string) {
    this.db = db;
    this.identity = identity;
    this.now = now;
  }

  listExperienceCandidates(projectId: string, includeDismissed = false): ExperienceCandidate[] {
    const binding = this.db
      .prepare<[string], Binding>(`SELECT b.id,b.root_path root FROM workspace_bindings b
      JOIN projects p ON p.id=b.project_id WHERE p.id=? AND p.deleted_at IS NULL`)
      .get(projectId);
    if (!binding) return [];
    let identity: string;
    try {
      identity = this.identity(binding.root);
    } catch {
      return [];
    }
    const scope = { projectId, bindingId: binding.id, identity };
    const dismissed = new Set(
      this.db
        .prepare<[string], string>(
          "SELECT candidate_id FROM experience_candidate_states WHERE project_id=? AND status='dismissed'",
        )
        .pluck()
        .all(projectId),
    );
    const groups = new Map<string, ExperienceCandidate>();
    const pending = new Map<
      string,
      { candidate: ExperienceCandidate; observation: Observation; ended: string }
    >();
    const intervening = this.db.prepare<[Record<string, string>], string>(programs).pluck();
    for (const check of this.db.prepare<[typeof scope], Check>(checks).iterate(scope)) {
      const { sessionId, runId, verificationId, fingerprint, revision, generation } = check;
      if (
        !ContentHash.safeParse(fingerprint).success ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        ![sessionId, runId, verificationId].every((id) => Identifier.safeParse(id).success)
      )
        continue;
      const workspaceKey = workspaceKeyOf(check);
      if (!workspaceKey) continue;
      const parsed = RegisteredCheck.safeParse(JSON.parse(check.command));
      if (!parsed.success) continue;
      const command = parsed.data;
      const candidateId = `experience_${hashValue({ scope, command, revision, fingerprint })}`;
      if (!includeDismissed && dismissed.has(candidateId)) continue;
      const copyKey =
        check.ownerKind === 'background' ? check.runCopyIdentity : check.checkCopyIdentity;
      const key = JSON.stringify([candidateId, sessionId, generation, workspaceKey, copyKey]);
      const ref = { runId, verificationId };
      if (check.state === 'failed') {
        let candidate = groups.get(candidateId);
        if (!candidate) {
          const commandId = safeCommandId(command.id)
            ? command.id
            : `check_${hashValue(command.id).slice(0, 10)}`;
          const name = safeLabel(command.name) ? command.name.trim() : commandId.slice(0, 80);
          candidate = {
            candidateId,
            commandId,
            name,
            recoveryCount: 0,
            disconfirmCount: 0,
            dismissed: dismissed.has(candidateId),
            evidence: [],
          };
          groups.set(candidateId, candidate);
        }
        const observation: Observation = { sessionId, failure: ref, recovery: null, programs: [] };
        candidate.evidence.push(observation);
        candidate.disconfirmCount++;
        pending.set(key, { candidate, observation, ended: check.ended });
      } else {
        const prior = pending.get(key);
        if (!prior || prior.ended >= check.started) continue;
        pending.delete(key);
        const { candidate, observation } = prior;
        observation.recovery = ref;
        observation.programs = programNames(
          intervening.all({
            sessionId,
            bindingId: binding.id,
            failure: observation.failure.runId,
            recovery: runId,
            failedCheck: observation.failure.verificationId,
            passedCheck: verificationId,
            after: prior.ended,
            before: check.started,
          }),
        );
        candidate.recoveryCount++;
        candidate.disconfirmCount--;
      }
    }
    return [...groups.values()].filter(
      (candidate) =>
        new Set(candidate.evidence.filter((e) => e.recovery).map((e) => e.sessionId)).size >= 2,
    );
  }

  private setDismissed(projectId: string, candidateId: string, dismissed: boolean) {
    const candidate = this.listExperienceCandidates(projectId, true).find(
      (c) => c.candidateId === candidateId,
    );
    if (!candidate) throw missing('No such project experience');
    this.db
      .prepare(`INSERT INTO experience_candidate_states(project_id,candidate_id,status,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(project_id,candidate_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at`)
      .run(projectId, candidateId, dismissed ? 'dismissed' : 'active', this.now());
    return { ...candidate, dismissed };
  }
  dismissExperienceCandidate(projectId: string, candidateId: string) {
    return this.setDismissed(projectId, candidateId, true);
  }
  restoreExperienceCandidate(projectId: string, candidateId: string) {
    return this.setDismissed(projectId, candidateId, false);
  }

  requireActive(sessionId: string, source: Source) {
    const project = this.db
      .prepare<[string], string>('SELECT project_id FROM work_sessions WHERE id=?')
      .pluck()
      .get(sessionId);
    const candidate = project
      ? this.listExperienceCandidates(project).find((c) => c.candidateId === source.candidateId)
      : undefined;
    if (
      !candidate?.evidence.some(
        (e) => e.sessionId === sessionId && e.recovery?.runId === source.runId,
      )
    )
      throw missing('No active experience for this run');
    return candidate;
  }
  instruction(sessionId: string, source: Source) {
    const candidate = this.requireActive(sessionId, source);
    const names = programNames(candidate.evidence.flatMap((e) => e.programs));
    const { name, commandId, recoveryCount, disconfirmCount } = candidate;
    const label = name === commandId ? name : `${name} (${commandId})`;
    return [
      `If the registered check "${label}" fails, investigate and rerun it before reporting success.`,
      `Observed ${recoveryCount} recoveries and ${disconfirmCount} ${disconfirmCount === 1 ? 'failure' : 'failures'} without recovery.`,
      ...(names.length
        ? [
            `Programs observed between failure and success: ${names.join(', ')}. Their effect is unverified.`,
          ]
        : []),
      `Source session ${sessionId}, run ${source.runId}.`,
    ].join(' ');
  }
}

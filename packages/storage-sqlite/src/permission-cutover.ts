import { createHash } from 'node:crypto';
import {
  CommandPlan,
  canonicalJson,
  type MeetingState,
  PermissionMode,
  ResolvedPermissionMode,
  RunEvent,
  ToolAuthorized,
  type ToolGrantTarget,
} from '@corral/contracts';
import { z } from 'zod';
import type { Db } from './database.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const policyDefault: ResolvedPermissionMode = { mode: 'ask', source: 'builtin' };
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const oldGrant = z.union([
  z.strictObject({
    executionId: z.string(),
    toolCallId: z.string(),
    fingerprint: hash,
    approvalId: z.string(),
  }),
  z.strictObject({
    executionId: z.string(),
    toolCallId: z.string(),
    fingerprint: hash,
    mode: z.literal('accept_checks'),
    targetLease: z.string(),
    configRevision: z.number().optional(),
  }),
]);
type StoredEvent = { seq: number; type: string; event_json: string };

function comparisonDefaults(db: Db) {
  const byRun = new Map<string, ResolvedPermissionMode>();
  const children = db.prepare<
    [string, string],
    {
      side: number;
      profile: string;
      runId: string | null;
      snapshot: string | null;
      text: string | null;
    }
  >(`SELECT
    json_extract(s.comparison_origin_json,'$.side') side,
    json_extract(s.comparison_origin_json,'$.modelProfile') profile, r.id runId, r.snapshot_json snapshot,
    (SELECT json_extract(value,'$.text') FROM json_each(s.entries_json) WHERE json_extract(value,'$.commandId')=sc.command_id LIMIT 1) text
    FROM work_sessions s JOIN sub_session_commands sc ON sc.session_id=s.id
    LEFT JOIN commands c ON c.scope='*' AND c.command_id=sc.command_id
    LEFT JOIN runs r ON r.id=c.run_id
    WHERE s.parent_session_id=? AND json_extract(s.comparison_origin_json,'$.commandId')=? ORDER BY side`);
  const update = db.prepare('UPDATE comparison_commands SET permission_json=? WHERE command_id=?');
  for (const row of db
    .prepare<[], { command_id: string; parent_session_id: string; request_hash: string }>(
      'SELECT command_id,parent_session_id,request_hash FROM comparison_commands',
    )
    .all()) {
    const sides = children.all(row.parent_session_id, row.command_id);
    const admitted = sides.find((s) => s.snapshot);
    let permission = policyDefault;
    if (admitted?.snapshot && sides.length === 2) {
      const snapshot = JSON.parse(admitted.snapshot);
      const mode = PermissionMode.safeParse(snapshot.permissionMode);
      const prompt = admitted.text ?? snapshot.authoredRequest ?? snapshot.definition?.input?.brief;
      if (typeof prompt === 'string' && mode.success) {
        const request = {
          parentId: row.parent_session_id,
          commandId: row.command_id,
          prompt,
          modelProfiles: sides.map((s) => s.profile),
          mode: snapshot.mode,
        };
        if (digest(canonicalJson({ ...request, permissionMode: mode.data })) === row.request_hash)
          permission = { mode: mode.data, source: 'request' };
      }
    }
    update.run(canonicalJson(permission), row.command_id);
    for (const side of sides) if (side.runId) byRun.set(side.runId, permission);
  }
  return byRun;
}

function restoreGrant(
  db: Db,
  runId: string,
  raw: StoredEvent,
  evidence: RunEvent[],
  permission: ResolvedPermissionMode,
) {
  const event = JSON.parse(raw.event_json);
  if (event.runId !== runId || event.runSeq !== raw.seq) return null;
  const current = ToolAuthorized.safeParse(event);
  const prior = oldGrant.safeParse(event.payload);
  const recorded = current.data?.payload ?? prior.data;
  if (!recorded || event.executionId !== recorded.executionId) return null;
  const call = (payload: { executionId: string; toolCallId: string }) =>
    payload.executionId === recorded.executionId && payload.toolCallId === recorded.toolCallId;
  const request = evidence.find(
    (e) => e.type === 'tool.requested' && call(e.payload) && e.runSeq < raw.seq,
  );
  const allowed = evidence.find(
    (e) => e.type === 'tool.allowed' && call(e.payload) && e.runSeq < raw.seq,
  );
  const execution = evidence.find(
    (e) =>
      e.type === 'execution.created' &&
      e.payload.executionId === recorded.executionId &&
      e.runSeq < raw.seq,
  );
  const started = evidence.find((e) => e.type === 'tool.started' && call(e.payload));
  if (
    request?.type !== 'tool.requested' ||
    allowed?.type !== 'tool.allowed' ||
    execution?.type !== 'execution.created' ||
    started?.type !== 'tool.started'
  )
    return null;
  if (current.success) {
    const grant = current.data.payload;
    return grant.attemptNo === execution.payload.attemptNo &&
      grant.target.tool === request.payload.name
      ? raw.event_json
      : null;
  }
  if (!prior.success) return null;
  const grant = prior.data;
  const finished = evidence.find(
    (e) => e.type === 'tool.finished' && call(e.payload) && e.runSeq > started.runSeq,
  );
  if (
    finished?.type !== 'tool.finished' ||
    finished.payload.error ||
    !evidence.some(
      (e) =>
        e.type === 'effect.settled' &&
        e.payload.effectId === started.payload.effectId &&
        e.payload.outcome === 'succeeded',
    )
  )
    return null;
  const tool = request.payload.name,
    args = request.payload.validatedArgs;
  const admission = allowed.payload.permission;
  const withheld = z.strictObject({ hash, bytes: z.int().nonnegative() }).safeParse(args);
  const summarized = Object.values(args).some(
    (v) => v && typeof v === 'object' && 'sha256' in v && 'bytes' in v,
  );
  const argumentsHash =
    admission?.argumentsHash ??
    (withheld.success ? withheld.data.hash : summarized ? null : digest(canonicalJson(args)));
  if (!argumentsHash) return null;
  const target = { tool, argumentsHash };
  const payload = {
    executionId: grant.executionId,
    toolCallId: grant.toolCallId,
    attemptNo: execution.payload.attemptNo,
    fingerprint: grant.fingerprint,
  };
  let candidate: unknown;
  if ('approvalId' in grant) {
    const approved = evidence.find(
      (e) =>
        e.type === 'approval.requested' &&
        e.payload.approvalId === grant.approvalId &&
        e.runSeq < raw.seq,
    );
    if (
      approved?.type !== 'approval.requested' ||
      !approved.payload.tool ||
      (approved.payload.tool.grantFingerprint ?? approved.payload.tool.fingerprint) !==
        grant.fingerprint ||
      !evidence.some(
        (e) =>
          e.type === 'approval.resolved' &&
          e.payload.approvalId === grant.approvalId &&
          e.payload.decision === 'approve' &&
          e.payload.scope === 'run' &&
          e.runSeq < raw.seq,
      )
    )
      return null;
    let subject: Pick<ToolGrantTarget, 'kind' | 'id'> | undefined;
    if (tool === 'run_command') {
      const saved = db
        .prepare<[string, string, string, number], { plan_json: string }>(
          `SELECT plan_json FROM command_operations WHERE run_id=? AND json_extract(owner_json,'$.executionId')=? AND json_extract(owner_json,'$.effectId')=? AND json_extract(owner_json,'$.attemptNo')=?`,
        )
        .get(event.runId, grant.executionId, started.payload.effectId, execution.payload.attemptNo);
      const plan = saved && CommandPlan.safeParse(JSON.parse(saved.plan_json));
      if (plan?.success)
        subject =
          plan.data.copyGeneration === 0
            ? { kind: 'project_folder', id: plan.data.workspaceBindingId }
            : { kind: 'worktree', id: plan.data.worktreeId };
    } else if (tool === 'generate_image') {
      const id = db
        .prepare(
          "SELECT profile_id FROM image_generation_operations WHERE run_id=? AND effect_id=? AND state='completed'",
        )
        .pluck()
        .get(event.runId, started.payload.effectId);
      if (typeof id === 'string')
        subject = {
          kind: 'image_profile',
          id: args.profileId === id ? id : `target_${digest(canonicalJson(['image_profile', id]))}`,
        };
    } else if (tool === 'read_artifact' && typeof args.artifactVersionId === 'string') {
      subject = { kind: 'artifact', id: args.artifactVersionId };
    } else if (tool === 'preview_action' && typeof args.leaseId === 'string') {
      subject = { kind: 'preview', id: args.leaseId };
    } else if (
      started.payload.management === 'unmanaged_native' ||
      [
        'write_artifact',
        'submit_result',
        'ask',
        'reply',
        'advise',
        'ask_user',
        'update_plan',
        'await_tasks',
        'spawn_subagents',
        'search',
        'read_document',
      ].includes(tool)
    ) {
      subject = { kind: 'execution', id: grant.executionId };
    }
    if (!subject) return null;
    candidate = {
      ...payload,
      approvalId: grant.approvalId,
      basis: { kind: 'run_grant' },
      target: { ...target, ...subject },
    };
  } else {
    if (permission.mode !== grant.mode) return null;
    const preview = ['preview_app', 'preview_action', 'preview_file'].includes(tool);
    const file = [
      'write_file',
      'delete_file',
      'move_file',
      'edit',
      'write',
      'edit_hashline',
      'read_hashline',
      'list_files',
      'read_file',
      'read',
    ].includes(tool);
    const command = tool === 'run_command';
    if (!file && !preview && !command && tool !== 'run_check') return null;
    const targetId = tool === 'run_check' ? args.commandId : grant.targetLease;
    if (typeof targetId !== 'string') return null;
    candidate = {
      ...payload,
      target: {
        ...target,
        kind: preview ? 'preview' : tool === 'run_check' ? 'project_tool' : 'worktree',
        id: targetId,
      },
      targetLease: grant.targetLease,
      ...(grant.configRevision ? { configRevision: grant.configRevision } : {}),
      basis: {
        kind: 'mode',
        ...permission,
        policyVersion: allowed.payload.policyVersion,
        ...(admission
          ? {
              harness: {
                snapshotHash: admission.snapshotHash,
                policyRevision: admission.policyRevision,
              },
            }
          : {}),
      },
    };
  }
  const upgraded = ToolAuthorized.safeParse({ ...event, payload: candidate });
  return upgraded.success ? canonicalJson(upgraded.data) : null;
}

export function cutOverPermissions(db: Db) {
  const comparisons = comparisonDefaults(db);
  const triggers = db
    .prepare<[], { name: string; sql: string }>(
      "SELECT name,sql FROM sqlite_master WHERE name IN ('run_events_no_update','run_events_no_delete','conversation_turns_no_delete','model_attempt_events_no_delete')",
    )
    .all();
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
  const retired: string[] = [];
  const events = db.prepare<[string], StoredEvent>(
    'SELECT seq,type,event_json FROM run_events WHERE run_id=? ORDER BY seq',
  );
  const updates = db.prepare('UPDATE run_events SET event_json=? WHERE run_id=? AND seq=?');
  const withGrants = db.prepare(
    "SELECT 1 FROM run_events WHERE run_id=? AND type='tool.authorized' LIMIT 1",
  );
  const setSnapshot = db.prepare(
    "UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.permissionMode',?,'$.permissionModeSource',?) WHERE id=?",
  );
  const setStart = db.prepare(
    "UPDATE run_events SET event_json=json_set(event_json,'$.payload.permissionMode',?,'$.payload.permissionModeSource',?) WHERE run_id=? AND type='run.started'",
  );
  for (const row of db
    .prepare<[], { id: string; mode: PermissionMode | null; source: string | null }>(
      "SELECT id,json_extract(snapshot_json,'$.permissionMode') mode,json_extract(snapshot_json,'$.permissionModeSource') source FROM runs",
    )
    .all()) {
    const recorded = ResolvedPermissionMode.safeParse({ mode: row.mode, source: row.source });
    const permission: ResolvedPermissionMode =
      comparisons.get(row.id) ??
      (recorded.success
        ? recorded.data
        : row.mode
          ? { mode: row.mode, source: 'request' }
          : { mode: 'legacy', source: 'builtin' });
    if (withGrants.get(row.id)) {
      const history = events.all(row.id);
      const evidence = history
        .filter((e) =>
          [
            'tool.requested',
            'execution.created',
            'tool.started',
            'tool.allowed',
            'tool.finished',
            'effect.settled',
            'approval.requested',
            'approval.resolved',
          ].includes(e.type),
        )
        .flatMap((e) => {
          const parsed = RunEvent.safeParse(JSON.parse(e.event_json));
          return parsed.success && parsed.data.runId === row.id && parsed.data.runSeq === e.seq
            ? [parsed.data]
            : [];
        });
      const grants = history
        .filter((e) => e.type === 'tool.authorized')
        .map((event) => ({
          seq: event.seq,
          json: restoreGrant(db, row.id, event, evidence, permission),
        }));
      if (grants.some((grant) => grant.json === null)) {
        retired.push(row.id);
        continue;
      }
      for (const grant of grants) updates.run(grant.json, row.id, grant.seq);
    }
    setSnapshot.run(permission.mode, permission.source, row.id);
    setStart.run(permission.mode, permission.source, row.id);
  }
  if (retired.length) retireRuns(db, retired);
  for (const trigger of triggers) db.exec(trigger.sql);
}

function retireRuns(db: Db, runs: string[]) {
  db.exec(
    'CREATE TEMP TABLE permission_retired(kind TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(kind,id)) WITHOUT ROWID',
  );
  const ids = (kind: string) => `(SELECT id FROM permission_retired WHERE kind='${kind}')`;
  const remember = (kind: string, select: string) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO permission_retired SELECT '${kind}',id FROM (${select}) WHERE id IS NOT NULL`,
      )
      .run().changes;
  const rememberRun = db.prepare("INSERT INTO permission_retired VALUES ('run',?)");
  for (const run of runs) rememberRun.run(run);
  const references = (
    json: string,
  ) => `EXISTS(SELECT 1 FROM json_tree(${json}) j JOIN permission_retired r ON r.id=j.atom
    WHERE j.type='text' AND (lower(j.key) LIKE '%' || r.kind || 'id'
      OR (j.type='text' AND lower(j.fullkey) LIKE '%' || r.kind || 'ids[%]')
      OR (r.kind='artifact' AND (lower(j.key) LIKE '%versionid' OR j.key IN ('bodyRef','resultRef','artifactRef') OR j.fullkey LIKE '%VersionIds[%]' OR j.fullkey LIKE '%Refs[%]'))
      OR (r.kind='entry' AND j.key='carriedFrom')
      OR (j.key='id' AND json_extract(${json},j.path || '.kind')=r.kind)))`;
  const matchesRun = `run_id IN ${ids('run')}`;
  const entryRefs = `SELECT json_extract(e.value,'$.entryId') id FROM work_sessions s,json_each(s.entries_json) e WHERE ${references('e.value')}`;
  const compareRefs = `SELECT json_extract(s.comparison_origin_json,'$.commandId') id FROM work_sessions s JOIN sub_session_commands sc ON sc.session_id=s.id JOIN commands c ON c.scope='*' AND c.command_id=sc.command_id WHERE c.run_id IN ${ids('run')}`;
  let added: number;
  do {
    added = 0;
    for (const [kind, select] of [
      [
        'artifact',
        `SELECT version_id id FROM generated_media WHERE ${matchesRun} AND json_extract(owner_json,'$.runId')=run_id UNION SELECT json_extract(event_json,'$.payload.artifactVersionId') FROM run_events WHERE ${matchesRun} AND type='artifact.version_created'`,
      ],
      [
        'checkpoint',
        `SELECT id FROM file_checkpoints WHERE ${matchesRun} OR ${references('manifest_json')}`,
      ],
      ['execution', `SELECT execution_id id FROM execution_views WHERE ${matchesRun}`],
      ['effect', `SELECT effect_id id FROM effect_intents WHERE ${matchesRun}`],
      [
        'operation',
        `SELECT id FROM command_operations WHERE ${matchesRun} UNION SELECT id FROM file_operations WHERE ${matchesRun}`,
      ],
      [
        'attempt',
        `SELECT attempt_id id FROM model_attempts WHERE owner_id IN ${ids('run')} OR ${references('record_json')}`,
      ],
      ['verification', `SELECT id FROM verifications WHERE ${references('report_json')}`],
      ['entry', entryRefs],
      ['comparison', compareRefs],
      [
        'run',
        `SELECT id FROM runs WHERE id NOT IN ${ids('run')} AND (${references('snapshot_json')} OR ${references('projection_json')}) UNION SELECT run_id FROM run_events WHERE run_id NOT IN ${ids('run')} AND ${references('event_json')}`,
      ],
    ] as const)
      added += remember(kind, select);
  } while (added);
  const remove = (table: string, where: string) => db.exec(`DELETE FROM ${table} WHERE ${where}`);
  db.exec(
    `UPDATE work_sessions SET entries_json=(SELECT json_group_array(json(value)) FROM json_each(entries_json) WHERE json_extract(value,'$.entryId') NOT IN ${ids('entry')}),revision=revision+1 WHERE EXISTS(SELECT 1 FROM json_each(entries_json) WHERE json_extract(value,'$.entryId') IN ${ids('entry')})`,
  );
  remove(
    'sub_session_commands',
    `session_id IN (SELECT id FROM work_sessions WHERE ${references('delegation_origin_json')} OR json_extract(comparison_origin_json,'$.commandId') IN ${ids('comparison')})`,
  );
  remove(
    'comparison_commands',
    `command_id IN ${ids('comparison')} OR ${references('source_json')}`,
  );
  db.exec(
    `UPDATE work_sessions SET comparison_origin_json=NULL WHERE json_extract(comparison_origin_json,'$.commandId') IN ${ids('comparison')}`,
  );
  const retiredRuns = new Set(
    db.prepare("SELECT id FROM permission_retired WHERE kind='run'").pluck().all(),
  );
  for (const row of db
    .prepare<[], { id: string; meeting_json: string }>(
      `SELECT id,meeting_json FROM work_sessions WHERE ${references('meeting_json')}`,
    )
    .all()) {
    const meeting: MeetingState = JSON.parse(row.meeting_json);
    for (const round of meeting.rounds)
      for (const answer of round.answers) {
        if (retiredRuns.has(answer.runId))
          Object.assign(answer, { runId: null, state: 'not_started', detail: null });
      }
    db.prepare('UPDATE work_sessions SET meeting_json=?,revision=revision+1 WHERE id=?').run(
      canonicalJson(meeting),
      row.id,
    );
  }
  for (const col of ['delegation_origin_json', 'advisor_json', 'triage_json', 'auto_json']) {
    db.exec(`UPDATE work_sessions SET ${col}=NULL WHERE ${references(col)}`);
  }
  for (const [table, condition] of [
    ['model_attempt_events', `attempt_id IN ${ids('attempt')} OR ${references('record_json')}`],
    ['model_attempts', `attempt_id IN ${ids('attempt')}`],
    ['message_branches', `source_run_id IN ${ids('run')} OR artifact_id IN ${ids('artifact')}`],
    ['fork_branches', `origin_run_id IN ${ids('run')}`],
    ['checkpoint_restores', references('result_json')],
    ['file_checkpoints', `id IN ${ids('checkpoint')}`],
    ['verifications', `id IN ${ids('verification')}`],
    [
      'workspace_access',
      `owner_id IN ${ids('operation')} OR (owner_kind='run' AND owner_id IN ${ids('run')})`,
    ],
    [
      'session_search_v1',
      `${matchesRun} OR entry_id IN ${ids('entry')} OR artifact_id IN ${ids('artifact')}`,
    ],
    [
      'session_search_state_v1',
      `id IN (SELECT 'run:' || id FROM permission_retired WHERE kind='run' UNION SELECT 'conversation:' || id FROM permission_retired WHERE kind='run')`,
    ],
    ['pull_request_wake_events', `entry_id IN ${ids('entry')}`],

    ['commands', `${matchesRun} OR scope IN ${ids('run')} OR ${references('receipt_json')}`],
    ['workbench_operations', `${references('target_json')} OR ${references('result_json')}`],
    ['candidate_promotions', `${matchesRun} OR checkpoint_id IN ${ids('checkpoint')}`],
    ['review_comments', `batch_id IN (SELECT id FROM feedback_batches WHERE ${matchesRun})`],
    ['pr_review_observations', references('view_json')],
    ['pr_review_refresh_receipts', `${references('origin_json')} OR ${references('result_json')}`],
    ['file_edit_proposals', `operation_id IN ${ids('operation')} OR ${references('content_json')}`],
    ['lsp_proposals', `${references('content_json')} OR ${references('outcomes_json')}`],
    [
      'proof_images',
      `capture IN (SELECT id FROM proof_captures WHERE ${references('block_json')})`,
    ],
    ['proof_captures', references('block_json')],
    ['proof_review_guides', references('guide_json')],
    ['meeting_handoffs', references('payload_json')],
    ['model_operations', references('result_json')],
    ['harness_management_receipts', references('result_json')],
    ['skill_evaluations', references('view_json')],
  ])
    remove(table!, condition!);
  db.exec(
    `UPDATE pull_request_watches SET pending_entry=NULL WHERE pending_entry IN ${ids('entry')}`,
  );
  for (const table of [
    'artifact_texts',
    'generated_media',
    'image_generation_operations',
    'artifact_body_retention',
    'effect_intents',
    'execution_views',
    'conversation_turns',
    'run_events',
    'run_snapshots',
    'run_public_proofs',
    'run_branch_joins',
    'run_branch_worktrees',
    'candidate_executions',
    'candidate_worktrees',
    'command_operations',
    'file_operations',
    'feedback_batches',
  ])
    remove(table, matchesRun);
  remove('runs', `id IN ${ids('run')}`);
  db.exec('DROP TABLE permission_retired');
}

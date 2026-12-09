import { createHash } from 'node:crypto';
import {
  type Clock,
  type CompareLaunchRequest,
  type ComparisonOrigin,
  canonicalJson,
  type MeetingHandoffOrigin,
  type ModelProfileSnapshot,
  type ResolvedPermissionMode,
  type SubSessionRequest,
} from '@corral/contracts';
import { type CorralRepository, planSessionCreate, type RunProjection } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';

interface ForkOrigin {
  runId: string;
  files: { head: string; tree: string } | null;
  start: string;
  paddock?: 'as_parent';
  message?: { commandId: string; artifactId: string };
}

interface Parent {
  title: string;
  project_id: string;
  corral_id: string | null;
  auto_json: string | null;
  meeting_json: string | null;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function readParent(db: Db, parentId: string): Parent {
  const parent = db
    .prepare(
      `SELECT s.title, s.project_id, s.corral_id, s.auto_json, s.meeting_json FROM work_sessions s
      JOIN projects p ON p.id = s.project_id
     WHERE s.id = ? AND s.archived_at IS NULL AND p.archived_at IS NULL`,
    )
    .get(parentId) as Parent | undefined;
  if (!parent) throw new WorkspaceError('TARGET_NOT_FOUND', 'the parent session is unavailable');
  return parent;
}

export async function openSubSession(
  db: Db,
  clock: Clock,
  files: WorkspaceService,
  parentId: string,
  request: SubSessionRequest,
  fork?: ForkOrigin,
  source?: (runId: string) => { sessionId: string | null; projection: RunProjection } | null,
): Promise<{ sessionId: string; created: boolean }> {
  const { message, ...origin } = fork ?? {};
  const requestHash = digest(
    canonicalJson({ parentId, ...request, ...(fork ? { fork: origin } : {}) }),
  );
  const prior = db
    .prepare('SELECT request_hash, session_id FROM sub_session_commands WHERE command_id=?')
    .get(request.commandId) as { request_hash: string; session_id: string } | undefined;
  if (prior) {
    const bound =
      message &&
      db
        .prepare('SELECT request_hash FROM message_branches WHERE command_id=? AND session_id=?')
        .pluck()
        .get(message.commandId, prior.session_id);
    if (bound ? bound !== fork?.start : prior.request_hash !== requestHash)
      throw new WorkspaceError('REVISION_CONFLICT', 'the sub-session command changed');
    if (message && fork && !bound)
      recordMessageBranch(db, fork, message, prior.session_id, clock.nowIso());
  }
  if (prior && files.subSessionReady(prior.session_id))
    return { sessionId: prior.session_id, created: false };
  const parent = readParent(db, parentId);
  const bare = fork?.paddock === 'as_parent' && !fork.files && !files.worktreeView(parentId);
  if (prior && bare) return { sessionId: prior.session_id, created: false };
  if (!prior && !bare) {
    const copy = files.worktreeView(parentId);
    if (!copy) throw new WorkspaceError('CAPABILITY_DENIED', 'the parent session has no Paddock');
    if (copy.missing)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'the parent working copy is missing');
  }
  const linked =
    !prior && request.delegationOrigin
      ? linkExistingDelegation(db, parentId, request, requestHash, clock)
      : null;
  if (!prior && !linked && request.delegationOrigin) {
    const { sourceRunId, sourceExecutionId, sourceTaskId, sourceAttemptNo } =
      request.delegationOrigin;
    const record = source?.(sourceRunId);
    const projection = record?.projection;
    const execution = projection?.executions[sourceExecutionId];
    if (
      record?.sessionId !== parentId ||
      !execution?.parentExecutionId ||
      !projection?.executions[execution.parentExecutionId] ||
      execution.advisor ||
      execution.taskId !== sourceTaskId ||
      execution.attemptNo !== sourceAttemptNo ||
      projection.tasks[sourceTaskId]?.attemptCount !== sourceAttemptNo ||
      Object.values(projection.questions).some(
        (q) => q.taskId === sourceTaskId && q.delivery !== 'parent',
      )
    )
      throw new WorkspaceError('REVISION_CONFLICT', 'the delegated attempt is no longer current');
  }
  const sessionId =
    prior?.session_id ?? linked ?? insert(db, clock, parentId, parent, request, requestHash, fork);
  if (bare) return { sessionId, created: true };
  if (fork) await files.branchFromCopy(parentId, sessionId, request.title, fork.files ?? undefined);
  else await files.branchFromCopy(parentId, sessionId, parent.title);
  return { sessionId, created: !prior && !linked };
}

export function reserveDraftSession(
  db: Db,
  clock: Clock,
  parentId: string,
  commandId: string,
  title: string | undefined,
  requestHash: string,
) {
  const parent = readParent(db, parentId);
  if (parent.meeting_json) throw new WorkspaceError('CAPABILITY_DENIED', 'CAPABILITY_DENIED');
  const branchTitle = title ?? parent.title.slice(0, 100) + ' · branch';
  const sessionId = insert(
    db,
    clock,
    parentId,
    parent,
    { commandId: 'draft/' + commandId, title: branchTitle },
    requestHash,
  );
  return { sessionId, title: branchTitle, projectId: parent.project_id };
}

function linkExistingDelegation(
  db: Db,
  parentId: string,
  request: SubSessionRequest,
  requestHash: string,
  clock: Clock,
) {
  const linked = db
    .prepare('SELECT id FROM work_sessions WHERE parent_session_id=? AND delegation_origin_json=?')
    .get(parentId, canonicalJson(request.delegationOrigin)) as { id: string } | undefined;
  if (!linked) return null;
  db.prepare('INSERT INTO sub_session_commands VALUES (?, ?, ?, ?, ?)').run(
    request.commandId,
    requestHash,
    parentId,
    linked.id,
    clock.nowIso(),
  );
  return linked.id;
}

function recordMessageBranch(
  db: Db,
  fork: ForkOrigin,
  message: NonNullable<ForkOrigin['message']>,
  sessionId: string,
  at: string,
) {
  db.prepare('INSERT INTO message_branches VALUES (?,?,?,?,?,?)').run(
    message.commandId,
    fork.start,
    fork.runId,
    message.artifactId,
    sessionId,
    at,
  );
}

function insert(
  db: Db,
  clock: Clock,
  parentId: string,
  parent: Parent,
  request: SubSessionRequest,
  requestHash: string,
  fork?: ForkOrigin,
  comparison?: ComparisonOrigin,
): string {
  const id = subSessionId(request.commandId);
  const created = planSessionCreate(
    {
      projectId: parent.project_id,
      title: request.title,
      corralId: comparison ? null : parent.corral_id,
      autoTitle: !fork,
    },
    { now: clock.nowIso(), sessionId: id },
  );
  if (!created.ok) throw new WorkspaceError('SCHEMA_INVALID', created.message);
  const session = created.session;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO work_sessions (id, project_id, corral_id, title, objective, pinned, revision,
         created_at, updated_at, archived_at, entries_json, auto_json, auto_title, parent_session_id,
         delegation_origin_json, comparison_origin_json)
       VALUES (?, ?, ?, ?, '', 0, 1, ?, ?, NULL, '[]', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      session.projectId,
      session.corralId,
      session.title,
      session.createdAt,
      session.updatedAt,
      comparison ? canonicalJson({ modelProfile: comparison.modelProfile }) : parent.auto_json,
      Number(session.autoTitle),
      parentId,
      request.delegationOrigin ? canonicalJson(request.delegationOrigin) : null,
      comparison ? canonicalJson(comparison) : null,
    );
    db.prepare('INSERT INTO sub_session_commands VALUES (?, ?, ?, ?, ?)').run(
      request.commandId,
      requestHash,
      parentId,
      id,
      session.createdAt,
    );
    if (fork)
      db.prepare('INSERT INTO fork_branches VALUES (?, ?, ?)').run(
        fork.runId,
        id,
        session.createdAt,
      );
    if (fork?.message) recordMessageBranch(db, fork, fork.message, id, session.createdAt);
  })();
  return id;
}

const subSessionId = (commandId: string) => `session_sub_${digest(commandId).slice(0, 32)}`;

type ComparisonSource = Awaited<ReturnType<WorkspaceService['comparisonSource']>>;

export async function openComparison(
  db: Db,
  clock: Clock,
  files: WorkspaceService,
  parentId: string,
  request: CompareLaunchRequest,
  prepareModels: () => Record<string, ModelProfileSnapshot>,
  permission: (worktree: boolean) => ResolvedPermissionMode,
) {
  const requestHash = digest(canonicalJson({ parentId, ...request }));
  const read = () => {
    const row = db
      .prepare('SELECT request_hash, source_json FROM comparison_commands WHERE command_id=?')
      .get(request.commandId) as { request_hash: string; source_json: string | null } | undefined;
    if (row && row.request_hash !== requestHash)
      throw new WorkspaceError('REVISION_CONFLICT', 'the comparison command changed');
    return row;
  };
  const sideOf = (side: 0 | 1) => {
    const commandId = `compare_${digest(`${request.commandId}:${side}`).slice(0, 40)}`;
    return {
      side,
      commandId,
      sessionId: subSessionId(commandId),
      modelProfile: request.modelProfiles[side],
    };
  };
  const sides = [sideOf(0), sideOf(1)] as const;
  const prior = read();
  if (prior)
    return {
      sides,
      source: JSON.parse(prior.source_json ?? 'null') as ComparisonSource,
      created: false,
    };
  const parent = readParent(db, parentId);
  if (parent.meeting_json)
    throw new WorkspaceError('CAPABILITY_DENIED', 'a meeting cannot launch a comparison');
  const models = prepareModels();
  const source = await files.comparisonSource(parentId, parent.project_id);
  return db.transaction(() => {
    const recorded = read();
    if (recorded)
      return {
        sides,
        source: JSON.parse(recorded.source_json ?? 'null') as ComparisonSource,
        created: false,
      };
    readParent(db, parentId);
    db.prepare(
      'INSERT INTO comparison_commands(command_id,parent_session_id,request_hash,source_json,permission_json) VALUES (?, ?, ?, ?, ?)',
    ).run(
      request.commandId,
      parentId,
      requestHash,
      source ? canonicalJson(source) : null,
      canonicalJson(permission(Boolean(source))),
    );
    const title = Array.from(request.prompt.split('\n')[0] ?? request.prompt)
      .slice(0, 60)
      .join('');
    const promptHash = digest(request.prompt);
    for (const { side, commandId, modelProfile } of sides)
      insert(db, clock, parentId, parent, { commandId, title }, requestHash, undefined, {
        commandId: request.commandId,
        side,
        modelProfile,
        promptHash,
      });
    return { sides, source, models, created: true };
  })();
}

export function recordBranchRequest(
  repository: CorralRepository,
  sessionId: string,
  runId: string,
  commandId: string,
  text: string,
  meetingHandoff?: MeetingHandoffOrigin,
) {
  return repository.addSessionEntry(sessionId, {
    intent: 'next',
    state: 'started',
    runId,
    commandId,
    text,
    ...(meetingHandoff ? { meetingHandoff } : {}),
  });
}

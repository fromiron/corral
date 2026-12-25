import { createHash } from 'node:crypto';
import {
  ASSISTANT_PROJECT_ID,
  type Clock,
  type CompareLaunchRequest,
  type CompareLaunchSide,
  type ComparisonExternalAgent,
  type ComparisonOrigin,
  canonicalJson,
  type MeetingHandoffOrigin,
  type ModelChoice,
  type ModelProfileSnapshot,
  type ResolvedPermissionMode,
  type SubSessionRequest,
  type WorkOptions,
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
  choice_json: string | null;
  meeting_json: string | null;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function readParent(db: Db, parentId: string): Parent {
  const parent = db
    .prepare(
      `SELECT s.title, s.project_id, s.choice_json, s.meeting_json FROM work_sessions s
      JOIN projects p ON p.id = s.project_id
     WHERE s.id = ? AND s.archived_at IS NULL AND p.archived_at IS NULL`,
    )
    .get(parentId) as Parent | undefined;
  if (!parent) throw new WorkspaceError('TARGET_NOT_FOUND', 'the parent session is unavailable');
  if (parent.project_id === ASSISTANT_PROJECT_ID)
    throw new WorkspaceError('CAPABILITY_DENIED', 'the assistant’s conversation starts no other');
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
      execution.purpose !== 'inspect' ||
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
  comparison?: { origin: ComparisonOrigin; choice: ModelChoice },
): string {
  const id = subSessionId(request.commandId);
  const created = planSessionCreate(
    {
      projectId: parent.project_id,
      title: request.title,
      choice: comparison?.choice ?? (parent.choice_json ? JSON.parse(parent.choice_json) : null),
      autoTitle: !fork,
    },
    { now: clock.nowIso(), sessionId: id },
  );
  if (!created.ok) throw new WorkspaceError('SCHEMA_INVALID', created.message);
  const session = created.session;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO work_sessions (id, project_id, title, objective, pinned, revision,
         created_at, updated_at, archived_at, entries_json, choice_json, auto_title, parent_session_id,
         delegation_origin_json, comparison_origin_json)
       VALUES (?, ?, ?, '', 0, 1, ?, ?, NULL, '[]', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      session.projectId,
      session.title,
      session.createdAt,
      session.updatedAt,
      session.choice ? canonicalJson(session.choice) : null,
      Number(session.autoTitle),
      parentId,
      request.delegationOrigin ? canonicalJson(request.delegationOrigin) : null,
      comparison ? canonicalJson(comparison.origin) : null,
    );
    db.prepare('INSERT INTO sub_session_commands VALUES (?, ?, ?, ?, ?)').run(
      request.commandId,
      requestHash,
      parentId,
      id,
      session.createdAt,
    );
    if (fork?.message) recordMessageBranch(db, fork, fork.message, id, session.createdAt);
  })();
  return id;
}

const subSessionId = (commandId: string) => `session_sub_${digest(commandId).slice(0, 32)}`;

export const comparisonSideCommand = (commandId: string, side: number) =>
  `compare_${digest(`${commandId}:${side}`).slice(0, 40)}`;

const PUT_COMPARISON_MEMBER = `INSERT INTO comparison_members(command_id,side,model_profile,session_id,refusal_json)
  VALUES (?, ?, ?, (SELECT id FROM work_sessions WHERE id=?), ?)
  ON CONFLICT(command_id,side) DO UPDATE SET model_profile=excluded.model_profile,
    session_id=excluded.session_id, refusal_json=excluded.refusal_json`;

export function recordComparisonMembers(
  db: Db,
  commandId: string,
  sides: readonly CompareLaunchSide[],
): boolean {
  try {
    const put = db.prepare(PUT_COMPARISON_MEMBER);
    db.transaction(() => {
      for (const [side, { modelProfile, sessionId, error }] of sides.entries())
        put.run(commandId, side, modelProfile, sessionId, error ? canonicalJson(error) : null);
    })();
    return true;
  } catch {
    return false;
  }
}

type ComparisonSource = Awaited<ReturnType<WorkspaceService['comparisonSource']>>;
type ComparisonStart = { choice: ModelChoice; sessionId: string; commandId: string };
type PreparedComparison = {
  checkIds: string[];
  models: Record<string, ModelProfileSnapshot>;
  agents: ReadonlyMap<string, Omit<ComparisonExternalAgent, 'modelId'>>;
};

export async function openComparison(
  db: Db,
  clock: Clock,
  files: WorkspaceService,
  parentId: string,
  request: CompareLaunchRequest,
  prepareChoices: (
    sides: readonly ComparisonStart[],
    projectId: string,
    copy: boolean,
  ) => PreparedComparison,
  permission: () => ResolvedPermissionMode,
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
  const { choices } = request;
  const sides = choices.map((choice, side) => {
    const commandId = comparisonSideCommand(request.commandId, side);
    return { side, commandId, sessionId: subSessionId(commandId), choice };
  });
  const stored = (prior: { source_json: string | null }) => {
    const originOf = db.prepare<[string], { comparison_origin_json: string | null }>(
      'SELECT comparison_origin_json FROM work_sessions WHERE id=?',
    );
    return {
      sides: sides.map((side) => {
        const json =
          side.choice.externalAgent && originOf.get(side.sessionId)?.comparison_origin_json;
        const externalAgent = json
          ? (JSON.parse(json) as ComparisonOrigin).externalAgent
          : undefined;
        return { ...side, externalAgent };
      }),
      source: JSON.parse(prior.source_json ?? 'null') as ComparisonSource,
      models: undefined,
      created: false,
    };
  };
  const prior = read();
  if (prior) return stored(prior);
  const parent = readParent(db, parentId);
  if (parent.meeting_json)
    throw new WorkspaceError('CAPABILITY_DENIED', 'a meeting cannot launch a comparison');
  const source = await files.comparisonSource(parentId, parent.project_id);
  const { models, agents, checkIds } = prepareChoices(sides, parent.project_id, !!source);
  if (source && checkIds.length)
    await files.sharedConfig.previewCopyChecks(parent.project_id, source.tree, checkIds);
  return db.transaction(() => {
    const recorded = read();
    if (recorded) return stored(recorded);
    readParent(db, parentId);
    db.prepare(
      'INSERT INTO comparison_commands(command_id,parent_session_id,request_hash,source_json,permission_json) VALUES (?, ?, ?, ?, ?)',
    ).run(
      request.commandId,
      parentId,
      requestHash,
      source ? canonicalJson(source) : null,
      canonicalJson(permission()),
    );
    const title = Array.from(request.prompt.split('\n')[0] ?? request.prompt)
      .slice(0, 60)
      .join('');
    const promptHash = digest(request.prompt);
    const member = db.prepare(PUT_COMPARISON_MEMBER);
    const described = sides.map((side) => {
      const selection = side.choice.externalAgent;
      const agent = selection && agents.get(selection.agentId);
      const externalAgent =
        selection && agent
          ? { ...agent, modelId: selection.config?.model.value ?? null }
          : undefined;
      const { modelProfile } = side.choice;
      insert(
        db,
        clock,
        parentId,
        parent,
        { commandId: side.commandId, title },
        requestHash,
        undefined,
        {
          origin: {
            commandId: request.commandId,
            side: side.side,
            modelProfile,
            promptHash,
            ...(externalAgent ? { externalAgent } : {}),
          },
          choice: side.choice,
        },
      );
      member.run(request.commandId, side.side, modelProfile, side.sessionId, null);
      return { ...side, externalAgent };
    });
    return { sides: described, source, models, created: true };
  })();
}

export function recordBranchRequest(
  repository: CorralRepository,
  sessionId: string,
  runId: string,
  commandId: string,
  text: string,
  meetingHandoff?: MeetingHandoffOrigin,
  start?: WorkOptions,
) {
  return repository.addSessionEntry(sessionId, {
    intent: 'next',
    state: 'started',
    runId,
    commandId,
    text,
    ...(start ? { start } : {}),
    ...(start?.permissionMode ? { permissionMode: start.permissionMode } : {}),
    ...(meetingHandoff ? { meetingHandoff } : {}),
  });
}

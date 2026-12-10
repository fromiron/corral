import { createHash } from 'node:crypto';
import { recoverSdkWorkers } from '@corral/adapter-pi';
import {
  type Clock,
  canonicalJson,
  type ImageInput,
  type MessageBranchRequest,
  type RuntimeFiles,
} from '@corral/contracts';
import { type StoredRun, ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';
import type { ImageStore } from './images.ts';
import { openSubSession } from './sub-sessions.ts';

export function branchReservationHash(db: Db) {
  const query = db.prepare('SELECT request_hash FROM message_branches WHERE command_id=?').pluck();
  return (commandId: string) => query.get(commandId) as string | undefined;
}

export function externalWorkerUnconfirmed(source: StoredRun, unconfirmed: readonly string[]) {
  for (const id of unconfirmed) {
    const execution = source.projection.executions[id];
    const roleId = execution && source.projection.tasks[execution.taskId]?.roleId;
    const role = source.snapshot.definition.roles.find((role) => role.id === roleId);
    const target = source.snapshot.continuationTarget;
    if (
      !role ||
      role.externalAgentId ||
      source.projection.usage[id]?.kind === 'external_acp' ||
      (target?.kind === 'external_acp' && target.nodeId === execution?.nodeId)
    )
      return true;
  }
  return false;
}

export async function recoverRequestWorkers(db: Db, directory: string) {
  await recoverSdkWorkers(directory);
  const priorRuns = new Set(db.prepare('SELECT id FROM runs').pluck().all() as string[]);
  const held =
    db.prepare(`SELECT 1 FROM workspace_access WHERE owner_kind='run' AND state!='released'
      AND (owner_id=@id OR owner_id IN (SELECT id FROM command_operations WHERE session_id=@session AND run_id=@id))
    UNION ALL SELECT 1 FROM command_operations WHERE session_id=@session AND run_id=@id AND state IN ('running','uncertain')
    UNION ALL SELECT 1 FROM file_operations WHERE session_id=@session AND run_id=@id AND state IN ('planned','uncertain')
    UNION ALL SELECT 1 FROM run_branch_worktrees WHERE run_id=@id AND state IN ('creating','active','uncertain')
    LIMIT 1`);
  return (
    source: StoredRun,
    unconfirmed: readonly string[],
    protectedRuns: () => readonly string[],
  ) => {
    if (!priorRuns.has(source.runId)) return undefined;
    if (
      protectedRuns().includes(source.runId) ||
      held.get({ id: source.runId, session: source.sessionId })
    )
      return 'uncertain';
    if (externalWorkerUnconfirmed(source, unconfirmed)) return 'uncertain';
    return 'confirmed';
  };
}

export async function prepareBranchSession(
  db: Db,
  clock: Clock,
  files: WorkspaceService,
  images: ImageStore,
  request: MessageBranchRequest,
  plan: {
    sourceRunId: string;
    sourceSessionId: string | null;
    files: RuntimeFiles | null;
    images: ImageInput[];
  },
): Promise<{ sessionId: string }> {
  const parentId = plan.sourceSessionId;
  if (!parentId) throw new Error('a message branch requires a source session');
  const requestHash = createHash('sha256').update(canonicalJson(request)).digest('hex');
  const parent = db.prepare('SELECT title FROM work_sessions WHERE id=?').get(parentId) as
    | { title: string }
    | undefined;
  if (!parent) throw new Error('source session unavailable');
  const then = plan.files
    ? await files.runStartPoint(plan.sourceRunId, plan.files).catch((error) => {
        throw error instanceof WorkspaceError ? new ToolRefusal(error.code, error.message) : error;
      })
    : null;
  const { sessionId } = await openSubSession(
    db,
    clock,
    files,
    parentId,
    {
      commandId: `again:${request.commandId}`,
      title: request.title ?? `${parent.title.slice(0, 100)} · branch`,
    },
    {
      runId: plan.sourceRunId,
      start: requestHash,
      files: then,
      paddock: 'as_parent',
      message: {
        commandId: request.commandId,
        artifactId: request.artifactVersionId ?? 'request_start',
      },
    },
  );
  const setup = files.setupHolder(sessionId);
  if (setup)
    throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'this working copy is being set up', setup);
  if (then && (await files.currentTree(sessionId)) !== then.tree)
    throw new ToolRefusal(
      'REVISION_CONFLICT',
      'the files of the branch conversation changed after they were set from then',
    );
  for (const image of plan.images)
    images.put(sessionId, image.name, Buffer.from(image.data, 'base64'));
  return { sessionId };
}

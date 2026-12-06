import { createHash } from 'node:crypto';
import {
  type Clock,
  canonicalJson,
  type ImageInput,
  type MessageBranchRequest,
  type RuntimeFiles,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';
import type { ImageStore } from './images.ts';
import { openSubSession } from './sub-sessions.ts';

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
    { runId: plan.sourceRunId, start: requestHash, files: then, paddock: 'as_parent' },
  );
  const setup = files.setupHolder(sessionId);
  if (setup)
    throw new ToolRefusal('RUN_ALREADY_ACTIVE', 'this working copy is being set up', setup);
  if (then && (await files.currentTree(sessionId)) !== then.tree)
    throw new ToolRefusal(
      'REVISION_CONFLICT',
      'the files of the branch conversation changed after they were set from then',
    );
  db.prepare('INSERT OR IGNORE INTO message_branches VALUES (?,?,?,?,?,?)').run(
    request.commandId,
    requestHash,
    plan.sourceRunId,
    request.artifactVersionId ?? 'request_start',
    sessionId,
    clock.nowIso(),
  );
  for (const image of plan.images)
    images.put(sessionId, image.name, Buffer.from(image.data, 'base64'));
  return { sessionId };
}

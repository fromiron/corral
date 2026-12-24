import { type CommandError, Identifier, ModelChoice, type WorkOptions } from '@corral/contracts';
import type { SessionResult } from '@corral/core';
import {
  type Db,
  deleteSessionRecords,
  previewSessionDeletion,
  type SqliteCorralRepository,
} from '@corral/storage-sqlite';
import { z } from 'zod';
import type { WorkspaceService } from './files/service.ts';

const shared = {
  commandId: Identifier,
  client: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^\P{Cc}+$/u),
  text: z.string().trim().min(1).max(20_000),
};
export const OutsideWork = z.union([
  z.strictObject({ ...shared, projectId: Identifier }),
  z.strictObject({ ...shared, sessionId: Identifier }),
]);
export type OutsideWork = z.infer<typeof OutsideWork>;

interface OutsideWorkDeps {
  db: Db;
  sessions: SqliteCorralRepository;
  files: Pick<WorkspaceService, 'createWorktree' | 'setupNewCopy' | 'worktreeView'>;
  worktreeRoot: string;
  mode: 'mock' | 'live';
  entryQueued(sessionId: string): Promise<void>;
}

export type Outcome =
  | { ok: true; sessionId: string; created: boolean }
  | { ok: false; error: Pick<CommandError, 'code' | 'message'> };

const refused = (code: CommandError['code'], message: string): Outcome => ({
  ok: false,
  error: { code, message },
});

export function lastChoice(db: Db, scope: 'project_id' | 'id', id: string, mode: string) {
  const choice = db
    .prepare<[string, string], string>(
      `SELECT json_extract(w.record_json,'$.options.choice') FROM work_requests w
        JOIN work_sessions s ON s.id=w.session_id
        WHERE s.${scope}=? AND json_extract(w.record_json,'$.options.mode')=?
        ORDER BY w.rowid DESC LIMIT 1`,
    )
    .pluck()
    .get(id, mode);
  return choice ? ModelChoice.parse(JSON.parse(choice)) : null;
}

export async function acceptOutsideWork(
  { db, sessions, files, worktreeRoot, mode, entryQueued }: OutsideWorkDeps,
  work: OutsideWork,
  chosen: { title?: string; workingCopy?: boolean } & Partial<
    Pick<WorkOptions, 'choice' | 'permissionMode'>
  > = {},
): Promise<Outcome> {
  const fresh = 'projectId' in work;
  const target = fresh ? null : sessions.session(work.sessionId);
  if (!fresh && !target) return refused('TARGET_NOT_FOUND', 'No such conversation.');
  if (target && (target.archivedAt || target.meeting || target.reviewPrOrigin))
    return refused('CAPABILITY_DENIED', 'This conversation does not take outside work.');
  const choice =
    chosen.choice ??
    (fresh
      ? lastChoice(db, 'project_id', work.projectId, mode)
      : (target?.choice ?? lastChoice(db, 'id', work.sessionId, mode)));
  if (!choice) return refused('MODEL_UNAVAILABLE', 'No request has chosen a model yet.');

  const saved: SessionResult = target
    ? { ok: true, session: target }
    : await sessions.createSession({
        operationId: work.commandId,
        projectId: 'projectId' in work ? work.projectId : '',
        ...(chosen.title
          ? { title: chosen.title }
          : { title: work.text.split('\n', 1)[0]!.slice(0, 60), autoTitle: true }),
      });
  if (!saved.ok)
    return refused(
      saved.error === 'not_found' ? 'TARGET_NOT_FOUND' : 'REVISION_CONFLICT',
      saved.message,
    );
  const { session } = saved;
  const { sessionId } = session;
  const known = session.entries.find((entry) => entry.commandId === work.commandId);
  if (known) {
    if (known.text !== work.text)
      return refused('IDEMPOTENCY_CONFLICT', 'The command already carries a different request.');
    await entryQueued(sessionId);
    return { ok: true, sessionId, created: false };
  }
  const copied = fresh && chosen.workingCopy !== false;
  if (copied && !files.worktreeView(sessionId)) {
    try {
      await files.createWorktree(sessionId, session.projectId);
    } catch (error) {
      const empty = previewSessionDeletion(db, sessionId);
      if (empty && !files.worktreeView(sessionId))
        deleteSessionRecords(db, sessionId, empty.revision, worktreeRoot);
      throw error;
    }
    await files.setupNewCopy(sessionId);
  }
  const entry = await sessions.addSessionEntry(sessionId, {
    intent: 'queue',
    state: 'queued',
    text: work.text,
    commandId: work.commandId,
    start: {
      choice,
      mode,
      ...(chosen.permissionMode ? { permissionMode: chosen.permissionMode } : {}),
    },
    sentFrom: work.client,
    ...(copied ? { afterSetup: true as const } : {}),
  });
  if (!entry.ok)
    return refused(
      entry.error === 'not_found' ? 'TARGET_NOT_FOUND' : 'IDEMPOTENCY_CONFLICT',
      entry.message,
    );
  await entryQueued(sessionId);
  return { ok: true, sessionId, created: true };
}

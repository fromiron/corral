import {
  type Clock,
  canonicalJson,
  type DefinedProjectTask,
  type DefineProjectTask,
  type ErrorCode,
  type ProjectLifecycleCommand,
  type ProjectLifecycleEvent,
} from '@corral/contracts';
import { DEFAULT_PROJECT_ID } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';

export function clearDeletedProjectRoutes(db: Db, projectId?: string) {
  for (const table of ['proof_route_memory', 'proof_launch_methods', 'proof_screen_methods'])
    db.prepare(
      `DELETE FROM ${table} WHERE project_id IN (SELECT id FROM projects WHERE deleted_at IS NOT NULL AND (? IS NULL OR id=?))`,
    ).run(projectId ?? null, projectId ?? null);
  db.prepare(`DELETE FROM proof_run_preview_methods WHERE session_id IN (
    SELECT s.id FROM work_sessions s JOIN projects p ON p.id=s.project_id
    WHERE p.deleted_at IS NOT NULL AND (? IS NULL OR p.id=?))`).run(
    projectId ?? null,
    projectId ?? null,
  );
}

export function changeProject(
  db: Db,
  clock: Clock,
  id: string,
  cmd: ProjectLifecycleCommand | ({ type: 'define_task' } & DefineProjectTask),
) {
  return db.transaction(() => {
    const rejected = (code: ErrorCode) => ({ ok: false as const, code });
    const request = canonicalJson({ id, ...cmd });
    const prior = db
      .prepare<[string], { request: string; event: string }>(
        'SELECT request,event FROM project_lifecycle_events WHERE command_id=?',
      )
      .get(cmd.commandId);
    if (prior) {
      if (prior.request !== request) return rejected('IDEMPOTENCY_CONFLICT');
      if (cmd.type === 'remove_project') clearDeletedProjectRoutes(db, id);
      return { ok: true as const, event: JSON.parse(prior.event) as ProjectLifecycleEvent };
    }
    const project = db
      .prepare<[string], { revision: number; pinned_at: string | null; deleted_at: string | null }>(
        'SELECT revision,pinned_at,deleted_at FROM projects WHERE id=?',
      )
      .get(id);
    if (!project || project.deleted_at) return rejected('TARGET_NOT_FOUND');
    if (cmd.type === 'remove_project' && id === DEFAULT_PROJECT_ID)
      return rejected('CAPABILITY_DENIED');
    if (cmd.expectedRevision !== project.revision) return rejected('REVISION_CONFLICT');
    const at = clock.nowIso();
    const event: ProjectLifecycleEvent = {
      type: cmd.type === 'remove_project' ? 'project.deleted' : 'project.meta-updated',
      ...(cmd.type === 'define_task'
        ? { task: { taskId: cmd.commandId, name: cmd.name, command: cmd.command } }
        : {}),
      commandId: cmd.commandId,
      projectId: id,
      revision: project.revision + 1,
      pinnedAt:
        cmd.type === 'pin_project'
          ? cmd.pinned
            ? (project.pinned_at ?? at)
            : null
          : project.pinned_at,
      deletedAt: cmd.type === 'remove_project' ? at : null,
    };
    db.prepare(
      'UPDATE projects SET pinned_at=?,deleted_at=?,revision=?,updated_at=? WHERE id=?',
    ).run(event.pinnedAt, event.deletedAt, event.revision, at, id);
    if (cmd.type === 'remove_project') {
      clearDeletedProjectRoutes(db, id);
      db.prepare('DELETE FROM proof_auto_runs WHERE project_id=?').run(id);
      db.prepare('DELETE FROM project_auto_capture_grants WHERE project_id=?').run(id);
      db.prepare('DELETE FROM project_auto_capture WHERE project_id=?').run(id);
      db.prepare(
        'DELETE FROM proof_session_capture_clock WHERE session_id IN (SELECT id FROM work_sessions WHERE project_id=?)',
      ).run(id);
    }
    db.prepare(
      'INSERT INTO project_lifecycle_events(command_id,project_id,request,event,recorded_at) VALUES(?,?,?,?,?)',
    ).run(cmd.commandId, id, request, JSON.stringify(event), at);
    return { ok: true as const, event };
  })();
}

export function projectTasks(db: Db, projectId: string) {
  const project = db
    .prepare<[string], { revision: number }>(
      'SELECT revision FROM projects WHERE id=? AND deleted_at IS NULL',
    )
    .get(projectId);
  if (!project) return null;
  const tasks = db
    .prepare<[string], string>(
      "SELECT json_extract(event,'$.task') FROM project_lifecycle_events WHERE project_id=? AND json_type(event,'$.task')='object' ORDER BY rowid",
    )
    .pluck()
    .all(projectId);
  return {
    revision: project.revision,
    tasks: tasks.map((value) => JSON.parse(value) as DefinedProjectTask),
  };
}

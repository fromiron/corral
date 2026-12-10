import {
  Identifier,
  type PermissionMode,
  type PermissionSetting,
  ResolvedPermissionMode,
  SetPermissionMode,
} from '@corral/contracts';
import { type Coordinator, type CoordinatorDeps, resolvePermissionMode } from '@corral/core';
import { type Db, hasReviewOrigin } from '@corral/storage-sqlite';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { WorkspaceError, type WorkspaceService } from './files/service.ts';

type Scope = 'personal' | 'project' | 'conversation';
const tables = {
  personal: 'personal_permission_setting',
  project: 'projects',
  conversation: 'work_sessions',
} as const;
const query = z.strictObject({ target: z.literal('worktree').optional() });

export class PermissionSettings {
  private readonly db: Db;
  private readonly files: Pick<WorkspaceService, 'sessionFiles' | 'sessionTrusted'>;
  constructor(db: Db, files: Pick<WorkspaceService, 'sessionFiles' | 'sessionTrusted'>) {
    this.db = db;
    this.files = files;
  }

  read(scope: Scope, id: string | number): PermissionSetting {
    const row = this.db
      .prepare<[string | number], PermissionSetting>(
        `SELECT permission_mode AS permissionMode, permission_revision AS revision FROM ${tables[scope]} WHERE id=?`,
      )
      .get(id);
    if (!row)
      throw new WorkspaceError('TARGET_NOT_FOUND', 'Permission setting target does not exist');
    return row;
  }

  save(scope: Scope, id: string | number, input: SetPermissionMode) {
    const saved = this.db
      .prepare(
        `UPDATE ${tables[scope]} SET permission_mode=?, permission_revision=permission_revision+1 WHERE id=? AND permission_revision=?`,
      )
      .run(input.permissionMode, id, input.expectedRevision);
    if (!saved.changes) {
      this.read(scope, id);
      throw new WorkspaceError('REVISION_CONFLICT', 'Permission setting revision changed');
    }
  }

  defaults: NonNullable<CoordinatorDeps['permissionDefaults']> = (sessionId, plannedWorktree) => {
    if (!sessionId) return { kind: 'sessionless' };
    const row = this.db
      .prepare<
        [string],
        {
          conversation: PermissionMode | null;
          project: PermissionMode | null;
          personal: PermissionMode | null;
          review: number;
          derived: number;
          parent: string | null;
          git: number | null;
        }
      >(
        `SELECT s.permission_mode AS conversation, p.permission_mode AS project,
        u.permission_mode AS personal, s.review_pr_origin_json IS NOT NULL AS review,
        s.permission_review_copy AS derived, s.parent_session_id AS parent, b.is_git AS git
       FROM work_sessions s JOIN projects p ON p.id=s.project_id CROSS JOIN personal_permission_setting u
       LEFT JOIN workspace_bindings b ON b.project_id=p.id WHERE s.id=?`,
      )
      .get(sessionId);
    if (!row) return { kind: 'unavailable' };
    if (row.review) return { kind: 'pr_review', conversation: row.conversation };
    if (row.derived || (row.parent && hasReviewOrigin(this.db, row.parent)))
      return { kind: 'review_copy', conversation: row.conversation };
    if (!this.files.sessionTrusted(sessionId))
      return { kind: 'untrusted', conversation: row.conversation };
    const { mode } = this.files.sessionFiles(sessionId);
    const kind =
      mode === 'copy' || (mode === 'direct' && plannedWorktree && row.git)
        ? 'worktree'
        : mode === 'direct'
          ? 'direct'
          : 'unavailable';
    return { kind, conversation: row.conversation, project: row.project, personal: row.personal };
  };

  comparisonPermission = (
    sessionId: string,
    commandId: string,
  ): ResolvedPermissionMode | undefined => {
    const json = this.db
      .prepare<
        [string, string],
        { value: string }
      >(`SELECT c.permission_json AS value FROM comparison_commands c
      JOIN work_sessions s ON s.parent_session_id=c.parent_session_id AND json_extract(s.comparison_origin_json,'$.commandId')=c.command_id
      JOIN sub_session_commands sc ON sc.session_id=s.id WHERE s.id=? AND sc.command_id=?`)
      .get(sessionId, commandId);
    return json ? ResolvedPermissionMode.parse(JSON.parse(json.value)) : undefined;
  };
}

export function registerPermissionSettings(
  app: FastifyInstance,
  settings: PermissionSettings,
  coordinator: Coordinator,
) {
  const session = z.strictObject({ id: Identifier });
  const origin = session.extend({ originRunId: Identifier, approvalId: Identifier });
  for (const method of ['GET', 'DELETE'] as const) {
    const base = '/api/v1/sessions/:id/permission-grants';
    app.route({
      method,
      url: method === 'GET' ? base : base + '/:originRunId/:approvalId',
      handler(request, reply) {
        const params = (method === 'GET' ? session : origin).safeParse(request.params);
        if (
          !params.success ||
          request.body !== undefined ||
          !z.strictObject({}).safeParse(request.query).success
        )
          return reply
            .code(400)
            .send({ error: { code: 'SCHEMA_INVALID', message: 'Invalid grant request' } });
        try {
          settings.read('conversation', params.data.id);
          if (method === 'GET')
            return { grants: coordinator.listConversationGrants(params.data.id) };
          const { id, originRunId, approvalId } = origin.parse(request.params);
          if (!coordinator.revokeConversationGrant(id, originRunId, approvalId))
            throw new WorkspaceError(
              'TARGET_NOT_FOUND',
              'Approval does not belong to this conversation',
            );
          return reply.code(204).send();
        } catch (error) {
          if (error instanceof WorkspaceError && error.code === 'TARGET_NOT_FOUND')
            return reply.code(404).send({ error: { code: error.code, message: error.message } });
          return reply.code(503).send({
            error: { code: 'STORAGE_UNAVAILABLE', message: 'Approval storage is unavailable' },
          });
        }
      },
    });
  }
  const paths = {
    personal: 'settings',
    project: 'projects/:id',
    conversation: 'sessions/:id',
  } as const;
  for (const scope of ['personal', 'project', 'conversation'] as const) {
    app.route<{ Params: { id: string } }>({
      method: ['GET', 'POST'],
      url: `/api/v1/${paths[scope]}/permission-mode`,
      handler: (request, reply) => {
        const id = scope === 'personal' ? 1 : request.params.id;
        const target = (scope === 'conversation' ? query : z.strictObject({})).safeParse(
          request.query,
        );
        const input = request.method === 'POST' ? SetPermissionMode.safeParse(request.body) : null;
        if (!target.success || (input && !input.success))
          return reply
            .code(400)
            .send({ error: { code: 'SCHEMA_INVALID', message: 'Invalid permission setting' } });
        try {
          if (input?.success) settings.save(scope, id, input.data);
          const setting = settings.read(scope, id);
          if (scope === 'conversation') {
            const defaults = settings.defaults(request.params.id, 'target' in target.data);
            return {
              ...setting,
              effective: resolvePermissionMode(defaults),
              default: resolvePermissionMode({ ...defaults, conversation: null }),
            };
          }
          if (scope === 'project') {
            const personal = settings.read('personal', 1).permissionMode;
            return { ...setting, inherited: coordinator.inheritedWorktreePermission(personal) };
          }
          return { ...setting, inherited: coordinator.inheritedWorktreePermission(null) };
        } catch (error) {
          if (!(error instanceof WorkspaceError)) throw error;
          return reply
            .code(error.code === 'TARGET_NOT_FOUND' ? 404 : 409)
            .send({ error: { code: error.code, message: error.message } });
        }
      },
    });
  }
}

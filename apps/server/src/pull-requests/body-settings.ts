import { DEFAULT_PR_BODY_SETTINGS, type ErrorCode, PrBodySettings } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

type ProjectParams = { Params: { projectId: string } };

export function readPrBodySettings(db: Db, projectId: string): PrBodySettings {
  const row = db
    .prepare('SELECT config_json FROM project_pr_body WHERE project_id=?')
    .get(projectId) as { config_json: string } | undefined;
  if (!row) return DEFAULT_PR_BODY_SETTINGS;
  const stored = PrBodySettings.safeParse(JSON.parse(row.config_json));
  return stored.success ? stored.data : DEFAULT_PR_BODY_SETTINGS;
}

export function registerPrBodySettings(
  app: FastifyInstance,
  deps: {
    db: Db;
    now: () => string;
    parse: <T>(schema: z.ZodType<T>, request: FastifyRequest, reply: FastifyReply) => T | null;
    fail: (reply: FastifyReply, code: ErrorCode, message: string) => FastifyReply;
  },
) {
  const { db, now, parse, fail } = deps;
  const path = '/api/v1/projects/:projectId/pr-body';
  const exists = (id: string) =>
    db.prepare('SELECT 1 FROM projects WHERE id=? AND deleted_at IS NULL').get(id);
  app.get<ProjectParams>(path, async (request, reply) => {
    const { projectId } = request.params;
    if (!exists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    return { settings: readPrBodySettings(db, projectId) };
  });
  app.put<ProjectParams>(path, async (request, reply) => {
    const { projectId } = request.params;
    if (!exists(projectId)) return fail(reply, 'TARGET_NOT_FOUND', 'no such project');
    const settings = parse(PrBodySettings, request, reply);
    if (!settings) return reply;
    db.prepare(
      'INSERT INTO project_pr_body(project_id,config_json,updated_at) VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET config_json=excluded.config_json,updated_at=excluded.updated_at',
    ).run(projectId, JSON.stringify(settings), now());
    return { settings };
  });
}

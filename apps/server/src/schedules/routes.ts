import { CreateScheduleRequest, Identifier, ScheduleDraft } from '@corral/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ScheduleError, type ScheduleService } from './service.ts';

const revision = z.strictObject({ expectedRevision: z.int().positive() });
const invalid = (reply: FastifyReply) =>
  reply.code(400).send({ error: { code: 'SCHEMA_INVALID', message: 'Invalid schedule request.' } });

export function registerScheduleRoutes(app: FastifyInstance, service: ScheduleService) {
  app.register(async (routes) => {
    routes.setErrorHandler((error, _request, reply) => {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        typeof error.code === 'string' &&
        error.code.startsWith('SQLITE_')
      )
        return reply.code(503).send({
          error: { code: 'STORAGE_UNAVAILABLE', message: 'Schedule storage is unavailable.' },
        });
      if (!(error instanceof ScheduleError)) throw error;
      const status =
        error.code === 'TARGET_NOT_FOUND' ? 404 : error.code === 'SCHEMA_INVALID' ? 400 : 409;
      return reply.code(status).send({ error: { code: error.code, message: error.message } });
    });
    routes.get('/api/v1/schedules', async () => ({ schedules: service.list() }));
    routes.post('/api/v1/schedules', async (req, reply) => {
      const parsed = CreateScheduleRequest.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      const { commandId, ...draft } = parsed.data;
      return reply.code(201).send(service.create(draft, commandId));
    });
    const url = '/api/v1/schedules/:id';
    type Target = { Params: { id: string } };
    routes.put<Target>(url, async (req, reply) => {
      const parsed = revision.extend({ draft: ScheduleDraft }).safeParse(req.body);
      return parsed.success
        ? service.update(req.params.id, parsed.data.draft, parsed.data.expectedRevision)
        : invalid(reply);
    });
    routes.delete<Target>(url, async (req, reply) => {
      const parsed = revision.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      service.remove(req.params.id, parsed.data.expectedRevision);
      return reply.code(204).send();
    });
    for (const action of ['pause', 'resume'] as const) {
      routes.post<Target>(url + '/' + action, async (req, reply) => {
        const parsed = revision.safeParse(req.body);
        return parsed.success
          ? service.enable(req.params.id, parsed.data.expectedRevision, action === 'resume')
          : invalid(reply);
      });
    }
    routes.post<Target>(url + '/run', async (req, reply) => {
      const parsed = revision.extend({ commandId: Identifier }).safeParse(req.body);
      return parsed.success
        ? service.runNow(req.params.id, parsed.data.expectedRevision, parsed.data.commandId)
        : invalid(reply);
    });
    routes.get<Target>(url + '/occurrences', async (req, reply) => {
      const query = z
        .strictObject({
          limit: z.coerce.number().int().min(1).max(100).optional(),
          before: Identifier.optional(),
        })
        .safeParse(req.query);
      return query.success
        ? service.history(req.params.id, query.data.limit, query.data.before)
        : invalid(reply);
    });
  });
}

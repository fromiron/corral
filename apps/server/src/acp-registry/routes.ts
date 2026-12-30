import type { FastifyInstance } from 'fastify';
import { respond } from '../repo-config/routes.ts';
import type { AgentRegistry } from './service.ts';
export function registerExternalAgents(
  app: FastifyInstance,
  registry: AgentRegistry,
  retire?: (agentId: string) => Promise<void>,
) {
  const path = '/api/v1/external-agents';
  type Params = { Params: { agentId: string } };
  app.get<{ Querystring: { onPath?: string } }>(path, (req) =>
    registry.list(req.query.onPath === '1'),
  );
  app.post(path, (req, reply) => respond(reply, () => registry.register(req.body)));
  app.get(`${path}/registry`, (_req, reply) => respond(reply, () => registry.listRegistry()));
  app.post(`${path}/registry/install`, (req, reply) =>
    respond(reply, () => registry.installRegistry(req.body)),
  );
  app.patch<Params>(`${path}/:agentId`, (req, reply) =>
    respond(reply, () => registry.update(req.params.agentId, req.body)),
  );
  app.delete<Params>(`${path}/:agentId`, (req, reply) =>
    respond(reply, async () => {
      const result = await registry.remove(req.params.agentId);
      await retire?.(req.params.agentId);
      return result;
    }),
  );
  app.post<Params>(`${path}/:agentId/check`, (req, reply) =>
    respond(reply, () => registry.check(req.params.agentId)),
  );
  app.post<Params>(`${path}/:agentId/login`, (req, reply) =>
    respond(reply, () => registry.login(req.params.agentId)),
  );
  app.post<Params>(`${path}/:agentId/discover-catalog`, (req, reply) =>
    respond(reply, () => registry.discoverCatalog(req.params.agentId)),
  );
}

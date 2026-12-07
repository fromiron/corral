import type { FastifyInstance } from 'fastify';
import { respond } from '../repo-config/routes.ts';
import type { AgentRegistry } from './service.ts';
export function registerExternalAgents(app: FastifyInstance, registry: AgentRegistry) {
  const path = '/api/v1/external-agents';
  type Params = { Params: { agentId: string } };
  app.get(path, () => registry.list());
  app.post(path, (req, reply) => respond(reply, () => registry.register(req.body)));
  app.patch<Params>(`${path}/:agentId`, (req, reply) =>
    respond(reply, () => registry.update(req.params.agentId, req.body)),
  );
  app.delete<Params>(`${path}/:agentId`, (req, reply) =>
    respond(reply, () => registry.remove(req.params.agentId)),
  );
  app.post<Params>(`${path}/:agentId/check`, (req, reply) =>
    respond(reply, () => registry.check(req.params.agentId)),
  );
  app.post<Params>(`${path}/:agentId/discover-catalog`, (req, reply) =>
    respond(reply, () => registry.discoverCatalog(req.params.agentId)),
  );
}

import {
  Identifier,
  PlaybookFileId,
  PlaybookLocation,
  PreviewPlaybook,
  SavePlaybook,
  TrustPlaybook,
} from '@corral/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { respond } from '../repo-config/routes.ts';
import type { Playbooks } from './service.ts';

export function registerPlaybooks(app: FastifyInstance, service: Playbooks) {
  const path = '/api/v1/projects/:projectId/playbooks';
  type Project = { Params: { projectId: string } };
  const query = z.strictObject({ sessionId: Identifier.optional() });
  app.get<Project>(path, (req, reply) =>
    respond(reply, () => {
      const { sessionId, details } = query
        .extend({ details: z.literal('1').optional() })
        .parse(req.query);
      const catalog = service.catalog(req.params.projectId, sessionId);
      if (details) return catalog;
      return [
        ...catalog.builtin,
        ...catalog.files
          .filter(
            (file) => file.trusted && !file.missing.checkIds.length && !file.missing.skills.length,
          )
          .map((file) => file.snapshot),
      ];
    }),
  );
  app.get<Project>(`${path}/versions`, (req, reply) =>
    respond(reply, () => {
      const { scope, id, sessionId } = query
        .extend({ scope: PlaybookLocation.shape.scope, id: PlaybookFileId })
        .parse(req.query);
      return service.versions(req.params.projectId, scope, id, sessionId);
    }),
  );
  app.post<Project>(`${path}/preview`, (req, reply) =>
    respond(reply, () => service.preview(req.params.projectId, PreviewPlaybook.parse(req.body))),
  );
  app.post<Project>(path, (req, reply) =>
    respond(reply, () => service.save(req.params.projectId, SavePlaybook.parse(req.body))),
  );
  app.post<Project>(`${path}/trust`, (req, reply) =>
    respond(reply, () => service.trust(req.params.projectId, TrustPlaybook.parse(req.body))),
  );
}

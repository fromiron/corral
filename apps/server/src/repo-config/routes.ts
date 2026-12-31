import {
  ContentHash,
  PreviewProjectInstructions,
  RevokeProjectInstructions,
  SharedRegistrationPreview,
  TrustProjectInstructions,
} from '@corral/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError, z } from 'zod';
import { ContentReviewRequired } from './decisions.ts';
import { PathError } from './paths.ts';
import type { SharedConfig } from './service.ts';
export class FeatureError extends Error {
  readonly code: string;
  readonly status: number;
  readonly reason: string | undefined;
  constructor(status: number, code: string, message: string, reason?: string) {
    super(message);
    this.code = code;
    this.status = status;
    this.reason = reason;
  }
}
export function conflict(message = 'The target changed while you were reading') {
  return new FeatureError(409, 'REVISION_CONFLICT', message);
}
export function missing(message: string, reason?: string) {
  return new FeatureError(404, 'TARGET_NOT_FOUND', message, reason);
}
export async function respond(reply: FastifyReply, work: () => unknown) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ContentReviewRequired)
      return reply.code(403).send({
        error: {
          code: error.code,
          message: error.message,
          recovery: { kind: 'review_repository_trust' },
        },
      });
    if (error instanceof FeatureError)
      return reply
        .code(error.status)
        .send({ error: { code: error.code, message: error.message, reason: error.reason } });
    if (error instanceof PathError)
      return reply.code(400).send({ error: { code: 'SCHEMA_INVALID', message: error.message } });
    if (error instanceof ZodError)
      return reply
        .code(400)
        .send({ error: { code: 'SCHEMA_INVALID', message: 'Invalid request fields' } });
    throw error;
  }
}
export function registerSharedConfig(
  app: FastifyInstance,
  config: SharedConfig,
  source: (id: string) => string | null,
) {
  const path = '/api/v1/projects/:projectId/shared-config';
  type Params = { Params: { projectId: string } };
  const instructions = '/api/v1/projects/:projectId/instructions';
  app.get<Params>(instructions, (req, reply) =>
    respond(reply, () => {
      source(req.params.projectId);
      return config.instructions.status(req.params.projectId);
    }),
  );
  app.post<Params>(`${instructions}/preview`, (req, reply) =>
    respond(reply, () => {
      reply.header('Cache-Control', 'no-store');
      const input = PreviewProjectInstructions.parse(req.body);
      return config.instructions.preview(req.params.projectId, input.source);
    }),
  );
  app.post<Params>(`${instructions}/trust`, (req, reply) =>
    respond(reply, () => {
      const input = TrustProjectInstructions.parse(req.body);
      return config.instructions.trust(req.params.projectId, input.source, input.expectedHash);
    }),
  );
  app.post<Params>(`${instructions}/revoke`, (req, reply) =>
    respond(reply, () => {
      const input = RevokeProjectInstructions.parse(req.body);
      return config.instructions.revoke(req.params.projectId, input.revision);
    }),
  );
  const launch = `${path}/scenarios/:scenarioId/launch`;
  type Launch = { Params: { projectId: string; scenarioId: string } };
  app.get<Launch>(launch, (req, reply) =>
    respond(reply, () => config.scenarioLaunch(req.params.projectId, req.params.scenarioId)),
  );
  app.post<Launch>(launch, (req, reply) =>
    respond(reply, () => {
      const body = z
        .strictObject({ fingerprint: ContentHash, trusted: z.boolean() })
        .parse(req.body);
      return config.trustScenario(
        req.params.projectId,
        req.params.scenarioId,
        body.fingerprint,
        body.trusted,
      );
    }),
  );
  app.post<Params>(path, (req, reply) =>
    respond(reply, () =>
      config.preview(req.params.projectId, SharedRegistrationPreview.parse(req.body)),
    ),
  );
  app.get<Params>(path, (req, reply) =>
    respond(reply, () => config.status(req.params.projectId, source(req.params.projectId))),
  );
  app.post<Params>(`${path}/trust`, (req, reply) =>
    respond(reply, () =>
      config.trust(
        req.params.projectId,
        source(req.params.projectId),
        z.strictObject({ expectedHash: ContentHash }).parse(req.body).expectedHash,
      ),
    ),
  );
  app.post<Params>(`${path}/revoke`, (req, reply) =>
    respond(reply, () => {
      const root = source(req.params.projectId);
      config.revoke(req.params.projectId);
      return config.status(req.params.projectId, root);
    }),
  );
}

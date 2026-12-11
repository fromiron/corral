import type { ErrorCode, PrBodyWriteState } from '@corral/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

const AddEvidenceBlock = z.strictObject({ number: z.int().positive() });

export interface PrBodyRouteDeps {
  watched(sessionId: string): { number: number; repo: string; base: string; branch: string } | null;
  insert(
    sessionId: string,
    target: { number: number; repo: string; base: string; branch: string },
  ): Promise<PrBodyWriteState | null>;
  sessionExists(sessionId: string): Promise<boolean>;
  fail(reply: FastifyReply, code: ErrorCode, message: string): FastifyReply;
}

export function registerPrBodyRoutes(app: FastifyInstance, deps: PrBodyRouteDeps) {
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/pull-request/evidence-block',
    async (request, reply) => {
      const body = AddEvidenceBlock.safeParse(request.body);
      if (!body.success)
        return deps.fail(reply, 'SCHEMA_INVALID', 'request does not match the schema');
      const { sessionId } = request.params;
      if (!(await deps.sessionExists(sessionId)))
        return deps.fail(reply, 'TARGET_NOT_FOUND', 'no such session');
      const target = deps.watched(sessionId);
      if (!target || target.number !== body.data.number)
        return deps.fail(
          reply,
          'REVISION_CONFLICT',
          'The conversation no longer watches this open pull request.',
        );
      const state = await deps.insert(sessionId, target);
      if (!state)
        return deps.fail(reply, 'PULL_REQUEST_READ_FAILED', 'The pull request could not be read');
      return { state };
    },
  );
}

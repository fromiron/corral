import {
  type ErrorCode,
  MeetingAdoptDecisionRequest,
  MeetingBoardRequest,
  MeetingJudgeUpdate,
  MeetingRoundRequest,
  MeetingWithdrawDecisionRequest,
  QueuedMeetingMessage,
} from '@corral/contracts';
import type { MeetingDecisionsService, MeetingResult, MeetingService } from '@corral/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { ModelRegistry } from './models/index.ts';

type SessionParams = { Params: { sessionId: string } };
type MeetingFailure = Extract<MeetingResult, { ok: false }>;
type MeetingResponse = { ok: true } | MeetingFailure;
const errors = {
  not_found: 'TARGET_NOT_FOUND',
  busy: 'RUN_ALREADY_ACTIVE',
  conflict: 'IDEMPOTENCY_CONFLICT',
  storage_unavailable: 'STORAGE_UNAVAILABLE',
  invalid: 'SCHEMA_INVALID',
} satisfies Record<MeetingFailure['error'], ErrorCode>;

export function registerMeetingRoutes(
  app: FastifyInstance,
  options: {
    meetings: MeetingService;
    meetingDecisions: MeetingDecisionsService;
    registry: ModelRegistry | null;
    parse<T>(schema: z.ZodType<T>, request: FastifyRequest, reply: FastifyReply): T | null;
    fail(reply: FastifyReply, code: ErrorCode, message: string): FastifyReply;
  },
) {
  const { meetings, meetingDecisions, registry, parse, fail } = options;
  const base = '/api/v1/sessions/:sessionId/meeting';
  const meetingReply = async (reply: FastifyReply, sessionId: string, result: MeetingResponse) => {
    if (!result.ok) return fail(reply, errors[result.error], result.message);
    return reply.send({ ...result, view: await meetings.view(sessionId) });
  };
  function command<T>(
    schema: z.ZodType<T>,
    execute: (sessionId: string, body: T) => Promise<MeetingResponse>,
  ) {
    return async (request: FastifyRequest<SessionParams>, reply: FastifyReply) => {
      const body = parse(schema, request, reply);
      if (!body) return reply;
      const { sessionId } = request.params;
      return meetingReply(reply, sessionId, await execute(sessionId, body));
    };
  }

  app.get('/api/v1/meeting-judges', async () => registry?.meetingJudges() ?? []);
  app.put<SessionParams>(`${base}/judge`, async (request, reply) => {
    const body = parse(MeetingJudgeUpdate, request, reply);
    if (!body) return reply;
    if (body.judge && !(await registry?.canJudge(body.judge)))
      return fail(reply, 'SCHEMA_INVALID', 'Choose a connected meeting judge.');
    const { sessionId } = request.params;
    return meetingReply(reply, sessionId, await meetings.setJudge(sessionId, body));
  });
  app.get<SessionParams>(
    base,
    async (request, reply) =>
      (await meetings.view(request.params.sessionId)) ??
      fail(reply, 'TARGET_NOT_FOUND', 'no such meeting'),
  );
  app.post<SessionParams>(
    `${base}/rounds`,
    command(MeetingRoundRequest, (id, body) => meetings.send(id, body)),
  );
  app.post<SessionParams>(
    `${base}/board`,
    command(MeetingBoardRequest, (id, body) => meetings.board(id, body)),
  );
  app.post<{ Params: { sessionId: string; roundId: string } }>(
    `${base}/rounds/:roundId/stop`,
    async (request, reply) => {
      const { sessionId, roundId } = request.params;
      return meetingReply(reply, sessionId, await meetings.stop(sessionId, roundId));
    },
  );
  app.post<SessionParams>(`${base}/queued/send`, async ({ params: { sessionId } }, reply) =>
    meetingReply(reply, sessionId, await meetings.sendQueued(sessionId)),
  );
  app.delete<SessionParams>(`${base}/queued`, async ({ params: { sessionId } }, reply) =>
    meetingReply(reply, sessionId, await meetings.dropQueued(sessionId)),
  );
  app.patch<SessionParams>(
    `${base}/queued`,
    command(QueuedMeetingMessage, (id, body) => meetings.editQueued(id, body)),
  );
  app.post<SessionParams>(
    `${base}/decisions`,
    command(MeetingAdoptDecisionRequest, (id, body) => meetingDecisions.adopt(id, body)),
  );
  app.post<SessionParams>(
    `${base}/decisions/withdraw`,
    command(MeetingWithdrawDecisionRequest, (id, body) => meetingDecisions.withdraw(id, body)),
  );
}

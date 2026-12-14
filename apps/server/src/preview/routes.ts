import {
  Identifier,
  OpenPreviewCandidate,
  type PreviewCandidateList,
  PreviewControlError,
  PreviewControlRequest,
  PreviewControlState,
  PreviewControlViewer,
} from '@corral/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SECURITY_HEADERS } from '../security.ts';
import { boundedSseWriter } from '../sse.ts';
import type { PreviewService } from './service.ts';
import { BrowserControlInterrupted } from './session-control.ts';
import type { PreviewToolsBroker } from './tools.ts';

/** Uses the app's existing session/CSRF hooks. Rendering uses a different listener. */
export function registerPreviewRoutes(
  app: FastifyInstance,
  previews: PreviewService,
  options: {
    tools?: PreviewToolsBroker;
    streams: Set<() => void>;
    sessionExists: (sessionId: string) => boolean;
  },
) {
  const { tools, streams, sessionExists } = options;
  const params = z.object({ sessionId: z.string().min(1).max(200) });
  const controlParams = z.strictObject({ sessionId: Identifier, leaseId: Identifier });
  if (tools)
    for (const action of ['status', 'take', 'release'] as const) {
      app.route({
        method: action === 'status' ? 'GET' : 'POST',
        url: `/api/v1/sessions/:sessionId/previews/:leaseId/control/${action}`,
        async handler(request, reply) {
          const target = controlParams.safeParse(request.params);
          const input =
            action === 'status'
              ? PreviewControlViewer.safeParse(request.query)
              : PreviewControlRequest.safeParse(request.body);
          if (!target.success || !input.success)
            return reply.code(400).send({ code: 'SCHEMA_INVALID' });
          try {
            const state = await tools.control(
              target.data.sessionId,
              target.data.leaseId,
              action,
              input.data,
            );
            if (!state) return reply.code(404).send({ code: 'NOT_FOUND' });
            return reply.header('cache-control', 'no-store').send(PreviewControlState.parse(state));
          } catch (error) {
            if (!(error instanceof BrowserControlInterrupted)) throw error;
            return reply
              .code(error.reason === 'closed' ? 410 : error.reason === 'viewerMismatch' ? 403 : 409)
              .send(PreviewControlError.parse({ code: error.name, reason: error.reason }));
          }
        },
      });
    }
  if (tools)
    app.get('/api/v1/sessions/:sessionId/preview-evidence/:evidenceId', async (request, reply) => {
      const parsed = params
        .extend({ evidenceId: z.string().regex(/^[a-f0-9]{64}$/) })
        .safeParse(request.params);
      if (!parsed.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
      if (!sessionExists(parsed.data.sessionId)) return reply.code(404).send({ code: 'NOT_FOUND' });
      const result = await tools.evidence(parsed.data.sessionId, parsed.data.evidenceId);
      if (!result) return reply.code(404).send({ code: 'NOT_FOUND' });
      return reply
        .type(result.contentType)
        .header('cache-control', 'private, no-store')
        .send(result.bytes);
    });
  app.get('/api/v1/sessions/:sessionId/previews', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
    if (!sessionExists(parsed.data.sessionId))
      return reply.code(404).send({ code: 'TARGET_NOT_FOUND' });
    return reply
      .header('cache-control', 'private, no-store')
      .send(previews.list(parsed.data.sessionId));
  });
  const candidateList = (sessionId: string): PreviewCandidateList => ({
    candidates: previews.candidates?.list(sessionId) ?? [],
  });
  app.get('/api/v1/sessions/:sessionId/previews/candidates', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
    if (!sessionExists(parsed.data.sessionId))
      return reply.code(404).send({ code: 'TARGET_NOT_FOUND' });
    return reply
      .header('cache-control', 'private, no-store')
      .send(candidateList(parsed.data.sessionId));
  });
  app.get('/api/v1/sessions/:sessionId/previews/events', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
    const { sessionId } = parsed.data;
    if (!sessionExists(sessionId)) return reply.code(404).send({ code: 'TARGET_NOT_FOUND' });
    if (streams.size >= 16) return reply.code(429).send({ code: 'LIMIT_REACHED' });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-accel-buffering': 'no',
    });
    const close = () => res.destroy();
    const send = boundedSseWriter(res, close);
    const changed = () =>
      send(`event: workspace.preview\ndata: ${JSON.stringify(candidateList(sessionId))}\n\n`);
    const unsubscribe = previews.onChange(sessionId, changed);
    const offCandidates = previews.candidates?.onChange(sessionId, changed);
    const heartbeat = setInterval(() => send(': ping\n\n'), 15_000);
    heartbeat.unref();
    streams.add(close);
    res.once('close', () => {
      unsubscribe();
      offCandidates?.();
      clearInterval(heartbeat);
      streams.delete(close);
    });
    changed();
  });
  app.post('/api/v1/sessions/:sessionId/previews', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    const input = z
      .union([
        OpenPreviewCandidate,
        z.strictObject({
          path: z.string().min(1).max(4096),
          runId: z.string().min(1).max(200).optional(),
        }),
        z.strictObject({
          operationId: z.string().min(1).max(200),
          port: z.int().min(1024).max(65535),
          entryPath: z.string().min(1).max(4096).optional(),
        }),
      ])
      .safeParse(request.body);
    if (!parsed.success || !input.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
    try {
      return reply.code(201).send(await previews.start(parsed.data.sessionId, input.data));
    } catch {
      return reply.code(403).send({
        code: 'CAPABILITY_DENIED',
        message:
          'path' in input.data
            ? 'Preview requires a supported file in a session working copy.'
            : 'The service is unavailable or its socket ownership could not be confirmed.',
      });
    }
  });
  app.delete('/api/v1/sessions/:sessionId/previews/:leaseId', async (request, reply) => {
    const parsed = params.extend({ leaseId: z.string().min(1).max(200) }).safeParse(request.params);
    if (!parsed.success) return reply.code(400).send({ code: 'SCHEMA_INVALID' });
    try {
      await previews.stop(parsed.data.sessionId, parsed.data.leaseId);
      return reply.code(204).send();
    } catch {
      return reply.code(404).send({ code: 'NOT_FOUND', message: 'Preview not found.' });
    }
  });
}

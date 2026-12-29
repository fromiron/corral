import {
  type ErrorCode,
  GitHubNumber,
  type PrEvidenceBlockResult,
  PullRequestCheckLogQuery,
  type PullRequestChecksRerun,
  PullRequestDetailQuery,
  PullRequestDiffQuery,
  PullRequestTimelineQuery,
  RefreshPrEvidenceBlock,
  RerunPullRequestChecks,
} from '@corral/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { WorkspaceError } from '../files/service.ts';
import type { PrBodyWriter } from './body.ts';
import type { PullRequestDetails } from './detail.ts';
import { GhOutputLimit } from './gh.ts';
import { type PullRequestOperations, prFailure } from './operations.ts';
import { PrReadError } from './review-sessions.ts';

const AddEvidenceBlock = z.strictObject({ number: GitHubNumber });
const root = '/api/v1/sessions/:sessionId/pull-request';
interface Params {
  Params: { sessionId: string };
}
export interface PrBodyRouteDeps {
  watched(sessionId: string): { number: number; repo: string; base: string; branch: string } | null;
  details: PullRequestDetails;
  writer: PrBodyWriter;
  operations: PullRequestOperations;
  sessionExists(sessionId: string): Promise<boolean>;
  fail(
    reply: FastifyReply,
    code: ErrorCode,
    message: string,
    owner?: undefined,
    reason?: string,
  ): FastifyReply;
}
function failure(error: unknown) {
  if (error instanceof GhOutputLimit)
    return { ...prFailure('PULL_REQUEST_READ_FAILED', 'read_failed'), message: error.message };
  if (error instanceof WorkspaceError)
    return {
      ok: false as const,
      code: error.code,
      message: error.message,
      reason: error.code === 'CAPABILITY_DENIED' ? 'read_only' : 'pr_changed',
    };
  const reason = error instanceof PrReadError ? error.kind : 'read_failed';
  return prFailure(
    reason === 'read_failed' ? 'PULL_REQUEST_READ_FAILED' : 'CAPABILITY_DENIED',
    reason,
  );
}
export function registerPrBodyRoutes(app: FastifyInstance, deps: PrBodyRouteDeps) {
  const { details, writer, fail } = deps;
  const refused = (reply: FastifyReply, error: unknown) => {
    const result = failure(error);
    return fail(reply, result.code, result.message, undefined, result.reason);
  };
  function read<T>(
    path: string,
    schema: z.ZodType<T>,
    load: (id: string, query: T) => Promise<unknown>,
  ) {
    app.get<Params & { Querystring: Record<string, unknown> }>(
      root + '/' + path,
      async (request, reply) => {
        const number = request.query.number;
        const query = schema.safeParse({
          ...request.query,
          number: typeof number === 'string' && /^[1-9]\d*$/.test(number) ? Number(number) : null,
        });
        if (!query.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid PR query');
        try {
          return await load(request.params.sessionId, query.data);
        } catch (error) {
          return refused(reply, error);
        }
      },
    );
  }
  read('detail', PullRequestDetailQuery, (id, query) => details.detail(id, query));
  read('timeline', PullRequestTimelineQuery, (id, query) => details.timeline(id, query));
  read('diff', PullRequestDiffQuery, (id, query) => details.diff(id, query));
  read('check-log', PullRequestCheckLogQuery, (id, query) => details.checkLog(id, query));
  app.post<Params>(root + '/checks/rerun', async (request, reply) => {
    const body = RerunPullRequestChecks.safeParse(request.body);
    if (!body.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid rerun request');
    const { sessionId } = request.params;
    if (!(await deps.sessionExists(sessionId)))
      return fail(reply, 'TARGET_NOT_FOUND', 'No such session');
    const result = await deps.operations.run<PullRequestChecksRerun>(
      sessionId,
      'pr.checks.rerun',
      body.data,
      () =>
        details
          .rerunChecks(sessionId, body.data)
          .then((value) => ({ ok: true as const, value }), failure),
    );
    return result.ok
      ? result.value
      : fail(reply, result.code, result.message, undefined, result.reason);
  });
  app.post<Params>(root + '/evidence-block', async (request, reply) => {
    const body = AddEvidenceBlock.safeParse(request.body);
    if (!body.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid evidence request');
    const { sessionId } = request.params;
    if (!(await deps.sessionExists(sessionId)))
      return fail(reply, 'TARGET_NOT_FOUND', 'No such session');
    const target = deps.watched(sessionId);
    if (!target || target.number !== body.data.number)
      return fail(
        reply,
        'REVISION_CONFLICT',
        'The conversation no longer watches this open pull request.',
      );
    try {
      const query = { expectedRepository: target.repo, number: target.number };
      const initial = await details.author(sessionId, query);
      const state = await writer.insert(sessionId, target, () =>
        details.author(sessionId, query, {
          branch: target.branch,
          expectedHeadSha: initial.identity.headSha,
          comparisonIdentity: initial.identity,
        }),
      );
      return state
        ? { state }
        : fail(reply, 'PULL_REQUEST_READ_FAILED', 'The pull request could not be read');
    } catch (error) {
      return refused(reply, error);
    }
  });
  app.post<Params>(root + '/evidence-block/refresh', async (request, reply) => {
    const parsed = RefreshPrEvidenceBlock.safeParse(request.body);
    if (!parsed.success) return fail(reply, 'SCHEMA_INVALID', 'Invalid refresh request');
    const { sessionId } = request.params;
    if (!(await deps.sessionExists(sessionId)))
      return fail(reply, 'TARGET_NOT_FOUND', 'No such session');
    const body = parsed.data;
    const result = await deps.operations
      .run<PrEvidenceBlockResult>(sessionId, 'pr.refresh', body, async (recovery) => {
        const recoverDigest = recovery?.kind === 'pr.refresh' ? recovery.blockDigest : undefined;
        try {
          const watched = deps.watched(sessionId);
          if (
            !watched ||
            watched.number !== body.number ||
            watched.repo.toLowerCase() !== body.expectedRepository.toLowerCase() ||
            watched.branch !== body.branch
          )
            return prFailure('REVISION_CONFLICT', 'pr_changed');
          const verify = async () => {
            const current = await details.author(sessionId, body, body);
            if (current.target.base !== watched.base)
              throw new WorkspaceError('REVISION_CONFLICT', 'The PR base changed.');
            return current;
          };
          const value = await writer.refresh(
            sessionId,
            { ...watched, headSha: body.expectedHeadSha },
            verify,
            body.operationId,
            recoverDigest,
          );
          return value
            ? { ok: true, value }
            : prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown');
        } catch (error) {
          return recoverDigest
            ? prFailure('REQUEST_OUTCOME_UNKNOWN', 'outcome_unknown')
            : failure(error);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof WorkspaceError) return prFailure('REVISION_CONFLICT', 'pr_changed');
        throw error;
      });
    return result.ok
      ? result.value
      : fail(reply, result.code, result.message, undefined, result.reason);
  });
}

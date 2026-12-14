import {
  ApplyProposal,
  CreateProposal,
  CreateRegressionEval,
  EditProposal,
} from '@corral/contracts';
import type { FastifyInstance } from 'fastify';
import { missing, respond } from '../repo-config/routes.ts';
import { listEvals, saveEval } from './evals.ts';
import type { HarnessProposals } from './service.ts';
export function registerHarnessDiff(
  app: FastifyInstance,
  service: HarnessProposals,
  now: () => string,
  exists: (id: string) => boolean,
) {
  const candidates = '/api/v1/projects/:projectId/experience-candidates';
  type Candidate = { Params: { projectId: string; candidateId: string } };
  app.get<{ Params: { projectId: string }; Querystring: { includeDismissed?: string } }>(
    candidates,
    (req, reply) =>
      respond(reply, () =>
        service.experience.listExperienceCandidates(
          req.params.projectId,
          req.query.includeDismissed === '1',
        ),
      ),
  );
  app.post<Candidate>(`${candidates}/:candidateId/dismiss`, (req, reply) =>
    respond(reply, () =>
      service.experience.dismissExperienceCandidate(req.params.projectId, req.params.candidateId),
    ),
  );
  app.post<Candidate>(`${candidates}/:candidateId/restore`, (req, reply) =>
    respond(reply, () =>
      service.experience.restoreExperienceCandidate(req.params.projectId, req.params.candidateId),
    ),
  );
  const prefix = '/api/v1/sessions/:sessionId/',
    path = `${prefix}harness-proposals`,
    evals = `${prefix}regression-evals`;
  type Session = { Params: { sessionId: string } };
  type Proposal = { Params: { sessionId: string; proposalId: string } };
  app.get<Session>(path, (req, reply) =>
    respond(reply, () => {
      if (!exists(req.params.sessionId)) throw missing('No such session');
      return service.list(req.params.sessionId);
    }),
  );
  app.post<Session>(path, (req, reply) =>
    respond(reply, () => service.create(req.params.sessionId, CreateProposal.parse(req.body))),
  );
  app.patch<Proposal>(`${path}/:proposalId`, (req, reply) =>
    respond(reply, () =>
      service.edit(req.params.sessionId, req.params.proposalId, EditProposal.parse(req.body).text),
    ),
  );
  app.post<Proposal>(`${path}/:proposalId/apply`, (req, reply) =>
    respond(reply, () =>
      service.apply(
        req.params.sessionId,
        req.params.proposalId,
        ApplyProposal.parse(req.body).clientRequestId,
      ),
    ),
  );
  app.post<Proposal>(`${path}/:proposalId/dismiss`, (req, reply) =>
    respond(reply, () => service.dismiss(req.params.sessionId, req.params.proposalId)),
  );
  app.get<Session>(evals, (req, reply) =>
    respond(reply, () => listEvals(service.root(req.params.sessionId))),
  );
  app.post<Session>(evals, (req, reply) =>
    respond(reply, () => {
      const input = CreateRegressionEval.parse(req.body),
        sessionId = req.params.sessionId;
      const run = service.requireRun(sessionId, input.source.runId);
      if (
        input.source.stepId &&
        !run.snapshot.definition.nodes.some((node) => node.id === input.source.stepId)
      )
        throw missing('No such step in the source run');
      return saveEval(service.root(sessionId, true), {
        ...input,
        schemaVersion: 1,
        source: { ...input.source, sessionId },
        status: 'not_run',
        createdAt: now(),
      });
    }),
  );
}

import type { CreateRunRequest, StartRunRequest } from '@corral/contracts';
import { buildRunRequest } from './execution.ts';

export const isAsideRun = (run: { aside?: boolean }) => run.aside === true;

export function explainRun(request: CreateRunRequest): StartRunRequest {
  const run = buildRunRequest(request, {
    criteria: ['Answer from the given result only and state what it does not cover.'],
  });
  run.main = {
    name: 'Explainer',
    prompt:
      'Answer the question from the earlier result in the brief. Say which information is missing. Do not redo the work.',
    modelProfile: request.choice.modelProfile,
    allowedWorkTools: [],
    allowedCollaborationTools: [],
    outputContract: 'text',
  };
  return run;
}

export function asideRun(request: CreateRunRequest): StartRunRequest {
  const run = explainRun(request);
  run.aside = true;
  run.input.criteria = ['Answer from the earlier turns only and state what they do not cover.'];
  run.main.prompt =
    'Answer this side question from the earlier turns only. Say which information is missing. You have no tools or file access.';
  return run;
}

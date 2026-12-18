import { agentConfig, runRequest } from '@corral/testkit';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

export function advisedRequest(maxRequestsPerReview = 8, name = 'Fact checker') {
  const request = runRequest({
    commandId: 'cmd_advised',
    mode: 'live',
    main: agentConfig({ allowedCollaborationTools: [] }),
    advisor: agentConfig({
      name,
      prompt: 'Flag claims without a source.',
      allowedCollaborationTools: ['read_artifact', 'advise'],
      outputContract: 'notes',
    }),
    advisorReview: { interval: 1, maxRequestsPerReview },
  });
  request.limits.maxModelConcurrency = 4;
  return request;
}

export const drafting = (text: string) =>
  fauxAssistantMessage(
    [
      { type: 'text', text },
      fauxToolCall('report_claims', { claims: [{ kind: 'other', text, cites: [] }] }),
    ],
    { stopReason: 'toolUse' },
  );
export const answering = () => fauxAssistantMessage('Final reply.');

import { waitForProjection } from '@corral/core';
import { agentConfig, runRequest } from '@corral/testkit';
import { fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { liveRuntime } from './harness.ts';

const input = () =>
  runRequest({
    mode: 'live',
    commandId: 'cmd_consult',
    main: agentConfig({ allowedCollaborationTools: ['ask_advisor', 'ask_user', 'read_artifact'] }),
    advisor: agentConfig({
      name: 'Advisor',
      prompt: 'Assess the alternatives.',
      allowedWorkTools: ['read_file', 'write_file'],
      allowedCollaborationTools: ['read_artifact', 'ask_advisor'],
    }),
  });
it('an enabled advisor has no automatic call, including at completion', async () => {
  let calls = 0;
  const { transport } = liveRuntime([
    () => {
      calls++;
      return fauxAssistantMessage('Done.');
    },
  ]);
  const { runId } = await transport.startRun(input());
  const final = await waitForProjection(
    transport,
    runId!,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(final.status).toBe('succeeded');
  expect(calls).toBe(1);
  expect(Object.values(final.executions).map((e) => e.purpose)).toEqual(['main']);
});
it('a Pi consultation sends just the question to the read-only worker and returns its answer to the caller', async () => {
  const steps: { names: string[]; body: string }[] = [];
  const question = 'Which should I try for the read timeout?';
  const result = 'Lower the timeout for the diagnostic.';
  const { transport } = liveRuntime([
    fauxAssistantMessage([fauxToolCall('ask_advisor', { question })], { stopReason: 'toolUse' }),
    (context) => {
      steps.push({
        names: getCurrentTools(context.messages).map((t) => t.name),
        body: JSON.stringify(context.messages),
      });
      return fauxAssistantMessage(result);
    },
    (context) => {
      steps.push({
        names: getCurrentTools(context.messages).map((t) => t.name),
        body: JSON.stringify(context.messages),
      });
      return fauxAssistantMessage('Here is my diagnosis.');
    },
  ]);
  const request = input();
  request.input.brief = 'Private original unrelated context';
  const { runId, receipt } = await transport.startRun(request);
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  const final = await waitForProjection(
    transport,
    runId,
    (p) => p.status === 'succeeded' || p.status === 'failed',
  );
  expect(steps[0]?.body).toContain(question);
  expect(steps[0]?.body).not.toContain(request.input.brief);
  expect(steps[0]?.names).not.toContain('ask_advisor');
  expect(steps[0]?.names).not.toContain('write_file');
  expect(steps[1]?.body).toContain(result);
  expect(steps[1]?.names).toContain('ask_advisor');
  expect(final.status).toBe('succeeded');
  expect(Object.keys(final.directives)).toHaveLength(0);
  expect(Object.values(final.executions).filter((e) => e.purpose === 'advisor')).toHaveLength(1);
  expect(await transport.getArtifactText(runId, final.output!.artifactVersionIds[0]!)).toBe(
    'Here is my diagnosis.',
  );
});

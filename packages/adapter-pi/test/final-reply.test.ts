import type { CorralDefinition, PermissionMode, RunEvent } from '@corral/contracts';
import { type RunProjection, waitForProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import {
  type Context,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
} from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { liveRuntime } from './harness.ts';

// a role that answers with its final reply needs one request for a short answer.

const terminal = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

function definition(answer = true): CorralDefinition {
  const corral = linearCorral(['assistant']);
  corral.input = { ...corral.input, brief: '하이' };
  corral.roles = corral.roles.map((role) => ({
    ...role,
    ...(answer ? { answer: 'final_reply' as const } : {}),
    outputContract: 'text' as const,
    allowedWorkTools: answer ? [] : ['write_artifact'],
    allowedCollaborationTools: answer ? ['update_plan'] : ['submit_result'],
  }));
  return corral;
}

async function start(
  transport: ReturnType<typeof liveRuntime>['transport'],
  answer = true,
  permissionMode?: PermissionMode,
) {
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'final_reply_start',
    definition: definition(answer),
    mode: 'live',
    ...(permissionMode ? { permissionMode } : {}),
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  return runId;
}

it('a final-reply role answers a short message with one request', async () => {
  const contexts: Context[] = [];
  const { transport, credentialCalls } = liveRuntime([
    (context) => {
      contexts.push(context);
      return fauxAssistantMessage('안녕하세요!');
    },
  ]);
  const runId = await start(transport);
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(credentialCalls).toHaveLength(1);
  const [versionId] = final.output?.artifactVersionIds ?? [];
  expect(await transport.getArtifactText(runId, versionId!)).toBe('안녕하세요!');
  expect(final.artifacts[versionId!]?.modelCallId).toBe(Object.keys(final.modelCalls)[0]);
  const offered = (contexts[0]?.tools ?? []).map((tool) => tool.name);
  expect(offered).not.toContain('write_artifact');
  expect(offered).not.toContain('submit_result');
  const system = JSON.stringify(contexts[0]?.messages.filter((m) => m.role === 'system'));
  expect(system).not.toContain('call write_artifact');
  expect(system).toContain('Reply to the person directly');
});

it('after a tool call, the following plain reply is the result', async () => {
  const { transport, credentialCalls } = liveRuntime([
    fauxAssistantMessage([fauxToolCall('update_plan', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('Done after checking.'),
  ]);
  const runId = await start(transport);
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(credentialCalls).toHaveLength(2);
  const [versionId] = final.output?.artifactVersionIds ?? [];
  expect(await transport.getArtifactText(runId, versionId!)).toBe('Done after checking.');
  expect(final.artifacts[versionId!]?.modelCallId).toBe(Object.keys(final.modelCalls)[1]);
});

it('selects allowed tools per execution without losing the final reply or exposing other tools', async () => {
  const views: string[][] = [];
  const observe = (context: Context) => {
    views.push(getCurrentTools(context.messages).map((tool) => tool.name));
  };
  const select = (names: string[]) => (context: Context) => {
    observe(context);
    return fauxAssistantMessage([fauxToolCall('load_tools', { names })], { stopReason: 'toolUse' });
  };
  const { transport } = liveRuntime([
    select(['report_claims', 'run_command']),
    select(['report_claims']),
    select(['report_claims']),
    (context) => {
      observe(context);
      return fauxAssistantMessage([fauxToolCall('report_claims', { claims: [] })], {
        stopReason: 'toolUse',
      });
    },
    (context) => {
      observe(context);
      return fauxAssistantMessage('First reply.');
    },
    (context) => {
      observe(context);
      return fauxAssistantMessage('Second reply.');
    },
  ]);
  const def = definition();
  const [assistant] = def.roles;
  if (!assistant) throw new Error('Missing assistant');
  assistant.allowedCollaborationTools = ['ask_user', 'update_plan', 'read_artifact'];
  const run = async (commandId: string) => {
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId,
      definition: def,
      mode: 'live',
    });
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    return waitForProjection(transport, runId, terminal);
  };
  const first = await run('select_first');
  const second = await run('select_second');
  const initial = ['load_tools'];
  const loaded = ['load_tools', 'report_claims'];
  expect(views).toEqual([initial, initial, loaded, loaded, loaded, initial]);
  expect(first.status).toBe('succeeded');
  expect(first.claimReportOffered).toBe(true);
  expect(Object.values(first.toolCalls).map((tool) => [tool.name, tool.phase])).toEqual(
    ['load_tools', 'load_tools', 'report_claims', 'write_artifact', 'submit_result'].map((name) => [
      name,
      'finished',
    ]),
  );
  expect(second.status).toBe('succeeded');
  expect(second.claimReportOffered).not.toBe(true);
});

it('an ordinary role still needs write_artifact and submit_result', async () => {
  const { transport } = liveRuntime([fauxAssistantMessage('Plain text only.')]);
  const final = await waitForProjection(transport, await start(transport, false), terminal);
  expect(final.status).toBe('failed');
  expect(final.output).toBeNull();
});

it.each([
  ['empty', fauxAssistantMessage('')],
  ['truncated', fauxAssistantMessage('Incomplete', { stopReason: 'length' })],
  ['provider error', fauxAssistantMessage('Partial', { stopReason: 'error' })],
] as const)('a %s final reply submits nothing', async (_case, response) => {
  const { transport } = liveRuntime([response]);
  const final = await waitForProjection(transport, await start(transport), terminal);
  expect(final.status).toBe('failed');
  expect(final.output).toBeNull();
  expect(Object.values(final.toolCalls)).toHaveLength(0);
});

it.each(['auto', 'ask', 'accept_edits', 'accept_checks', 'legacy'] as const)(
  'keeps the answer and withholds private claims in %s mode',
  async (mode) => {
    const answer = 'Done with the requested change.';
    const claims = {
      claims: [
        { kind: 'files', text: 'Private claim text', cites: [{ ref: 'private/results.txt' }] },
      ],
    };
    const offered: string[] = [];
    const { transport } = liveRuntime([
      (context) => {
        offered.push(...getCurrentTools(context.messages).map((tool) => tool.name));
        return fauxAssistantMessage(
          [{ type: 'text', text: answer }, fauxToolCall('report_claims', claims)],
          { stopReason: 'toolUse' },
        );
      },
      fauxAssistantMessage(''),
    ]);
    const events: RunEvent[] = [];
    const runId = await start(transport, true, mode);
    const unsubscribe = transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) });
    try {
      const final = await waitForProjection(transport, runId, terminal);
      expect(offered).toContain('report_claims');
      expect(final.status).toBe('succeeded');
      expect(final.claimReportOffered).toBe(true);
      const version = final.output!.artifactVersionIds[0]!;
      expect(await transport.getArtifactText(runId, version)).toBe(answer);
      expect(final.artifacts[version]?.modelCallId).toBe(Object.keys(final.modelCalls)[0]);
      const report = events.find(
        (event) => event.type === 'tool.requested' && event.payload.name === 'report_claims',
      );
      if (!report || report.type !== 'tool.requested') throw new Error('claim request missing');
      expect(report.payload.validatedArgs).toEqual({
        hash: expect.any(String),
        bytes: expect.any(Number),
      });
      expect(events.some((event) => event.type === 'approval.requested')).toBe(false);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('Private claim text');
      expect(serialized).not.toContain('private/results.txt');
    } finally {
      unsubscribe();
    }
  },
);

it('does not publish interim text after a refused claim report', async () => {
  const { transport } = liveRuntime([
    fauxAssistantMessage(
      [
        { type: 'text', text: 'Interim answer' },
        fauxToolCall('report_claims', { claims: 'invalid' }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage(''),
  ]);
  const final = await waitForProjection(transport, await start(transport), terminal);
  expect(final.status).toBe('failed');
  expect(final.output).toBeNull();
});

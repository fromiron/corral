import type { MeetingConfig, RunEvent } from '@corral/contracts';
import { meetingAnswer, type RunProjection, ToolRefusal, waitForProjection } from '@corral/core';
import { Gate } from '@corral/testkit';
import { fauxAssistantMessage, fauxToolCall, getCurrentTools } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { liveRuntime } from './harness.ts';

const config: MeetingConfig = {
  version: 1,
  participants: ['architect', 'builder'].map((participantId) => ({
    participantId,
    name: participantId,
    prompt: 'Give one independent opinion.',
    modelProfile: 'model-a',
  })),
  secretary: { modelProfile: 'model-a' },
};
const terminal = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);
function answerId(final: RunProjection) {
  const id = final.output?.artifactVersionIds[0];
  if (!id) throw new Error('Missing meeting answer');
  return id;
}

async function start(
  transport: ReturnType<typeof liveRuntime>['transport'],
  meeting = true,
  repositoryReads = false,
  participantId = 'architect',
) {
  const { runId, receipt } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'meeting_round_architect',
    sessionId: 'session_meeting',
    ...meetingAnswer(
      config,
      participantId,
      'Give a short opinion.',
      repositoryReads,
      [],
      false,
      undefined,
      'live',
    ),
    mode: 'live',
    ...(meeting
      ? { meeting: { sessionId: 'session_meeting', roundId: 'round', participantId } }
      : {}),
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  return runId;
}

it('commits a clean plain meeting answer through Coordinator tools without another model request', async () => {
  let prompt: string | undefined;
  const { transport, credentialCalls } = liveRuntime([
    (context) => {
      prompt = JSON.stringify(context.messages.filter((message) => message.role === 'system'));
      return fauxAssistantMessage('Keep one service.');
    },
  ]);
  const runId = await start(transport);
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) });
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(await transport.getArtifactText(runId, answerId(final))).toBe('Keep one service.');
  expect(Object.values(final.toolCalls).map((call) => call.name)).toEqual([
    'write_artifact',
    'submit_result',
  ]);
  expect(credentialCalls).toHaveLength(1);
  expect(
    events.filter((event) => event.type === 'tool.requested').map((event) => event.actor),
  ).toEqual([
    { kind: 'runtime', id: 'coordinator' },
    { kind: 'runtime', id: 'coordinator' },
  ]);
  const artifact = final.artifacts[answerId(final)];
  expect(artifact?.modelCallId).toBe(Object.keys(final.modelCalls)[0]);
  expect(prompt).toContain('Your display name in this shared conversation');
  expect(prompt).not.toContain('list_files');
  expect(prompt).not.toContain('read_file');
  expect(prompt).not.toContain('Complete the requested work');
  expect(prompt).not.toContain('When your work is complete, call write_artifact');
});

it.each([
  ['architect', false, []],
  ['secretary', true, []],
  ['architect', true, ['list_files', 'read_file']],
] as const)(
  'only declares project reads for a linked participant (%s, linked=%s)',
  async (participant, linked, expected) => {
    const offered: string[][] = [];
    const { transport } = liveRuntime(
      [
        (context) => {
          offered.push(getCurrentTools(context.messages).map((tool) => tool.name));
          return fauxAssistantMessage('A plain reply.');
        },
      ],
      {
        files: {
          available: () => linked,
          meetingReadsAllowed: () => linked,
          execute: async () => {
            throw new Error('unexpected file access');
          },
        },
      },
    );
    const id = await start(transport, true, linked, participant);
    const final = await waitForProjection(transport, id, terminal);
    expect(offered).toEqual([expected]);
    expect(final.status).toBe('succeeded');
    expect(await transport.getArtifactText(id, answerId(final))).toBe('A plain reply.');
  },
);

it.each([
  ['empty', fauxAssistantMessage('')],
  ['whitespace', fauxAssistantMessage('  \n  ')],
  ['truncated', fauxAssistantMessage('Incomplete answer', { stopReason: 'length' })],
  ['provider error', fauxAssistantMessage('Partial answer', { stopReason: 'error' })],
] as const)('does not submit %s meeting output', async (_case, response) => {
  const { transport, credentialCalls } = liveRuntime([response]);
  const final = await waitForProjection(transport, await start(transport), terminal);
  expect(final.status).toBe('failed');
  expect(final.output).toBeNull();
  expect(Object.values(final.toolCalls)).toHaveLength(0);
  expect(credentialCalls).toHaveLength(1);
});

it('does not accept a forced publication call or the plain text following it', async () => {
  const { transport, credentialCalls } = liveRuntime([
    fauxAssistantMessage([fauxToolCall('write_artifact', { text: 'Unsubmitted draft.' })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('I forgot to submit.'),
  ]);
  const final = await waitForProjection(transport, await start(transport), terminal);
  expect(final.status).toBe('failed');
  expect(final.output).toBeNull();
  expect(Object.values(final.toolCalls)).toHaveLength(0);
  expect(credentialCalls).toHaveLength(2);
});

it('keeps ordinary replies separate from meeting history even with participant guidance', async () => {
  const { transport } = liveRuntime([fauxAssistantMessage('This is only a work response.')]);
  const runId = await start(transport, false);
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(await transport.getMeetingAnswer(runId)).toBeNull();
  expect(await transport.getArtifactText(runId, answerId(final))).toBe(
    'This is only a work response.',
  );
});

it('a stopped meeting answer cannot submit late plain text', async () => {
  const gate = new Gate();
  const { transport } = liveRuntime([
    async () => {
      await gate.wait();
      return fauxAssistantMessage('Late answer.');
    },
  ]);
  const runId = await start(transport);
  await waitForProjection(transport, runId, (p) => Object.keys(p.modelCalls).length === 1);
  await transport.sendCommand({
    schemaVersion: '0.1',
    commandId: 'stop_meeting',
    runId,
    type: 'cancel',
    payload: { scope: { kind: 'run' }, reason: 'Stop this round.' },
  });
  gate.open();
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('cancelled');
  expect(final.output).toBeNull();
  expect(Object.values(final.toolCalls)).toHaveLength(0);
});

it('cancellation after saving the plain answer prevents its submission', async () => {
  const { transport } = liveRuntime([fauxAssistantMessage('Answer before the stop.')]);
  const runId = await start(transport);
  transport.subscribe(runId, 0, {
    onEvent: (event) => {
      if (event.type === 'artifact.version_created')
        void transport.sendCommand({
          schemaVersion: '0.1',
          commandId: 'stop_before_submit',
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'Stop before submission.' },
        });
    },
  });
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('cancelled');
  expect(final.output).toBeNull();
  expect(Object.values(final.tasks).every((task) => task.status !== 'completed')).toBe(true);
});

it('publishes the final answer after authorized repository reads', async () => {
  let prompt: string | undefined;
  const files = {
    available: () => true,
    meetingReadsAllowed: () => true,
    execute: async ({ name }: { name: string }) =>
      name === 'list_files'
        ? { files: [{ path: 'README.md' }] }
        : { path: 'README.md', text: 'Stable release' },
  };
  const { transport } = liveRuntime(
    [
      (context) => {
        prompt = JSON.stringify(
          context.messages.filter((message) => message.role === 'system').map((m) => m.content),
        );
        return fauxAssistantMessage([fauxToolCall('list_files', { query: 'Stable' })], {
          stopReason: 'toolUse',
        });
      },
      fauxAssistantMessage([fauxToolCall('read_file', { path: 'README.md' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('README.md says Stable release.'),
    ],
    { files },
  );
  const id = await start(transport, true, true);
  const final = await waitForProjection(transport, id, terminal);
  expect(final.status).toBe('succeeded');
  expect(Object.values(final.toolCalls).map((t) => [t.name, t.phase])).toEqual(
    ['list_files', 'read_file', 'write_artifact', 'submit_result'].map((n) => [n, 'finished']),
  );
  expect(await transport.getArtifactText(id, answerId(final))).toContain('Stable release');
  expect(prompt).toContain('linked project folder');
  expect(prompt).toMatch(/dependency versions.*(?:no path|without a path)/i);
  expect(prompt).toMatch(/call list_files or read_file before (?:answering|replying)/i);
  expect(prompt).not.toContain('mandatory_skills');
});

it.each([
  ['TARGET_NOT_FOUND', 'succeeded'],
  ['CAPABILITY_DENIED', 'failed'],
] as const)('handles a meeting lookup ending in %s before a plain answer', async (code, status) => {
  const reply = 'I could list the files but could not search that path.';
  const { transport, credentialCalls } = liveRuntime(
    [
      fauxAssistantMessage([fauxToolCall('list_files', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('list_files', { path: 'README.md', query: 'Stable' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(reply),
    ],
    {
      files: {
        available: () => true,
        meetingReadsAllowed: () => true,
        execute: async ({ args }) => {
          if (args.path) throw new ToolRefusal(code, 'Folder unavailable');
          return { files: [{ path: 'README.md' }] };
        },
      },
    },
  );
  const id = await start(transport, true, true);
  const final = await waitForProjection(transport, id, terminal);
  expect(Object.values(final.toolCalls).slice(0, 2)).toMatchObject([
    { name: 'list_files', phase: 'finished' },
    { name: 'list_files', phase: 'failed', errorCode: code },
  ]);
  expect(credentialCalls).toHaveLength(3);
  expect(final.status).toBe(status);
  if (status === 'succeeded')
    expect(await transport.getArtifactText(id, answerId(final))).toBe(reply);
  else expect(final.output).toBeNull();
});

it('denies repository tools on an untrusted meeting', async () => {
  const { transport } = liveRuntime([]);
  await expect(start(transport, true, true)).rejects.toThrow('CAPABILITY_DENIED');
  expect(meetingAnswer(config, 'architect', 'Discuss', true).main.allowedWorkTools).not.toContain(
    'search',
  );
});

import type { PermissionMode, RunEvent, ScreenProposal } from '@corral/contracts';
import { type RunProjection, waitForProjection } from '@corral/core';
import { agentConfig, runRequest } from '@corral/testkit';
import {
  type Context,
  fauxAssistantMessage,
  fauxToolCall,
  getCurrentTools,
} from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { liveRuntime } from './harness.ts';

const terminal = (p: RunProjection) => ['succeeded', 'failed', 'cancelled'].includes(p.status);

async function start(
  transport: ReturnType<typeof liveRuntime>['transport'],
  permissionMode?: PermissionMode,
  main = agentConfig({ allowedCollaborationTools: ['update_plan'] }),
) {
  const { runId, receipt } = await transport.startRun({
    ...runRequest({
      main,
      mode: 'live',
      input: { brief: '하이', criteria: ['Respond.'] },
    }),
    commandId: 'final_reply_start',
    ...(permissionMode ? { permissionMode } : {}),
  });
  if (!runId) throw new Error(JSON.stringify(receipt.error));
  return runId;
}

it('answers a short message with one request and no submission tools', async () => {
  const contexts: Context[] = [];
  const { transport, credentialCalls } = liveRuntime([
    (context) => {
      contexts.push(context);
      return fauxAssistantMessage('안녕하세요!');
    },
  ]);
  const runId = await start(transport, undefined, agentConfig());
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(credentialCalls).toHaveLength(1);
  const [versionId] = final.output?.artifactVersionIds ?? [];
  expect(await transport.getArtifactText(runId, versionId!)).toBe('안녕하세요!');
  expect(final.artifacts[versionId!]?.modelCallId).toBe(Object.keys(final.modelCalls)[0]);
  const offered = getCurrentTools(contexts[0]!.messages).map((tool) => tool.name);
  expect(offered).toContain('update_plan');
  expect(offered).toContain('load_tools');
  expect(offered).not.toContain('write_artifact');
  expect(offered).not.toContain('submit_result');
  const system = JSON.stringify(contexts[0]?.messages.filter((m) => m.role === 'system'));
  expect(system).not.toContain('call write_artifact');
  expect(system).toContain('Reply to the person directly');
});

it('binds plan reports to the current run without making the model copy host identifiers', async () => {
  const plan = (status: string) =>
    fauxAssistantMessage([fauxToolCall('update_plan', { items: [{ title: 'Fix', status }] })], {
      stopReason: 'toolUse',
    });
  const { transport } = liveRuntime([
    plan('in_progress'),
    plan('completed'),
    fauxAssistantMessage('Finished.'),
  ]);
  const runId = await start(transport);
  const result = await waitForProjection(transport, runId, terminal);
  const progress = Object.values(result.workPlans ?? {});
  expect(result.status).toBe('succeeded');
  expect(progress).toMatchObject([
    { revision: 2, criteriaVersionId: result.currentCriteriaVersionId },
  ]);
  expect(JSON.parse((await transport.getArtifactText(runId, progress[0]!.bodyRef))!)).toMatchObject(
    { items: [{ title: 'Fix', status: 'completed' }] },
  );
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
  const run = async (commandId: string) => {
    const { runId, receipt } = await transport.startRun({
      ...runRequest({ commandId, mode: 'live' }),
    });
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    return waitForProjection(transport, runId, terminal);
  };
  const first = await run('select_first');
  const second = await run('select_second');
  const initial = ['update_plan', 'load_tools'];
  const loaded = [...initial, 'report_claims'];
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

it('publishes a plain answer without making the model call submission tools', async () => {
  const { transport } = liveRuntime([fauxAssistantMessage('Plain text only.')]);
  const { runId } = await transport.startRun(runRequest({ mode: 'live' }));
  if (!runId) throw new Error('Default request refused.');
  const final = await waitForProjection(transport, runId, terminal);
  expect(final.status).toBe('succeeded');
  expect(await transport.getArtifactText(runId, final.output!.artifactVersionIds[0]!)).toBe(
    'Plain text only.',
  );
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
    const runId = await start(transport, mode);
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

it('records an offered screen proposal privately without accepting its accompanying text as a final answer', async () => {
  const screen: ScreenProposal = {
    route: '/search',
    focus: 'Matching results',
    reason: 'Highlights now mark matches',
    files: ['src/search.tsx'],
    actions: [
      { kind: 'fill', role: 'searchbox', name: 'Search', value: 'pear' },
      { kind: 'press', role: 'searchbox', name: 'Search', key: 'Enter' },
    ],
  };
  const { transport } = liveRuntime(
    [
      fauxAssistantMessage(
        [
          { type: 'text', text: 'Interim answer' },
          fauxToolCall('show_screens', { screens: [screen] }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(''),
    ],
    { screenProposals: true },
  );
  const runId = await start(transport);
  const events: RunEvent[] = [];
  const unsubscribe = transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) });
  try {
    const final = await waitForProjection(transport, runId, terminal);
    expect(
      events
        .filter((e) => e.type === 'model.request_prepared')
        .map((e) => !!e.payload.screenReportOffered),
    ).toEqual([true, true]);
    expect(final.screenReportOffered).toBe(true);
    expect(Object.values(final.toolCalls)).toContainEqual(
      expect.objectContaining({
        name: 'show_screens',
        phase: 'finished',
        completedSeq: expect.any(Number),
      }),
    );
    expect(JSON.stringify(events)).not.toContain(screen.reason);
    expect(final.status).toBe('failed');
    expect(final.output).toBeNull();
  } finally {
    unsubscribe();
  }
});

it('shows the reminder in the edit result the model reads, then accepts its report and plain answer', async () => {
  const seen: Context[] = [];
  const step = (name: string, args: Parameters<typeof fauxToolCall>[1]) => (context: Context) => {
    seen.push(structuredClone(context));
    return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
  };
  const { transport, credentialCalls } = liveRuntime(
    [
      step('load_tools', { names: ['write_file'] }),
      step('write_file', { path: 'app.py', text: 'page = "new"' }),
      step('show_screens', { noVisibleChange: 'Only an unused value changed.' }),
      step('write_file', { path: 'app.py', text: 'page = "newer"' }),
      (context) => {
        seen.push(structuredClone(context));
        return fauxAssistantMessage('Done.');
      },
    ],
    {
      screenProposals: true,
      files: {
        available: () => true,
        ownedWorktree: () => 'copy_one',
        execute: async (_input, _cancellation, dispatch) => {
          dispatch?.();
          return { path: 'app.py', created: false };
        },
      },
    },
  );
  const main = agentConfig({
    allowedWorkTools: ['read_file', 'write_file'],
    allowedCollaborationTools: ['update_plan'],
  });
  const final = await waitForProjection(transport, await start(transport, 'auto', main), terminal);
  expect(final.status, final.statusReason ?? undefined).toBe('succeeded');
  const result = (index: number) => {
    const message = seen[index]?.messages.findLast((m) => m.role === 'toolResult');
    const [part] = message?.role === 'toolResult' ? message.content : [];
    return JSON.parse(part?.type === 'text' ? part.text : 'null');
  };
  expect(result(2)).toEqual({
    path: 'app.py',
    created: false,
    screenReminder: expect.stringMatching(/show_screens.*noVisibleChange/s),
  });
  expect(result(4)).toEqual({ path: 'app.py', created: false });
  // Five scripted replies and no request added by the reminder.
  expect(credentialCalls).toHaveLength(5);
});

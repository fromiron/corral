import type { AgentStartInput, ToolDescriptor, ToolOutcome } from '@corral/contracts';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import {
  Coordinator,
  InMemoryRunStore,
  InProcessTransport,
  SPEC_HARD_CAPS,
  waitForProjection,
} from '../src/index.ts';
import { toolDescriptorHash } from '../src/tool-policy.ts';
import { finishReply, investigationRequest } from './request-fixtures.ts';

it.each([1, 2])(
  'limits the whole request to %s read-only investigations, including sequential attempts',
  async (maxSpawns) => {
    const outcomes: ToolOutcome[] = [];
    const childActions: ToolOutcome[] = [];
    const started: AgentStartInput[] = [];
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      store,
      screenProposals: true,
      policy: { ...SPEC_HARD_CAPS, maxSpawns },
      files: {
        available: () => true,
        execute: async () => {
          throw new Error('the child cannot write');
        },
      },
      agents: new ScriptedAgentAdapter({
        turns: 1,
        script: async (input, host) => {
          started.push(input);
          const spawn = { name: 'spawn_subagents', args: { tasks: [{ brief: 'Read notes' }] } };
          if (input.purpose === 'inspect') {
            childActions.push(
              await host.invokeTool(spawn),
              await host.invokeTool({
                name: 'write_file',
                args: { path: 'notes.txt', text: 'wrong' },
              }),
              await host.invokeTool({
                name: 'show_screens',
                args: { noVisibleChange: 'This helper only read notes.' },
              }),
            );
            return finishReply(host, 'Child result.');
          }
          for (let i = 0; i <= maxSpawns; i++) {
            const result = await host.invokeTool(spawn);
            outcomes.push(result);
            if (!result.ok) continue;
            const awaited = await host.invokeTool({
              name: 'await_tasks',
              args: { taskIds: result.result.taskIds },
            });
            if (!awaited.ok) throw new Error(awaited.error.message);
          }
          return finishReply(host, 'Done.');
        },
      }),
    });
    const req = investigationRequest({}, { workspace: { mode: 'copy' }, commandTools: true });
    req.limits.maxSpawns = 5;
    const transport = new InProcessTransport(coordinator);
    const { runId, receipt } = await transport.startRun(req);
    expect(receipt.status, receipt.error?.message).toBe('applied');
    const final = await waitForProjection(transport, runId!, (p) =>
      ['succeeded', 'failed', 'cancelled'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    expect(final.limits?.maxSpawns).toBe(maxSpawns);
    expect(outcomes.map((x) => x.ok)).toEqual([...Array(maxSpawns).fill(true), false]);
    expect(outcomes.at(-1)).toMatchObject({ ok: false, error: { code: 'LIMIT_REACHED' } });
    expect(started[0]?.agent.allowedWorkTools).toContain('write_file');
    expect(started.slice(1)).toHaveLength(maxSpawns);
    for (const child of started.slice(1)) {
      expect(child.purpose).toBe('inspect');
      expect(child.depth).toBe(1);
      expect(child.agent.allowedWorkTools).toContain('read_file');
      expect(child.agent.allowedWorkTools).not.toContain('run_command');
      expect(child.agent.allowedWorkTools).not.toContain('write_file');
      expect(child.agent.allowedCollaborationTools).not.toContain('spawn_subagents');
    }
    expect(childActions).toHaveLength(3 * maxSpawns);
    for (const action of childActions)
      expect(action).toMatchObject({ ok: false, error: { code: 'CAPABILITY_DENIED' } });
    const events = store.readEvents(runId!, 0);
    expect(events.find((e) => e.type === 'run.started')?.payload.limits.maxSpawns).toBe(maxSpawns);
    expect(events.filter((e) => e.type === 'limit.reached').map((e) => e.payload)).toEqual([
      { limitKind: 'spawns', used: maxSpawns, max: maxSpawns },
    ]);
  },
);

it('does not expose restricted file contents or ask for permission from a delegated investigation', async () => {
  const reads: unknown[] = [];
  const outcomes: ToolOutcome[] = [];
  const binding = { profileId: 'managed', revision: 1 };
  const snapshotHash = 'b'.repeat(64);
  const tools: ToolDescriptor[] = ['read_file', 'spawn_subagents', 'await_tasks'].map((name) => ({
    name,
    source: 'corral',
    schemaHash: 'a'.repeat(64),
    exposure: 'direct',
    sideEffect: 'none',
  }));
  const allow = (tool: string) => ({
    tool,
    action: 'allow' as const,
    descriptorHash: toolDescriptorHash(tools.find((item) => item.name === tool)!),
  });

  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    files: {
      available: () => true,
      execute: async (call) => {
        reads.push(call.args.path);
        return { text: 'Read' };
      },
    },
    harnesses: {
      resolve: () => ({
        binding,
        snapshotHash,
        piVersion: '1.3.0',
        policyRevision: 1,
        policy: 'strict',
        resources: [],
        tools,
        diagnostics: [],
        allowedTools: ['read_file', 'spawn_subagents', 'await_tasks'],
        permissionPolicies: [
          {
            default: 'ask',
            rules: [
              allow('spawn_subagents'),
              allow('await_tasks'),
              { ...allow('read_file'), path: { argument: 'path', prefix: 'public' } },
              { tool: 'read_file', action: 'deny', path: { argument: 'path', prefix: 'private' } },
              {
                tool: 'read_file',
                action: 'ask',
                path: { argument: 'path', prefix: 'restricted' },
              },
            ],
          },
        ],
      }),
    },
    agents: new ScriptedAgentAdapter({
      turns: 1,
      script: async (input, host) => {
        if (input.purpose === 'inspect') {
          for (const path of ['private/notes', 'restricted/notes', 'public/notes'])
            outcomes.push(await host.invokeTool({ name: 'read_file', args: { path } }));
          return finishReply(host, 'Read the public notes.');
        }
        await host.reportHarness!({ ok: true, snapshotHash, diagnostics: [], tools });
        const spawned = await host.invokeTool({
          name: 'spawn_subagents',
          args: { tasks: [{ brief: 'Read only accessible notes.' }] },
        });
        if (!spawned.ok) throw new Error(spawned.error.message);
        const joined = await host.invokeTool({
          name: 'await_tasks',
          args: { taskIds: spawned.result.taskIds },
        });
        if (!joined.ok) throw new Error(joined.error.message);
        return finishReply(host, 'Done.', {
          purpose: 'turn',
          directiveIds: [],
          contextHash: 'c'.repeat(64),
          contextBytes: 200,
          sections: [],
        });
      },
    }),
  });
  const transport = new InProcessTransport(coordinator);
  const { runId, receipt } = await transport.startRun(
    investigationRequest({ harness: binding }, { workspace: { mode: 'copy' } }),
  );
  expect(receipt.status, receipt.error?.message).toBe('applied');
  const final = await waitForProjection(transport, runId!, (p) =>
    ['succeeded', 'failed', 'cancelled', 'awaiting_user'].includes(p.status),
  );
  expect(final.status).toBe('succeeded');
  expect(reads).toEqual(['public/notes']);
  expect(outcomes).toMatchObject([
    { ok: false, error: { code: 'CAPABILITY_DENIED' } },
    { ok: false, error: { code: 'CAPABILITY_DENIED' } },
    { ok: true },
  ]);
  expect(Object.keys(final.approvals)).toEqual([]);
});

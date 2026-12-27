import {
  type AgentStartInput,
  type RequestPermit,
  type RunEvent,
  WorkPlan,
} from '@corral/contracts';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { agentConfig, FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDemoReply, demoPlansFor, demoPlanUpdate, publishDemoPlan } from './script.ts';

const permit = (directives: RequestPermit['directives'] = []): RequestPermit => ({
  modelCallId: 'call_0001',
  contextSnapshotId: 'ctx_0001',
  profile: 'model-a',
  maxOutputTokens: 4096,
  directives,
});

function startInput(overrides: Partial<AgentStartInput> = {}): AgentStartInput {
  return {
    runId: 'run_0001',
    executionId: 'exec_0001',
    taskId: 'task_0001',
    purpose: 'main',
    attemptNo: 1,
    agent: agentConfig(),
    modelProfile: 'model-a',
    mode: 'mock',
    model: { profile: 'model-a', provider: null, modelId: null, auth: 'mock' },
    depth: 0,
    round: 1,
    criteriaVersionId: 'crit_0001',
    assignment: { kind: 'main' },
    inputs: [
      { name: 'brief', kind: 'run_input', artifactVersionId: null, text: 'Compare two tools.' },
    ],
    ...overrides,
  };
}

describe('demo replies', () => {
  let demoReply = createDemoReply();
  beforeEach(() => {
    demoReply = createDemoReply();
  });

  it('say they are simulated and use the brief', () => {
    const text = demoReply(2, startInput(), permit(), []);
    expect(text).toMatch(/simulated/i);
    expect(text).toContain('Compare two tools.');
  });

  it('answer in Korean on a Korean screen, and a prepared answer stands alone', () => {
    const korean = createDemoReply({ korean: () => true });
    for (const turn of [1, 2]) {
      const text = korean(turn, startInput(), permit(), []);
      expect(text).toContain('시뮬레이션 응답입니다.');
      expect(text.replace('Compare two tools.', '')).not.toMatch(/[A-Za-z]{3,}/);
    }
    const prepared = createDemoReply({ korean: () => true, example: () => '수정했습니다.' });
    expect(prepared(2, startInput(), permit(), [])).toBe('수정했습니다.');
  });

  it('a responder answers in its only request', () => {
    // The adapter gives a question one request, so that request carries the answer.
    const text = demoReply(
      1,
      startInput({
        purpose: 'reply',
        assignment: {
          kind: 'question',
          questionId: 'q_0001',
          body: 'Which source supports the main claim?',
          askerExecutionId: 'exec_0004',
        },
      }),
      permit(),
      ['answers q_0001'],
    );
    expect(text).toContain('request 1 of 1');
    expect(text).toContain('Which source supports the main claim?');
    expect(text).toContain('official documentation');
    expect(text).not.toContain('planning the answer');
  });

  it('shows a directive from the request it was delivered in, and only for that execution', () => {
    const input = startInput({ round: 2, executionId: 'exec_0007' });
    const directive = {
      directiveId: 'dir_0001',
      text: 'Lead with the cost difference.',
      origin: 'user' as const,
    };
    expect(demoReply(1, input, permit(), [])).not.toContain(directive.text);
    expect(demoReply(2, input, permit([directive]), [])).toContain(directive.text);
    // Delivered once, it stays in that execution's context for later requests ...
    expect(demoReply(3, input, permit(), [])).toContain(directive.text);
    // ... but another execution of the same agent never saw it.
    const other = startInput({ round: 1, executionId: 'exec_0004' });
    expect(demoReply(2, other, permit(), [])).not.toContain(directive.text);
  });

  it('a session worker answers the request without diagnostics or the previous artifact', () => {
    const prior = 'role prompt: secret\nmodel profile: model-a\nbrief: first run body';
    const brief = `한 문장으로 안녕이라고 답해줘.\n\nStart from this earlier version:\n(draft v1 from run run_1)\n\n${prior}`;
    const input = startInput({
      modelProfile: 'model-a',
      inputs: [{ name: 'brief', kind: 'run_input', artifactVersionId: null, text: brief }],
    });
    input.agent = { ...input.agent, prompt: 'Do what the request asks, directly and completely.' };
    const text = demoReply(2, input, permit(), []);
    expect(text).toContain('한 문장으로 안녕이라고 답해줘.');
    expect(text).not.toContain('role prompt:');
    expect(text).not.toContain('model profile:');
    expect(text).not.toContain('Start from this earlier version');
    expect(text).not.toContain('first run body');
    expect(text).not.toContain('Do what the request asks');
  });

  it('a short request does not publish a plan, and a staged request does through update_plan', async () => {
    const short = startInput({
      inputs: [{ name: 'brief', kind: 'run_input', artifactVersionId: null, text: '안녕' }],
    });
    short.agent = { ...short.agent, allowedCollaborationTools: ['update_plan', 'submit_result'] };
    expect(demoPlansFor(short)).toBe(false);
    const staged = startInput({
      inputs: [
        {
          name: 'brief',
          kind: 'run_input',
          artifactVersionId: null,
          text: '단계별로 채팅 레이아웃을 고쳐 줘.',
        },
      ],
    });
    staged.agent = { ...staged.agent, allowedCollaborationTools: ['update_plan', 'submit_result'] };
    expect(demoPlansFor(staged)).toBe(true);
    const calls: unknown[] = [];
    await publishDemoPlan(
      staged,
      {
        invokeTool: async (call) => {
          calls.push(call.args);
          return { ok: true };
        },
      },
      async () => {},
    );
    expect(calls).toHaveLength(8);
    expect(
      demoPlanUpdate(0, staged.criteriaVersionId).items.filter(
        (item) => item.status === 'completed',
      ),
    ).toHaveLength(0);
    expect(
      demoPlanUpdate(2, staged.criteriaVersionId).items.filter(
        (item) => item.status === 'completed',
      ),
    ).toHaveLength(2);
    expect((calls[2] as { expectedRevision: number }).expectedRevision).toBe(2);
    expect(calls[7]).toMatchObject({
      expectedRevision: 7,
      items: Array.from({ length: 7 }, () => ({ status: 'completed' })),
    });
    expect(
      demoPlanUpdate(7, staged.criteriaVersionId).items.every((item) =>
        item.title.startsWith('예시'),
      ),
    ).toBe(true);
  });

  it('a rejected plan update stops the sequence without waiting or publishing later revisions', async () => {
    const input = startInput();
    const calls: number[] = [];
    const waits: number[] = [];
    await publishDemoPlan(
      input,
      {
        invokeTool: async (call) => {
          calls.push(call.args.expectedRevision);
          return { ok: call.args.expectedRevision === 0 };
        },
      },
      async (ms) => {
        waits.push(ms);
      },
    );
    expect(calls).toEqual([0, 1]);
    expect(waits).toHaveLength(1);
  });

  it.each([
    { brief: '안녕', completed: [] },
    { brief: '단계별로 채팅 레이아웃을 고쳐 줘.', completed: [0, 1, 2, 3, 4, 5, 6, 7] },
  ])(
    'the Coordinator persists the actual demo plan sequence for "$brief"',
    async ({ brief, completed }) => {
      const beforeReply: { status: string; completed: number }[] = [];
      const coordinator = new Coordinator({
        clock: new FakeClock(),
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({
          turns: 2,
          reply: createDemoReply(),
          appendNotes: false,
          script: async (input, host) => {
            if (demoPlansFor(input)) await publishDemoPlan(input, host, async () => {});
            return null;
          },
          beforeReply: async (_turn, input) => {
            const projection = coordinator.getSnapshot(input.runId).projection;
            const ref = Object.values(projection.workPlans ?? {})[0];
            const plan = ref
              ? WorkPlan.parse(
                  JSON.parse(coordinator.getArtifactText(input.runId, ref.bodyRef) ?? 'null'),
                )
              : null;
            beforeReply.push({
              status: projection.status,
              completed: plan?.items.filter((item) => item.status === 'completed').length ?? 0,
            });
          },
        }),
      });
      const transport = new InProcessTransport(coordinator);
      const started = await transport.startRun({
        schemaVersion: '0.1',
        commandId: 'cmd_demo_plan',
        brief,
        choice: { modelProfile: 'model-a' },
        mode: 'mock',
      });
      expect(started.receipt.status).toBe('applied');
      if (!started.runId) throw new Error('Demo run was not created');
      const runId = started.runId;
      const events: RunEvent[] = [];
      const plans: WorkPlan[] = [];
      const stop = transport.subscribe(runId, 0, {
        onEvent: (event) => {
          events.push(event);
          if (event.type === 'work_plan.updated')
            plans.push(
              WorkPlan.parse(
                JSON.parse(coordinator.getArtifactText(runId, event.payload.bodyRef) ?? 'null'),
              ),
            );
        },
      });
      try {
        const projection = await waitForProjection(transport, runId, (run) =>
          ['succeeded', 'failed', 'cancelled'].includes(run.status),
        );
        expect(projection.status).toBe('succeeded');
        const updates = events.filter((event) => event.type === 'work_plan.updated');
        expect(
          updates.map((event) =>
            WorkPlan.parse(
              JSON.parse(coordinator.getArtifactText(runId, event.payload.bodyRef) ?? 'null'),
            ),
          ),
        ).toEqual(plans);
        expect(
          plans.map((plan) => plan.items.filter((item) => item.status === 'completed').length),
        ).toEqual(completed);
        expect(updates.map((event) => event.payload.revision)).toEqual(
          completed.map((step) => step + 1),
        );
        expect(beforeReply).toEqual([
          { status: 'running', completed: completed.length ? 7 : 0 },
          { status: 'running', completed: completed.length ? 7 : 0 },
        ]);
        const output = coordinator.getArtifactText(
          runId,
          projection.output?.artifactVersionIds[0] ?? '',
        );
        expect(output).toContain('No model was called.');
      } finally {
        stop();
      }
    },
  );
});

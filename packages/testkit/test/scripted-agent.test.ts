import type {
  AgentHost,
  AgentObservation,
  AgentStartInput,
  DeliveredDirective,
  RequestPermit,
  TextDelta,
  ToolAuthorization,
  ToolOutcome,
  ToolProposal,
} from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import { Gate, ScriptedAgentAdapter } from '../src/index.ts';

const input: AgentStartInput = {
  runId: 'run_0001',
  executionId: 'exec_0001',
  taskId: 'task_0001',
  purpose: 'main',
  attemptNo: 1,
  modelProfile: 'model-a',
  mode: 'mock',
  model: { profile: 'model-a', provider: null, modelId: null, auth: 'mock' },
  depth: 0,
  round: 1,
  criteriaVersionId: 'crit_0001',
  assignment: { kind: 'main' },
  agent: {
    name: 'Writer',
    prompt: 'Write.',
    modelProfile: 'model-a',
    allowedWorkTools: [],
    allowedCollaborationTools: [],
    outputContract: 'text',
  },
  inputs: [{ name: 'notes', kind: 'task_output', artifactVersionId: 'artv_0001', text: 'Notes.' }],
};

class RecordingHost implements AgentHost {
  calls: string[] = [];
  permits: RequestPermit[] = [];
  observations: AgentObservation[] = [];
  directivesPerRequest: DeliveredDirective[][] = [];
  denyTool: string | null = null;
  private n = 0;

  async prepareModelRequest(): Promise<RequestPermit> {
    this.n += 1;
    this.calls.push('prepare');
    const permit: RequestPermit = {
      modelCallId: `call_000${this.n}`,
      contextSnapshotId: `ctx_000${this.n}`,
      profile: 'model-a',
      maxOutputTokens: 4096,
      directives: this.directivesPerRequest[this.n - 1] ?? [],
    };
    this.permits.push(permit);
    return permit;
  }

  async modelRequestDispatched(modelCallId: string): Promise<void> {
    this.calls.push(`dispatch:${modelCallId}`);
  }

  async invokeTool(proposal: ToolProposal): Promise<ToolOutcome> {
    this.calls.push(`tool:${proposal.name}`);
    if (proposal.name === this.denyTool) {
      return { ok: false, toolCallId: 'tc_1', error: { code: 'CAPABILITY_DENIED', message: 'no' } };
    }
    return { ok: true, toolCallId: 'tc_2', result: {} };
  }

  async authorizeTool(proposal: ToolProposal): Promise<ToolAuthorization> {
    this.calls.push(`authorize:${proposal.name}`);
    return { ok: true, toolCallId: 'tc_1' };
  }

  async executeTool(toolCallId: string): Promise<ToolOutcome> {
    this.calls.push(`execute:${toolCallId}`);
    return { ok: true, toolCallId, result: {} };
  }

  async observe(observation: AgentObservation): Promise<void> {
    this.calls.push('observe');
    this.observations.push(observation);
  }

  streamText(delta: TextDelta): void {
    this.calls.push(`stream:${delta.chunkIndex}`);
  }
}

describe('ScriptedAgentAdapter', () => {
  it('runs each turn through the host, then identifies the final reply without publishing it', async () => {
    const host = new RecordingHost();
    const handle = await new ScriptedAgentAdapter({ turns: 2 }).start(input, host);
    await expect(handle.waitForSettlement()).resolves.toEqual({
      outcome: 'succeeded',
      finalTextModelCallId: 'call_0002',
    });
    expect(host.calls).toEqual([
      'prepare',
      'dispatch:call_0001',
      'stream:0',
      'stream:1',
      'stream:2',
      'observe',
      'prepare',
      'dispatch:call_0002',
      'stream:0',
      'stream:1',
      'stream:2',
      'observe',
    ]);
  });

  it('reflects the delivered directives and input versions in its reply', async () => {
    const host = new RecordingHost();
    host.directivesPerRequest = [
      [],
      [{ directiveId: 'dir_0001', text: 'Primary sources only.', origin: 'user' }],
    ];
    const handle = await new ScriptedAgentAdapter({ turns: 2 }).start(input, host);
    await handle.waitForSettlement();
    const [first, second] = host.observations;
    expect(first?.text).toContain('artv_0001');
    expect(first?.text).not.toContain('dir_0001');
    expect(second?.text).toContain('dir_0001');
    expect(second?.text).toContain('Primary sources only.');
  });

  it('stops at the next step after cancel and settles as cancelled', async () => {
    const host = new RecordingHost();
    const gate = new Gate();
    const handle = await new ScriptedAgentAdapter({
      turns: 2,
      beforeReply: () => gate.wait(),
    }).start(input, host);
    while (gate.waiting === 0) await Promise.resolve();
    await handle.cancel('user cancelled');
    gate.open();
    await expect(handle.waitForSettlement()).resolves.toEqual({ outcome: 'cancelled' });
    expect(host.calls).toEqual(['prepare', 'dispatch:call_0001']);
  });

  it('says it is a simulation only when made as one, so a stand-in for a live agent stays live', async () => {
    const simulation = await new ScriptedAgentAdapter({ turns: 1, simulated: true }).start(
      input,
      new RecordingHost(),
    );
    await expect(simulation.waitForSettlement()).resolves.toEqual({
      outcome: 'succeeded',
      simulated: true,
      finalTextModelCallId: 'call_0001',
    });
    const standIn = await new ScriptedAgentAdapter({ turns: 1 }).start(input, new RecordingHost());
    await expect(standIn.waitForSettlement()).resolves.not.toHaveProperty('simulated');
  });

  it('settles as failed when the host refuses a tool', async () => {
    const host = new RecordingHost();
    host.denyTool = 'spawn_subagents';
    const handle = await new ScriptedAgentAdapter({ turns: 1, collaborate: true }).start(
      {
        ...input,
        canDelegate: true,
        agent: { ...input.agent, allowedCollaborationTools: ['spawn_subagents'] },
      },
      host,
    );
    const settlement = await handle.waitForSettlement();
    expect(settlement.outcome).toBe('failed');
    expect(settlement.error).toContain('CAPABILITY_DENIED');
  });

  it('fails without submitting when an ask is refused for lack of permission', async () => {
    const host = new RecordingHost();
    host.denyTool = 'ask';
    const handle = await new ScriptedAgentAdapter({ turns: 1 }).start(
      {
        ...input,
        canAskParent: true,
        purpose: 'inspect',
        assignment: { kind: 'delegated', brief: 'Find the source', parentExecutionId: 'exec_0002' },
        agent: { ...input.agent, allowedCollaborationTools: ['ask'] },
      },
      host,
    );
    expect(await handle.waitForSettlement()).toMatchObject({
      outcome: 'failed',
      error: expect.stringContaining('CAPABILITY_DENIED'),
    });
    expect(host.calls).toEqual(['tool:ask']);
  });

  it('hands collaboration notes to the reply instead of appending them when told to', async () => {
    const host = new RecordingHost();
    const seen: (readonly string[])[] = [];
    const responder: AgentStartInput = {
      ...input,
      purpose: 'reply',
      assignment: {
        kind: 'question',
        questionId: 'q_0001',
        body: 'Which source?',
        askerExecutionId: 'exec_0002',
      },
      agent: { ...input.agent, allowedCollaborationTools: ['reply'] },
    };
    const handle = await new ScriptedAgentAdapter({
      turns: 1,
      appendNotes: false,
      reply: (_turn, _input, _permit, notes) => {
        seen.push(notes);
        return 'Answer in prose.';
      },
    }).start(responder, host);
    await expect(handle.waitForSettlement()).resolves.toEqual({ outcome: 'succeeded' });
    expect(seen).toEqual([['answers q_0001']]);
    expect(host.observations[0]?.text).toBe('Answer in prose.');
  });

  it('still appends the notes by default', async () => {
    const host = new RecordingHost();
    const responder: AgentStartInput = {
      ...input,
      purpose: 'reply',
      assignment: {
        kind: 'question',
        questionId: 'q_0001',
        body: 'Which source?',
        askerExecutionId: 'exec_0002',
      },
      agent: { ...input.agent, allowedCollaborationTools: ['reply'] },
    };
    const handle = await new ScriptedAgentAdapter({ turns: 1, reply: () => 'Answer.' }).start(
      responder,
      host,
    );
    await handle.waitForSettlement();
    expect(host.observations[0]?.text).toBe('Answer.\nanswers q_0001');
  });
});

it('demo replies avoid internal input dumps and produce adoptable, explicitly simulated minutes', async () => {
  const { simulatedReply } = await import('../src/index.ts');
  const ordinary = simulatedReply(1, {
    ...input,
    inputs: [
      { name: 'brief', kind: 'run_input', artifactVersionId: null, text: 'Private request' },
    ],
  });
  expect(ordinary).toContain('Simulated response');
  expect(ordinary).not.toContain('brief@run_input');
  expect(ordinary).not.toContain('Private request');
  const minutes = JSON.parse(
    simulatedReply(1, {
      ...input,
      meeting: { sessionId: 'session_1', roundId: 'round_1', participantId: 'secretary' },
      agent: { ...input.agent, name: 'Secretary' },
    }),
  );
  const { MeetingMinutesDocument } = await import('@corral/contracts');
  expect(MeetingMinutesDocument.safeParse(minutes).success).toBe(true);
  expect(minutes.candidates).toHaveLength(1);
  expect(minutes.agreements).toEqual([]);
  expect(minutes.candidates[0].content.goal).toContain('simulation');
});

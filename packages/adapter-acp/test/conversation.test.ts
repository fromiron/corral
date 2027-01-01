import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentHost,
  AgentObservation,
  AgentStartInput,
  DeliveredDirective,
  ExternalAgentDetail,
  ExternalPermissionAnswer,
  ExternalPermissionRequest,
  ExternalToolUpdate,
  PermissionMode,
  UserInputRequest,
  WorkTool,
} from '@corral/contracts';
import { DiagramDiffBlock } from '@corral/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { investigationRequest } from '../../core/test/request-fixtures.ts';
import {
  type AcpConversation,
  type AcpConversationOptions,
  type AcpSessionRecord,
  acpConversation,
} from '../src/conversation.ts';

const fixture = fileURLToPath(new URL('./acp-fixture.mjs', import.meta.url));
const WAIT = { timeout: 10_000 };
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), 'corral-acp-conversation-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'work'));
  return { cwd: join(directory, 'work'), logFile: join(directory, 'log.jsonl'), directory };
}

type Entry = Record<string, unknown> & { event: string };
const entries = (logFile: string): Entry[] => {
  try {
    return readFileSync(logFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Entry);
  } catch {
    return [];
  }
};
const events = (logFile: string) => entries(logFile).map((entry) => entry.event);

function open(
  extra: Partial<AcpConversationOptions> & { caps?: string; modes?: string } = {},
  place = workspace(),
) {
  const { caps, modes, ...options } = extra;
  const sessions: AcpSessionRecord[] = [];
  const conversation = acpConversation({
    agent: { id: 'fixture', command: fixture, protocolPreference: 'v1' },
    cwd: place.cwd,
    environment: [
      { name: 'ACP_FIXTURE_LOG', value: place.logFile },
      { name: 'ACP_FIXTURE_CAPS', value: caps ?? '' },
      { name: 'ACP_FIXTURE_MODES', value: modes ?? '' },
      { name: 'ACP_FIXTURE_MARKER', value: 'from-override' },
    ],
    onSession: (session) => sessions.push(session),
    ...options,
  });
  cleanup.push(() => conversation.close());
  return { conversation, sessions, ...place };
}

function startInput(
  text: string,
  tools: WorkTool[] = ['write_file', 'run_command'],
): AgentStartInput {
  return {
    runId: 'run1',
    executionId: 'exec1',
    taskId: 'task1',
    purpose: 'main',
    attemptNo: 1,
    agent: {
      name: 'Main',
      prompt: 'STABLE INSTRUCTION',
      allowedWorkTools: tools,
      allowedCollaborationTools: [],
      outputContract: 'text',
      modelProfile: 'default',
    },
    model: { profile: 'default', provider: 'acp', modelId: 'fixture', auth: 'mock' },
    modelProfile: 'default',
    mode: 'live',
    depth: 0,
    round: 1,
    criteriaVersionId: 'criteria1',
    assignment: { kind: 'main' },
    inputs: [{ kind: 'run_input', name: 'brief', text, artifactVersionId: null }],
  };
}

function fakeHost(mode: PermissionMode = 'auto') {
  const state = {
    permissions: [] as Array<{ request: ExternalPermissionRequest; decision: 'allow' | 'ask' }>,
    questions: [] as UserInputRequest[],
    tools: [] as ExternalToolUpdate[],
    collaboration: [] as unknown[],
    details: [] as { agent: number; detail: ExternalAgentDetail }[],
    observed: [] as AgentObservation[],
    streamed: [] as string[],
    turns: [] as unknown[],
    prepared: 0,
    dispatched: [] as string[],
    boundaries: [] as boolean[],
    queued: [] as DeliveredDirective[],
    person: 'reject' as 'allow' | 'reject',
    onPermission: undefined as (() => void | Promise<void>) | undefined,
    onDispatched: undefined as (() => void) | undefined,
    failTools: false,
  };
  const host = {
    prepareModelRequest: async () => ({
      modelCallId: `call${++state.prepared}`,
      contextSnapshotId: 'context1',
      profile: 'default',
      maxOutputTokens: 1,
      directives: state.queued.splice(0),
    }),
    modelRequestDispatched: async (modelCallId: string) => {
      state.dispatched.push(modelCallId);
      state.onDispatched?.();
    },
    modelRequestNotDispatched: async () => {},
    pendingDirectives: () => [...state.queued],
    beforeExternalPrompt: async (first: boolean) => {
      state.boundaries.push(first);
    },
    answerExternalPermission: async (
      request: ExternalPermissionRequest,
      policy: (mode: PermissionMode) => 'allow' | 'ask',
    ): Promise<ExternalPermissionAnswer> => {
      const decision = policy(mode);
      state.permissions.push({ request, decision });
      await state.onPermission?.();
      const allowed = decision === 'allow' || state.person === 'allow';
      const option = request.options.find(
        (entry) => entry.kind === (allowed ? 'allow_once' : 'reject_once'),
      );
      if (!option) return { outcome: 'cancelled' };
      return {
        outcome: allowed ? 'allowed' : 'rejected',
        optionId: option.optionId,
        basis: decision === 'allow' ? 'mode' : 'person',
        mode,
      };
    },
    askExternalQuestion: async (request: UserInputRequest) => {
      state.questions.push(request);
      return {
        outcome: 'answered' as const,
        answers: [{ questionId: 'q1', optionIds: ['o2'] }],
      };
    },
    reportExternalAgentDetail: async (_id: string, agent: number, detail: ExternalAgentDetail) => {
      state.details.push({ agent, detail });
    },
    reportExternalCollaboration: async (report: unknown) => {
      state.collaboration.push(report);
    },
    reportExternalTool: async (update: ExternalToolUpdate) => {
      state.tools.push(update);
      if (state.failTools) throw new Error('evidence store is down');
    },
    reportExternalTurn: (usage: unknown) => {
      state.turns.push(usage);
    },
    observe: async (observation: AgentObservation) => {
      state.observed.push(observation);
    },
    streamText: (delta: { text: string }) => {
      state.streamed.push(delta.text);
    },
  };
  return { host: host as unknown as AgentHost, state };
}

async function ask(
  conversation: AcpConversation,
  text: string,
  mode: PermissionMode = 'auto',
  tools?: WorkTool[],
) {
  const fake = fakeHost(mode);
  const handle = await conversation.adapter.start(startInput(text, tools), fake.host);
  const settlement = await handle.waitForSettlement();
  return { settlement, ...fake.state, answer: fake.state.observed.at(-1)?.text ?? '' };
}

const directive = (directiveId: string, text: string): DeliveredDirective => ({
  directiveId,
  text,
  origin: 'user',
});

describe('acpConversation', () => {
  it('counts only the confirmed Grok spawn, excluding tool discovery and a refused launch', async () => {
    const { conversation } = open();
    const result = await ask(conversation, '@grok\n@say verified');
    expect(result.answer).toBe('verified');
    expect(result.collaboration).toEqual([
      { kind: 'agent', origin: 'agent', agent: 1, parent: 0, state: 'completed' },
    ]);
  });

  it('recognises a forked Skill and two direct messages to main in flattened Claude calls', async () => {
    const { conversation } = open({});
    const result = await ask(conversation, '@nested\n@say finished');
    expect(result.settlement).toMatchObject({ outcome: 'succeeded' });
    expect(result.answer).toBe('finished');
    expect(result.collaboration).toEqual([
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'running' },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'running' },
      { kind: 'message', source: 2, target: 0, count: 1 },
      { kind: 'message', source: 2, target: 0, count: 2 },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'completed' },
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'completed' },
    ]);
    expect((await ask(conversation, '@say next')).collaboration).toEqual([]);
  });

  it('keeps private child evidence separate from parent messages, tools, usage and later turns', async () => {
    const { conversation } = open({
      caps: 'v2,replay-child',
      protocolPreference: 'v2',
      resumeSessionId: 'stored-session',
      resumeProtocolVersion: 2,
    });
    const result = await ask(conversation, '@inspect-child @stray-child @v2-ack-late');
    expect(result.answer).toBe('final answer');
    expect(result.tools).toEqual([]);
    expect(result.observed).toMatchObject([{ usage: { inputTokens: 3, outputTokens: 5 } }]);
    expect(JSON.stringify([result.collaboration, result.streamed, result.observed])).not.toMatch(
      /private|Review the patch|Ready for review|stray|unlinked|replay/i,
    );
    expect(result.details).toEqual([
      {
        agent: 1,
        detail: {
          authority: 'driver_reported',
          task: { text: 'Review the patch', truncated: false },
          reply: { text: 'Ready for review', truncated: false },
          tools: { items: [{ kind: 'read', status: 'completed' }], truncated: false },
        },
      },
    ]);
    const next = await ask(conversation, '@stray-child');
    expect(next.details).toEqual([]);
    expect(next.collaboration).toEqual([]);
    const nested = await ask(conversation, '@nested-sessions');
    expect(nested.details).toContainEqual({
      agent: 2,
      detail: {
        authority: 'driver_reported',
        task: { text: 'Check the release notes.', truncated: false },
        reply: { text: 'Private content', truncated: false },
        tools: { items: [{ kind: 'other', status: 'completed' }], truncated: false },
      },
    });
  });

  it('does not carry a private child message address into a follow-up prompt on the same execution', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const fake = fakeHost();
    fake.state.onDispatched = () => {
      if (fake.state.prepared === 1) fake.state.queued.push(directive('d1', '@stray-child'));
    };
    const handle = await conversation.adapter.start(startInput('@inspect-child'), fake.host);
    expect(await handle.waitForSettlement()).toMatchObject({
      outcome: 'succeeded',
      finalTextModelCallId: 'call2',
    });
    expect(fake.state.details.map(({ detail }) => detail.task?.text)).toEqual(['Review the patch']);
  });

  it('uses private child evidence from split deliveries only while the parent link holds', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const linked = await ask(conversation, '@inspect-address');
    expect(linked.details).toMatchObject([
      { agent: 1, detail: { task: { text: 'Audit changelog' } } },
    ]);
    expect((await ask(conversation, '@inspect-address @withdraw')).details).toEqual([]);
    const cancelled = await ask(conversation, '@inspect-address @cancel-recipient @withdraw');
    expect(cancelled.details).toEqual(linked.details);
  });

  it('bounds private child evidence without splitting surrogate pairs and flags each omission', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const detail = (await ask(conversation, '@inspect-child @long')).details[0]?.detail;
    expect(detail?.task?.text.length).toBe(4096);
    expect(detail?.task?.truncated).toBe(true);
    expect(detail?.reply).toEqual({ text: 'a'.repeat(4095), truncated: true });
    expect(detail?.tools.items).toHaveLength(32);
    expect(detail?.tools.truncated).toBe(true);
  });

  it('discards private child evidence on cancelled or failed prompts', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const fake = fakeHost('ask');
    fake.state.onPermission = () => new Promise(() => {});
    const handle = await conversation.adapter.start(
      startInput('@inspect-child @v2-permit'),
      fake.host,
    );
    await vi.waitFor(() => expect(fake.state.permissions).toHaveLength(1), WAIT);
    await handle.cancel('Cancel the fixture turn');
    expect(await handle.waitForSettlement()).toMatchObject({ outcome: 'cancelled' });
    expect(fake.state.details).toEqual([]);
    expect((await ask(conversation, '@inspect-child @v2-error')).details).toEqual([]);
    expect((await ask(conversation, '@stray-child')).details).toEqual([]);
    expect((await ask(conversation, '@inspect-child')).details).toHaveLength(1);
  });

  it('tracks nested ACP sessions and linked messages without making child output the main reply', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const result = await ask(conversation, '@nested-sessions');
    expect(result.settlement).toMatchObject({ outcome: 'succeeded' });
    expect(result.answer).toBe('final answer');
    expect(result.streamed.join('')).not.toContain('Private');
    expect(result.details.find(({ agent }) => agent === 1)?.detail).toEqual({
      authority: 'driver_reported',
      task: { text: 'Check the release build.', truncated: false },
      reply: { text: 'Partial report.', truncated: false },
      tools: { items: [{ kind: 'other', status: 'completed' }], truncated: false },
    });
    expect(result.collaboration).toEqual([
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'running' },
      { kind: 'agent', agent: 2, parent: 1, origin: 'agent', state: 'running' },
      { kind: 'agent', agent: 3, parent: 0, origin: 'agent', state: 'running' },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'running' },
      { kind: 'message', source: 2, target: 0, count: 1 },
      { kind: 'message', source: 2, target: 0, count: 2 },
      { kind: 'message', source: 2, target: 0, count: 1 },
      { kind: 'message', source: 2, target: 1, count: 1 },
      { kind: 'message', source: 2, target: 1, count: 0 },
      { kind: 'message', source: 2, target: 3, count: 1 },
      { kind: 'message', source: 2, target: 0, count: 2 },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'completed' },
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'cancelled' },
      { kind: 'agent', agent: 3, parent: 0, origin: 'agent', state: 'failed' },
    ]);
  });

  it('shows a returning grandchild with only this turn’s activity and never assumes an unknown parent', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    expect((await ask(conversation, '@report-again')).collaboration).toEqual([]);
    expect((await ask(conversation, '@split-report')).collaboration).toEqual([]);
    await ask(conversation, '@nested-sessions');
    expect((await ask(conversation, 'another task')).collaboration).toEqual([]);
    const reports = (await ask(conversation, '@report-again')).collaboration;
    expect(reports).toEqual([
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'unknown' },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'running' },
      { kind: 'message', source: 2, target: 0, count: 1 },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'completed' },
    ]);
    expect((await ask(conversation, '@split-report')).collaboration).toEqual([
      { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'unknown' },
      { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'unknown' },
      { kind: 'message', source: 2, target: 0, count: 1 },
    ]);
  });

  it('launches in the host environment with the overrides and advertises form elicitation only', async () => {
    const { conversation, logFile, cwd } = open();
    const result = await ask(conversation, '@say hello');
    expect(result.settlement).toMatchObject({
      outcome: 'succeeded',
      finalTextModelCallId: 'call1',
    });
    expect(result.answer).toBe('hello');
    expect(result.streamed).toEqual(['hello']);
    expect(result.turns).toEqual([{ inputTokens: 3, outputTokens: 5, totalTokens: 8 }]);
    expect(result.observed[0]).toMatchObject({ usage: { inputTokens: 3, outputTokens: 5 } });
    expect(result.boundaries).toEqual([true]);
    const log = entries(logFile);
    expect(log[0]).toMatchObject({ event: 'spawn', marker: 'from-override' });
    expect(String(log[0]?.cwd).endsWith(cwd.slice(cwd.lastIndexOf('/')))).toBe(true);
    expect(log[1]).toEqual({
      event: 'initialize',
      clientCapabilities: { elicitation: { form: {} } },
    });
  });

  it('waits for ACP v2 foreground work and maps its scoped permission to the host', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const fake = fakeHost('ask');
    let approve!: () => void;
    fake.state.onPermission = () =>
      new Promise<void>((resolve) => {
        approve = resolve;
      });
    const executeOnHost = vi.fn();
    fake.host.startExternalTerminal = executeOnHost;
    const handle = await conversation.adapter.start(startInput('@v2-permit'), fake.host);
    await vi.waitFor(() => expect(fake.state.permissions).toHaveLength(1), { timeout: 500 });
    expect(fake.state.permissions[0]).toMatchObject({
      request: { kind: 'execute', command: 'node --version' },
      decision: 'ask',
    });
    expect(fake.state.permissions[0]?.request.terminal).toBeUndefined();
    expect(fake.state.observed).toHaveLength(0);
    expect(executeOnHost).not.toHaveBeenCalled();
    approve();
    await expect(handle.waitForSettlement()).resolves.toMatchObject({ outcome: 'succeeded' });
    expect(fake.state.observed).toMatchObject([
      { text: 'final answer', usage: { inputTokens: 3, outputTokens: 5 } },
    ]);
  });

  it('counts separately reported cache reads and writes once and keeps reasoning within output', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const turn = await ask(conversation, '@v2-cache');
    expect(turn.settlement).toMatchObject({ outcome: 'succeeded' });
    expect(turn.observed[0]).toMatchObject({
      usage: { inputTokens: 160, cachedInputTokens: 120, outputTokens: 9, reasoningTokens: 4 },
      rawUsage: { inputTokens: 37, cachedReadTokens: 120, cachedWriteTokens: 3, totalTokens: 169 },
    });
    const included = await ask(conversation, '@v2-inclusive');
    expect(included.observed[0]).toMatchObject({
      usage: { inputTokens: 160, cachedInputTokens: 120, outputTokens: 9, reasoningTokens: null },
    });
  });

  it('streams distinct v2 messages but confirms only the latest message', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const result = await ask(conversation, '@v2-messages');
    expect(result.settlement).toMatchObject({
      outcome: 'succeeded',
      finalTextModelCallId: 'call1',
    });
    expect(result.answer).toBe('All checks passed.');
    expect(result.streamed.join('')).toBe('Checking files.\n\nAll checks passed.');
    expect(result.observed[0]).toMatchObject({ progressText: 'Checked the files.' });
  });

  it('does not turn progress back into an answer when the final v2 message is cleared', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const result = await ask(conversation, '@v2-messages @v2-clear');
    expect(result.answer).toBe('');
    expect(result.observed[0]).toMatchObject({ progressText: 'Checked the files.' });
  });

  it('includes a v2 tool diff chunk in edit approval and drops cleared tool input', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const result = await ask(conversation, '@v2-edit-permission', 'accept_edits');
    expect(result.permissions).toMatchObject([
      { request: { kind: 'edit', paths: ['in-workspace.txt', '../outside.txt'] }, decision: 'ask' },
    ]);
    expect(result.permissions[0]?.request.rawInput).toBeUndefined();
  });

  it.each(['v1', 'v2'] as const)(
    'does not publish a partial %s turn as the final answer',
    async (version) => {
      const { conversation } = open({ caps: version, protocolPreference: version });
      for (const reason of ['max_tokens', 'max_turn_requests', 'refusal', 'cancelled', 'unknown']) {
        const result = await ask(conversation, '@say partial\n@stop ' + reason);
        expect(result.streamed.join('')).not.toBe('');
        expect(result.settlement.outcome, reason).toBe(
          reason === 'cancelled' ? 'cancelled' : 'failed',
        );
        expect(result.settlement.finalTextModelCallId).toBeUndefined();
        if (reason !== 'cancelled') expect(result.observed.at(-1)).toMatchObject({ failed: true });
      }
    },
  );

  it('fails ACP v2 turns on a foreground error and on disconnect after prompt acknowledgement', async () => {
    const { conversation } = open({ caps: 'v2', protocolPreference: 'v2' });
    const error = await ask(conversation, '@v2-error');
    expect(error.settlement).toMatchObject({ outcome: 'failed', error: 'acp_turn_failed' });
    expect(error.observed).toMatchObject([{ failed: true, text: 'final answer' }]);
    const lost = await ask(conversation, '@v2-die');
    expect(lost.settlement).toMatchObject({
      outcome: 'failed',
      interruption: { kind: 'adapter_worker_lost' },
    });
  });

  it('cancels an accepted ACP v2 turn before reusing its session', async () => {
    const { conversation, logFile } = open({ caps: 'v2', protocolPreference: 'v2' });
    const fake = fakeHost('ask');
    fake.state.onPermission = () => new Promise(() => {});
    const handle = await conversation.adapter.start(startInput('@v2-permit'), fake.host);
    await vi.waitFor(() => expect(fake.state.permissions).toHaveLength(1), { timeout: 500 });
    await handle.cancel('Cancel the fixture turn');
    await expect(handle.waitForSettlement()).resolves.toMatchObject({ outcome: 'cancelled' });
    const result = await ask(conversation, '@v2-next');
    expect(result.answer).toBe('final answer');
    expect(events(logFile).filter((event) => event === 'new')).toHaveLength(1);
  });

  it('resumes ACP v2 with typed stdio MCP and configures its advertised read-only mode', async () => {
    const { conversation, sessions, logFile } = open({
      caps: 'v2',
      protocolPreference: 'v2',
      resumeSessionId: 'stored-session',
      resumeProtocolVersion: 2,
      mcp: async () => ({
        tools: [
          { name: 'probe', inputSchema: { type: 'object' }, call: async () => ({ ok: true }) },
        ],
      }),
    });
    const result = await ask(conversation, '@v2-ack-late', 'ask', ['read_file']);
    expect(result.answer).toBe('final answer');
    expect(sessions).toMatchObject([
      { sessionId: 'stored-session', origin: 'resumed', protocolVersion: 2 },
    ]);
    expect(entries(logFile)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: 'resume', mcpTypes: ['stdio'] }),
        { event: 'set_config_v2', configId: 'agent-mode', type: 'id', value: 'read-only' },
      ]),
    );
  });

  it('reports the public plan for this prompt apart from private thoughts and reply text', async () => {
    const { conversation } = open();
    const { host } = fakeHost();
    const plans: unknown[] = [];
    const handle = await conversation.adapter.start(
      startInput('@thought hidden\n@plan in_progress Review\n@plan completed Review\n@say done'),
      {
        ...host,
        reportExternalPlan: async (id, items) => {
          plans.push({ id, items });
        },
      },
    );
    expect(await handle.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
    expect(plans).toEqual(
      ['in_progress', 'completed'].map((status) => ({
        id: 'call1',
        items: [{ title: 'Review', status }],
      })),
    );
  });

  it('delivers a usable diagram example to an external editor without a Pi skill', async () => {
    const { conversation, logFile } = open();
    const brief = 'Change the checkout flow.\n@say Updated checkout.';
    const { main } = investigationRequest(
      {
        mode: 'live',
        brief,
        choice: { modelProfile: 'default', externalAgent: { agentId: 'fixture' } },
      },
      { workspace: { mode: 'copy' }, advisor: { modelProfile: 'advisor' } },
    );
    const handle = await conversation.adapter.start(
      { ...startInput(brief), agent: main },
      fakeHost().host,
    );
    expect(await handle.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
    const prompts = entries(logFile).filter((entry) => entry.event === 'prompt');
    expect(prompts).toHaveLength(1);
    const text = String(prompts[0]?.text);
    expect(text).toContain(brief);
    expect(text).not.toContain('corral-visual-blocks');
    for (const change of ['added', 'removed', 'changed', 'unchanged'])
      expect(text).toContain(change);
    const example = /^```corral-visual\n([\s\S]+?)\n```$/m.exec(text)?.[1];
    if (!example) throw new Error('The ACP prompt has no fenced corral-visual example.');
    const diagram = DiagramDiffBlock.parse(JSON.parse(example));
    expect(diagram.provenance.kind).toBe('agent_summary');
    expect(diagram.view).toBeDefined();
    expect(diagram.fileBindings[0]).toMatchObject({
      nodeId: diagram.nodes[0]?.nodeId,
      side: 'head',
      line: expect.any(Number),
    });
  });

  it('keeps one process and one session for two requests', async () => {
    const { conversation, logFile, sessions } = open();
    const first = startInput('@say one\nFIRST REQUEST ONLY');
    const handle = await conversation.adapter.start(first, fakeHost().host);
    await handle.waitForSettlement();
    await ask(conversation, '@say two');
    const log = entries(logFile);
    expect(log.filter((entry) => entry.event === 'spawn')).toHaveLength(1);
    expect(log.filter((entry) => entry.event === 'new')).toHaveLength(1);
    const prompts = log.filter((entry) => entry.event === 'prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[0]?.sessionId).toBe(prompts[1]?.sessionId);
    expect(conversation.sessionId).toBe(prompts[0]?.sessionId);
    expect(sessions).toHaveLength(1);
    expect(String(prompts[0]?.text)).toContain('STABLE INSTRUCTION');
    expect(String(prompts[1]?.text)).not.toContain('STABLE INSTRUCTION');
    expect(String(prompts[0]?.text)).toContain('FIRST REQUEST ONLY');
    expect(String(prompts[1]?.text)).not.toContain('FIRST REQUEST ONLY');
  });

  it('answers permission requests by the mode and never cancels them unasked', async () => {
    const { conversation } = open();
    const auto = await ask(conversation, '@permit execute rm -rf build\n@permit fetch');
    expect(auto.answer).toBe('permission:a1;permission:a1;');
    expect(auto.permissions[0]?.request).toMatchObject({
      kind: 'execute',
      command: 'rm -rf build',
      rawInput: { command: 'rm -rf build' },
    });
    expect(auto.permissions[0]?.request.options.map((option) => option.kind)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once',
    ]);
    const asked = await ask(conversation, '@permit execute ls\n@permit read', 'ask');
    expect(asked.permissions.map((entry) => entry.decision)).toEqual(['ask', 'allow']);
    expect(asked.answer).toBe('permission:r1;permission:a1;');
  });

  it('accepts an edit inside the folder and asks for an escaping link or an unknown path', async () => {
    const place = workspace();
    const outside = mkdtempSync(join(tmpdir(), 'corral-acp-outside-'));
    cleanup.push(() => rmSync(outside, { recursive: true, force: true }));
    symlinkSync(outside, join(place.cwd, 'linked'));
    const { conversation } = open({}, place);
    const result = await ask(
      conversation,
      ['@permit edit src/a.ts', '@permit edit linked/a.ts', '@permit edit', '@permit none'].join(
        '\n',
      ),
      'accept_edits',
    );
    expect(result.permissions.map((entry) => entry.decision)).toEqual([
      'allow',
      'ask',
      'ask',
      'ask',
    ]);
    expect(result.permissions.map((entry) => entry.request.kind)).toEqual([
      'edit',
      'edit',
      'edit',
      'other',
    ]);
    expect(result.permissions[0]?.request.paths).toEqual(['src/a.ts']);
  });

  it('offers no remembered allowance unless the agent offers allow_always', async () => {
    const { conversation } = open();
    const result = await ask(conversation, '@permit-once execute ls', 'ask');
    expect(result.permissions[0]?.request.options.map((option) => option.kind)).toEqual([
      'allow_once',
      'reject_once',
    ]);
  });

  it('loads the stored session in a new process after the first one dies', async () => {
    const { conversation, logFile } = open({ caps: 'load', handoff: () => 'HANDOFF TEXT' });
    await ask(conversation, '@say one');
    const first = entries(logFile);
    process.kill(Number(first[0]?.pid), 'SIGKILL');
    await vi.waitFor(() => {
      expect(() => process.kill(Number(first[0]?.pid), 0)).toThrow();
    }, WAIT);
    const second = await ask(conversation, '@say two');
    expect(second.answer).toBe('two');
    const log = entries(logFile);
    expect(log.filter((entry) => entry.event === 'spawn')).toHaveLength(2);
    expect(log.filter((entry) => entry.event === 'new')).toHaveLength(1);
    const sessionId = log.find((entry) => entry.event === 'new')?.sessionId;
    expect(log.find((entry) => entry.event === 'load')?.sessionId).toBe(sessionId);
    const prompts = log.filter((entry) => entry.event === 'prompt');
    expect(prompts[1]?.sessionId).toBe(sessionId);
    expect(String(prompts[1]?.text)).not.toContain('HANDOFF TEXT');
  });

  it('prefers session/resume over session/load for a stored session id', async () => {
    const { conversation, logFile, sessions } = open({
      caps: 'load,resume',
      resumeSessionId: 'stored-session',
    });
    await ask(conversation, '@say again');
    expect(events(logFile)).toEqual(['spawn', 'initialize', 'resume', 'prompt', 'prompt_done']);
    expect(sessions).toEqual([
      {
        sessionId: 'stored-session',
        origin: 'resumed',
        capabilities: { load: true, resume: true },
        readOnlyModeId: null,
      },
    ]);
  });

  it('keeps the handoff for the first prompt after a refused permit', async () => {
    const { conversation, logFile } = open({ handoff: () => 'HANDOFF TEXT' });
    const { host } = fakeHost();
    host.prepareModelRequest = async () => {
      throw new Error('refused');
    };
    const handle = await conversation.adapter.start(startInput('denied'), host);
    expect((await handle.waitForSettlement()).outcome).toBe('failed');
    expect(events(logFile)).not.toContain('prompt');
    await ask(conversation, '@say one');
    await ask(conversation, '@say two');
    const prompts = entries(logFile).filter((entry) => entry.event === 'prompt');
    expect(prompts[0]?.text).toContain('HANDOFF TEXT');
    expect(prompts[1]?.text).not.toContain('HANDOFF TEXT');
  });

  it('opens a new session with the handoff text when the agent cannot continue the old one', async () => {
    const { conversation, logFile } = open({ handoff: () => 'HANDOFF TEXT' });
    await ask(conversation, '@say one');
    process.kill(Number(entries(logFile)[0]?.pid), 'SIGKILL');
    await ask(conversation, '@die');
    const died = await ask(conversation, '@say three');
    expect(died.answer).toBe('three');
    const log = entries(logFile);
    expect(log.filter((entry) => entry.event === 'new').length).toBeGreaterThanOrEqual(2);
    expect(log.filter((entry) => entry.event === 'load')).toHaveLength(0);
    const prompts = log.filter((entry) => entry.event === 'prompt');
    expect(String(prompts.at(-1)?.text)).toContain('HANDOFF TEXT');

    const refused = open({
      caps: 'load',
      resumeSessionId: 'gone-session',
      handoff: () => 'HANDOFF TEXT',
    });
    await ask(refused.conversation, '@say fresh');
    expect(events(refused.logFile)).toEqual([
      'spawn',
      'initialize',
      'load',
      'new',
      'prompt',
      'prompt_done',
    ]);
    expect(String(entries(refused.logFile).at(-2)?.text)).toContain('HANDOFF TEXT');
  });

  it('sends a directive in a prompt of its own only after the turn has ended', async () => {
    const { conversation, logFile } = open();
    const fake = fakeHost('ask');
    fake.state.onPermission = () => {
      fake.state.queued.push(directive('d1', 'USE PNPM'));
      handle.pushDirective?.(directive('d1', 'USE PNPM'));
    };
    const handle = await conversation.adapter.start(
      startInput('@permit execute npm test'),
      fake.host,
    );
    const settlement = await handle.waitForSettlement();
    expect(settlement).toMatchObject({ outcome: 'succeeded', finalTextModelCallId: 'call2' });
    const log = entries(logFile).filter(
      (entry) => !['spawn', 'initialize', 'new'].includes(entry.event),
    );
    expect(log.map((entry) => entry.event)).toEqual([
      'prompt',
      'permission',
      'prompt_done',
      'prompt',
      'prompt_done',
    ]);
    expect(String(log[0]?.text)).not.toContain('USE PNPM');
    expect(String(log[3]?.text)).toBe(
      'Instruction from the person supervising this run (d1): USE PNPM',
    );
    expect(fake.state.boundaries).toEqual([true, false]);
    expect(fake.state.dispatched).toEqual(['call1', 'call2']);
  });

  it('interrupts with session/cancel before the prompt that carries the directive', async () => {
    const { conversation, logFile } = open();
    const fake = fakeHost();
    const handle = await conversation.adapter.start(startInput('@say partial\n@hang'), fake.host);
    await vi.waitFor(() => expect(events(logFile)).toContain('prompt'), WAIT);
    await vi.waitFor(() => expect(fake.state.dispatched).toEqual(['call1']), WAIT);
    fake.state.queued.push(directive('d2', 'STOP AND LIST FILES'));
    handle.interrupt?.(directive('d2', 'STOP AND LIST FILES'));
    const settlement = await handle.waitForSettlement();
    expect(settlement).toMatchObject({ outcome: 'succeeded', finalTextModelCallId: 'call2' });
    expect(events(logFile).slice(3)).toEqual([
      'prompt',
      'cancel',
      'prompt_done',
      'prompt',
      'prompt_done',
    ]);
    expect(fake.state.observed[0]).toMatchObject({ text: 'partial', interrupted: true });
    expect(fake.state.observed[1]).not.toHaveProperty('interrupted');
    expect(entries(logFile).filter((entry) => entry.event === 'spawn')).toHaveLength(1);
  });

  it('answers an open ask as cancelled on interrupt and keeps the process and the session', async () => {
    const { conversation, logFile } = open({ cancelGraceMs: 300 });
    const fake = fakeHost('ask');
    let withdrawn = 0;
    let asked = 0;
    fake.host.answerExternalPermission = (_request, _policy, cancellation) =>
      new Promise((resolve) => {
        asked += 1;
        cancellation?.onCancel(() => {
          withdrawn += 1;
          resolve({ outcome: 'cancelled' });
        });
      });
    const handle = await conversation.adapter.start(
      startInput('@permit execute ls\n@permit execute pwd'),
      fake.host,
    );
    await vi.waitFor(() => expect(asked).toBe(1), WAIT);
    fake.state.queued.push(directive('d3', 'STOP AND LIST FILES'));
    handle.interrupt?.(directive('d3', 'STOP AND LIST FILES'));
    const settlement = await handle.waitForSettlement();
    expect(settlement).toMatchObject({ outcome: 'succeeded', finalTextModelCallId: 'call2' });
    expect(withdrawn).toBe(2);
    const log = entries(logFile);
    expect(log.map((entry) => entry.event)).toEqual([
      'spawn',
      'initialize',
      'new',
      'prompt',
      'cancel',
      'permission',
      'permission',
      'prompt_done',
      'prompt',
      'prompt_done',
    ]);
    expect(log[5]).toMatchObject({ outcome: { outcome: 'cancelled' } });
    expect(log[6]).toMatchObject({ outcome: { outcome: 'cancelled' } });
    expect(log[8]?.sessionId).toBe(log[3]?.sessionId);
    expect(fake.state.observed[0]).toMatchObject({ interrupted: true });
  });

  it('leaves an ask of the next prompt open after an interrupt cut the one before', async () => {
    const { conversation, logFile } = open();
    const fake = fakeHost('ask');
    fake.state.person = 'allow';
    const handle = await conversation.adapter.start(startInput('@hang'), fake.host);
    await vi.waitFor(() => expect(fake.state.dispatched).toEqual(['call1']), WAIT);
    fake.state.queued.push(directive('d4', 'RUN IT\n@permit execute ls'));
    handle.interrupt?.(directive('d4', 'RUN IT\n@permit execute ls'));
    expect(await handle.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
    expect(entries(logFile).find((entry) => entry.event === 'permission')).toMatchObject({
      outcome: { outcome: 'selected', optionId: 'a1' },
    });
  });

  it('completes the turn through an unknown update and a broken tool update', async () => {
    const { conversation } = open();
    const result = await ask(conversation, '@unknown\n@broken\n@thought private\n@say done');
    expect(result.settlement.outcome).toBe('succeeded');
    expect(result.answer).toBe('done');
    expect(result.tools).toEqual([]);
  });

  it('reports agent tool calls by kind and survives a failing evidence write', async () => {
    const { conversation } = open();
    const fake = fakeHost();
    fake.state.failTools = true;
    const handle = await conversation.adapter.start(
      startInput('@tool edit src/a.ts\n@tool execute fails\n@say done'),
      fake.host,
    );
    expect((await handle.waitForSettlement()).outcome).toBe('succeeded');
    expect(
      fake.state.tools.map((update) => [update.toolCallId, update.phase, update.kind]),
    ).toEqual([
      ['call-1', 'requested', 'edit'],
      ['call-1', 'started', 'edit'],
      ['call-1', 'finished', 'edit'],
      ['call-2', 'requested', 'execute'],
      ['call-2', 'started', 'execute'],
      ['call-2', 'finished', 'execute'],
    ]);
    expect(fake.state.tools[2]).toMatchObject({ outcome: 'succeeded', paths: ['src/a.ts'] });
    expect(fake.state.tools[5]).toMatchObject({ outcome: 'failed' });
    expect(fake.state.tools[0]?.rawInput).toEqual({ secret: '/home/u/private' });
    expect(fake.state.tools[1]).not.toHaveProperty('rawInput');
    expect(JSON.stringify(fake.state.tools)).not.toContain('raw output');
  });

  it('draws a form elicitation as a question in auto and declines a URL elicitation', async () => {
    const { conversation } = open();
    const result = await ask(conversation, '@elicit form\n@elicit url');
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]?.questions[0]).toMatchObject({
      kind: 'single',
      prompt: 'Pick a database',
    });
    expect(result.answer).toBe(
      'elicit:{"action":"accept","content":{"database":"sqlite"}};elicit:{"action":"decline"};',
    );
  });

  it('cancels with session/cancel and keeps the process for the conversation', async () => {
    const { conversation, logFile } = open();
    const fake = fakeHost();
    const handle = await conversation.adapter.start(startInput('@hang'), fake.host);
    await vi.waitFor(() => expect(fake.state.dispatched).toEqual(['call1']), WAIT);
    await handle.cancel('person');
    expect(await handle.waitForSettlement()).toMatchObject({
      outcome: 'cancelled',
      terminationMode: 'normal',
    });
    const next = await ask(conversation, '@say after');
    expect(next.answer).toBe('after');
    const log = events(logFile);
    expect(log.filter((event) => event === 'spawn')).toHaveLength(1);
    expect(log.indexOf('cancel')).toBeGreaterThan(log.indexOf('prompt'));
  });

  it('ends the process group when the agent does not answer a cancel', async () => {
    const { conversation, logFile } = open({ cancelGraceMs: 200 });
    const fake = fakeHost();
    const handle = await conversation.adapter.start(startInput('@deaf'), fake.host);
    await vi.waitFor(() => expect(fake.state.dispatched).toEqual(['call1']), WAIT);
    await handle.cancel('person');
    expect(await handle.waitForSettlement()).toMatchObject({
      outcome: 'cancelled',
      terminationMode: 'forced',
    });
    const pid = Number(entries(logFile)[0]?.pid);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), WAIT);
  });

  it('does not confirm cancellation when the process is still alive after a stop signal', async () => {
    const { conversation, logFile } = open({ cancelGraceMs: 10, killGroup: () => {} });
    const fake = fakeHost();
    const handle = await conversation.adapter.start(startInput('@deaf'), fake.host);
    await vi.waitFor(() => expect(events(logFile)).toContain('prompt'), WAIT);
    const pid = Number(entries(logFile)[0]?.pid);
    try {
      await handle.cancel('person');
      expect(await handle.waitForSettlement()).toMatchObject({
        outcome: 'failed',
        terminationMode: 'unconfirmed',
      });
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it.each([false, true])(
    'keeps a stopped leader unconfirmed without group proof (disconnects before escalation: %s)',
    async (disconnect) => {
      const { conversation, logFile } = open({
        cancelGraceMs: disconnect ? 500 : 10,
        processGroup: {
          prepare: (command, args) => ({ command, args, register() {}, async dispose() {} }),
          gone: async () => false,
        },
      });
      const handle = await conversation.adapter.start(startInput('@deaf'), fakeHost().host);
      await vi.waitFor(() => expect(events(logFile)).toContain('prompt'), WAIT);
      const pid = Number(entries(logFile)[0]?.pid);
      const cancellation = handle.cancel('person');
      if (disconnect) process.kill(pid, 'SIGKILL');
      await cancellation;
      expect(await handle.waitForSettlement()).toMatchObject({
        outcome: 'failed',
        terminationMode: 'unconfirmed',
      });
      expect(() => process.kill(pid, 0)).toThrow();
    },
  );

  it.each([
    ['silent-start', 'normal'],
    ['silent-start,ignore-eof', 'forced'],
  ] as const)(
    'cancels a silent ACP startup (%s) without reporting an execution error',
    async (caps, mode) => {
      const { conversation, logFile } = open({ caps, startupTimeoutMs: 5000 });
      const handle = await conversation.adapter.start(
        startInput('@say not reached'),
        fakeHost().host,
      );
      await vi.waitFor(() => expect(events(logFile)).toContain('initialize'), WAIT);
      const start = performance.now();
      await handle.cancel('person');
      const result = await handle.waitForSettlement();
      expect(result.outcome).toBe('cancelled');
      expect(result.error).toBeUndefined();
      expect(result.terminationMode).toBe(mode);
      expect(performance.now() - start).toBeLessThan(3000);
      expect(events(logFile)).not.toContain('prompt');
    },
  );

  it('reclaims a surviving owned group even after the leader exits cleanly', async () => {
    const killGroup = vi.fn();
    const { conversation } = open({
      killGroup,
      processGroup: {
        prepare: (command, args) => ({ command, args, register() {}, async dispose() {} }),
        gone: async () => killGroup.mock.calls.length > 0,
      },
    });
    await ask(conversation, '@say done');
    expect(await conversation.close()).toBe('forced');
    expect(killGroup).toHaveBeenCalledOnce();
  });

  it('distinguishes an ACP start timeout from losing a running worker', async () => {
    const { conversation } = open({
      agent: {
        id: 'still-starting',
        command: process.execPath,
        args: ['-e', 'process.stdin.resume()'],
      },
      startupTimeoutMs: 200,
    });
    const { settlement } = await ask(conversation, '@say not reached');
    expect(settlement).toMatchObject({ outcome: 'failed', error: 'acp_start_timeout' });
    expect(settlement.interruption).toBeUndefined();
  });

  it('fails the run as a lost worker when the agent dies during a turn', async () => {
    const { conversation } = open();
    const result = await ask(conversation, '@say partial\n@die');
    expect(result.settlement).toMatchObject({
      outcome: 'failed',
      error: 'acp_worker_lost',
      interruption: { kind: 'adapter_worker_lost' },
    });
    expect(result.observed[0]).toMatchObject({ failed: true });
  });

  it.each(['', 'plan'])(
    'refuses a meeting before prompting without explicit read-only mode (%s)',
    async (modes) => {
      const { conversation, logFile } = open({ modes });
      const fake = fakeHost();
      const input = startInput('@say unsafe', ['read_file']);
      input.meeting = { sessionId: 'm', roundId: 'r', participantId: 'participant' };
      const handle = await conversation.adapter.start(input, fake.host);
      expect(await handle.waitForSettlement()).toMatchObject({
        outcome: 'failed',
        error: 'acp_read_only_required',
      });
      expect(events(logFile)).not.toContain('prompt');
      expect(fake.state.prepared).toBe(0);
    },
  );

  it('refuses additional privileges in meetings despite an auto approval setting', async () => {
    const mcp = vi.fn(async () => ({ tools: [] }));
    const { conversation, logFile } = open({ modes: 'read-only', mcp });
    const fake = fakeHost('auto');
    fake.host.startExternalTerminal = vi.fn();
    const input = startInput('@permit edit target.txt\n@say unsafe', ['read_file']);
    input.meeting = { sessionId: 'm', roundId: 'r', participantId: 'participant' };
    const handle = await conversation.adapter.start(input, fake.host);
    const result = await handle.waitForSettlement();
    expect(result.outcome).not.toBe('succeeded');
    expect(fake.state.permissions).toHaveLength(0);
    expect(mcp).not.toHaveBeenCalled();
    expect(
      entries(logFile).find((e) => e.event === 'initialize')?.clientCapabilities,
    ).not.toHaveProperty('terminal');
    expect(entries(logFile).find((e) => e.event === 'permission')?.outcome).toMatchObject({
      outcome: 'cancelled',
    });
  });

  it('lets the assistant use its own two tools and refuses every other privilege', async () => {
    const tool = (name: string) => ({ name, inputSchema: {}, call: async () => ({}) });
    const mcp = vi.fn(async () => ({ tools: [tool('workspace_status'), tool('propose')] }));
    const { conversation, logFile } = open({ modes: 'read-only', mcp });
    const fake = fakeHost('auto');
    fake.host.startExternalTerminal = vi.fn();
    const handle = await conversation.adapter.start(
      startInput(
        [
          '@permit-mcp corral workspace_status',
          '@permit-mcp corral propose',
          '@permit-mcp other workspace_status',
          '@permit-mcp corral run_command',
          '@permit execute workspace_status',
          '@permit edit target.txt',
          '@say done',
        ].join('\n'),
        ['workspace_status', 'propose'],
      ),
      fake.host,
    );
    expect(await handle.waitForSettlement()).toMatchObject({ outcome: 'succeeded' });
    expect(
      entries(logFile)
        .filter((entry) => entry.event === 'permission')
        .map(({ outcome }) => (outcome as { optionId?: string }).optionId ?? 'refused'),
    ).toEqual(['a1', 'a1', 'refused', 'refused', 'refused', 'refused']);
    expect(fake.state.permissions).toHaveLength(0);
    expect(new Set(fake.state.tools.map(({ toolCallId }) => toolCallId)).size).toBe(2);
    expect(
      entries(logFile).find((entry) => entry.event === 'initialize')?.clientCapabilities,
    ).not.toHaveProperty('terminal');
  });

  it('sends the assistant nothing without an explicit read-only mode', async () => {
    const { conversation, logFile } = open({ modes: 'plan' });
    const handle = await conversation.adapter.start(
      startInput('@say unsafe', ['workspace_status', 'propose']),
      fakeHost().host,
    );
    expect(await handle.waitForSettlement()).toMatchObject({ error: 'acp_read_only_required' });
    expect(events(logFile)).not.toContain('prompt');
  });

  it.each(['model', 'reasoning'])(
    'rejects a permission setting supplied as the %s before applying it',
    async (kind) => {
      const access = { configId: 'access', value: 'high' };
      const config =
        kind === 'model'
          ? { model: access }
          : { model: { configId: 'model', value: 'gpt' }, reasoning: access };
      const { conversation, logFile } = open({ config });
      const result = await ask(conversation, '@say unsafe');
      expect(result.settlement.outcome).toBe('failed');
      expect(entries(logFile).find((e) => e.configId === 'access')).toBeUndefined();
      expect(events(logFile)).not.toContain('prompt');
    },
  );

  it('opens an agent without write tools in the read-only mode the agent advertises', async () => {
    const withMode = open({ modes: 'read-only' });
    await ask(withMode.conversation, '@say read', 'auto', ['read_file']);
    await ask(withMode.conversation, '@say write');
    expect(
      entries(withMode.logFile)
        .filter((entry) => entry.event === 'set_mode')
        .map((entry) => entry.modeId),
    ).toEqual(['read-only', 'default']);
    expect(withMode.sessions[0]?.readOnlyModeId).toBe('read-only');

    const without = open();
    const result = await ask(without.conversation, '@tool edit src/a.ts\n@say wrote', 'auto', [
      'read_file',
    ]);
    expect(result.settlement.outcome).toBe('succeeded');
    expect(events(without.logFile)).not.toContain('set_mode');
    expect(result.tools.at(-1)).toMatchObject({ kind: 'edit', phase: 'finished' });
  });

  it.each(['model-replaced', 'model-retyped'])(
    'rejects %s after reasoning selection before confirmation and dispatch',
    async (caps) => {
      const confirmed = vi.fn();
      const { conversation, logFile } = open({
        caps,
        config: {
          model: { configId: 'model', value: 'custom' },
          reasoning: { configId: 'effort', value: 'high' },
        },
        onConfigConfirmed: confirmed,
      });
      const result = await ask(conversation, '@say wrong');
      expect(result.settlement).toMatchObject({
        outcome: 'failed',
        error: 'acp_setting_unconfirmed',
      });
      expect(confirmed).not.toHaveBeenCalled();
      expect(events(logFile)).not.toContain('prompt');
    },
  );

  it('accepts a reasoning option announced after model selection but never prompts a reset model', async () => {
    const config = {
      model: { configId: 'model', value: 'custom' },
      reasoning: { configId: 'effort', value: 'high' },
    };
    const later = open({ caps: 'late-options', config });
    const changed = open({ caps: 'model-reset', config });
    const delayed = await ask(later.conversation, '@say ok');
    const refused = await ask(changed.conversation, '@say wrong model');
    expect([delayed.answer, refused.settlement.outcome]).toEqual(['ok', 'failed']);
    expect(events(changed.logFile)).not.toContain('prompt');
  });

  it('confirms the session configuration before the prompt and fails the run otherwise', async () => {
    const confirmed: unknown[] = [];
    const applied = open({
      config: {
        model: { configId: 'model', value: 'gpt' },
        reasoning: { configId: 'effort', value: 'high' },
      },
      onConfigConfirmed: (config) => confirmed.push(config),
    });
    await ask(applied.conversation, '@say ok');
    expect(
      entries(applied.logFile)
        .filter((entry) => entry.event === 'set_config_option')
        .map((entry) => [entry.configId, entry.value]),
    ).toEqual([
      ['model', 'gpt'],
      ['effort', 'high'],
    ]);
    expect(confirmed).toHaveLength(1);

    const refused = open({ config: { model: { configId: 'model', value: 'refused' } } });
    const result = await ask(refused.conversation, '@say never');
    expect(result.settlement.outcome).toBe('failed');
    expect(events(refused.logFile)).not.toContain('prompt');
    expect(result.prepared).toBe(0);
  });

  it('spawns nothing in mock mode', async () => {
    const { conversation, logFile } = open();
    await expect(
      conversation.adapter.start({ ...startInput('@say hi'), mode: 'mock' }, fakeHost().host),
    ).rejects.toThrow('CAPABILITY_DENIED');
    expect(entries(logFile)).toEqual([]);
  });
});

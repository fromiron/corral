import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentHost,
  AgentStartInput,
  ExternalPermissionAnswer,
  ExternalPermissionPolicy,
  ExternalPermissionRequest,
  UserInputRequest,
} from '@corral/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import {
  antigravityPermissionQuestion,
  antigravityPromptWatchdog,
  antigravitySessionModeId,
  isAntigravityPermissionQuestion,
  isAntigravityPromptProgress,
} from '../src/antigravity.ts';
import { type AcpConversationOptions, acpConversation } from '../src/conversation.ts';

const fixture = fileURLToPath(new URL('./acp-fixture.mjs', import.meta.url));
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

function openAntigravity(extra: { antigravityIdleMs?: number } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-acp-agy-'));
  cleanups.push(() => rmSync(cwd, { recursive: true, force: true }));
  const log = join(cwd, 'messages.ndjson');
  const options: AcpConversationOptions & { preset: 'agy-acp'; antigravityIdleMs?: number } = {
    agent: { id: 'saved-agent', command: fixture, protocolPreference: 'v1' },
    preset: 'agy-acp',
    cwd,
    environment: [
      { name: 'ACP_FIXTURE_LOG', value: log },
      { name: 'ACP_FIXTURE_MODES', value: 'auto' },
      { name: 'ACP_FIXTURE_NATIVE_COMMAND', value: '1' },
    ],
    ...extra,
  };
  const conversation = acpConversation(options);
  cleanups.push(() => conversation.close());
  return {
    conversation,
    wire: () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { event: string; pid?: number }),
  };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function input(text: string, executionId = 'turn-1'): AgentStartInput {
  return {
    executionId,
    mode: 'live',
    permissionMode: 'auto',
    purpose: 'main',
    agent: { prompt: 'Work in the fixture.', allowedWorkTools: ['run_command'] },
    assignment: { kind: 'main' },
    inputs: [{ name: 'brief', text }],
  } as unknown as AgentStartInput;
}

function hostWith(override: Partial<AgentHost> = {}): AgentHost {
  return {
    prepareModelRequest: async () => ({
      modelCallId: 'request',
      contextSnapshotId: 'context',
      profile: 'external',
      maxOutputTokens: 1,
      directives: [],
    }),
    streamText: () => {},
    observe: async () => {},
    answerExternalPermission: async (
      request: ExternalPermissionRequest,
      policy: ExternalPermissionPolicy,
    ): Promise<ExternalPermissionAnswer> => {
      const allow = policy('auto') === 'allow';
      const kind = allow ? 'allow_once' : 'reject_once';
      const option = request.options.find((entry) => entry.kind === kind);
      if (!option) return { outcome: 'cancelled' };
      return {
        outcome: allow ? 'allowed' : 'rejected',
        optionId: option.optionId,
        basis: allow ? 'mode' : 'person',
        mode: 'auto',
      };
    },
    ...override,
  } as unknown as AgentHost;
}

it('selects the offered Antigravity Auto mode and asks about its explicit execution request', async () => {
  const { conversation, wire } = openAntigravity();
  const host = hostWith();
  const answerExternalPermission = vi.fn(host.answerExternalPermission);
  const handle = await conversation.adapter.start(input('@permit execute echo fixture'), {
    ...host,
    answerExternalPermission,
  });
  expect((await handle.waitForSettlement()).outcome).toBe('succeeded');
  expect(answerExternalPermission).toHaveBeenCalledWith(
    expect.objectContaining({ command: 'echo fixture' }),
    expect.any(Function),
    expect.any(Object),
  );
  expect(wire().filter((message) => ['set_mode', 'permission'].includes(message.event))).toEqual([
    { event: 'set_mode', modeId: 'auto' },
    { event: 'permission', kind: 'execute', outcome: { outcome: 'selected', optionId: 'r1' } },
  ]);
});

it('presents an Antigravity question to the question handler and returns its selected option', async () => {
  const { conversation, wire } = openAntigravity();
  const asked = vi.fn(async (_request: UserInputRequest) => ({
    outcome: 'answered' as const,
    answers: [{ questionId: 'q1', optionIds: ['o2'] }],
  }));
  const handle = await conversation.adapter.start(
    input('@native-question'),
    hostWith({ askExternalQuestion: asked }),
  );
  expect((await handle.waitForSettlement()).outcome).toBe('succeeded');
  expect(asked).toHaveBeenCalledWith(
    expect.objectContaining({
      questions: [expect.objectContaining({ prompt: 'Which target should I use?' })],
    }),
    expect.any(Object),
  );
  expect(wire().find((message) => message.event === 'native_question')).toEqual({
    event: 'native_question',
    outcome: { outcome: 'selected', optionId: 'target: staging' },
  });
});

it.each(['@deaf', '@tool-open pending\n@deaf', '@tool-open in_progress\n@deaf', '@terminal-wait'])(
  'retires and replaces a quiet Antigravity worker after %s',
  async (script) => {
    const { conversation, wire } = openAntigravity({ antigravityIdleMs: 150 });
    const exited = gate();
    const waitForExit = vi.fn(async () => {
      await exited.promise;
      return { exitCode: 1, signal: null };
    });
    const tools = vi.fn(async () => {});
    const handle = await conversation.adapter.start(
      input(script),
      hostWith({
        reportExternalTool: tools,
        startExternalTerminal: async () => ({
          output: () => ({ output: '', truncated: false }),
          waitForExit,
          kill: async () => exited.resolve(),
        }),
      }),
    );
    let failure: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        handle.waitForSettlement(),
        new Promise<never>((_resolve, reject) => {
          failure = setTimeout(
            () => reject(new Error('Quiet Antigravity worker did not end')),
            2000,
          );
        }),
      ]);
      expect(result).toMatchObject({
        outcome: 'failed',
        error: 'acp_prompt_timeout',
        interruption: { kind: 'adapter_worker_lost' },
      });
      if (script.includes('tool-open'))
        expect(tools).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: 'quiet-tool' }));
      if (script === '@terminal-wait') expect(waitForExit).toHaveBeenCalledOnce();
    } finally {
      clearTimeout(failure);
    }
    const next = await conversation.adapter.start(input('@say recovered', 'turn-2'), hostWith());
    expect((await next.waitForSettlement()).outcome).toBe('succeeded');
    expect(
      new Set(
        wire()
          .filter((message) => message.event === 'spawn')
          .map((message) => message.pid),
      ).size,
    ).toBe(2);
  },
);

it.each(['@permit execute echo fixture', '@native-question', '@elicit form'])(
  'keeps a real %s request open beyond the quiet timeout',
  async (script) => {
    const { conversation, wire } = openAntigravity({ antigravityIdleMs: 150 });
    const asked = gate();
    const answer = gate();
    const waitForPerson = async () => {
      asked.resolve();
      await answer.promise;
    };
    const handle = await conversation.adapter.start(
      input(script),
      hostWith({
        answerExternalPermission: async () => {
          await waitForPerson();
          return { outcome: 'allowed', optionId: 'a1', basis: 'person', mode: 'ask' };
        },
        askExternalQuestion: async () => {
          await waitForPerson();
          return { outcome: 'answered', answers: [{ questionId: 'q1', optionIds: ['o2'] }] };
        },
      }),
    );
    await asked.promise;
    await new Promise((resolve) => setTimeout(resolve, 300));
    answer.resolve();
    expect((await handle.waitForSettlement()).outcome).toBe('succeeded');
    expect(wire().filter((message) => message.event === 'spawn')).toHaveLength(1);
  },
);

it('uses the compatible Default mode when Antigravity does not offer native Auto', () => {
  const olderModes = {
    currentModeId: 'auto_edit',
    availableModes: [
      { id: 'default', name: 'Default' },
      { id: 'auto_edit', name: 'Accept edits' },
    ],
  };
  expect(antigravitySessionModeId('auto', olderModes)).toBe('default');
  expect(antigravitySessionModeId('accept_edits', olderModes)).toBe('default');
  expect(antigravitySessionModeId('ask', undefined)).toBe('default');
});

it('round-trips a native permission question without turning its choices into approvals', () => {
  const params = {
    toolCall: { toolCallId: 'interaction_change_target', title: 'Which target should I use?' },
    options: [
      { optionId: 'target: dev', name: 'Development', kind: 'allow_once' },
      { optionId: 'target: staging', name: 'Staging', kind: 'allow_once' },
    ],
  };
  expect(isAntigravityPermissionQuestion(params.toolCall.toolCallId)).toBe(true);
  const question = antigravityPermissionQuestion(params, 'acp_question_1');
  expect(question?.request).toEqual({
    key: 'acp_question_1',
    questions: [
      {
        id: 'q1',
        kind: 'single',
        prompt: 'Which target should I use?',
        options: [
          { id: 'o1', label: 'Development' },
          { id: 'o2', label: 'Staging' },
        ],
      },
    ],
  });
  expect(question?.respond([{ questionId: 'q1', optionIds: ['o2'] }])).toEqual({
    outcome: { outcome: 'selected', optionId: 'target: staging' },
  });
  expect(question?.respond([{ questionId: 'q1', optionIds: ['o3'] }])).toBeNull();
  expect(
    antigravityPermissionQuestion({ ...params, options: [] }, 'acp_question_2'),
  ).toBeUndefined();
  expect(isAntigravityPermissionQuestion('ordinary_command')).toBe(false);
});

it('expires one quiet Antigravity prompt after 15 minutes, excluding pending client requests', () => {
  vi.useFakeTimers();
  try {
    const timedOut = vi.fn();
    const idle = antigravityPromptWatchdog(timedOut);
    const minute = 60_000;
    vi.advanceTimersByTime(14 * minute);
    expect(isAntigravityPromptProgress({ sessionUpdate: 'tool_call_update' })).toBe(true);
    idle.touch();
    vi.advanceTimersByTime(2 * minute);
    expect(timedOut).not.toHaveBeenCalled();

    const answeredPermission = idle.pause();
    const answeredQuestion = idle.pause();
    vi.advanceTimersByTime(16 * minute);
    answeredPermission();
    answeredPermission();
    vi.advanceTimersByTime(16 * minute);
    expect(timedOut).not.toHaveBeenCalled();
    answeredQuestion();

    vi.advanceTimersByTime(14 * minute);
    expect(isAntigravityPromptProgress({ sessionUpdate: 'usage_update' })).toBe(false);
    expect(timedOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(minute);
    idle.touch();
    vi.advanceTimersByTime(16 * minute);
    expect(timedOut).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import commands from '../../../examples/commands.json' with { type: 'json' };
import commandSchema from '../generated/command.schema.json' with { type: 'json' };
import createRunSchema from '../generated/create-run.schema.json' with { type: 'json' };
import eventSchema from '../generated/run-event.schema.json' with { type: 'json' };
import {
  CreateRunRequest,
  RunCommand,
  RunEvent,
  ScheduleDraft,
  ToolAuthorized,
  ToolBlocked,
  ToolFinished,
} from '../src/index.ts';

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats.default(ajv);
const validateCommand = ajv.compile(commandSchema);
const validateEvent = ajv.compile(eventSchema);
const validateStart = ajv.compile(createRunSchema);

const steer = commands.find((command) => command.type === 'steer');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

it('requires named time zones for daily and weekly wall-clock rules only', () => {
  const valid = (timezone: string, rule: unknown) =>
    ScheduleDraft.safeParse({
      title: 'Review',
      projectId: 'default',
      timezone,
      rule,
      request: { brief: 'Review', choice: { modelProfile: 'a' }, mode: 'mock' },
    }).success;
  for (const rule of [
    { kind: 'daily', time: '09:00' },
    { kind: 'weekly', time: '09:00', weekdays: [1] },
  ]) {
    for (const offset of ['+09:00', '-05', '+0530', '\u221209:00'])
      expect(valid(offset, rule)).toBe(false);
    for (const zone of ['UTC', 'Etc/GMT+5', 'Asia/Tokyo']) expect(valid(zone, rule)).toBe(true);
  }
  expect(valid('+09:00', { kind: 'interval', everyMs: 60_000 })).toBe(true);
});

describe('request admission', () => {
  const start = {
    schemaVersion: '0.1',
    commandId: 'send_1',
    sessionId: 'chat_1',
    brief: 'Check the login regression',
    choice: { modelProfile: 'custom-one' },
    mode: 'live',
  };
  it('accepts one plain request with native or external tools and explicit automation checks', () => {
    for (const request of [
      start,
      {
        ...start,
        choice: { ...start.choice, externalAgent: { agentId: 'local' } },
        mcpTools: [{ serverId: 'issues', name: 'mcp__issues__find' }],
      },
      {
        ...start,
        checkIds: ['login-check'],
        userApproval: true,
        reviewer: start.choice,
        maxContinuations: 1,
      },
    ]) {
      expect(CreateRunRequest.parse(request)).toEqual(request);
      expect(validateStart(request)).toBe(true);
    }
  });

  it('keeps execution, identity and permission decisions host-owned', () => {
    for (const fields of [
      { main: { allowedWorkTools: ['run_command'] } },
      { mcpTools: [{ serverId: 'issues', name: 'mcp__issues__find', command: 'untrusted' }] },
      {
        mcpTools: Array.from({ length: 65 }, (_, index) => ({
          serverId: 'issues',
          name: `mcp__issues__find_${index}`,
        })),
      },
      { requestId: 'impersonated', round: 3 },
      { meeting: { participantId: 'secretary' } },
      {
        playbook: { kind: 'saved', ref: { scope: 'builtin', id: 'fix-bug', hash: 'a'.repeat(64) } },
      },
      { checkIds: ['../outside'] },
      { checkIds: ['login'], command: 'echo unexpected' },
      { maxContinuations: -1 },
      { skills: [{ entry: '../outside', resourceHash: 'a'.repeat(64) }] },
    ]) {
      const request = { ...start, ...fields };
      expect(CreateRunRequest.safeParse(request).success).toBe(false);
      expect(validateStart(request)).toBe(false);
    }
  });

  it('rejects saved graph starts without silently reinterpreting them', () => {
    const graph = {
      schemaVersion: start.schemaVersion,
      commandId: start.commandId,
      mode: start.mode,
      corralId: 'old-team',
      definitionRevision: 1,
    };
    expect(CreateRunRequest.safeParse(graph).success).toBe(false);
    expect(validateStart(graph)).toBe(false);
  });
});

it('scopes a future patch to a purpose and refuses a permission change', () => {
  const patch = {
    schemaVersion: '0.1',
    runId: 'run_1',
    commandId: 'patch_1',
    type: 'patch',
    expectedControlRevision: 2,
    payload: { kind: 'execution_future', purpose: 'main', modelProfile: 'custom-one' },
  };
  for (const accepts of [
    validateCommand,
    (value: unknown) => RunCommand.safeParse(value).success,
  ]) {
    expect(accepts(patch)).toBe(true);
    for (const change of [
      { allowedWorkTools: ['run_command'] },
      { permissionMode: 'auto' },
      { purpose: 'check' },
    ]) {
      expect(accepts({ ...patch, payload: { ...patch.payload, ...change } })).toBe(false);
    }
  }
});

describe('steer command parity with the generated schema', () => {
  it('accepts the example steer command in both', () => {
    expect(validateCommand(steer)).toBe(true);
    expect(RunCommand.safeParse(steer).success).toBe(true);
  });

  it.each([
    ['text over 12000 characters', (c: any) => (c.payload.text = 'x'.repeat(12001))],
    ['unknown delivery boundary', (c: any) => (c.payload.delivery = 'immediately')],
    ['extra payload field', (c: any) => (c.payload.priority = 'high')],
    ['missing commandId', (c: any) => delete c.commandId],
  ])('rejects %s in both', (_name, change) => {
    const command = clone(steer) as any;
    change(command);
    expect(validateCommand(command)).toBe(false);
    expect(RunCommand.safeParse(command).success).toBe(false);
  });
});

it('pins a queued steer to its item revision and attempt and takes content only from the queue', () => {
  const command = {
    schemaVersion: '0.1',
    runId: 'run_one',
    commandId: 'send_now',
    type: 'steer_queued_entry',
    payload: {
      entryId: 'entry_one',
      expectedEntryRevision: '1'.repeat(64),
      targetExecutionId: 'writer',
      attemptNo: 1,
    },
  };
  for (const accepts of [
    validateCommand,
    (value: unknown) => RunCommand.safeParse(value).success,
  ]) {
    expect(accepts(command)).toBe(true);
    for (const fields of [
      { attemptNo: 0 },
      { expectedEntryRevision: 'bad' },
      { text: 'replacement' },
      { attachments: [] },
      { permissionMode: 'auto' },
    ])
      expect(accepts({ ...command, payload: { ...command.payload, ...fields } })).toBe(false);
  }
});

describe('RunEvent envelope', () => {
  const sample = {
    schemaVersion: '0.1',
    eventId: 'evt_0001',
    runId: 'run_0001',
    runSeq: 7,
    recordedAt: '2026-10-15T00:00:00.000Z',
    type: 'directive.accepted',
    actor: { kind: 'user', id: 'local_user' },
    executionId: 'exec_0001',
    commandId: 'cmd_0001',
    causedByEventIds: [],
    payload: {
      directiveId: 'dir_0001',
      targetExecutionId: 'exec_0001',
      text: 'Primary sources only.',
      delivery: 'next_request',
      origin: 'user',
    },
  };

  it('the complete directive is valid in both validators', () => {
    expect(RunEvent.safeParse(sample).success).toBe(true);
    expect(validateEvent(sample)).toBe(true);
  });

  it('rejects a payload that does not match its event type', () => {
    const wrong = clone(sample) as any;
    wrong.payload = { directiveId: 'dir_0001' };
    expect(validateEvent(wrong)).toBe(false);
    expect(RunEvent.safeParse(wrong).success).toBe(false);
  });
});

it('M2 reads the origin of each reused grant and retains historical run-grant evidence', () => {
  const common = {
    executionId: 'writer_next',
    attemptNo: 2,
    toolCallId: 'call_next',
    fingerprint: 'a'.repeat(64),
    target: {
      kind: 'project_folder',
      tool: 'run_command',
      id: 'folder',
      argumentsHash: 'b'.repeat(64),
    },
  };
  const accepts = (basis: object, approvalId?: string) =>
    ToolAuthorized.shape.payload.safeParse({ ...common, basis, approvalId }).success;
  const reuse = { kind: 'conversation_grant', originRunId: 'run_origin' };
  expect({
    historical: accepts({ kind: 'run_grant' }, 'approval_old'),
    reused: accepts(reuse, 'approval_origin'),
    missingRun: accepts({ kind: 'conversation_grant' }, 'approval_origin'),
    missingApproval: accepts(reuse),
  }).toEqual({ historical: true, reused: true, missingRun: false, missingApproval: false });
});

it('keeps content review evidence independent of each permission basis', () => {
  const common = {
    executionId: 'worker',
    attemptNo: 1,
    toolCallId: 'call',
    fingerprint: 'a'.repeat(64),
    target: { kind: 'project_tool', id: 'tool', tool: 'run_check', argumentsHash: 'b'.repeat(64) },
  };
  const evidence = { source: 'repository', digest: 'c'.repeat(64), reviewRef: 'decision_1' };
  const policy = { mode: 'auto', source: 'builtin', policyVersion: 'role-allowlist@2' };
  for (const permission of [
    { approvalId: 'original', basis: { kind: 'approval' } },
    { approvalId: 'original', basis: { kind: 'conversation_grant', originRunId: 'source_run' } },
    { basis: { kind: 'rule', ...policy, matches: [{ policyIndex: 0, ruleIndex: 1 }] } },
    {
      basis: {
        kind: 'rule',
        ...policy,
        matches: [{ policyIndex: 0, ruleIndex: 1, displayText: 'run_check' }],
      },
    },
    { basis: { kind: 'trust', ...policy } },
  ]) {
    const payload = { ...common, ...permission, contentEvidence: evidence };
    expect(ToolAuthorized.shape.payload.parse(payload)).toEqual(payload);
  }
  const parse = (source: string, digest: string, reviewRef?: string) =>
    ToolAuthorized.shape.payload.safeParse({
      ...common,
      basis: { kind: 'mode', mode: 'auto', source: 'builtin', policyVersion: 'role-allowlist@2' },
      contentEvidence: { source, digest, reviewRef },
    }).success;
  expect([
    parse('repository', 'c'.repeat(64), 'review_1'),
    parse('personal', 'd'.repeat(64), 'review_2'),
    parse('builtin', 'c'.repeat(64), 'review_1'),
    parse('repository', 'ccccccc', 'review_1'),
    parse('repository', 'c'.repeat(64)),
  ]).toEqual([true, true, false, false, false]);
});

it('decodes historical tool reasons verbatim and accepts the code on newly blocked calls', () => {
  const base = { executionId: 'exec_one', toolCallId: 'tool_one' };
  const oldBlocked = { ...base, reason: 'CAPABILITY_DENIED: historical role detail' };
  const oldFinished = { ...base, resultRef: null, error: 'historical tool failure' };
  expect(ToolBlocked.shape.payload.parse(oldBlocked)).toEqual(oldBlocked);
  expect(ToolFinished.shape.payload.parse(oldFinished)).toEqual(oldFinished);
  const current = { ...base, reason: 'invalid_arguments', errorCode: 'SCHEMA_INVALID' };
  expect(ToolBlocked.shape.payload.parse(current)).toEqual(current);
  expect(
    ToolBlocked.shape.payload.safeParse({ ...current, errorCode: 'private/path' }).success,
  ).toBe(false);
});

import { describe, expect, it } from 'vitest';
import { AgentConfig } from '../src/definition.ts';
import { type EffectiveHarnessSnapshot, HarnessProfile, ResourcePath } from '../src/harness.ts';
import { matchesRoleMcpSelection } from '../src/harness-management.ts';
import { piExecutionTools } from '../src/pi-tools.ts';
import type { AgentStartInput } from '../src/ports.ts';

const agent = {
  name: 'Writer',
  prompt: 'Write clearly.',
  modelProfile: 'model-a',
  allowedWorkTools: ['write_artifact'],
  allowedCollaborationTools: ['submit_result'],
  outputContract: 'text',
};

describe('optional harness binding', () => {
  it('accepts a plain agent config and an immutable binding', () => {
    expect(JSON.stringify(AgentConfig.parse(agent))).toBe(JSON.stringify(agent));
    const bound = { ...agent, harness: { profileId: 'writing', revision: 2 } };
    expect(AgentConfig.parse(bound)).toEqual(bound);
  });

  it('rejects mutable or malformed bindings instead of dropping them', () => {
    for (const harness of [
      { profileId: 'writing', revision: 0 },
      { profileId: 'writing', revision: 'latest' },
      { profileId: '../writing', revision: 1 },
      { profileId: 'writing', revision: 1, path: '/private/resource' },
    ])
      expect(AgentConfig.safeParse({ ...agent, harness }).success).toBe(false);
  });
});

it('resource entries stay relative to immutable bundles', () => {
  for (const value of [
    '/etc/passwd',
    '../skill.md',
    'a/../b',
    'a/./b',
    'a//b',
    'C:/secret',
    'a\\b',
    'a\u0000b',
  ])
    expect(ResourcePath.safeParse(value).success).toBe(false);
  expect(ResourcePath.parse('skills/writer/SKILL.md')).toBe('skills/writer/SKILL.md');
  expect(
    HarnessProfile.safeParse({
      name: 'Writing',
      policy: 'strict',
      allowedTools: [],
      resources: [],
      startupCommands: [],
      unknown: true,
    }).success,
  ).toBe(false);
});

import { RegisteredCheck, RegisteredMcpServer } from '../src/project-tools.ts';
import { SharedItem } from '../src/repo-config.ts';
import { CheckPlan, VerificationOwner } from '../src/verification.ts';

it('MCP server IDs cannot contain the tool namespace separator', () => {
  const server = {
    id: 'docs__other',
    name: 'Docs',
    transport: 'http',
    url: 'https://example.invalid/mcp',
    auth: { kind: 'none' },
    exposure: 'direct',
    timeoutMs: 1000,
  };
  expect(RegisteredMcpServer.safeParse(server).success).toBe(false);
  expect(RegisteredMcpServer.safeParse({ ...server, id: 'docs_other' }).success).toBe(true);
});

it('requires both exact name and server sets on a pinned role selection', () => {
  const harness = { profileId: 'reader', revision: 1 };
  const echo = { serverId: 'docs', name: 'mcp__docs__echo' };
  const mcpRole = { harness, mcpTools: [echo] };
  const projectTools = {
    projectId: 'default',
    revision: 1,
    hash: '1'.repeat(64),
    checkIds: [],
    lspServerIds: [],
    mcpServerIds: ['docs'],
  };
  const snapshot: EffectiveHarnessSnapshot = {
    binding: harness,
    policy: 'trusted-native',
    policyRevision: 1,
    piVersion: '1.3.0',
    snapshotHash: '0'.repeat(64),
    allowedTools: ['read', echo.name],
    projectTools,
    resources: [],
    tools: [],
    diagnostics: [],
  };
  expect(matchesRoleMcpSelection(mcpRole, snapshot)).toBe(true);
  expect(matchesRoleMcpSelection({}, snapshot)).toBe(true);
  expect(matchesRoleMcpSelection({ mcpTools: [echo] }, snapshot)).toBe(false);
  expect(matchesRoleMcpSelection({ harness, mcpTools: [] }, snapshot)).toBe(false);
  expect(matchesRoleMcpSelection(mcpRole, { ...snapshot, policy: 'strict' })).toBe(false);
  expect(matchesRoleMcpSelection(mcpRole, { ...snapshot, allowedTools: ['read'] })).toBe(false);
  expect(
    matchesRoleMcpSelection(mcpRole, {
      ...snapshot,
      projectTools: { ...projectTools, mcpServerIds: ['docs', 'other'] },
    }),
  ).toBe(false);
  for (const extra of [
    'mcp__docs__edit',
    'read_mcp_resource',
    'list_mcp_resources',
    'list_mcp_resource_templates',
  ]) {
    expect(
      matchesRoleMcpSelection(mcpRole, { ...snapshot, allowedTools: [echo.name, extra] }),
    ).toBe(false);
  }
});

import { MAX_SNAPSHOT_RESOURCES, ProviderPayloadRecord } from '../src/harness.ts';

// A role may hold as many skills as a snapshot holds resources, and a request may carry the text
// of every one of them; the record of that request must not be the thing that fails.
it('a payload record names as many skills as a snapshot can hold', () => {
  const record = (count: number) => ({
    modelCallId: 'call_1',
    payloadHash: 'a'.repeat(64),
    payloadBytes: 10,
    skills: Array.from({ length: count }, (_, index) => ({
      name: `skill-${index}`,
      resourceHash: 'b'.repeat(64),
      bodyHash: 'c'.repeat(64),
      bytes: 1,
    })),
  });
  expect(ProviderPayloadRecord.safeParse(record(MAX_SNAPSHOT_RESOURCES)).success).toBe(true);
  expect(ProviderPayloadRecord.safeParse(record(MAX_SNAPSHOT_RESOURCES + 1)).success).toBe(false);
});

describe('model-visible tools', () => {
  const input: AgentStartInput = {
    sessionId: 'chat_1',
    runId: 'run_1',
    executionId: 'execution_1',
    taskId: 'task_1',
    attemptNo: 1,
    purpose: 'main',
    agent: AgentConfig.parse({
      ...agent,
      allowedWorkTools: ['read_file', 'write_file', 'write_artifact'],
      allowedCollaborationTools: [
        'submit_result',
        'spawn_subagents',
        'await_tasks',
        'ask',
        'reply',
      ],
    }),
    modelProfile: 'custom-one',
    model: { profile: 'custom-one', provider: null, modelId: null, auth: 'mock' },
    mode: 'mock',
    depth: 0,
    round: 1,
    criteriaVersionId: 'criteria_1',
    assignment: { kind: 'main' },
    inputs: [],
  };
  it('keeps the final answer protocol private and enables delegation only by request', () => {
    expect(piExecutionTools(input)).toEqual(['read_file', 'write_file', 'report_claims']);
    expect(piExecutionTools({ ...input, canDelegate: true })).toEqual(
      expect.arrayContaining(['spawn_subagents', 'await_tasks', 'reply']),
    );
  });

  it('keeps investigation read-only and prevents delegating again', () => {
    const tools = piExecutionTools({
      ...input,
      purpose: 'inspect',
      assignment: { kind: 'delegated', brief: 'Find the failure', parentExecutionId: 'main' },
      depth: 1,
      canAskParent: true,
    });
    expect(tools).toEqual(expect.arrayContaining(['read_file', 'ask']));
    for (const tool of [
      'write_file',
      'write_artifact',
      'submit_result',
      'spawn_subagents',
      'await_tasks',
    ]) {
      expect(tools).not.toContain(tool);
    }
  });
});

it('binds a direct snapshot to a session and operation without accepting a Run or caller tree', async () => {
  const owner = {
    kind: 'direct_snapshot',
    sessionId: 'session',
    operationId: 'check_1',
    bindingId: 'binding',
    identity: 'a'.repeat(64),
    capturedAt: '2026-01-01T00:00:00.000Z',
  };
  expect(VerificationOwner.parse(owner)).toEqual(owner);
  for (const invalid of [{ runId: 'run' }, { identity: 'a' }, { capturedAt: 'yesterday' }])
    expect(VerificationOwner.safeParse({ ...owner, ...invalid }).success).toBe(false);
  const { StartSnapshotVerification } = await import('../src/verification.ts');
  const body = {
    operationId: owner.operationId,
    commandId: 'unit',
    expectedBindingId: owner.bindingId,
    expectedIdentity: owner.identity,
    expectedChecksRevision: 1,
  };
  expect(StartSnapshotVerification.parse(body)).toEqual(body);
  for (const invalid of [
    { operationId: undefined },
    { expectedChecksRevision: -1 },
    { tree: 'a'.repeat(40) },
    { argv: ['true'] },
  ])
    expect(StartSnapshotVerification.safeParse({ ...body, ...invalid }).success).toBe(false);
});

it('limits frozen installation to local checks with a host-selected plan and deadline', () => {
  const command = {
    id: 'test',
    name: 'Test',
    argv: ['pnpm', 'test'],
    timeoutMs: 60000,
    preparation: 'pnpm_frozen',
  };
  expect(RegisteredCheck.parse(command)).toEqual(command);
  expect(
    SharedItem.safeParse({ kind: 'check', path: 'checks.json', definition: command }).success,
  ).toBe(false);
  const preparation = { method: 'pnpm_frozen', inputDigest: 'a'.repeat(64), timeoutMs: 300000 };
  const plan = {
    commandId: command.id,
    name: command.name,
    argv: command.argv,
    timeoutMs: command.timeoutMs,
    configRevision: 1,
    tree: 'd'.repeat(40),
    fingerprint: 'e'.repeat(64),
    preparation,
  };
  expect(CheckPlan.parse(plan)).toEqual(plan);
  for (const invalid of [
    { method: 'npm' },
    { timeoutMs: 1 },
    { argv: ['install'] },
    { inputDigest: 'a' },
  ])
    expect(
      CheckPlan.safeParse({ ...plan, preparation: { ...preparation, ...invalid } }).success,
    ).toBe(false);
  const lsp = {
    ...plan,
    purpose: 'lsp',
    query: { operation: 'diagnostics', serverId: command.id, path: 'test.ts' },
  };
  expect(CheckPlan.safeParse(lsp).success).toBe(false);
  expect(CheckPlan.safeParse({ ...lsp, preparation: undefined }).success).toBe(true);
});

it('bounds registration candidates to a single editable check and keeps observed commands private', async () => {
  const { CheckRegistrationCandidate, ObservedRunCommand } = await import('../src/index.ts');
  const candidate = { name: 'test:ci', argv: ['pnpm', 'run', 'test:ci'] };
  expect(CheckRegistrationCandidate.parse(candidate)).toEqual(candidate);
  for (const invalid of [
    { name: 'a=b' },
    { name: 'x\n' },
    { name: '\tname' },
    { name: 'a\u2028b' },
    { name: 'x'.repeat(81) },
    { argv: ['a\rb'] },
    { argv: ['a\u2029b'] },
    { argv: ['\x1b'] },
    { argv: ['x'.repeat(501)] },
    { argv: Array(31).fill('x') },
    { argv: [] },
    { preparation: 'pnpm_frozen' },
  ])
    expect(CheckRegistrationCandidate.safeParse({ ...candidate, ...invalid }).success).toBe(false);
  const fact = {
    operationId: 'op',
    outcome: 'exited',
    exitCode: 1,
    signal: null,
    endedAt: '2026-12-01T00:00:00Z',
    durationMs: null,
    changedDuring: false,
    differsFromEnd: null,
  };
  const summary = {
    ...fact,
    display: 'pnpm run test:ci',
    cwd: '.',
    kind: 'test',
    registrationCandidate: candidate,
    earlier: [fact],
    truncated: false,
  };
  expect(ObservedRunCommand.parse(summary)).toEqual(summary);
  for (const invalid of [
    { argv: candidate.argv },
    { output: 'log' },
    { env: {} },
    { executable: '/bin/sh' },
    { display: 'x'.repeat(513) },
    { cwd: '../repo' },
    { earlier: Array(4).fill(fact) },
    { earlier: [{ ...fact, display: 'extra' }] },
    { endedAt: 'yesterday' },
  ])
    expect(ObservedRunCommand.safeParse({ ...summary, ...invalid }).success).toBe(false);
});

import { describe, expect, it } from 'vitest';
import {
  AgentConfig,
  BUILTIN_PLAYBOOKS,
  DEFAULT_LIMITS,
  PlaybookSnapshot,
  StartRunRequest,
  WorkRequest,
} from '../src/index.ts';

const choice = { modelProfile: 'custom-one' };
const options = { choice, mode: 'mock' };
const main = {
  ...choice,
  name: 'Assistant',
  prompt: 'Check the failing behavior',
  allowedWorkTools: ['read_file'],
  allowedCollaborationTools: ['ask_user'],
  outputContract: 'text',
};
const request = {
  schemaVersion: '0.1',
  commandId: 'start_1',
  mode: 'mock',
  options,
  input: { brief: 'Check login', criteria: ['Re-login works after signing out'] },
  main,
  limits: DEFAULT_LIMITS,
};

describe('prepared execution', () => {
  it('requires one configured main agent and keeps the installation limits', () => {
    expect(StartRunRequest.parse(request)).toEqual(request);
    const reviewed = {
      ...request,
      advisor: { ...main, allowedCollaborationTools: ['advise'] },
      advisorReview: { interval: 1, maxRequestsPerReview: 2 },
    };
    expect(StartRunRequest.parse(reviewed)).toEqual(reviewed);
    expect(
      StartRunRequest.safeParse({
        ...reviewed,
        advisorReview: { interval: 1, maxRequestsPerReview: 65 },
      }).success,
    ).toBe(false);
    for (const change of [
      { main: undefined },
      { main: { ...main, prompt: '' } },
      { main: { ...main, allowedWorkTools: ['shell'] } },
      { limits: { ...DEFAULT_LIMITS, maxDelegationDepth: 0 } },
      { limits: { ...DEFAULT_LIMITS, maxQuestions: 7 } },
      { input: { ...request.input, criteria: [] } },
      { schemaVersion: 'other' },
      { rawCommand: 'do something' },
    ]) {
      expect(StartRunRequest.safeParse({ ...request, ...change }).success).toBe(false);
    }
  });

  it('binds exact MCP tools to their server and skills to a package version', () => {
    const skill = { entry: 'skills/login/SKILL.md', resourceHash: 'a'.repeat(64) };
    const tool = { serverId: 'docs', name: 'mcp__docs__lookup' };
    const configured = { ...main, skills: [skill], mcpTools: [tool] };
    expect(AgentConfig.parse(configured)).toEqual(configured);
    for (const invalid of [
      { skills: [{ ...skill, resourceHash: 'latest' }] },
      { skills: [{ ...skill, entry: '../other/SKILL.md' }] },
      { mcpTools: [{ ...tool, serverId: 'other' }] },
      { mcpTools: [{ ...tool, name: 'run_command' }] },
    ]) {
      expect(AgentConfig.safeParse({ ...configured, ...invalid }).success).toBe(false);
    }
  });
});

it('pins playbook identity and the active round on a stored work request', () => {
  const content = BUILTIN_PLAYBOOKS.find((entry) => entry.id === 'investigate');
  if (!content) throw new Error('Missing investigation playbook');
  const ref = { scope: 'builtin', id: content.id, hash: 'b'.repeat(64) };
  const playbook = { ...ref, content };
  const work = {
    requestId: 'work_1',
    revision: 1,
    commandId: request.commandId,
    input: request.input,
    options: { ...options, playbook: { kind: 'saved', ref } },
    playbook,
    round: 1,
    runIds: ['run_1'],
    currentRunId: 'run_1',
    phase: 'working',
    paused: false,
    maxContinuations: 0,
    remainingContinuations: 0,
  };
  expect(WorkRequest.parse(work)).toEqual(work);
  expect(PlaybookSnapshot.safeParse({ ...playbook, id: 'other' }).success).toBe(false);
  for (const change of [
    { round: 0 },
    { round: 2 },
    { runIds: [] },
    { currentRunId: 'run_other' },
    { remainingContinuations: 1 },
    { options: { ...options, playbook: { kind: 'saved', ref: { ...ref, hash: 'f'.repeat(64) } } } },
  ]) {
    expect(WorkRequest.safeParse({ ...work, ...change }).success, JSON.stringify(change)).toBe(
      false,
    );
  }
});

import { describe, expect, it } from 'vitest';
import { AgentConfig, DEFAULT_LIMITS, StartRunRequest, WorkRequest } from '../src/index.ts';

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
      main: { ...main, allowedCollaborationTools: ['ask_user', 'ask_advisor'] },
      advisor: { ...main, allowedCollaborationTools: ['read_artifact'] },
    };
    expect(StartRunRequest.parse(reviewed)).toEqual(reviewed);
    expect(
      StartRunRequest.safeParse({
        ...reviewed,
        advisorReview: { interval: 1, maxRequestsPerReview: 2 },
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

it('pins explicit verification and the active round on a stored work request', () => {
  const work = {
    requestId: 'work_1',
    revision: 1,
    commandId: request.commandId,
    input: request.input,
    options: { ...options, checkIds: ['login-check'], userApproval: true },
    round: 1,
    runIds: ['run_1'],
    currentRunId: 'run_1',
    phase: 'working',
    paused: false,
    maxContinuations: 0,
    remainingContinuations: 0,
  };
  expect(WorkRequest.parse(work)).toEqual(work);
  for (const change of [
    { round: 0 },
    { round: 2 },
    { runIds: [] },
    { currentRunId: 'run_other' },
    { remainingContinuations: 1 },
    { options: { ...options, checkIds: ['../../unknown'] } },
  ]) {
    expect(WorkRequest.safeParse({ ...work, ...change }).success, JSON.stringify(change)).toBe(
      false,
    );
  }
});

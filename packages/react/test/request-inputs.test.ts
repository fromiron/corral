import type { RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { agentConfig, runSnapshot } from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import { requestInputs } from '../src/run/request-inputs.ts';

// docs/specs/features/transparent-context.md: what one model request carried, from its own records.

const h = (seed: string) => seed.repeat(64).slice(0, 64);
let seq = 0;
const ev = (type: string, payload: Record<string, unknown>, executionId?: string) =>
  ({
    type,
    runSeq: ++seq,
    eventId: `evt_${seq}`,
    payload,
    ...(executionId ? { executionId } : {}),
  }) as unknown as RunEvent;

const snapshot = runSnapshot({
  main: agentConfig({ name: 'Writer', prompt: 'Write plainly.' }),
  input: { ...runSnapshot().input, brief: 'Summarize', criteria: ['Names its sources.'] },
});

const skill = (name: string, more: Record<string, unknown> = {}) => ({
  hash: h(name.slice(-1)),
  name: '@pack/skills',
  version: '1.0.0',
  kind: 'skill',
  required: false,
  entry: `skills/${name}/SKILL.md`,
  skillName: name,
  skillMode: 'auto',
  ...more,
});

const started = (conversation = false) =>
  ev('run.started', {
    criteriaVersionId: 'crit_1',
    harnesses: {
      main: {
        resources: [
          skill('skill-a', { selectedByRole: true }),
          skill('skill-b', { selectedByRole: true }),
          skill('skill-c', { selectedByRole: true }),
          skill('skill-x', { library: true }),
          skill('skill-y', { library: true }),
        ],
      },
    },
    ...(conversation
      ? {
          conversation: {
            throughRunId: 'run_0',
            turns: [{ runId: 'run_0', artifactVersionId: null }],
            omittedTurns: 0,
            contextHash: h('c'),
          },
        }
      : {}),
  });

const created = () =>
  ev('execution.created', {
    executionId: 'exec_1',
    name: 'Writer',
    purpose: 'main',
    attemptNo: 1,
    criteriaVersionId: 'crit_1',
  });

const usage = (messages: number, completeness = 'complete') => ({
  version: 1,
  coverage: 'request',
  completeness,
  method: 'pi-1.3.0-chars4',
  usedTokens: messages + 300,
  parts: [
    { category: 'messages', tokens: messages },
    { category: 'system_prompt', tokens: 200 },
    { category: 'system_tools', tokens: 100 },
  ],
});

const section = (name: string, bytes: number, hash: string, source = 'corral') => ({
  name,
  source,
  hash: h(hash),
  bytes,
});

function request(
  call: string,
  options: {
    first?: string[];
    carried?: string[];
    refs?: string[];
    state?: string;
    messages?: number;
    sent?: { name: string }[] | null | 'unreported';
    record?: boolean;
    profile?: string;
    purpose?: 'turn' | 'compaction' | 'retry';
    extraSections?: Record<string, unknown>[];
    payload?: Record<string, unknown>;
  } = {},
) {
  const events: RunEvent[] = [];
  if (options.record !== false)
    events.push(
      ev(
        'model.request_recorded',
        {
          modelCallId: call,
          purpose: options.purpose ?? 'turn',
          runtime: 'pi-sdk',
          directiveIds: options.carried ?? options.first ?? [],
          contextHash: h('d'),
          contextBytes: 4000,
          contextUsage: usage(options.messages ?? 100),
          sections: [
            section('corral_identity', 180, '1'),
            section('corral_safety', 300, '3'),
            section('corral_state', 900, options.state ?? '4'),
            section('skills', 700, '5', 'runtime'),
            ...(options.extraSections ?? []),
          ],
        },
        'exec_1',
      ),
    );
  events.push(
    ev('model.request_prepared', {
      executionId: 'exec_1',
      modelCallId: call,
      contextSnapshotId: `snap_${call}`,
      profile: options.profile ?? 'p',
      configRevision: 0,
      directiveIds: options.first ?? [],
      inputArtifactVersionIds: options.refs ?? [],
    }),
  );
  if (options.sent !== null && options.record !== false)
    events.push(
      ev('model.payload_recorded', {
        modelCallId: call,
        payloadHash: h('e'),
        payloadBytes: 4100,
        contextUsage: usage(options.messages ?? 100),
        ...options.payload,
        ...(options.sent === 'unreported'
          ? {}
          : {
              skills: (options.sent ?? []).map(({ name }) => ({
                name,
                resourceHash: h(name.slice(-1)),
                bodyHash: h('f'),
                bytes: 512,
              })),
            }),
      }),
    );
  return events;
}

const projection = {
  artifacts: { artv_1: { artifactVersionId: 'artv_1', name: 'draft', version: 2 } },
  toolCalls: { t9: { toolCallId: 't9', name: 'read_file', resultRef: 'result_tool_1' } },
  modelCalls: {},
} as unknown as RunProjection;

describe('requestInputs', () => {
  it('takes the trusted file from this Corral section without using its wrapper hash or the shared instructions count', () => {
    const file = { source: 'CLAUDE.md', imported: 'AGENTS.md', hash: h('a'), bytes: 4211 };
    const project = {
      ...section('corral_project_instructions', 4600, 'b'),
      projectInstructions: file,
      estimatedTokens: 511,
    };
    const [first, next, absent, unrelated] = requestInputs(
      [
        started(),
        created(),
        ...request('a', {
          extraSections: [project],
          payload: {
            contextUsage: {
              ...usage(100),
              parts: [{ category: 'instructions', tokens: 890 }],
              usedTokens: 890,
            },
          },
        }),
        ...request('b', {
          extraSections: [{ ...project, estimatedTokens: undefined }],
          sent: null,
        }),
        ...request('c'),
        ...request('d', { extraSections: [{ ...project, source: 'runtime' }] }),
      ],
      projection,
      snapshot,
      'exec_1',
    );
    expect(first?.instructions.project).toEqual({ ...file, estimatedTokens: 511 });
    expect(first?.corral.map((item) => item.name)).not.toContain(project.name);
    expect(next?.instructions.project).toEqual(file);
    expect(absent?.instructions.project).toBeUndefined();
    expect(unrelated?.instructions.project).toBeUndefined();
  });

  it('compares complete turns around a completed compaction and keeps provider changes separate', () => {
    const reported = (inputTokens: number, cachedInputTokens: number, outputTokens: number) => ({
      executionId: 'exec_1',
      finished: true,
      certainty: 'reported',
      usage: { inputTokens, cachedInputTokens, outputTokens, reasoningTokens: null },
    });
    const run = {
      ...projection,
      modelCalls: { a: reported(1400, 800, 9), b: reported(1330, 0, 12) },
    } as unknown as RunProjection;
    const [, summary, turn] = requestInputs(
      [
        started(),
        created(),
        ...request('a', { messages: 700 }),
        ...request('summary', { purpose: 'compaction', messages: 3000 }),
        ev('context.compaction_changed', {
          executionId: 'exec_1',
          attemptNo: 1,
          phase: 'completed',
          modelCallIds: ['summary'],
        }),
        ...request('b', {
          payload: {
            contextUsage: {
              ...usage(460),
              usedTokens: 875,
              parts: [
                { category: 'messages', tokens: 460 },
                { category: 'system_prompt', tokens: 200 },
                { category: 'system_tools', tokens: 135 },
                { category: 'mcp_tools', tokens: 20 },
                { category: 'skills', tokens: 50 },
                { category: 'other', tokens: 10 },
              ],
            },
            inputChanges: {
              previousModelCallId: 'a',
              addedMessageTokens: 60,
              removedMessageTokens: 300,
            },
          },
        }),
      ],
      run,
      snapshot,
      'exec_1',
    );
    expect(summary?.comparison).toBeUndefined();
    expect(turn?.comparison).toEqual({
      previousNo: 1,
      compacted: true,
      estimated: {
        total: -125,
        addedMessages: 60,
        removedMessages: -300,
        tools: 55,
        skills: 50,
        unattributed: 10,
      },
      reported: { input: -70, cached: -800, output: 3 },
    });
  });

  it('never bridges gaps, partial measurements, profile changes or non-reported usage', () => {
    const run = {
      ...projection,
      modelCalls: {
        a: {
          executionId: 'exec_1',
          finished: true,
          certainty: 'estimated',
          usage: { inputTokens: 50, cachedInputTokens: 20, outputTokens: 3 },
        },
      },
    } as unknown as RunProjection;
    const rows = requestInputs(
      [
        started(),
        created(),
        ...request('a'),
        ...request('b', { record: false }),
        ...request('c', { messages: 20 }),
        ...request('d', { messages: 99, profile: 'other' }),
        ...request('e', { payload: { contextUsage: usage(40, 'partial') } }),
        ...request('f', { messages: 50 }),
        ...request('g', { sent: null }),
        ...request('h', { messages: 10 }),
      ],
      run,
      snapshot,
      'exec_1',
    );
    expect(rows[0]?.size.provider).toBeNull();
    expect(rows[2]?.changed).toBeNull();
    for (const row of rows) {
      expect(row.comparison).toBeUndefined();
      expect(row.changed?.messagesDelta ?? null).toBeNull();
    }
  });

  it('reports observed cache writes separately and ignores missing cache reads and an unrelated message baseline', () => {
    const reported = (cacheWrite: number, cachedInputTokens: number | null) => ({
      executionId: 'exec_1',
      finished: true,
      certainty: 'reported',
      usage: { inputTokens: 100, outputTokens: 7, cachedInputTokens, reasoningTokens: null },
      rawUsage: { cacheWrite },
    });
    const run = {
      ...projection,
      modelCalls: {
        a: reported(35, null),
        b: reported(20, 3),
        c: reported(0, 3),
      },
    } as unknown as RunProjection;
    const [, second, third] = requestInputs(
      [
        started(),
        created(),
        ...request('a'),
        ev('context.compaction_changed', {
          executionId: 'exec_1',
          attemptNo: 2,
          phase: 'completed',
        }),
        ev('context.compaction_changed', { executionId: 'exec_1', attemptNo: 1, phase: 'failed' }),
        ...request('b', {
          messages: 90,
          payload: {
            inputChanges: {
              previousModelCallId: 'other',
              addedMessageTokens: 11,
              removedMessageTokens: 21,
            },
          },
        }),
        ...request('c', {
          messages: 90,
          payload: {
            inputChanges: {
              previousModelCallId: 'b',
              addedMessageTokens: 0,
              removedMessageTokens: 0,
              toolSchemasChanged: true,
              skillsChanged: true,
            },
          },
        }),
      ],
      run,
      snapshot,
      'exec_1',
    );
    expect(second?.comparison).toEqual({
      previousNo: 1,
      compacted: false,
      estimated: { total: -10, messages: -10 },
      reported: { cacheWrite: -15 },
    });
    expect(third?.comparison).toEqual({
      previousNo: 2,
      compacted: false,
      estimated: { total: 0, tools: 0, skills: 0 },
      reported: {},
    });
  });

  it('uses only matching completed tool output records, even when two tools have been referenced', () => {
    const projectionOf = {
      toolCallId: 't9',
      kind: 'excerpt',
      originalBytes: 60000,
      projectedBytes: 1200,
    };
    const run = {
      ...projection,
      toolCalls: {
        t9: { ...projection.toolCalls.t9, executionId: 'exec_1', phase: 'finished' },
        t8: {
          toolCallId: 't8',
          executionId: 'exec_2',
          phase: 'finished',
          resultRef: 'result_other',
          name: 'search',
        },
      },
    } as unknown as RunProjection;
    const [before, after] = requestInputs(
      [
        started(),
        created(),
        ...request('a', { refs: ['result_tool_1'] }),
        ...request('b', {
          refs: ['result_tool_1', 'result_other'],
          payload: {
            toolOutputs: [projectionOf, { ...projectionOf, toolCallId: 't8' }],
          },
        }),
      ],
      run,
      snapshot,
      'exec_1',
    );
    expect(before?.toolOutputs).toEqual([]);
    expect(after?.toolOutputs).toEqual([
      { ...projectionOf, name: 'read_file', resultRef: 'result_tool_1' },
    ]);
  });

  it('puts an instruction on the request that first carried it, and says where it stands afterwards', () => {
    const events = [
      started(),
      created(),
      ...request('call_1'),
      ev('directive.accepted', {
        directiveId: 'dir_1',
        targetExecutionId: 'exec_1',
        text: 'Shorter.',
        origin: 'user',
      }),
      ...request('call_2', { first: ['dir_1'], state: '9' }),
      ...request('call_3', { carried: ['dir_1'], state: '9' }),
      ...request('call_4', { carried: [], state: '9' }),
    ];
    const [one, two, three, four] = requestInputs(events, projection, snapshot, 'exec_1');
    expect(one?.instructions.directives).toEqual([]);
    expect(two?.instructions.directives).toEqual([
      { directiveId: 'dir_1', text: 'Shorter.', origin: 'user', state: 'first', since: 2 },
    ]);
    expect(three?.instructions.directives[0]).toMatchObject({ state: 'carried', since: 2 });
    expect(four?.instructions.directives[0]).toMatchObject({ state: 'absent', since: 2 });
    expect(two?.changed?.sections).toEqual(['corral_state']);
    expect(three?.changed).toEqual({ messagesDelta: 0, sections: [] });
  });

  it('tells a sent skill body from one that was read and from one that is only listed', () => {
    const events = [
      started(),
      created(),
      ...request('call_1'),
      ev('skill.read', {
        executionId: 'exec_1',
        toolCallId: 't1',
        skillName: 'skill-b',
        resourceHash: h('b'),
        path: 'skills/skill-b/SKILL.md',
        bodyHash: h('f'),
      }),
      ev('skill.read', {
        executionId: 'exec_1',
        toolCallId: 't2',
        skillName: 'skill-x',
        resourceHash: h('x'),
        path: 'skills/skill-x/SKILL.md',
        bodyHash: h('f'),
      }),
      ...request('call_2', { sent: [{ name: 'skill-a' }, { name: 'skill-x' }] }),
    ];
    const [one, two] = requestInputs(events, projection, snapshot, 'exec_1');
    expect(one?.skills.map((s) => [s.name, s.state])).toEqual([
      ['skill-a', 'listed'],
      ['skill-b', 'listed'],
      ['skill-c', 'listed'],
    ]);
    expect(one?.otherSkills).toEqual({ count: 2, indexBytes: 700 });
    expect(two?.skills.map((s) => [s.name, s.state])).toEqual([
      ['skill-a', 'sent'],
      ['skill-b', 'read_absent'],
      ['skill-c', 'listed'],
      ['skill-x', 'sent'],
    ]);
    expect(two?.otherSkills.count).toBe(1);
    expect(two?.fresh.skillBodies).toEqual(['skill-a', 'skill-x']);
    expect(two?.skills[0]).toMatchObject({
      entry: 'skills/skill-a/SKILL.md',
      resourceHash: h('a'),
      bodyHash: h('f'),
      bytes: 512,
    });
  });

  it('does not say a body was sent when the request has no record of what was sent', () => {
    const events = [
      started(),
      created(),
      ...request('call_1'),
      ev('skill.read', {
        executionId: 'exec_1',
        toolCallId: 't1',
        skillName: 'skill-b',
        resourceHash: h('b'),
        path: 'skills/skill-b/SKILL.md',
        bodyHash: h('f'),
      }),
      ...request('call_2', { sent: null }),
    ];
    const two = requestInputs(events, projection, snapshot, 'exec_1')[1];
    expect(two?.sent).toBe(false);
    expect(two?.skills.map((s) => s.state)).toEqual(['listed', 'read', 'listed']);
    expect(two?.skills[1]?.bodyHash).toBe(h('f'));
    expect(two?.size.sentBytes).toBeNull();
    expect(two?.size).toMatchObject({ stage: 'assembled', usage: { completeness: 'partial' } });
    const silent = requestInputs(
      [...events.slice(0, -2), ...request('call_2', { sent: 'unreported' })],
      projection,
      snapshot,
      'exec_1',
    )[1];
    expect(silent?.sent).toBe(true);
    expect(silent?.skills.map((s) => s.state)).toEqual(['listed', 'read', 'listed']);
  });

  it('does not describe a carried skill as new when the previous payload omitted its skill list', () => {
    const [, next] = requestInputs(
      [
        started(),
        created(),
        ...request('a', { sent: 'unreported' }),
        ...request('b', { sent: [{ name: 'skill-a' }] }),
      ],
      projection,
      snapshot,
      'exec_1',
    );
    expect(next?.skills[0]?.state).toBe('sent');
    expect(next?.fresh.skillBodies).toEqual([]);
  });

  it('keeps a skill that only a named call uses off the list until a request carries its body', () => {
    const run = ev('run.started', {
      criteriaVersionId: 'crit_1',
      harnesses: { main: { resources: [skill('skill-e', { skillMode: 'explicit' })] } },
    });
    const events = [
      run,
      created(),
      ...request('call_1'),
      ...request('call_2', { sent: [{ name: 'skill-e' }] }),
    ];
    const [one, two] = requestInputs(events, projection, snapshot, 'exec_1');
    expect(one?.skills.map((s) => s.state)).toEqual(['unlisted']);
    expect(two?.skills.map((s) => s.state)).toEqual(['sent']);
  });

  it('gives a request without a composition record nothing to open, and fills it from no other request', () => {
    const events = [
      started(),
      created(),
      ...request('call_1', { record: false }),
      ...request('call_2'),
    ];
    const [one, two] = requestInputs(events, projection, snapshot, 'exec_1');
    expect(one).toMatchObject({ no: 1, recorded: false });
    expect(two).toMatchObject({ no: 2, recorded: true, changed: null });
  });

  it('reads a past point from the records up to it', () => {
    const events = [
      started(),
      created(),
      ...request('call_1'),
      ...request('call_2'),
      ev('skill.read', {
        executionId: 'exec_1',
        toolCallId: 't1',
        skillName: 'skill-b',
        resourceHash: h('b'),
        path: 'skills/skill-b/SKILL.md',
        bodyHash: h('f'),
      }),
      ...request('call_3'),
    ];
    const cut = events.findIndex((event) => event.type === 'skill.read');
    const past = requestInputs(events.slice(0, cut), projection, snapshot, 'exec_1');
    expect(past).toHaveLength(2);
    expect(past[1]?.skills.map((s) => s.state)).toEqual(['listed', 'listed', 'listed']);
  });

  it('names the instructions, the material and what Corral added, each from a source fixed with the run', () => {
    const events = [
      started(true),
      created(),
      ...request('call_1', { refs: ['source_1', 'artv_1', 'result_tool_1'], messages: 500 }),
    ];
    const [one] = requestInputs(events, projection, snapshot, 'exec_1');
    expect(one?.instructions.request).toEqual({ text: 'Summarize', bytes: 9 });
    expect(one?.instructions.role).toEqual({ text: 'Write plainly.', bytes: 14 });
    expect(one?.instructions.criteria).toEqual({ lines: ['Names its sources.'], changed: false });
    expect(one?.material).toEqual({
      versions: ['artv_1'],
      toolResults: [{ toolCallId: 't9', name: 'read_file' }],
      texts: 1,
      otherRefs: 0,
      conversationTurns: 1,
    });
    expect(one?.corral).toEqual([
      { name: 'corral_safety', bytes: 300 },
      { name: 'corral_state', bytes: 900 },
    ]);
    expect(one?.size).toMatchObject({ stage: 'payload', assembledBytes: 4000, sentBytes: 4100 });
    expect(one?.size.usage).toMatchObject({
      coverage: 'request',
      completeness: 'complete',
      usedTokens: 800,
    });
  });

  it('takes the role instruction from a change that was applied to this execution', () => {
    const events = [
      started(),
      ev('patch.committed', {
        patchId: 'patch_1',
        kind: 'execution_future',
        scope: { purpose: 'main' },
        before: { modelProfile: 'p', prompt: 'Write plainly.' },
        after: { modelProfile: 'p', prompt: 'Write tersely.' },
        controlRevision: 2,
      }),
      created(),
      ev('patch.activated', { patchId: 'patch_1', executionId: 'exec_1' }),
      ...request('call_1'),
    ];
    expect(requestInputs(events, projection, snapshot, 'exec_1')[0]?.instructions.role?.text).toBe(
      'Write tersely.',
    );
  });

  it('claims only what the request records back: no role text without its section, no read from a side file, no result counted twice', () => {
    const compaction = ev(
      'model.request_recorded',
      {
        modelCallId: 'call_2',
        purpose: 'compaction',
        directiveIds: [],
        contextHash: h('d'),
        contextBytes: 900,
        sections: [section('corral_state', 900, '4')],
      },
      'exec_1',
    );
    const prepared = ev('model.request_prepared', {
      executionId: 'exec_1',
      modelCallId: 'call_2',
      contextSnapshotId: 'snap_2',
      profile: 'p',
      configRevision: 0,
      directiveIds: [],
      inputArtifactVersionIds: ['artv_1'],
    });
    const events = [
      started(),
      created(),
      ...request('call_1'),
      ev('skill.read', {
        executionId: 'exec_1',
        toolCallId: 't1',
        skillName: 'skill-b',
        resourceHash: h('b'),
        path: 'skills/skill-b/references/notes.md',
        bodyHash: h('f'),
      }),
      compaction,
      prepared,
    ];
    const withRead = {
      ...projection,
      toolCalls: { t8: { toolCallId: 't8', name: 'read_artifact', resultRef: 'artv_1' } },
    } as unknown as RunProjection;
    const two = requestInputs(events, withRead, snapshot, 'exec_1')[1];
    expect(two?.purpose).toBe('compaction');
    expect(two?.instructions.request).toBeNull();
    expect(two?.instructions.role).toBeNull();
    expect(two?.instructions.criteria).not.toBeNull();
    expect(two?.skills.map((s) => s.state)).toEqual(['listed', 'listed', 'listed']);
    expect(two?.material).toMatchObject({ versions: ['artv_1'], toolResults: [] });
  });
});

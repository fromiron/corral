import {
  type AgentStartInput,
  AutoModelChoice,
  canonicalJson,
  type EffectiveHarnessSnapshot,
  isWorkAgent,
  type RunEvent,
} from '@corral/contracts';
import {
  FakeClock,
  Gate,
  linearCorral,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { describe, expect, it } from 'vitest';
import {
  applyProgressEvent,
  Coordinator,
  conversationDefinition,
  corralRoster,
  createAutoStarter,
  emptyProgress,
  explainDefinition,
  InMemoryRunStore,
  InProcessTransport,
  NO_PROGRESS_TURNS,
  sha256Hex,
  waitForProjection,
} from '../src/index.ts';

// session chat is one lead that answers with its final reply.

const choice = { modelProfile: 'model-a' };

describe('conversation agent', () => {
  it('the conversation lead answers with its final reply and has no output tools', () => {
    const definition = conversationDefinition({
      id: 'conversation_chat',
      brief: '하이',
      choice,
      fileTools: false,
    });
    // The lead, and the helper it may call on request.
    expect(definition.roles.map((role) => role.name)).toEqual(['Assistant', 'Helper']);
    const [lead] = definition.roles;
    expect(lead).toMatchObject({ answer: 'final_reply', outputContract: 'text' });
    expect(lead?.allowedWorkTools).not.toContain('write_artifact');
    expect(lead?.allowedCollaborationTools).not.toContain('submit_result');
    expect(lead?.allowedCollaborationTools).toEqual(
      expect.arrayContaining(['ask_user', 'update_plan']),
    );
    const withFiles = conversationDefinition({
      id: 'conversation_files',
      brief: 'Fix the bug',
      choice,
      fileTools: true,
    });
    expect(withFiles.roles[0]?.allowedWorkTools).toEqual(
      expect.arrayContaining(['read_file', 'write_file']),
    );
  });

  it('a legacy session prepares both the conversation lead and its helper with provider default', () => {
    const definition = conversationDefinition({
      id: 'conversation_route',
      brief: 'Fix the bug',
      choice: AutoModelChoice.parse({ modelProfile: 'model-a', reasoning: { mode: 'route' } }),
      fileTools: false,
    });
    expect(definition.roles.map((role) => role.reasoning)).toEqual([
      { mode: 'provider_default' },
      { mode: 'provider_default' },
    ]);
  });

  it('team none starts the conversation lead without asking a chooser', async () => {
    let routed = 0;
    const started: Parameters<Parameters<typeof createAutoStarter>[0]['startRun']>[0][] = [];
    const starter = createAutoStarter({
      route: () => {
        routed++;
        return Promise.resolve({
          ok: true,
          text: '{"template":"single","reason":"x"}',
          usage: null,
        });
      },
      startRun: (request) => {
        started.push(request);
        return {
          runId: 'run_chat',
          receipt: {
            commandId: request.commandId,
            runId: 'run_chat',
            status: 'accepted',
            acceptedSeq: 1,
            target: 'run:run_chat',
            requestedBoundary: 'immediate',
            relatedEventIds: [],
          },
        };
      },
    });
    const result = await starter.start(
      {
        commandId: 'cmd_chat',
        sessionId: 'session_chat',
        brief: '하이',
        mode: 'live',
        choice,
        team: 'none',
      },
      { fileTools: false },
    );
    expect(result.runId).toBe('run_chat');
    expect(routed).toBe(0);
    expect(started[0]?.definition.roles[0]?.answer).toBe('final_reply');
    expect(started[0]?.autoRoute).toBeUndefined();
  });

  it('an external agent leads the conversation alone: no helper seat, no chooser and no Pi model check', async () => {
    const calls: string[] = [];
    const started: Parameters<Parameters<typeof createAutoStarter>[0]['startRun']>[] = [];
    const starter = createAutoStarter({
      route: () => {
        calls.push('route');
        return null;
      },
      precheck: () => {
        calls.push('precheck');
        return null;
      },
      prepareModels: () => {
        calls.push('prepareModels');
        return { ok: false, error: { code: 'CAPABILITY_DENIED', message: 'model-a: sign in' } };
      },
      projectLead: () => {
        calls.push('projectLead');
        return { harness: { profileId: 'project', revision: 1 } };
      },
      sessionHarness: () => ({ profileId: 'session', revision: 1 }),
      fileTools: () => ({ mode: 'direct', path: '/work/project' }) as never,
      startRun: (...args) => {
        started.push(args);
        const [request] = args;
        return {
          runId: 'run_chat',
          receipt: {
            commandId: request.commandId,
            runId: 'run_chat',
            status: 'accepted',
            acceptedSeq: 1,
            target: 'run:run_chat',
            requestedBoundary: 'immediate',
            relatedEventIds: [],
          },
        };
      },
    });
    const config = { model: { configId: 'model', value: 'gpt-5-codex' } };
    for (const team of ['none', 'auto', undefined] as const) {
      const result = await starter.start(
        {
          commandId: `cmd_external_${team}`,
          sessionId: 'session_chat',
          brief: 'Fix the bug',
          mode: 'live',
          choice: { ...choice, externalAgent: { agentId: 'codex-acp', config } },
          ...(team ? { team } : {}),
        },
        { fileTools: false },
      );
      expect(result).toMatchObject({ runId: 'run_chat', autoRoute: null });
    }
    expect(calls).toEqual([]);
    expect(started).toHaveLength(3);
    for (const [request, , models, options] of started) {
      expect(models).toBeUndefined();
      expect(options).toMatchObject({ flow: true });
      expect(request.autoRoute).toBeUndefined();
      expect(request.definition.roles).toHaveLength(1);
      expect(request.definition.roles[0]).toMatchObject({
        externalAgentId: 'codex-acp',
        externalAgentConfig: config,
        answer: 'final_reply',
        allowedCollaborationTools: [],
      });
      expect(request.definition.roles[0]).not.toHaveProperty('harness');
      expect(request.definition.roles[0]?.allowedWorkTools).toContain('run_command');
      expect(request.definition.nodes.filter((node) => node.type === 'agent')).toHaveLength(1);
      expect(request.definition.capabilityLinks).toEqual([]);
    }
  });

  it('a question about a result has no tools and answers with its final reply', () => {
    const [role] = explainDefinition({
      id: 'explain',
      question: 'Why?',
      modelProfile: 'model-a',
    }).roles;
    expect(role).toMatchObject({
      answer: 'final_reply',
      allowedWorkTools: [],
      allowedCollaborationTools: [],
    });
  });
});

describe('progress guard', () => {
  const version = (
    seq: number,
    artifactId: string,
    contentHash: string,
    executionId = 'exec',
  ): RunEvent =>
    ({
      type: 'artifact.version_created',
      seq,
      executionId,
      payload: {
        artifactId,
        artifactVersionId: `v${seq}`,
        contentHash,
        authorExecutionId: executionId,
      },
    }) as unknown as RunEvent;
  const reply = (seq: number): RunEvent =>
    ({
      type: 'model.finished',
      seq,
      payload: { modelCallId: `call_${seq}` },
    }) as unknown as RunEvent;
  const projection = { artifacts: {}, questions: {}, executions: {} } as Parameters<
    typeof applyProgressEvent
  >[2];

  it('rewriting the same unsubmitted artifact is not progress', () => {
    let state = emptyProgress();
    state = applyProgressEvent(state, reply(1), projection);
    state = applyProgressEvent(state, version(2, 'art_answer', 'hash_1'), projection);
    expect(state.turns).toBe(0);
    for (let n = 0; n < NO_PROGRESS_TURNS; n++) {
      state = applyProgressEvent(state, reply(10 + n * 2), projection);
      state = applyProgressEvent(
        state,
        version(11 + n * 2, 'art_answer', `hash_${n + 2}`),
        projection,
      );
    }
    expect(state.turns).toBe(NO_PROGRESS_TURNS);
    // A different artifact is still new work.
    state = applyProgressEvent(state, version(99, 'art_other', 'hash_other'), projection);
    expect(state.turns).toBe(0);
  });

  it('after a submission, the next version of the artifact is progress again', () => {
    let state = applyProgressEvent(emptyProgress(), version(1, 'art_answer', 'hash_1'), projection);
    state = applyProgressEvent(state, reply(2), projection);
    state = applyProgressEvent(
      state,
      {
        type: 'task.submitted',
        seq: 3,
        payload: { artifactVersionIds: ['v1'] },
      } as unknown as RunEvent,
      { artifacts: { v1: { contentHash: 'hash_1' } }, questions: {} } as unknown as Parameters<
        typeof applyProgressEvent
      >[2],
    );
    state = applyProgressEvent(state, reply(4), projection);
    state = applyProgressEvent(state, version(5, 'art_answer', 'hash_2'), projection);
    expect(state.turns).toBe(0);
  });
});

describe('explicit subagents', () => {
  it('the conversation lead can delegate to a helper only when asked', () => {
    const definition = conversationDefinition({
      id: 'conversation_helpers',
      brief: 'Use two subagents to compare these options.',
      choice,
      fileTools: false,
    });
    const [lead, helper] = definition.roles;
    expect(lead?.allowedCollaborationTools).toEqual(
      expect.arrayContaining(['spawn_subagents', 'await_tasks', 'read_artifact']),
    );
    expect(lead?.prompt).toContain('only when the person explicitly asks');
    expect(helper).toMatchObject({ answer: 'final_reply', outputContract: 'text' });
    expect(helper?.allowedCollaborationTools).not.toContain('spawn_subagents');
    const node = definition.nodes.find((n) => n.type === 'agent' && n.roleId === helper?.id);
    expect(node).toMatchObject({ invocation: 'callable' });
    expect(definition.capabilityLinks).toContainEqual(
      expect.objectContaining({ kind: 'delegate', targetNodeId: node?.id }),
    );
  });

  it('a resent conversation start returns its run after the run ended', async () => {
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const starter = createAutoStarter({
      route: () => Promise.reject(new Error('no chooser for session chat')),
      startRun: (request) => coordinator.startRun(request),
      previousStart: (commandId, requestHash, original) => {
        const result = coordinator.startResult(commandId, requestHash, original);
        return result ? { ...result, autoRoute: null } : null;
      },
    });
    const request = {
      commandId: 'cmd_resend',
      sessionId: 'session_resend',
      brief: 'Hi',
      mode: 'mock' as const,
      choice,
      team: 'none' as const,
    };
    const first = await starter.start(request, { fileTools: false });
    await waitForProjection(new InProcessTransport(coordinator), first.runId!, (p) =>
      ['succeeded', 'failed'].includes(p.status),
    );
    const again = await starter.start(request, { fileTools: false });
    expect(again.receipt.error).toBeUndefined();
    expect(again.runId).toBe(first.runId);
    // A different request under the same command is still a conflict.
    const changed = await starter.start({ ...request, brief: 'Other' }, { fileTools: false });
    expect(changed.receipt.error?.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(coordinator.listRuns()).toHaveLength(1);
  });

  it('delegated helpers answer with final replies that reach the lead', async () => {
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    const started = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'start_helpers',
      mode: 'mock',
      definition: conversationDefinition({
        id: 'conversation_run',
        brief: 'Use subagents.',
        choice,
        fileTools: false,
      }),
    });
    const final = await waitForProjection(
      new InProcessTransport(coordinator),
      started.runId!,
      (p) => ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    const children = final.executionOrder.slice(1).map((id) => final.executions[id]);
    expect(children.length).toBeGreaterThan(0);
    expect(children.every((child) => child?.status === 'succeeded')).toBe(true);
    // Nobody called write_artifact or submit_result as a model: the Coordinator published.
    expect(Object.values(final.toolCalls).map((call) => call.name)).toEqual(
      expect.arrayContaining(['spawn_subagents', 'await_tasks']),
    );
  });
});

describe('team selector', () => {
  const accepted = (commandId: string) => ({
    runId: 'run_team',
    receipt: {
      commandId,
      runId: 'run_team',
      status: 'accepted' as const,
      acceptedSeq: 1,
      target: 'run:run_team',
      requestedBoundary: 'immediate' as const,
      relatedEventIds: [],
    },
  });
  type Started = Parameters<Parameters<typeof createAutoStarter>[0]['startRun']>[0];

  it('auto gives the lead a roster of named delegates without a chooser', async () => {
    let routed = 0;
    const started: Started[] = [];
    const starter = createAutoStarter({
      route: () => {
        routed++;
        return null;
      },
      startRun: (request) => {
        started.push(request);
        return accepted(request.commandId);
      },
    });
    await starter.start(
      {
        commandId: 'cmd_auto',
        sessionId: 'session_team',
        brief: 'Write a report',
        mode: 'mock',
        choice,
        team: 'auto',
      },
      { fileTools: false },
    );
    expect(routed).toBe(0);
    const definition = started[0]!.definition;
    const [lead, ...roster] = definition.roles;
    expect(lead?.answer).toBe('final_reply');
    expect(roster.map((role) => role.name)).toEqual([
      'Planner',
      'Researcher',
      'Writer',
      'Reviewer',
    ]);
    expect(roster.every((role) => role.answer === 'final_reply')).toBe(true);
    expect(definition.capabilityLinks.filter((link) => link.kind === 'delegate')).toHaveLength(4);
    expect(lead?.prompt).toContain('Planner');
    expect(lead?.prompt).not.toContain('only when the person explicitly asks');
  });

  it('a chosen Corral lends its roles to the lead with its flow as guidance', async () => {
    const corral = linearCorral(['research', 'write']);
    const started: Started[] = [];
    const starter = createAutoStarter({
      corral: (id) =>
        id === 'corral_saved' ? { definition: corral, definitionRevision: 3 } : null,
      startRun: (request) => {
        started.push(request);
        return accepted(request.commandId);
      },
    });
    await starter.start(
      {
        commandId: 'cmd_corral',
        sessionId: 'session_team',
        brief: 'Do it',
        mode: 'mock',
        choice,
        team: { corralId: 'corral_saved' },
      },
      { fileTools: false },
    );
    const definition = started[0]!.definition;
    // Recorded before session delegates carried seat instructions. This also freezes the
    // lead's guidance, every delegate prompt, callable id, capability and input binding.
    expect(sha256Hex(canonicalJson(corralRoster(corral)))).toBe(
      'c4e61f1b39db2c22502499036aeeaf1ea9aafee6064072c80d84195575dd9d9c',
    );
    expect(sha256Hex(canonicalJson(definition))).toBe(
      'c3a9b5b2e4468eeda8281dbee82af3ec191bdf41a94fd6f95b0bc3cf2ded9012',
    );
    const [lead, ...roster] = definition.roles;
    expect(roster.map((role) => role.name)).toEqual(corral.roles.map((role) => role.name));
    expect(roster.every((role) => role.answer === 'final_reply')).toBe(true);
    expect(roster.flatMap((role) => role.allowedCollaborationTools)).not.toContain('submit_result');
    // The saved flow reaches the lead as guidance, not as wiring.
    expect(lead?.prompt).toContain('→');
    expect(definition.sourceTeam).toEqual({
      corralId: 'corral_saved',
      name: corral.name,
      revision: 3,
    });
    corral.name = 'Renamed later';
    expect(definition.sourceTeam?.name).not.toBe(corral.name);
    expect(definition.controlEdges.every((edge) => !edge.source.startsWith('team_'))).toBe(true);
  });

  it('a chosen Corral sent as its flow runs its own graph with the request as the brief', async () => {
    const corral = linearCorral(['research', 'write']);
    corral.roles[1]!.modelProfile = 'model-b';
    const started: Started[] = [];
    const flows: unknown[] = [];
    let prepared = 0;
    const starter = createAutoStarter({
      corral: (id) =>
        id === 'corral_saved' ? { definition: corral, definitionRevision: 3 } : null,
      prepareModels: () => {
        prepared++;
        return { ok: true, models: {} };
      },
      startRun: (request, _signal, models, options) => {
        started.push(request);
        flows.push([models, options]);
        return accepted(request.commandId);
      },
    });
    const send = (commandId: string, sessionCriteria?: string[]) =>
      starter.start(
        {
          commandId,
          sessionId: 'session_team',
          brief: 'Add a delete button.',
          mode: 'live',
          choice,
          team: { corralId: 'corral_saved', flow: true },
          conversation: { throughRunId: 'run_before' },
        },
        {
          fileTools: false,
          sessionAdvisor: { modelProfile: 'model-a' },
          ...(sessionCriteria ? { sessionCriteria } : {}),
        },
      );
    await send('cmd_flow');
    const [first] = started;
    expect(first?.definition).toEqual({
      ...corral,
      input: { ...corral.input, brief: 'Add a delete button.' },
    });
    expect(first).toMatchObject({
      sessionId: 'session_team',
      mode: 'live',
      conversation: { throughRunId: 'run_before' },
    });
    // The team's own models are resolved by the start itself; the request's choice is not used.
    expect(flows[0]).toEqual([undefined, { flow: true }]);
    expect(prepared).toBe(0);
    await send('cmd_flow_criteria', ['It stays deleted after a reload.']);
    expect(started[1]?.definition.input.criteria).toEqual(['It stays deleted after a reload.']);
    const missing = await starter.start(
      {
        commandId: 'cmd_flow_missing',
        sessionId: 'session_team',
        brief: 'Do it',
        mode: 'live',
        choice,
        team: { corralId: 'corral_deleted', flow: true },
      },
      { fileTools: false },
    );
    expect(missing.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    expect(started).toHaveLength(2);
  });

  it.each([
    { case: 'one seat', instructions: ['Check the amounts.'], split: false },
    { case: 'identical jobs', instructions: ['Check dates.', 'Check dates.'], split: false },
    { case: 'different jobs', instructions: ['Audit costs.', 'Audit risks.'], split: true },
    { case: 'one unspecified job', instructions: ['Review the sources.', undefined], split: true },
  ])('delivers saved-seat jobs in chat ($case)', async ({ instructions, split }) => {
    // One seat id collides with the unrelated role's legacy delegate id. The other can be
    // as long as an authored id permits, including when deriving a capability link id.
    const ids = ['team_other_role', 's'.repeat(120)].slice(0, instructions.length);
    const corral = linearCorral([...ids, 'other']);
    const writer = corral.roles[0];
    const otherRole = corral.roles.at(-1);
    if (!writer || !otherRole) throw new Error('missing fixture roles');
    writer.id = 'writer';
    writer.name = 'Writer';
    corral.roles = [writer, otherRole];
    const seats = corral.nodes.filter(isWorkAgent).slice(0, instructions.length);
    seats.forEach((seat, i) => {
      seat.roleId = writer.id;
      seat.label = `Seat ${i + 1}`;
      if (instructions[i] !== undefined) seat.stepInstruction = instructions[i];
    });

    const inputs: AgentStartInput[] = [];
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        collaborate: false,
        script: async (input, host) => {
          inputs.push(input);
          if (input.assignment.kind === 'scheduled') {
            const spawned = await host.invokeTool({
              name: 'spawn_subagents',
              args: {
                tasks: input.capabilities.delegateTo.map(({ nodeId }) => ({
                  targetNodeId: nodeId,
                  brief: 'Report findings.',
                })),
              },
            });
            if (!spawned.ok) throw new Error(spawned.error.message);
            const awaited = await host.invokeTool({
              name: 'await_tasks',
              args: { taskIds: spawned.result.taskIds },
            });
            if (!awaited.ok) throw new Error(awaited.error.message);
          }
          return null;
        },
      }),
    });
    const starter = createAutoStarter({
      corral: () => ({ definition: corral, definitionRevision: 3 }),
      startRun: (request) => coordinator.startRun(request),
    });
    const { runId, receipt } = await starter.start(
      {
        commandId: 'start',
        sessionId: 'session_team',
        brief: 'Compare findings.',
        mode: 'mock',
        choice,
        team: { corralId: corral.id },
      },
      { fileTools: false },
    );
    if (!runId) throw new Error(JSON.stringify(receipt.error));
    const final = await waitForProjection(new InProcessTransport(coordinator), runId, (p) =>
      ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    const [lead, ...delegates] = inputs;
    if (!lead) throw new Error('missing lead');
    expect(lead.stepInstruction).toBeUndefined();
    const targets = lead.capabilities.delegateTo;
    expect(targets.map(({ label }) => label)).toEqual([
      ...(split ? seats.map(({ label }) => label) : ['Writer']),
      'other',
    ]);
    expect(targets.at(-1)?.nodeId).toBe('team_other_role');
    if (!split) expect(targets[0]?.nodeId).toBe('team_writer');
    expect(delegates).toHaveLength(targets.length);
    targets.forEach(({ nodeId, label }, i) => {
      expect(lead.role.prompt).toContain(`${label} (${nodeId})`);
      const delegate = delegates.find((input) => input.nodeId === nodeId);
      const other = label === 'other';
      expect(delegate?.assignment.kind).toBe('delegated');
      expect(delegate?.role.id).toBe(other ? 'team_other_role' : 'team_writer');
      expect(delegate?.stepInstruction).toBe(other ? undefined : instructions[i]);
    });
    for (const instruction of new Set(instructions))
      if (instruction !== undefined)
        expect(JSON.stringify(inputs).split(instruction)).toHaveLength(2);
  });

  it('a saved team’s other models are prepared before the start', async () => {
    const corral = linearCorral(['review']);
    corral.roles = corral.roles.map((role) => ({ ...role, modelProfile: 'model-b' }));
    const asked: (readonly string[] | undefined)[] = [];
    let models: Record<string, unknown> | undefined;
    const snapshot = (profile: string) => ({
      profile,
      provider: null,
      modelId: null,
      auth: 'mock' as const,
    });
    const starter = createAutoStarter({
      corral: () => ({ definition: corral, definitionRevision: 1 }),
      prepareModels: (_request, profiles) => {
        asked.push(profiles);
        const list = profiles ?? ['model-a'];
        return { ok: true, models: Object.fromEntries(list.map((p) => [p, snapshot(p)])) };
      },
      startRun: (request, _signal, prepared) => {
        models = prepared;
        return accepted(request.commandId);
      },
    });
    await starter.start(
      {
        commandId: 'cmd_models',
        sessionId: 's',
        brief: 'x',
        mode: 'mock',
        choice,
        team: { corralId: 'c' },
      },
      { fileTools: false },
    );
    expect(asked).toEqual([undefined, ['model-a', 'model-b']]);
    expect(Object.keys(models ?? {})).toEqual(['model-a', 'model-b']);
  });

  it('a saved ACP team role keeps its MCP tools without inheriting the conversation Pi harness', async () => {
    const corral = linearCorral(['review']);
    const mcpTools = [{ serverId: 'mcp_review', name: 'mcp__mcp_review__echo' }];
    const harness = { profileId: 'session', revision: 1 };
    corral.roles = corral.roles.map((role) => ({
      ...role,
      modelProfile: 'model-b',
      externalAgentId: 'agy',
      mcpTools,
    }));
    const asked: (readonly string[] | undefined)[] = [];
    const started: Started[] = [];
    const starter = createAutoStarter({
      corral: () => ({ definition: corral, definitionRevision: 1 }),
      sessionHarness: () => harness,
      prepareModels: (_request, profiles) => {
        asked.push(profiles);
        const list = profiles ?? ['model-a'];
        return list.includes('model-b')
          ? { ok: false, error: { code: 'CAPABILITY_DENIED', message: 'model-b: sign in' } }
          : {
              ok: true,
              models: Object.fromEntries(
                list.map((profile) => [
                  profile,
                  { profile, provider: null, modelId: null, auth: 'mock' as const },
                ]),
              ),
            };
      },
      startRun: (request) => {
        started.push(request);
        return accepted(request.commandId);
      },
    });
    const result = await starter.start(
      {
        commandId: 'cmd_external',
        sessionId: 's',
        brief: 'x',
        mode: 'live',
        choice,
        team: { corralId: 'c' },
      },
      { fileTools: true },
    );
    expect(result.receipt.error).toBeUndefined();
    expect(started.map(({ commandId }) => commandId)).toEqual(['cmd_external']);
    const [lead, delegate] = started[0]?.definition.roles ?? [];
    expect(lead?.harness).toEqual(harness);
    expect(delegate).toMatchObject({ externalAgentId: 'agy', mcpTools });
    expect(delegate?.harness).toBeUndefined();
    expect(asked).toEqual([undefined]);
  });

  it('a missing Corral is refused, never replaced by another team', async () => {
    const started: Started[] = [];
    const starter = createAutoStarter({
      corral: () => null,
      startRun: (request) => {
        started.push(request);
        return accepted(request.commandId);
      },
    });
    const result = await starter.start(
      {
        commandId: 'cmd_missing',
        sessionId: 'session_team',
        brief: 'Do it',
        mode: 'mock',
        choice,
        team: { corralId: 'corral_deleted' },
      },
      { fileTools: false },
    );
    expect(result.runId).toBeNull();
    expect(result.receipt.error?.code).toBe('TARGET_NOT_FOUND');
    expect(started).toHaveLength(0);
  });
});

describe('session tools by default', () => {
  const binding = { profileId: 'session-default', revision: 1 };
  const capture = () => {
    const started: Parameters<Parameters<typeof createAutoStarter>[0]['startRun']>[0][] = [];
    const asked: string[] = [];
    const starter = createAutoStarter({
      route: () => Promise.reject(new Error('session chat sends no chooser request')),
      sessionHarness: (request) => {
        asked.push(request.commandId);
        return binding;
      },
      startRun: (request) => {
        started.push(request);
        return {
          runId: 'run_tools',
          receipt: {
            commandId: request.commandId,
            runId: 'run_tools',
            status: 'accepted',
            acceptedSeq: 1,
            target: 'run:run_tools',
            requestedBoundary: 'immediate',
            relatedEventIds: [],
          },
        };
      },
    });
    return { starter, started, asked };
  };
  const request = (team: 'none' | 'auto', commandId = `cmd_${team}`) => ({
    commandId,
    sessionId: 'session_tools',
    brief: 'Run the tests and fix them.',
    mode: 'live' as const,
    choice,
    team,
  });

  it('in a trusted folder the lead and its writers get command and preview tools', async () => {
    const { starter, started } = capture();
    await starter.start(request('none'), { fileTools: true });
    const [lead, helper] = started[0]?.definition.roles ?? [];
    expect(lead?.harness).toEqual(binding);
    expect(lead?.allowedWorkTools).toEqual(
      expect.arrayContaining(['run_command', 'preview_app', 'preview_action', 'preview_file']),
    );
    expect(helper?.harness).toEqual(binding);
    expect(helper?.allowedWorkTools).toContain('run_command');

    await starter.start(request('auto'), { fileTools: true });
    const roles = started[1]?.definition.roles ?? [];
    expect(roles.find((role) => role.id === 'team_writer')?.allowedWorkTools).toContain(
      'run_command',
    );
    // A reviewer is deliberately read-only.
    expect(roles.find((role) => role.id === 'team_reviewer')?.allowedWorkTools).not.toContain(
      'run_command',
    );
  });

  it('without a trusted folder no work style is bound and no command tool is offered', async () => {
    const { starter, started, asked } = capture();
    await starter.start(request('none'), { fileTools: false });
    const [lead] = started[0]?.definition.roles ?? [];
    expect(lead?.harness).toBeUndefined();
    expect(lead?.allowedWorkTools).not.toContain('run_command');
    expect(asked).toEqual([]);
    // An explicit work style still wins over the session default.
    const explicit = { profileId: 'chosen', revision: 3 };
    await starter.start(
      { ...request('none', 'cmd_explicit'), harness: explicit },
      {
        fileTools: true,
      },
    );
    expect(started[1]?.definition.roles[0]?.harness).toEqual(explicit);
    expect(asked).toEqual([]);
    // Simulated agents keep their file tools: a bound work style would only be simulated.
    await starter.start({ ...request('none', 'cmd_mock'), mode: 'mock' }, { fileTools: true });
    expect(started[2]?.definition.roles[0]?.harness).toBeUndefined();
    expect(started[2]?.definition.roles[0]?.allowedWorkTools).toContain('write_file');
    expect(asked).toEqual([]);
  });

  it('a final reply is published even when the loaded work style lists no output tools', async () => {
    const snapshot: EffectiveHarnessSnapshot = {
      binding,
      snapshotHash: 'a'.repeat(64),
      piVersion: '1.3.0',
      policyRevision: 1,
      policy: 'strict',
      resources: [],
      allowedTools: ['read_file', 'ask_user', 'update_plan'],
      tools: [],
      diagnostics: [],
    };
    const store = new InMemoryRunStore();
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      store,
      harnesses: {
        resolve: () => JSON.parse(JSON.stringify(snapshot)) as EffectiveHarnessSnapshot,
        readSkill: () => ({ text: '', sha256: 'e'.repeat(64) }),
      },
      agents: new ScriptedAgentAdapter({
        turns: 1,
        script: async (_input, host) => {
          await host.reportHarness?.({
            ok: true,
            snapshotHash: snapshot.snapshotHash,
            tools: [],
            diagnostics: [],
          });
          // A loaded work style's request carries its SDK record.
          const permit = await host.prepareModelRequest({
            purpose: 'turn',
            directiveIds: [],
            contextHash: 'd'.repeat(64),
            contextBytes: 250,
            sections: [],
          });
          await host.modelRequestDispatched?.(permit.modelCallId);
          await host.observe({
            kind: 'model_completed',
            modelCallId: permit.modelCallId,
            text: 'The tests pass now.',
            usage: { inputTokens: null, outputTokens: 19 },
          });
          return { outcome: 'succeeded', finalTextModelCallId: permit.modelCallId };
        },
      }),
    });
    const definition = conversationDefinition({
      id: 'conversation_harness',
      brief: 'Run the tests.',
      choice,
      fileTools: false,
      harness: binding,
    });
    const started = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'start_harness',
      mode: 'mock',
      definition,
    });
    expect(started.receipt.error ?? null).toBeNull();
    const final = await waitForProjection(
      new InProcessTransport(coordinator),
      started.runId!,
      (p) => ['succeeded', 'failed'].includes(p.status),
    );
    expect(final.status).toBe('succeeded');
    const [output] = final.output?.artifactVersionIds ?? [];
    expect(output && store.getArtifactText(started.runId!, output)).toBe('The tests pass now.');
  });
});

describe('cancelling a delegating turn', () => {
  it('cancelling the run settles the lead’s wait as cancelled, not failed', async () => {
    const childStarted = new Gate();
    const release = new Gate();
    const coordinator = new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({
        turns: 1,
        beforeReply: async (_turn, input) => {
          if (input.assignment.kind !== 'delegated') return;
          childStarted.open();
          await release.wait();
        },
      }),
    });
    const transport = new InProcessTransport(coordinator);
    const started = coordinator.startRun({
      schemaVersion: '0.1',
      commandId: 'start_cancel',
      mode: 'mock',
      definition: conversationDefinition({
        id: 'conversation_cancel',
        brief: 'Use subagents.',
        choice,
        fileTools: false,
      }),
    });
    await childStarted.wait();
    await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cancel_turn',
      runId: started.runId!,
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'The person stopped this turn' },
    });
    release.open();
    const final = await waitForProjection(transport, started.runId!, (p) =>
      ['cancelled', 'failed', 'succeeded'].includes(p.status),
    );
    expect(final.status).toBe('cancelled');
    const failed = Object.values(final.effects).filter((effect) => effect.outcome === 'failed');
    expect(failed).toEqual([]);
  });
});

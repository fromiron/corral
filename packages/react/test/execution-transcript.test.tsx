import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { act, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { ExecutionTranscript } from '../src/components/ExecutionTranscript.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';
import { buildTranscript } from '../src/run/transcript.ts';
import { parallelInvestigation } from '../src/stories/fixtures.tsx';

// The per-execution conversation (roadmap UX-A3): requests, streamed replies, tools,
// questions and the person's instructions, from committed events only.

async function drain() {
  for (let i = 0; i < 300; i++) await Promise.resolve();
}

async function collaborationRun(options: { steerWriter?: string; holdWriter?: Gate } = {}) {
  const clock = new FakeClock();
  const writerGate = new Gate();
  const agent = new ScriptedAgentAdapter({
    turns: 2,
    reply: (turn, input) => `Reply ${turn} from ${input.purpose}.`,
    beforeReply: (turn, input) =>
      options.steerWriter && input.purpose === 'inspect' && turn === 1
        ? writerGate.wait()
        : Promise.resolve(),
  });
  const transport = new InProcessTransport(
    new Coordinator({
      clock,
      timers: clock,
      ids: new SequentialIdFactory(),
      agents: {
        async start(input, host) {
          const handle = await agent.start(input, host);
          return {
            ...handle,
            async waitForSettlement() {
              const result = await handle.waitForSettlement();
              if (input.purpose === 'inspect') await options.holdWriter?.wait();
              return result;
            },
          };
        },
      },
    }),
  );
  const { runId } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd_start',
    ...parallelInvestigation(),
  });
  if (!runId) throw new Error('no run');
  if (options.steerWriter) {
    for (let i = 0; i < 200 && writerGate.waiting === 0; i++) await drain();
    const p = (await transport.getSnapshot(runId)).projection;
    const writer = p.executionOrder.find((id) => p.executions[id]?.purpose === 'inspect') ?? '';
    await transport.sendCommand({
      schemaVersion: '0.1',
      commandId: 'cmd_steer',
      runId,
      type: 'steer',
      payload: { targetExecutionId: writer, text: options.steerWriter, delivery: 'next_request' },
    });
    writerGate.open();
  }
  await waitForProjection(transport, runId, (p) =>
    options.holdWriter
      ? Object.values(p.executions).some(
          (execution) =>
            execution.purpose === 'inspect' &&
            execution.modelCallIds.length === 2 &&
            execution.modelCallIds.every((id) => p.modelCalls[id]?.finished),
        )
      : p.status === 'succeeded',
  );
  const session = createRunSession(transport, () => `cmd_${Math.random()}`);
  await session.getState().open(runId);
  await drain();
  const state = session.getState();
  const projection = state.projection;
  if (!projection) throw new Error('no projection');
  const writer = projection.executionOrder.find(
    (id) => projection.executions[id]?.purpose === 'inspect',
  );
  return { session, writer: writer ?? '', state };
}

describe('buildTranscript (UX-A3)', () => {
  it('puts one execution’s requests, replies, tools, question and versions in order', async () => {
    const { state, writer } = await collaborationRun();
    const entries = buildTranscript(state.events, state.projection, state.streams, writer);
    const kinds = entries.map((e) => e.kind);
    expect(kinds[0]).toBe('started');
    expect(kinds).toContain('question');
    expect(kinds.filter((k) => k === 'request')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'reply')).toHaveLength(2);
    expect(kinds.at(-1)).toBe('settled');
    // The question comes before the requests that use its answer.
    expect(kinds.indexOf('question')).toBeLessThan(kinds.indexOf('request'));
    const question = entries.find((e) => e.kind === 'question');
    expect(question?.kind === 'question' && question.status).toBe('answered');
    expect(question?.kind === 'question' && question.answer).toContain('Reply 1 from main');
    const reply = entries.find((e) => e.kind === 'reply');
    expect(reply?.kind === 'reply' && reply.text).toBe('Reply 1 from inspect.');
    const tools = entries.flatMap((e) => (e.kind === 'tool' ? [`${e.name}:${e.status}`] : []));
    expect(tools).toEqual(
      expect.arrayContaining(['write_artifact:finished', 'submit_result:finished']),
    );
  });

  it('tool entries carry their validated arguments and no duration', async () => {
    const { state, writer } = await collaborationRun();
    const entries = buildTranscript(state.events, state.projection, state.streams, writer);
    const tools = entries.filter((e) => e.kind === 'tool');
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      if (tool.kind !== 'tool') continue;
      expect(tool.args).toEqual(expect.any(Object));
      // Call durations belong to the timeline, not the conversation.
      expect('latencyMs' in tool).toBe(false);
    }
  });

  it('another execution’s facts never appear, and an unknown execution has no entries', async () => {
    const { state, writer } = await collaborationRun();
    const entries = buildTranscript(state.events, state.projection, state.streams, writer);
    expect(
      entries.every((e) => !('text' in e) || !String(e.text).startsWith('Reply 1 from main')),
    ).toBe(true);
    expect(buildTranscript(state.events, state.projection, state.streams, 'exec_9999')).toEqual([]);
  });

  it('gives each request the last checkpoint its execution and attempt kept before it, and none after a skip', async () => {
    const { state, writer } = await collaborationRun();
    const attemptNo = state.projection?.executions[writer]?.attemptNo ?? 1;
    const requests = state.events.filter(
      (event) => event.type === 'model.request_prepared' && event.payload.executionId === writer,
    );
    const [first, second] = requests;
    if (!first || !second) throw new Error('two requests expected');
    const checkpoint = (
      checkpointId: string,
      executionId: string,
      attempt: number,
      runSeq: number,
    ) =>
      ({
        eventId: `event_${checkpointId}`,
        runId: first.runId,
        runSeq,
        type: 'runtime.checkpoint_created',
        payload: {
          checkpointId,
          executionId,
          attemptNo: attempt,
          manifestRef: `manifest_${checkpointId}`,
          manifestHash: 'a'.repeat(64),
          contextRef: `ctx_${checkpointId}`,
          contextBytes: 10,
          contextHash: 'b'.repeat(64),
          tree: null,
        },
      }) as unknown as (typeof state.events)[number];
    const events = state.events.flatMap((event) =>
      event === first
        ? [checkpoint('checkpoint_1', writer, attemptNo, first.runSeq), event]
        : event === second
          ? [
              checkpoint('checkpoint_2', writer, attemptNo, second.runSeq),
              checkpoint('checkpoint_other', 'exec_other', attemptNo, second.runSeq),
              checkpoint('checkpoint_retry', writer, attemptNo + 1, second.runSeq),
              event,
              checkpoint('checkpoint_after', writer, attemptNo, second.runSeq),
            ]
          : [event],
    );
    const entries = buildTranscript(events, state.projection, state.streams, writer);
    expect(
      entries.flatMap((entry) => (entry.kind === 'request' ? [entry.checkpointId] : [])),
    ).toEqual(['checkpoint_1', 'checkpoint_2']);
    expect(
      buildTranscript(state.events, state.projection, state.streams, writer).flatMap((entry) =>
        entry.kind === 'request' ? [entry.checkpointId] : [],
      ),
    ).toEqual([null, null]);
    const skipped = {
      eventId: 'event_skipped',
      runId: first.runId,
      runSeq: second.runSeq,
      type: 'runtime.checkpoint_skipped',
      payload: { executionId: writer, reason: 'capacity' },
    } as unknown as (typeof state.events)[number];
    const afterSkip = state.events.flatMap((event) =>
      event === first
        ? [checkpoint('checkpoint_1', writer, attemptNo, first.runSeq), event]
        : event === second
          ? [skipped, event]
          : [event],
    );
    expect(
      buildTranscript(afterSkip, state.projection, state.streams, writer).flatMap((entry) =>
        entry.kind === 'request' ? [entry.checkpointId] : [],
      ),
    ).toEqual(['checkpoint_1', null]);
  });

  it('ties observation-only context to its own request', async () => {
    const { state, writer } = await collaborationRun();
    const events = state.events.map((event) =>
      event.type === 'model.request_prepared' && event.payload.executionId === writer
        ? { ...event, payload: { ...event.payload, observedContextBytes: 256 } }
        : event,
    );
    const entries = buildTranscript(events, state.projection, state.streams, writer);
    const requests = entries.filter((entry) => entry.kind === 'request');
    expect(requests).toHaveLength(2);
    expect(requests.map((entry) => entry.checkpointId)).toEqual(
      requests.map((entry) => entry.modelCallId),
    );
  });
});

describe('ExecutionTranscript (UX-A3)', () => {
  it('completed tool-only replies do not look like pending model requests', async () => {
    const holdWriter = new Gate();
    const { session, writer } = await collaborationRun({ holdWriter });
    expect(
      buildTranscript(
        session.getState().events,
        session.getState().projection,
        session.getState().streams,
        writer,
      ).some((entry) => entry.kind === 'reply' && entry.text.includes('Reply 1 from inspect')),
    ).toBe(true);
    session.setState((state) => ({
      streams: Object.fromEntries(
        Object.entries(state.streams).map(([id, stream]) => [id, { ...stream, text: '' }]),
      ),
    }));
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    expect(screen.queryByText(messages.Transcript.waiting)).not.toBeInTheDocument();
    expect(screen.getAllByText('Response complete · no text')).toHaveLength(2);
    holdWriter.open();
    session.getState().dispose();
  });
  it('shows a settled run’s kept replies, never as released', async () => {
    const { session, writer } = await collaborationRun();
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    await act(async () => {});
    expect(await screen.findByText('Reply 1 from inspect.')).toBeTruthy();
    expect(screen.getByText(/^Reply 2 from inspect\./)).toBeTruthy();
    expect(screen.queryByText(messages.Transcript.emptyReply)).toBeNull();
    expect(screen.queryByText(messages.Transcript.waiting)).toBeNull();
  });
  it('numbers compact raw replies by request order, not event sequence', async () => {
    const { session, writer } = await collaborationRun();
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} compact />
      </IntlProvider>,
    );
    const numbers = screen
      .getAllByText(/^Model call \d+ · response text$/)
      .map((element) => Number(element.textContent?.match(/\d+/)?.[0]));
    // The writer made two requests; event sequence numbers would be far larger.
    expect([...new Set(numbers)].sort()).toEqual([1, 2]);
  });
  it('shows the person’s instruction with where it went, and the reply that followed it', async () => {
    const { session, writer } = await collaborationRun({ steerWriter: 'Cite the vendor docs.' });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    await act(async () => {});
    const log = screen.getByRole('log', { name: 'Conversation' });
    const instruction = within(log).getByTestId(/^transcript-instruction-/);
    expect(instruction.textContent).toContain('You');
    expect(instruction.textContent).toContain('Cite the vendor docs.');
    expect(instruction.textContent).toContain('Included in a model request');
    expect(log.textContent).toContain('Reply 2 from inspect.');
    expect(log.textContent).toContain('Asked Assistant');
  });

  it('an advisor’s advice is its own entry, never drawn as the person’s message', async () => {
    const { session, state, writer } = await collaborationRun({
      steerWriter: 'Cite the vendor docs.',
    });
    // The same directive, had an advisor given it.
    const events = state.events.map((event) =>
      event.type === 'directive.accepted'
        ? { ...event, payload: { ...event.payload, origin: 'advice' as const } }
        : event,
    );
    const base = state.projection;
    if (!base) throw new Error('no projection');
    const projection = {
      ...base,
      directives: Object.fromEntries(
        Object.entries(base.directives).map(([id, directive]) => [
          id,
          {
            ...directive,
            origin: 'advice' as const,
            advice: {
              adviceId: 'adv_1',
              severity: 'concern' as const,
              observerExecutionId: 'exec_advisor',
            },
          },
        ]),
      ),
    };
    const entries = buildTranscript(events, projection, state.streams, writer);
    expect(entries.some((entry) => entry.kind === 'instruction')).toBe(false);
    expect(entries.find((entry) => entry.kind === 'advice')).toMatchObject({
      text: 'Cite the vendor docs.',
      severity: 'concern',
      status: 'delivered',
    });
    session.setState({ events, projection });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    const log = screen.getByRole('log', { name: 'Conversation' });
    expect(within(log).queryByTestId(/^transcript-instruction-/)).toBeNull();
    expect(log.textContent).not.toContain('Cite the vendor docs.');
  });

  it('an instruction is shown on the request it reached, not on an earlier one', async () => {
    const { state, writer } = await collaborationRun({ steerWriter: 'Cite the vendor docs.' });
    const entries = buildTranscript(state.events, state.projection, state.streams, writer);
    const requests = entries.filter((e) => e.kind === 'request');
    const delivered = requests.map((r) => (r.kind === 'request' ? r.directives.length : 0));
    // Accepted while request 1 was already out, so it reaches request 2, not request 1.
    expect(delivered).toEqual([0, 1]);
    const at = entries.findIndex((e) => e.kind === 'instruction');
    const requestAt = entries.flatMap((e, i) => (e.kind === 'request' ? [i] : []));
    expect(at).toBeGreaterThan(requestAt[0] ?? -1);
    expect(at).toBeLessThan(requestAt[1] ?? -1);
  });

  it('folds consecutive tool calls into one kit tool-call group with cards', async () => {
    const { session, writer } = await collaborationRun();
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    const group = screen.getAllByRole('button', { name: /Used \d+ tools?/ })[0];
    expect(group).toHaveAttribute('aria-expanded', 'true');
    const card = screen.getAllByRole('button', { name: /write_artifact/ })[0];
    expect(card?.closest('[data-status]')).toHaveAttribute('data-status', 'success');
    // No call shows how long it took; the timeline answers that.
    for (const button of screen.getAllByRole('button', { name: /write_artifact|Used \d+ tools?/ }))
      expect(button.textContent).not.toMatch(/\d(ms|\.\ds)\b/);
  });

  it('a call that changed files opens that call’s changes from its opened card', async () => {
    const { session, writer } = await collaborationRun();
    const toolCallId = Object.values(session.getState().projection?.toolCalls ?? {}).find(
      (call) => call.executionId === writer && call.name === 'write_artifact',
    )?.toolCallId;
    if (!toolCallId) throw new Error('no writer tool');
    const opened: string[] = [];
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript
          session={session}
          executionId={writer}
          callChanges={(id) => (id === toolCallId ? 2 : 0)}
          onOpenCall={(id) => opened.push(id)}
        />
      </IntlProvider>,
    );
    const card = screen.getAllByRole('button', { name: /write_artifact/ })[0] as HTMLElement;
    await act(async () => card.click());
    const links = screen.getAllByRole('button', { name: '2 files changed' });
    expect(links).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^0 files changed|^1 file changed/ })).toBeNull();
    await act(async () => (links[0] as HTMLElement).click());
    expect(opened).toEqual([toolCallId]);
  });

  it('opens a kept tool result from its row, and says when the storage limit released it', async () => {
    const { session, writer } = await collaborationRun();
    const base = session.getState();
    const projection = base.projection;
    if (!projection) throw new Error('no projection');
    const events = base.events.map((event) =>
      event.type === 'tool.finished' &&
      projection.toolCalls[event.payload.toolCallId]?.executionId === writer
        ? {
            ...event,
            payload: { ...event.payload, resultRef: `result_${event.payload.toolCallId}` },
          }
        : event,
    );
    const toolCallId = Object.values(projection.toolCalls).find(
      (call) => call.executionId === writer && call.name === 'write_artifact',
    )?.toolCallId;
    if (!toolCallId) throw new Error('no writer tool');
    const opened: string[] = [];
    session.setState({
      events,
      projection: {
        ...projection,
        status: 'running',
        executions: {
          ...projection.executions,
          [writer]: Object.assign({}, projection.executions[writer], {
            status: 'running' as const,
          }),
        },
      },
    });
    const view = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript
          session={session}
          executionId={writer}
          onOpenArtifact={(id) => opened.push(id)}
        />
      </IntlProvider>,
    );
    const card = screen.getAllByRole('button', { name: /write_artifact/ })[0] as HTMLElement;
    await act(async () => card.click());
    await act(async () =>
      (screen.getByRole('button', { name: `result_${toolCallId}` }) as HTMLElement).click(),
    );
    expect(opened).toEqual([`result_${toolCallId}`]);
    view.unmount();
    session.setState({ events, projection });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript
          session={session}
          executionId={writer}
          onOpenArtifact={(id) => opened.push(id)}
          releasedAt="2026-12-01T09:00:00Z"
        />
      </IntlProvider>,
    );
    const again = screen.getAllByRole('button', { name: /write_artifact/ })[0] as HTMLElement;
    await act(async () => again.click());
    expect(screen.queryByRole('button', { name: `result_${toolCallId}` })).toBeNull();
    expect(
      screen.getAllByText('Released at the storage limit · Dec 1, 2026').length,
    ).toBeGreaterThan(0);
  });

  it('leaves a question id in a tool row as text, never a released body or an open button', async () => {
    const { session, writer } = await collaborationRun();
    const base = session.getState();
    const projection = base.projection;
    if (!projection) throw new Error('no projection');
    const call = Object.values(projection.toolCalls).find(
      (entry) => entry.executionId === writer && entry.name === 'write_artifact',
    );
    if (!call) throw new Error('no writer tool');
    const questionId = 'q_0042';
    session.setState({
      events: base.events.map((event) =>
        event.type === 'tool.finished' && event.payload.toolCallId === call.toolCallId
          ? { ...event, payload: { ...event.payload, resultRef: questionId } }
          : event,
      ),
      projection: {
        ...projection,
        toolCalls: {
          ...projection.toolCalls,
          [call.toolCallId]: { ...call, resultRef: questionId },
        },
      },
    });
    for (const releasedAt of [null, '2026-12-01T09:00:00Z']) {
      const view = render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ExecutionTranscript
            session={session}
            executionId={writer}
            onOpenArtifact={() => undefined}
            releasedAt={releasedAt}
          />
        </IntlProvider>,
      );
      const card = screen.getAllByRole('button', { name: /write_artifact/ })[0] as HTMLElement;
      await act(async () => card.click());
      expect(screen.getAllByText(questionId).length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name: questionId })).toBeNull();
      expect(screen.queryByText(/Released at the storage limit/)).toBeNull();
      view.unmount();
    }
  });
});

describe('ExecutionTranscript end marker', () => {
  const failedExecution = async (failureShown: boolean) => {
    const { sessionStore, projectionWith } = await import('../src/stories/fixtures.tsx');
    const session = sessionStore({
      runId: 'run_failed',
      projection: projectionWith({
        status: 'failed',
        executionOrder: ['exec_a'],
        executions: {
          exec_a: { executionId: 'exec_a', purpose: 'main', name: 'Assistant', status: 'failed' },
        } as never,
      }),
      events: [
        {
          schemaVersion: '0.1',
          eventId: 'e1',
          runId: 'run_failed',
          runSeq: 1,
          recordedAt: '2026-11-10T00:00:00.000Z',
          actor: { kind: 'runtime', id: 'runtime' },
          causedByEventIds: [],
          type: 'execution.settled',
          payload: {
            executionId: 'exec_a',
            outcome: 'failed',
            error: 'the model request failed: HTTP 500 (SERVER)',
          },
        },
      ] as never,
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId="exec_a" failureShown={failureShown} />
      </IntlProvider>,
    );
  };

  it('drops the trailing Failed when the host already leads with the cause line', async () => {
    await failedExecution(true);
    const log = screen.getByRole('log');
    expect(within(log).queryByText(messages.Transcript.settled.failed)).toBeNull();
    expect(log).not.toHaveTextContent('HTTP 500');
  });

  it('keeps the end marker and its cause when nothing above says it failed', async () => {
    await failedExecution(false);
    const log = screen.getByRole('log');
    expect(within(log).getByText(messages.Transcript.settled.failed)).toBeInTheDocument();
    expect(log).toHaveTextContent('HTTP 500');
  });
});

describe('ExecutionTranscript of a cancelled execution', () => {
  const cancelledMidRequest = async (received: string) => {
    const { sessionStore, projectionWith } = await import('../src/stories/fixtures.tsx');
    const event = (runSeq: number, type: string, payload: object) => ({
      schemaVersion: '0.1',
      eventId: `e${runSeq}`,
      runId: 'run_cut',
      runSeq,
      recordedAt: '2026-11-10T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'runtime' },
      causedByEventIds: [],
      type,
      payload,
    });
    const session = sessionStore({
      runId: 'run_cut',
      projection: projectionWith({
        status: 'awaiting_user',
        executionOrder: ['exec_a'],
        executions: {
          exec_a: {
            executionId: 'exec_a',
            purpose: 'main',
            name: 'Assistant',
            status: 'cancelled',
            modelCallIds: ['call_1'],
          },
        } as never,
        modelCalls: {
          call_1: { modelCallId: 'call_1', executionId: 'exec_a', finished: false },
        } as never,
      }),
      events: [
        event(1, 'model.request_prepared', {
          executionId: 'exec_a',
          modelCallId: 'call_1',
          directiveIds: [],
        }),
        event(2, 'execution.settled', { executionId: 'exec_a', outcome: 'cancelled' }),
      ] as never,
      streams: received
        ? { call_1: { text: received, next: 1, broken: false, completed: false } }
        : {},
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId="exec_a" />
      </IntlProvider>,
    );
    return screen.getByRole('log');
  };

  it.each([
    ['nothing received', ''],
    ['part of a reply received', 'Half a sentence'],
  ])('does not say the request it cut is still waiting or complete (%s)', async (_, received) => {
    const log = await cancelledMidRequest(received);
    expect(within(log).getByText(messages.Transcript.settled.cancelled)).toBeInTheDocument();
    for (const word of ['waiting', 'streaming', 'emptyReply'] as const)
      expect(within(log).queryByText(messages.Transcript[word])).toBeNull();
    if (received) expect(within(log).getByText(received)).toBeInTheDocument();
  });
});

describe('ExecutionTranscript external agent turns (request-inputs.md, acp-adapter.md)', () => {
  it('names the unobserved area and keeps unreported usage unreported, never zero', async () => {
    const { session, writer } = await collaborationRun();
    const projection = session.getState().projection;
    if (!projection) throw new Error('no projection');
    session.setState({
      projection: {
        ...projection,
        usage: {
          [writer]: {
            usageId: writer,
            kind: 'external_acp',
            profileId: 'model-a',
            attemptNo: 1,
            inputTokens: 1200,
            outputTokens: null,
            totalTokens: null,
            costMicros: null,
            unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
          },
        },
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    const area = screen.getByRole('group', { name: messages.RequestInputs.external.label });
    for (const part of ['model_request_payload', 'provider_cost', 'per_call_permits'] as const)
      expect(
        within(area).getByText(messages.RequestInputs.external.unobserved[part]),
      ).toBeVisible();
    expect(within(area).getByText('1,200')).toBeVisible();
    expect(within(area).getAllByText(messages.RequestInputs.external.notReported)).toHaveLength(2);
    expect(within(area).queryByText('0')).toBeNull();
    session.getState().dispose();
  });

  it('shows no unobserved area for an execution Corral observed', async () => {
    const { session, writer } = await collaborationRun();
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTranscript session={session} executionId={writer} />
      </IntlProvider>,
    );
    expect(screen.queryByRole('group', { name: messages.RequestInputs.external.label })).toBeNull();
    session.getState().dispose();
  });
});

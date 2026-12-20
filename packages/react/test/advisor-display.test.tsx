// @vitest-environment jsdom
import { RunEvent } from '@corral/contracts';
import { render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { useRequestOwner } from '../src/components/RequestCard.tsx';
import { RunCanvas } from '../src/components/RunCanvas.tsx';
import { EventText } from '../src/components/RunText.tsx';
import { ExecutionTree } from '../src/components/RunView.tsx';
import { TaskBoard } from '../src/components/TaskBoard.tsx';
import { UsageInspector } from '../src/components/UsageInspector.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { agentName } from '../src/run/advisor.ts';
import { buildRunAgentGraph } from '../src/run/agent-graph.ts';
import type { RunSessionStore } from '../src/run/session.ts';
import { buildTranscript } from '../src/run/transcript.ts';
import {
  ADVISOR_RUN,
  advisorRunEvents,
  advisorRunProjection,
  advisorRunSession,
  advisorSnapshot,
} from '../src/stories/advisorRunFixture.ts';

// docs/specs/features/advisor.md "보이는 곳" and execution-monitor.md "관계·판단 기록".

const wrap = (
  children: ReactNode,
  locale: 'en' | 'ko' = 'en',
  onError: (error: Error) => void = () => {},
) => (
  <IntlProvider
    locale={locale}
    messages={locale === 'en' ? en : ko}
    timeZone="UTC"
    onError={onError}
  >
    {children}
  </IntlProvider>
);

const snapshot = advisorSnapshot();

function sharedAdvisor() {
  const p = advisorRunProjection(advisorRunEvents({ asked: false }));
  const main = p.executions.impl_1!;
  const worker = {
    ...main,
    purpose: 'inspect' as const,
    name: 'Research',
    executionId: 'research',
    taskId: 'task_research',
    parentExecutionId: 'impl_1',
  };
  p.executions.research = worker;
  p.executionOrder.push(worker.executionId);
  const advisor = advisorRunProjection().executions.advisor_1!;
  for (const [index, caller] of [main, worker, main, main].entries()) {
    const id = `consult_${index}`;
    const toolCallId = `ask_${index}`;
    p.executions[id] = {
      ...advisor,
      executionId: id,
      taskId: `task_${id}`,
      parentExecutionId: caller.executionId,
      status: index === 2 ? 'active' : index === 3 ? 'failed' : 'succeeded',
      consultation: { toolCallId, questionRef: `advice_${toolCallId}` },
    };
    p.executionOrder.push(id);
    p.toolCalls[toolCallId] = {
      executionId: caller.executionId,
      toolCallId,
      name: 'ask_advisor',
      status: 'requested',
      reason: index === 3 ? 'tool_failed' : null,
      phase: index === 2 ? 'running' : index === 3 ? 'failed' : 'finished',
      resultRef: index < 2 ? `result_${toolCallId}` : null,
    };
  }
  return p;
}

function sentence(event: RunEvent, locale: 'en' | 'ko' = 'en') {
  const projection = advisorRunProjection();
  const nodeLabel = (purpose: string) =>
    agentName(snapshot, purpose, locale === 'ko' ? ko.Advice.advisor : en.Advice.advisor);
  const labelOf = (executionId: string | undefined) =>
    nodeLabel(projection.executions[executionId ?? '']?.purpose ?? '');
  const { container } = render(
    wrap(
      <EventText
        event={event}
        labelOf={labelOf}
        nodeLabel={nodeLabel}
        context={{
          directiveOrigin: (id) => projection.directives[id]?.origin,
        }}
      />,
      locale,
    ),
  );
  return container;
}
const said = (event: RunEvent, locale: 'en' | 'ko' = 'en') => sentence(event, locale).textContent;

const find = <K extends RunEvent['type']>(
  type: K,
  test: (event: RunEvent) => boolean = () => true,
) => advisorRunEvents().find((event) => event.type === type && test(event)) as RunEvent;

describe('the relation graph', () => {
  it('does not count a stopped tool as a failed consultation or a delivered answer', () => {
    const p = sharedAdvisor();
    const execution = p.executions.consult_3!;
    const call = p.toolCalls[execution.consultation!.toolCallId]!;
    execution.status = 'succeeded';
    call.reason = 'tool_cancelled';
    expect(
      buildRunAgentGraph(p).relations.find(
        (r) => r.kind === 'advice' && r.source === 'task_impl_1',
      ),
    ).toMatchObject({
      count: 3,
      failedCount: 0,
      returnedCount: 1,
    });
  });

  it('keeps one shared advisor, independent counts per caller and the live consultation visible', () => {
    const p = sharedAdvisor();
    const graph = buildRunAgentGraph(p);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.nodes.find((n) => n.sessionAdvisor)).toMatchObject({
      executionIds: ['consult_0', 'consult_1', 'consult_2', 'consult_3'],
      summary: { status: 'active' },
    });
    const advice = graph.relations.filter((r) => r.kind === 'advice');
    expect(advice).toHaveLength(2);
    expect(advice[0]).toMatchObject({
      source: 'task_impl_1',
      target: 'task_consult_0',
      count: 3,
      activeCount: 1,
      failedCount: 1,
      returnedCount: 1,
      executionIds: ['impl_1', 'consult_0', 'consult_2', 'consult_3'],
    });
    expect(advice[1]).toMatchObject({
      source: 'task_research',
      target: 'task_consult_0',
      count: 1,
      activeCount: 0,
      failedCount: 0,
      returnedCount: 1,
    });
    p.toolCalls.ask_1!.executionId = 'impl_1';
    expect(
      buildRunAgentGraph(p).relations.find((r) => r.source === 'task_research')?.returnedCount,
    ).toBe(0);
  });
  it('shows a consultation only once the caller asks, linking caller to advisor', () => {
    const quiet = advisorRunProjection(advisorRunEvents({ asked: false }));
    const before = buildRunAgentGraph(quiet);
    expect(before.nodes.map((node) => node.id)).toEqual(['task_impl_1']);
    expect(before.relations).toEqual([]);
    const after = buildRunAgentGraph(advisorRunProjection());
    expect(after.nodes.map((node) => [node.id, node.lead])).toEqual([
      ['task_impl_1', true],
      ['task_advisor_1', false],
    ]);
    expect(
      after.relations.map((relation) => [relation.kind, relation.source, relation.target]),
    ).toEqual([['advice', 'task_impl_1', 'task_advisor_1']]);
    expect(after.relations[0]).toMatchObject({ count: 1, activeCount: 0 });
  });
});
describe('the execution tree', () => {
  it('keeps a working execution’s message wait as waiting for an answer', () => {
    const session = advisorRunSession();
    const projection = session.getState().projection;
    if (!projection) throw new Error('fixture');
    const impl = projection.executions.impl_1;
    if (!impl) throw new Error('fixture');
    session.setState({
      projection: {
        ...projection,
        executions: {
          ...projection.executions,
          impl_1: { ...impl, status: 'waiting_message' },
        },
      },
    });
    render(wrap(<ExecutionTree session={session} onInspect={() => {}} />));
    const worker = screen.getByTestId('execution-impl_1');
    // In the presence's words: its state, and what it waits for beside it.
    expect(within(worker).getAllByText('Working · Waiting for a reply').length).toBeGreaterThan(0);
    expect(within(worker).queryByText('Watching')).toBeNull();
  });

  it('counts a completed consultation separately from a running task', () => {
    const { container } = render(
      wrap(<ExecutionTree session={advisorRunSession()} onInspect={() => {}} />),
    );
    const bar = container.querySelector('header');
    expect(bar?.textContent).toContain('2 executions');
    const working = (count: number) => en.Run.tree.running.replace('{count}', String(count));
    expect(bar?.textContent).toContain(working(1));
    expect(bar?.textContent).not.toContain(working(2));
  });
});

describe('the advisor a conversation adds', () => {
  const session = () => advisorRunSession();

  it('is called “advisor” once in the tree, in the reader’s language, with no badge over it', () => {
    for (const [locale, word] of [
      ['en', 'Advisor'],
      ['ko', '어드바이저'],
    ] as const) {
      const { unmount } = render(
        wrap(<ExecutionTree session={session()} onInspect={() => {}} />, locale),
      );
      const advisor = screen.getByTestId('execution-advisor_1');
      expect(within(advisor).getAllByText(word)).toHaveLength(1);
      expect(advisor.textContent).not.toContain('Stored observer');
      unmount();
    }
  });

  it.each(['en', 'ko'] as const)(
    'is called “Advisor” in the usage by agent, never by its stored name (%s)',
    (locale) => {
      const { container } = render(wrap(<UsageInspector session={session()} />, locale));
      const row = container.querySelector(`[data-usage-agent="advisor_1"]`);
      const word = locale === 'en' ? 'Advisor' : '어드바이저';
      expect(row?.textContent).toContain(word);
      expect(container.textContent).toContain(word);
      expect(container.textContent).not.toContain('Stored observer');
    },
  );

  it('is called “Advisor” on the task board, never by its stored name', () => {
    // The Advisor has a task of its own (features/advisor.md, 계약).
    const recorded = advisorRunEvents();
    const events = [
      ...recorded,
      RunEvent.parse({
        schemaVersion: '0.1',
        eventId: 'event_task_advisor',
        runId: ADVISOR_RUN,
        runSeq: recorded.length + 1,
        recordedAt: '2026-11-07T00:00:00.000Z',
        actor: { kind: 'runtime', id: 'runtime' },
        causedByEventIds: [],
        type: 'task.created',
        payload: {
          taskId: 'task_advisor',
          name: 'Stored observer',
          purpose: 'advisor',
          contract: 'text',
          dependsOnTaskIds: [],
        },
      }),
    ];
    const board = session();
    board.setState({ events, projection: advisorRunProjection(events) });
    const { container } = render(
      wrap(<TaskBoard session={board} onOpenArtifact={() => {}} />, 'ko'),
    );
    expect(container.textContent).toContain('어드바이저');
    expect(container.textContent).not.toContain('Stored observer');
  });

  it('is called “advisor” on the relation graph', () => {
    const { container } = render(
      wrap(
        <RunCanvas
          session={session()}
          display="list"
          selectedNodeId={null}
          onSelectNode={() => {}}
        />,
        'ko',
      ),
    );
    expect(container.textContent).toContain('어드바이저');
    expect(container.textContent).not.toContain('Stored observer');
  });
});

describe('counts and usage', () => {
  function Owner({ session }: { session: RunSessionStore }) {
    const owner = useRequestOwner(session);
    return <span data-testid="owner">{owner({ executionId: 'impl_1' }) ?? ''}</span>;
  }

  it('does not count the advisor as one of the run’s active tasks', () => {
    render(wrap(<Owner session={advisorRunSession()} />));
    // A lone working role names nobody: the advisor beside it is not a second role.
    expect(screen.getByTestId('owner').textContent).toBe('');
  });

  it('shows the advisor’s usage under its own execution', () => {
    const { container } = render(wrap(<UsageInspector session={advisorRunSession()} />));
    const row = container.querySelector('[data-usage-agent="advisor_1"]');
    expect(row?.textContent).toContain('Advisor');
    expect(row?.textContent).toContain('120');
  });
});

describe('a Corral note about a repeated tool call', () => {
  const note = (): RunEvent => {
    const base = find(
      'directive.accepted',
      (event) => (event.payload as { origin?: string }).origin === 'user',
    );
    const events = advisorRunEvents();
    return {
      ...base,
      eventId: 'evt_corral_note',
      runSeq: (events.at(-1)?.runSeq ?? 0) + 1,
      payload: {
        ...(base.payload as object),
        directiveId: 'dir_corral_1',
        text: 'You called read_artifact with the same arguments 3 times in a row.',
        origin: 'corral',
      },
    } as RunEvent;
  };

  it('is said as Corral’s note, in both languages', () => {
    expect(said(note())).toBe('Corral sent Implementer a note about a repeated tool call');
    expect(said(note(), 'ko')).toBe('Implementer에 같은 도구 반복 알림을 보냄');
  });

  it('is a note in the transcript, never the person’s instruction', () => {
    const events = [...advisorRunEvents(), note()];
    const projection = advisorRunProjection(events);
    const target = (note().payload as { targetExecutionId: string }).targetExecutionId;
    const entries = buildTranscript(events, projection, {}, target);
    const noted = entries.filter(
      (entry) => 'directiveId' in entry && entry.directiveId === 'dir_corral_1',
    );
    expect(noted.map((entry) => entry.kind)).toEqual(['note']);
  });
});

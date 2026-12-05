import { RunEvent } from '@corral/contracts';
import { type ArtifactVersionView, applyEvent, emptyProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ArtifactViewer } from '../src/components/ArtifactViewer.tsx';
import { ExecutionTranscript } from '../src/components/ExecutionTranscript.tsx';
import { RunCanvas } from '../src/components/RunCanvas.tsx';
import { RunResults } from '../src/components/RunResults.tsx';
import { ExecutionTree, RunOutput } from '../src/components/RunView.tsx';
import { UsageInspector } from '../src/components/UsageInspector.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { RunDisplayProvider, type RunDisplaySnapshot, useRunDisplay } from '../src/run/display.tsx';
import { historicalStreams } from '../src/run/history.ts';
import { type RunPast, useRunPast } from '../src/run/past.ts';
import { nodeRunStatus } from '../src/run/selectors.ts';
import { sessionStore } from '../src/stories/fixtures.tsx';

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterAll(() => vi.restoreAllMocks());

function artifact(id: string): ArtifactVersionView {
  return {
    artifactVersionId: id,
    artifactId: id,
    version: 1,
    parentVersionId: null,
    name: id,
    contract: 'draft',
    contentHash: `hash-${id}`,
    byteLength: 12,
    authorExecutionId: 'exec_past',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: false,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
  };
}

function fixture() {
  const definition = linearCorral(['worker']);
  const records: RunEvent[] = [];
  const add = (type: RunEvent['type'], payload: Record<string, unknown>) =>
    records.push(
      RunEvent.parse({
        schemaVersion: '0.1',
        eventId: `evt_${records.length + 1}`,
        runId: 'run_display',
        runSeq: records.length + 1,
        recordedAt: '2026-10-15T00:00:00.000Z',
        actor: { kind: 'runtime', id: 'runtime' },
        causedByEventIds: [],
        executionId: payload.executionId,
        type,
        payload,
      }),
    );
  const created = (executionId: string) => ({
    executionId,
    nodeId: 'worker',
    taskId: `task_${executionId}`,
    attemptNo: 1,
    parentExecutionId: null,
    depth: 0,
    iterationId: null,
    modelProfile: 'model-a',
  });
  const prepared = (modelCallId: string) => ({
    executionId: 'exec_past',
    modelCallId,
    contextSnapshotId: `ctx_${modelCallId}`,
    profile: 'model-a',
    configRevision: 0,
    directiveIds: [],
    inputArtifactVersionIds: [],
  });
  const finished = (modelCallId: string) => ({
    executionId: 'exec_past',
    modelCallId,
    responseRef: `response_${modelCallId}`,
    rawUsage: null,
    normalizedUsage: {
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: null,
      reasoningTokens: null,
    },
    certainty: 'reported',
  });
  add('execution.created', created('exec_past'));
  add('execution.state_changed', {
    executionId: 'exec_past',
    from: 'queued',
    to: 'active',
    activity: 'model',
    waitingOn: null,
  });
  add('model.request_prepared', prepared('call_past'));
  add('model.finished', finished('call_past'));
  add('model.request_prepared', prepared('call_open'));
  const events = [...records];
  const past = records.reduce(applyEvent, emptyProjection('run_display'));
  past.artifacts = { past_result: artifact('past_result') };
  add('model.finished', finished('call_open'));
  add('execution.settled', {
    executionId: 'exec_past',
    outcome: 'succeeded',
    terminationMode: 'normal',
  });
  add('execution.created', created('exec_future'));
  add('execution.settled', {
    executionId: 'exec_future',
    outcome: 'failed',
    terminationMode: 'normal',
    error: 'Future failure',
  });
  const live = records.reduce(applyEvent, emptyProjection('run_display'));
  live.status = 'succeeded';
  live.artifacts = { ...past.artifacts, future_result: artifact('future_result') };
  live.output = { nodeId: 'out', artifactVersionIds: ['future_result'] };
  live.controlRevision = 999;
  const streams = {
    call_past: { text: 'PAST RESPONSE', next: 1, broken: false, completed: true },
    call_open: { text: 'FUTURE RESPONSE', next: 1, broken: false, completed: true },
  };
  const session = sessionStore({
    runId: 'run_display',
    definition,
    projection: live,
    events: records,
    streams,
    outputText: 'FUTURE OUTPUT',
    artifactTexts: { past_result: 'PAST RESULT', future_result: 'FUTURE RESULT' },
  });
  const snapshot: RunDisplaySnapshot = {
    projection: past,
    events,
    streams: historicalStreams(past, streams),
  };
  return { definition, session, snapshot, live };
}

it('a display prefix keeps its observed metadata without restoring retired or future artifact bodies', async () => {
  const { definition, session, snapshot } = fixture();
  const view = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunDisplayProvider snapshot={snapshot}>
        <RunCanvas
          session={session}
          definition={definition}
          selectedNodeId={null}
          onSelectNode={() => {}}
        />
        <section data-testid="tree">
          <ExecutionTree session={session} onSteer={() => {}} />
        </section>
        <ExecutionTranscript session={session} executionId="exec_past" />
        <RunResults session={session} selectedId={null} onSelect={() => {}} />
        <RunOutput session={session} />
        <ArtifactViewer session={session} versionId="future_result" onClose={() => {}} />
        <UsageInspector session={session} />
      </RunDisplayProvider>
    </IntlProvider>,
  );
  expect(
    view.container
      .querySelector('[data-agent-id="worker"] [data-run-status]')
      ?.getAttribute('data-run-status'),
  ).toBe(nodeRunStatus(snapshot.projection, 'worker'));
  expect(within(screen.getByTestId('tree')).getByTestId('execution-exec_past')).toBeInTheDocument();
  expect(
    within(screen.getByTestId('tree')).queryByTestId('execution-exec_future'),
  ).not.toBeInTheDocument();
  expect(await screen.findByText('PAST RESPONSE')).toBeInTheDocument();
  expect(screen.queryByText('PAST RESULT')).not.toBeInTheDocument();
  expect(screen.getByText('No current final result is available.')).toBeInTheDocument();
  expect(screen.getByText('Output tokens').nextSibling).toHaveTextContent('1');
  expect(screen.getByText('Model requests').nextSibling).toHaveTextContent('2');
  for (const future of ['FUTURE RESPONSE', 'FUTURE RESULT', 'FUTURE OUTPUT', 'Future failure']) {
    expect(screen.queryByText(future)).not.toBeInTheDocument();
  }
  expect(session.getState().projection?.controlRevision).toBe(999);
  expect(session.getState().events).toHaveLength(9);
});

it('outside a display provider the same hook follows the original live session', () => {
  const { session, live } = fixture();
  function Current() {
    const revision = useRunDisplay(session, (s) => s.projection?.controlRevision);
    return <output>{revision}</output>;
  }
  render(<Current />);
  expect(screen.getByRole('status')).toHaveTextContent('999');
  act(() =>
    session.setState({
      projection: {
        ...live,
        controlRevision: 1000,
      },
    }),
  );
  expect(screen.getByRole('status')).toHaveTextContent('1000');
});

it('a fixed snapshot does not rerender for live token and future projection changes', () => {
  const { session, snapshot, live } = fixture();
  let renders = 0;
  function Current() {
    const seq = useRunDisplay(session, (s) => s.projection?.lastSeq);
    renders++;
    return <output>{seq}</output>;
  }
  render(
    <RunDisplayProvider snapshot={snapshot}>
      <Current />
    </RunDisplayProvider>,
  );
  const before = renders;
  act(() =>
    session.setState({
      streams: {},
      projection: { ...live, lastSeq: 10 },
    }),
  );
  expect(screen.getByRole('status')).toHaveTextContent('5');
  expect(renders).toBe(before);
});

it('a card drawn from the past says its state without claiming the present target', () => {
  const { session, snapshot } = fixture();
  const view = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <section data-testid="past">
        <RunDisplayProvider snapshot={snapshot}>
          <ExecutionTree session={session} onSteer={() => {}} />
        </RunDisplayProvider>
      </section>
      <section data-testid="now">
        <ExecutionTree session={session} onSteer={() => {}} />
      </section>
    </IntlProvider>,
  );
  const past = within(screen.getByTestId('past'));
  expect(past.getByTestId('execution-exec_past')).toHaveTextContent('Working');
  // Its clock stops at the step shown: every record here is from the same instant.
  expect(past.getByTestId('execution-exec_past')).toHaveTextContent('0:00');
  expect(
    view.container.querySelectorAll('[data-testid="past"] [data-presence-label]'),
  ).toHaveLength(0);
  expect(
    view.container.querySelectorAll(
      '[data-testid="now"] [data-presence-label="execution:exec_past"]',
    ),
  ).toHaveLength(1);
});

it('a chosen step is rebuilt once and stays put while the run goes on', () => {
  const { session } = fixture();
  const all = session.getState().events;
  const seen: (RunPast | null)[] = [];
  function Probe({ at }: { at: number | undefined }) {
    seen.push(useRunPast(session, at));
    return null;
  }
  act(() => session.setState({ events: all.slice(0, 3) }));
  const view = render(<Probe at={5} />);
  expect(seen.at(-1)?.history.status).toBe('loading');
  expect(seen.at(-1)?.history.projection.lastSeq).toBe(3);
  act(() => session.setState({ events: all.slice(0, 6) }));
  const ready = seen.at(-1);
  expect(ready?.history.status).toBe('ready');
  expect(ready?.snapshot.events).toHaveLength(5);
  expect(ready?.snapshot.projection?.executions.exec_future).toBeUndefined();
  // Later records and tokens leave the step as it is: the same objects, no new rebuild.
  const renders = seen.length;
  act(() => session.setState({ events: all }));
  act(() =>
    session.setState({
      streams: {
        ...session.getState().streams,
        call_live: { text: 'x', next: 1, broken: false, completed: false },
      },
    }),
  );
  expect(seen.at(-1)).toBe(ready);
  expect(seen.length).toBe(renders);
  expect(Object.keys(ready?.snapshot.streams ?? {})).toEqual(['call_past']);
  view.rerender(<Probe at={undefined} />);
  expect(seen.at(-1)).toBeNull();
  view.rerender(<Probe at={0} />);
  expect(seen.at(-1)?.history.status).toBe('ready');
  expect(seen.at(-1)?.snapshot.events).toEqual([]);
});

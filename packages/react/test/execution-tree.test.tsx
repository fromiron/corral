import { emptyProjection, type RunProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionTree, RunView } from '../src/components/RunView.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { sessionStore } from '../src/stories/fixtures.tsx';

const execution = (
  executionId: string,
  nodeId: string,
  extra: Partial<RunProjection['executions'][string]> = {},
): RunProjection['executions'][string] => ({
  executionId,
  nodeId,
  taskId: `task_${executionId}`,
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,
  iterationId: null,
  modelProfile: 'model-a',
  configRevision: 0,
  criteriaVersionId: null,
  status: 'succeeded',
  activity: null,
  waitingOn: null,
  modelCallIds: [],
  error: null,
  ...extra,
});

/** A lead whose helper failed once and succeeded on retry, and a second helper still running. */
function projection(): RunProjection {
  const executions = {
    exec_lead: execution('exec_lead', 'research', {
      status: 'waiting_children',
      waitingOn: {
        kind: 'children',
        targetIds: ['exec_retry', 'exec_other'],
        reasonCode: 'awaiting_delegated_tasks',
        since: '2026-10-15T00:00:00.000Z',
        deadline: null,
        required: true,
      },
    }),
    exec_first: execution('exec_first', 'writer', {
      parentExecutionId: 'exec_lead',
      depth: 1,
      status: 'failed',
      error: 'Tool timed out',
    }),
    exec_retry: execution('exec_retry', 'writer', {
      parentExecutionId: 'exec_lead',
      previousExecutionId: 'exec_first',
      attemptNo: 2,
      depth: 1,
    }),
    exec_other: execution('exec_other', 'writer', {
      parentExecutionId: 'exec_lead',
      depth: 1,
      status: 'waiting_approval',
    }),
  };
  return {
    ...emptyProjection('run_tree'),
    status: 'running',
    executions,
    executionOrder: ['exec_lead', 'exec_first', 'exec_retry', 'exec_other'],
  };
}

function renderTree(
  selectedExecutionId: string | null = null,
  titled = true,
  locale: 'en' | 'ko' = 'en',
) {
  const onSteer = vi.fn();
  const session = sessionStore({
    runId: 'run_tree',
    definition: linearCorral(['research', 'writer']),
    projection: projection(),
  });
  render(
    <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
      <ExecutionTree
        session={session}
        onSteer={onSteer}
        selectedExecutionId={selectedExecutionId}
        titled={titled}
      />
    </IntlProvider>,
  );
  return onSteer;
}

/** The list item of an execution's card: the card, and the cards under it. */
function itemOf(executionId: string): HTMLElement {
  const item = screen.getByTestId(`execution-${executionId}`).closest('li');
  if (!(item instanceof HTMLElement)) throw new Error(`no list item holds ${executionId}`);
  return item;
}

describe('execution card tree', () => {
  it('roots the tree at the run and keeps each attempt as its own card under its parent', () => {
    renderTree();
    const tree = screen.getByRole('list', { name: 'Executions' });
    const lead = itemOf('exec_lead');
    expect(tree).toContainElement(lead);
    for (const id of ['exec_first', 'exec_retry', 'exec_other'])
      expect(within(lead).getByTestId(`execution-${id}`)).toBeInTheDocument();
    expect(screen.getByTestId('execution-exec_first')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('execution-exec_retry')).toHaveAttribute('data-status', 'done');
  });

  it('selecting a card chooses that execution and marks it selected', () => {
    const onSteer = renderTree('exec_retry');
    expect(document.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(itemOf('exec_retry')).toHaveAttribute('aria-current', 'true');
    fireEvent.click(screen.getByRole('button', { name: /^writer · exec_first/ }));
    expect(onSteer).toHaveBeenCalledWith('exec_first');
  });

  // The tree's count of working executions uses Presence's word for that state.
  it('counts working executions in Presence’s word', () => {
    expect(messages.Run.tree.running).toBe(
      `{count} ${messages.Presence.state.working.toLowerCase()}`,
    );
  });

  it('keeps the run root unselectable and the waiting links inside their card', () => {
    renderTree();
    expect(screen.queryByRole('button', { name: /^run_tree/ })).toBeNull();
    const links = within(screen.getByTestId('execution-exec_lead'))
      .getByTestId('waiting-on')
      .querySelectorAll('a');
    expect([...links].map((a) => a.getAttribute('href'))).toEqual(['#execution-exec_other']);
  });

  it('names what each execution produced and sent, only on the sender card', () => {
    const base = projection();
    const session = sessionStore({
      runId: 'run_tree',
      definition: linearCorral(['research', 'writer']),
      projection: {
        ...base,
        executions: {
          ...base.executions,
          exec_retry: {
            ...(base.executions.exec_retry as RunProjection['executions'][string]),
            modelCallIds: ['call_1'],
          },
        },
        artifacts: {
          draft_v1: {
            artifactVersionId: 'draft_v1',
            artifactId: 'draft',
            version: 1,
            parentVersionId: null,
            name: 'draft',
            contract: 'text',
            contentHash: 'hash',
            byteLength: 5,
            authorExecutionId: 'exec_retry',
            modelCallId: null,
            contextSnapshotId: null,
            submitted: true,
            configRevision: 0,
            criteriaVersionId: null,
            inputArtifactVersionIds: [],
            bodyAvailable: false,
          },
          notes_v1: {
            artifactVersionId: 'notes_v1',
            artifactId: 'notes',
            version: 1,
            parentVersionId: null,
            name: 'notes',
            contract: 'text',
            contentHash: 'hash',
            byteLength: 5,
            authorExecutionId: 'exec_other',
            modelCallId: null,
            contextSnapshotId: null,
            submitted: true,
            configRevision: 0,
            criteriaVersionId: null,
            inputArtifactVersionIds: [],
            bodyAvailable: false,
          },
        },
        artifactReads: { exec_lead: ['draft_v1'] },
        questions: {
          q1: {
            questionId: 'q1',
            taskId: 'task_answer',
            senderExecutionId: 'exec_other',
            targetNodeId: 'research',
            targetRoleId: 'research_role',
            body: 'Private question body',
            artifactRefs: [],
            deadline: '2026-11-07T00:00:00.000Z',
            status: 'answered',
            answer: { responderExecutionId: 'exec_lead', body: 'Private answer', evidenceRefs: [] },
          },
        },
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={() => {}} />
      </IntlProvider>,
    );
    const sent = (id: string) =>
      [...screen.getByTestId(`execution-${id}`).querySelectorAll('[data-handoff]')].map(
        (item) => item.textContent,
      );
    const made = (id: string) =>
      screen.getByTestId(`execution-${id}`).querySelector('p[title]')?.getAttribute('title') ??
      null;
    const retry = screen.getByTestId('execution-exec_retry');
    expect(retry.textContent).not.toMatch(/model request/);
    expect(sent('exec_retry')).toEqual(['draft v1 → research']);
    // A version its chip already names is not repeated above it; an attempt number stays.
    expect(made('exec_retry')).toBe('Attempt 2');
    expect(sent('exec_other')).toEqual(['Question → research · Answered']);
    // A version nobody has read yet has no chip and keeps its own line.
    expect(made('exec_other')).toBe('notes v1');
    // The receiver does not repeat what it was sent.
    expect(sent('exec_lead')).toEqual([]);
    expect(screen.queryByText(/Private/)).toBeNull();
  });

  it('lists failures and waits in the header without sending a decision; a row leads to its card', async () => {
    const onSteer = renderTree();
    fireEvent.click(screen.getByRole('button', { name: /1 failed/ }));
    const list = screen.getByRole('dialog');
    await vi.waitFor(() => expect(within(list).getByText('Tool timed out')).toBeVisible());
    expect(
      within(list).queryByRole('button', { name: /approve|reject|retry|dismiss/i }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: /1 needs you/ })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button'));
    expect(onSteer).toHaveBeenCalledWith('exec_first');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says a wait on a cancelled task by its mark alone and lists that task as what needs the person, unless a conversation beside it holds the restart', async () => {
    const parked = projection();
    parked.status = 'awaiting_user';
    parked.executions.exec_lead = execution('exec_lead', 'research', {
      status: 'waiting_children',
      waitingOn: {
        kind: 'children',
        targetIds: ['exec_other'],
        reasonCode: 'awaiting_delegated_tasks',
        since: '2026-10-15T00:00:00.000Z',
        deadline: null,
        required: true,
      },
    });
    parked.executions.exec_other = execution('exec_other', 'writer', {
      parentExecutionId: 'exec_lead',
      depth: 1,
      status: 'cancelled',
    });
    parked.tasks = {
      task_exec_other: {
        taskId: 'task_exec_other',
        label: 'Sources for part 1',
        status: 'blocked',
        activeExecutionId: null,
        attemptCount: 1,
      },
    } as never;
    const onSteer = vi.fn();
    const session = sessionStore({
      runId: 'run_tree',
      definition: linearCorral(['research', 'writer']),
      projection: parked,
    });
    const tree = (restartElsewhere: boolean) => (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={onSteer} restartElsewhere={restartElsewhere} />
      </IntlProvider>
    );
    const { rerender } = render(tree(false));
    const waits = messages.Presence.state.awaiting_user;
    expect(screen.getByTestId('execution-exec_lead')).not.toHaveTextContent(waits);
    expect(
      within(screen.getByTestId('execution-exec_lead')).getByRole('button', {
        name: new RegExp(waits),
      }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /1 needs you/ }));
    const row = within(screen.getByRole('dialog')).getByRole('button');
    expect(row).toHaveTextContent('Sources for part 1');
    fireEvent.click(row);
    expect(onSteer).toHaveBeenCalledWith('exec_other');
    rerender(tree(true));
    expect(screen.queryByRole('button', { name: /needs you/ })).toBeNull();
    expect(screen.getByTestId('execution-exec_lead')).not.toHaveTextContent(waits);
  });

  // glossary.md, "Terms with an explanation": the tree's title is where Execution explains itself.
  it('puts the execution term’s icon right after its title, and none when untitled', async () => {
    const user = userEvent.setup();
    renderTree();
    const header = document.querySelector('header') as HTMLElement;
    const hint = within(header).getByRole('button', {
      name: `About ${messages.Terms.execution.name}`,
    });
    expect(hint).toHaveAccessibleDescription(messages.Terms.execution.meaning);
    // Right after the title: the spark mark, the title, then the icon.
    const title = header.children[1];
    expect(title?.textContent).toBe(messages.Run.tree.title);
    expect(title?.nextElementSibling?.contains(hint) || title?.nextElementSibling === hint).toBe(
      true,
    );
    await user.click(hint);
    await waitFor(() =>
      expect(document.querySelector('[data-term-popup] [data-term-meaning]')).toHaveTextContent(
        messages.Terms.execution.meaning,
      ),
    );
    await user.keyboard('{Escape}');
  });

  // One name per screen: under its title the count shows only the number, and is still read as
  // the whole count; untitled, the count keeps the name.
  it.each([
    ['en', messages, '4 executions', '4 total'],
    ['ko', ko, '실행 단위 4개', '4개'],
  ] as const)('names the executions once on a titled bar (%s)', (locale, text, whole, number) => {
    renderTree(null, true, locale);
    const header = document.querySelector('header') as HTMLElement;
    // What the eye reads: neither visually hidden nor hidden text.
    const shown = header.cloneNode(true) as HTMLElement;
    for (const node of shown.querySelectorAll('.sr-only, [hidden]')) node.remove();
    const name = text.Run.tree.title.toLowerCase();
    expect(shown.textContent?.toLowerCase().split(name).length).toBe(2);
    const counts = header.querySelector('[aria-live]') as HTMLElement;
    // What is read: the whole count, once, and not the number drawn for the eye.
    const read = counts.cloneNode(true) as HTMLElement;
    for (const node of read.querySelectorAll('[aria-hidden="true"]')) node.remove();
    expect(read.textContent).toContain(whole);
    const hidden = counts.querySelector('.sr-only');
    expect(hidden?.textContent).toBe(whole);
    expect(hidden?.nextElementSibling?.getAttribute('aria-hidden')).toBe('true');
    expect(hidden?.nextElementSibling?.textContent).toBe(number);
  });

  it('untitled, keeps the name in its count', () => {
    renderTree(null, false, 'ko');
    const counts = document.querySelector('header [aria-live]') as HTMLElement;
    expect(counts.textContent).toContain('실행 단위 4개');
    expect(counts.querySelector('.sr-only')).toBeNull();
  });

  it('inside a tab named for it, drops its title and keeps the count and the tree name', () => {
    renderTree(null, false);
    expect(document.querySelector('[data-term-hint]')).toBeNull();
    const header = document.querySelector('header');
    // The bar's spark mark and title are its first two parts; the counts follow and stay.
    expect(header?.parentElement?.className).toContain('[&>header>span:nth-child(-n+2)]:hidden');
    expect(header?.textContent).toContain('4 executions');
    expect(screen.getByRole('list', { name: 'Executions' })).toBeInTheDocument();
  });

  it('shows no estimated cost in the tree', () => {
    renderTree();
    expect(screen.queryByText(/\$\d/)).toBeNull();
  });
});

/** A stress fixture for rendering; it does not change the runtime's iteration limit. */
function loopSession(rounds = 100) {
  const definition = linearCorral(['lead', 'writer', 'reviewer', 'outside']);
  definition.nodes = definition.nodes.map((node) =>
    node.type === 'agent' && ['writer', 'reviewer'].includes(node.id)
      ? { ...node, parentId: 'review_loop' }
      : node,
  );
  definition.nodes.push({ id: 'review_loop', type: 'loop', label: 'Revision', maxIterations: 10 });
  const projected = emptyProjection('run_loops');
  projected.status = 'running';
  projected.executions.exec_lead = execution('exec_lead', 'lead');
  projected.executions.exec_outside = execution('exec_outside', 'outside', {
    parentExecutionId: 'exec_lead',
  });
  projected.executionOrder = ['exec_lead', 'exec_outside'];
  for (let no = 1; no <= rounds; no++) {
    const iterationId = `iteration_${no}`;
    projected.iterations[iterationId] = {
      iterationId,
      loopNodeId: 'review_loop',
      no,
      criteriaVersionId: 'criteria',
      parentIterationId: null,
      outcome: no === rounds ? null : 'revise',
    };
    const writerId = `exec_write_${no}`;
    const reviewerId = `exec_review_${no}`;
    projected.executions[writerId] = execution(writerId, 'writer', {
      iterationId,
      parentExecutionId: 'exec_lead',
      status: no === rounds ? 'active' : 'succeeded',
    });
    projected.executions[reviewerId] = execution(reviewerId, 'reviewer', {
      iterationId,
      parentExecutionId: writerId,
    });
    projected.executionOrder.push(writerId, reviewerId);
  }
  return sessionStore({ runId: projected.runId, definition, projection: projected });
}

function renderLoopTree(selectedExecutionId: string | null = null) {
  const session = loopSession();
  const onSteer = vi.fn();
  const view = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ExecutionTree
        session={session}
        onSteer={onSteer}
        selectedExecutionId={selectedExecutionId}
      />
    </IntlProvider>,
  );
  return { session, onSteer, ...view };
}

describe('bounded loop execution tree', () => {
  it('renders one loop group and only the latest round even after 100 observed rounds', () => {
    const { container } = renderLoopTree();
    const group = screen.getByTestId('loop-group-review_loop');
    expect(group).toHaveTextContent('Revision Loop');
    expect(group).toHaveTextContent('100 observed rounds · max 10');
    expect(screen.getByTestId('execution-exec_write_100')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-exec_write_1')).toBeNull();
    expect(container.querySelectorAll('[data-execution-id]')).toHaveLength(4);
    expect(
      within(screen.getByRole('list', { name: 'Executions' })).getAllByRole('listitem'),
    ).toHaveLength(6);
    expect(screen.getByText('4 executions', { exact: true })).toBeInTheDocument();
    expect(
      screen.getByText(messages.Run.tree.running.replace('{count}', '1'), { exact: true }),
    ).toBeInTheDocument();
    expect(within(group).getByRole('combobox', { name: 'Round for Revision' })).toBeInTheDocument();
  });

  it('preserves non-loop siblings and exact parent relationships inside the selected round', () => {
    renderLoopTree();
    const parent = itemOf('exec_lead');
    expect(within(parent).getByTestId('loop-group-review_loop')).toBeInTheDocument();
    expect(within(parent).getByTestId('execution-exec_outside')).toBeInTheDocument();
    const writer = itemOf('exec_write_100');
    expect(within(writer).getByTestId('execution-exec_review_100')).toBeInTheDocument();
  });

  it('reveals an explicitly selected older execution without changing current loop status', () => {
    const { onSteer } = renderLoopTree('exec_review_2');
    expect(itemOf('exec_review_2')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByTestId('execution-exec_review_100')).toBeNull();
    expect(screen.getByTestId('loop-group-review_loop')).toHaveTextContent('Current: round 100');
    fireEvent.click(screen.getByRole('button', { name: /^reviewer · exec_review_2/ }));
    expect(onSteer).toHaveBeenCalledWith('exec_review_2');
  });

  it('changes the inspected round without dispatching a command or replacing current state', async () => {
    const { session, onSteer } = renderLoopTree();
    const original = session.getState().projection;
    await userEvent.click(screen.getByRole('combobox', { name: 'Round for Revision' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Round 99' }));
    expect(await screen.findByTestId('execution-exec_write_99')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('execution-exec_write_100')).toBeNull());
    expect(onSteer).not.toHaveBeenCalled();
    expect(session.getState().projection).toBe(original);
  });

  it('inherits round membership for delegated children with no iteration field', () => {
    const session = loopSession(3);
    const projected = session.getState().projection;
    if (!projected) throw new Error('projection fixture');
    for (let no = 1; no <= 3; no++) {
      const id = `exec_helper_${no}`;
      projected.executions[id] = execution(id, 'helper', { parentExecutionId: `exec_write_${no}` });
      projected.executionOrder.push(id);
    }
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={vi.fn()} />
      </IntlProvider>,
    );
    expect(screen.getByTestId('execution-exec_helper_3')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-exec_helper_1')).toBeNull();
    expect(screen.queryByTestId('execution-exec_helper_2')).toBeNull();
  });

  it('preserves one loop’s inspected round when a link selects another loop', async () => {
    const { session, onSteer, rerender } = renderLoopTree();
    const definition = session.getState().definition;
    const projected = session.getState().projection;
    if (!definition || !projected) throw new Error('two-loop fixture');
    act(() =>
      session.setState({
        definition: {
          ...definition,
          nodes: [
            ...definition.nodes,
            { id: 'second_loop', type: 'loop', label: 'Second', maxIterations: 3 },
          ],
        },
        projection: {
          ...projected,
          iterations: {
            ...projected.iterations,
            second_1: {
              iterationId: 'second_1',
              loopNodeId: 'second_loop',
              no: 1,
              criteriaVersionId: 'criteria',
              parentIterationId: null,
              outcome: 'revise',
            },
            second_2: {
              iterationId: 'second_2',
              loopNodeId: 'second_loop',
              no: 2,
              criteriaVersionId: 'criteria',
              parentIterationId: null,
              outcome: null,
            },
          },
          executions: {
            ...projected.executions,
            second_exec_1: execution('second_exec_1', 'second_worker', { iterationId: 'second_1' }),
            second_exec_2: execution('second_exec_2', 'second_worker', { iterationId: 'second_2' }),
          },
          executionOrder: [...projected.executionOrder, 'second_exec_1', 'second_exec_2'],
        },
      }),
    );
    await userEvent.click(screen.getByRole('combobox', { name: 'Round for Revision' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Round 99' }));
    expect(await screen.findByTestId('execution-exec_write_99')).toBeInTheDocument();
    rerender(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={onSteer} selectedExecutionId="second_exec_1" />
      </IntlProvider>,
    );
    expect(screen.getByTestId('execution-exec_write_99')).toBeInTheDocument();
    await screen.findByTestId('execution-second_exec_1');
    expect(itemOf('second_exec_1')).toHaveAttribute('aria-current', 'true');
    expect(onSteer).not.toHaveBeenCalled();
  });

  it('reports an unavailable inspected round instead of substituting a different round', async () => {
    const { session } = renderLoopTree();
    await userEvent.click(screen.getByRole('combobox', { name: 'Round for Revision' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Round 99' }));
    expect(await screen.findByTestId('execution-exec_write_99')).toBeInTheDocument();
    const projected = session.getState().projection;
    if (!projected) throw new Error('projection fixture');
    const iterations = { ...projected.iterations };
    delete iterations.iteration_99;
    act(() =>
      session.setState({
        projection: {
          ...projected,
          iterations,
          executions: {
            ...projected.executions,
            delegated_99: execution('delegated_99', 'helper', {
              parentExecutionId: 'exec_write_99',
            }),
          },
          executionOrder: [...projected.executionOrder, 'delegated_99'],
        },
      }),
    );
    expect(screen.getByRole('status')).toHaveTextContent('This round is unavailable');
    await waitFor(() => expect(screen.queryByTestId('execution-exec_write_99')).toBeNull());
    expect(screen.queryByTestId('execution-exec_write_100')).toBeNull();
    expect(screen.queryByTestId('execution-delegated_99')).toBeNull();
  });

  it('keeps prior-round inspection to metadata even with cached response text', () => {
    const session = loopSession(3);
    const projected = session.getState().projection;
    if (!projected?.executions.exec_write_2) throw new Error('prior round fixture');
    projected.executions.exec_write_2.modelCallIds = ['call_old'];
    projected.executions.exec_write_2.error = 'Recorded prior error';
    projected.executions.helper_old = execution('helper_old', 'helper', {
      parentExecutionId: 'exec_write_2',
      modelCallIds: ['call_helper_old'],
    });
    projected.executionOrder.push('helper_old');
    session.setState({
      streams: {
        call_old: { text: 'Cached prior writer body', next: 1, broken: false, completed: true },
        call_helper_old: {
          text: 'Cached prior helper body',
          next: 1,
          broken: false,
          completed: true,
        },
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={vi.fn()} selectedExecutionId="helper_old" />
      </IntlProvider>,
    );
    expect(itemOf('helper_old')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('Recorded prior error')).toBeInTheDocument();
    expect(screen.queryByText('Cached prior writer body')).toBeNull();
    expect(screen.queryByText('Cached prior helper body')).toBeNull();
  });
});

it('keeps the editor RunView bounded for 100 observed loop rounds', () => {
  const session = loopSession();
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunView session={session} onSteer={vi.fn()} />
    </IntlProvider>,
  );
  expect(screen.getByTestId('loop-group-review_loop')).toHaveTextContent('100 observed rounds');
  expect(container.querySelectorAll('[data-execution-id]')).toHaveLength(4);
  expect(screen.getByTestId('execution-exec_write_100')).toBeInTheDocument();
  expect(screen.queryByTestId('execution-exec_write_1')).toBeNull();
});

describe('delegated task names', () => {
  it('a delegated card says its task’s name under the agent’s name; a card with none adds no line', () => {
    const base = projection();
    const task = (taskId: string, nodeId: string, label?: string) => ({
      taskId,
      nodeId,
      roleId: nodeId,
      contract: 'notes' as const,
      status: 'in_progress' as const,
      activeExecutionId: null,
      attemptCount: 1,
      submittedArtifactVersionIds: [],
      ...(label ? { label } : {}),
    });
    const name = 'Sources for part 2 of the comparison, primary only';
    const session = sessionStore({
      runId: 'run_tree',
      definition: linearCorral(['research', 'writer']),
      projection: {
        ...base,
        tasks: {
          task_exec_other: task('task_exec_other', 'writer', name),
          task_exec_first: task('task_exec_first', 'writer'),
        },
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionTree session={session} onSteer={vi.fn()} />
      </IntlProvider>,
    );
    const labelled = within(screen.getByTestId('execution-exec_other')).getByText(name);
    // One line, cut short when it does not fit, whole on hover.
    expect(labelled).toHaveAttribute('title', name);
    expect(labelled.className).toContain('truncate');
    const other = screen.getByTestId('execution-exec_first');
    expect(other.textContent).not.toContain('Sources');
    // The lead names the task only where it says what it waits for, never as its own line.
    const lead = screen.getByTestId('execution-exec_lead');
    expect(within(lead).getByText(name).closest('[data-testid="waiting-on"]')).not.toBeNull();
  });
});

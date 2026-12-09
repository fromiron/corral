import { emptyProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { ReinsPanel } from '../src/components/ReinsPanel.tsx';
import { forgetKeptInputs } from '../src/keptInputs.ts';
import messages from '../src/messages/en.json' with { type: 'json' };
import type { RunSessionState, RunSessionStore } from '../src/run/session.ts';
import { useSteerTarget } from '../src/run/steer-target.ts';

function fakeSession(steer = vi.fn(async () => ({}) as never)): RunSessionStore {
  return createStore<RunSessionState>(() => ({
    runId: 'run_0001',
    definition: null,
    definitionError: null,
    projection: null,
    initialLoadSeq: undefined,
    events: [],
    streams: {},
    artifactTexts: {},
    outputText: null,
    startError: null,
    streamError: null,
    missingRunId: null,
    pendingCommandIds: [],
    receipts: {},
    commandError: null,
    unconfirmedCommands: {},
    commandTypes: {},
    sendCommand: vi.fn(),
    retryCommand: vi.fn(),
    start: vi.fn(),
    open: vi.fn(),
    loadArtifact: vi.fn(),
    resolveApproval: vi.fn(),
    respondToSecret: vi.fn(),
    steer,
    refreshReceipt: vi.fn(),
    dispose: vi.fn(),
  }));
}

function renderPanel(
  session: RunSessionStore,
  target = { executionId: 'exec_0002', nodeLabel: 'Writer', finished: false },
  strict = false,
) {
  const panel = (
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ReinsPanel session={session} target={target} />
    </IntlProvider>
  );
  return render(strict ? <StrictMode>{panel}</StrictMode> : panel);
}
const WRITER = { executionId: 'exec_0002', nodeLabel: 'Writer', finished: false };

afterEach(() => forgetKeptInputs());

describe('ReinsPanel', () => {
  it('keeps an unsent instruction for its execution after the area goes, and only for that execution (features/session-panel.md)', () => {
    const session = fakeSession();
    const first = renderPanel(session);
    fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Cite sources' } });
    first.unmount();

    const again = renderPanel(session);
    expect(screen.getByLabelText('Instruction')).toHaveValue('Cite sources');
    again.unmount();

    renderPanel(session, { executionId: 'exec_other', nodeLabel: 'Reviewer', finished: false });
    expect(screen.getByLabelText('Instruction')).toHaveValue('');
  });

  it('lets a kept instruction go once it is sent', async () => {
    const steer = vi.fn(async () => ({ status: 'queued' }) as never);
    const session = fakeSession(steer);
    const first = renderPanel(session);
    await userEvent.type(screen.getByLabelText('Instruction'), 'Primary sources only.{Enter}');
    expect(steer).toHaveBeenCalled();
    first.unmount();

    renderPanel(session);
    expect(screen.getByLabelText('Instruction')).toHaveValue('');
  });

  // The area may go before the answer comes (the tab closed, another conversation): what is kept
  // follows the answer all the same (features/session-panel.md 닫기와 패널 여닫기).
  it.each([false, true])(
    'a sent instruction accepted after the area went is not kept as a draft (StrictMode %s)',
    async (strict) => {
      let answer: (receipt: never) => void = () => {};
      const steer = vi.fn(
        () =>
          new Promise<never>((resolve) => {
            answer = resolve;
          }),
      );
      const session = fakeSession(steer);
      const first = renderPanel(session, WRITER, strict);
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Cite sources' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(steer).toHaveBeenCalledTimes(1);
      first.unmount();
      await act(async () => answer({ status: 'queued' } as never));

      renderPanel(session, WRITER, strict);
      expect(screen.getByLabelText('Instruction')).toHaveValue('');
    },
  );

  it.each([false, true])(
    'a sent instruction whose answer is lost after the area went is kept with its command, and sending again retries that command (StrictMode %s)',
    async (strict) => {
      let lose: () => void = () => {};
      const session = fakeSession();
      const steer = vi.fn(
        (executionId: string, text: string) =>
          new Promise<never>((_resolve, reject) => {
            lose = () => {
              session.setState({
                unconfirmedCommands: {
                  cmd_lost: {
                    error: 'response lost',
                    command: {
                      schemaVersion: '0.1',
                      commandId: 'cmd_lost',
                      runId: 'run_0001',
                      type: 'steer',
                      payload: { targetExecutionId: executionId, text, delivery: 'next_request' },
                    },
                  },
                },
              });
              reject(new Error('response lost'));
            };
          }),
      );
      const retryCommand = vi.fn(() => new Promise<never>(() => {}));
      session.setState({ steer, retryCommand } as never);
      const first = renderPanel(session, WRITER, strict);
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Cite sources' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      first.unmount();
      await act(async () => lose());

      renderPanel(session, WRITER, strict);
      expect(screen.getByLabelText('Instruction')).toHaveValue('Cite sources');
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      // The same command, under its first id; never a new one.
      expect(retryCommand).toHaveBeenCalledWith('cmd_lost');
      expect(steer).toHaveBeenCalledTimes(1);
    },
  );

  // 지시하기 opened again for that execution before the answer: the new area starts from what is
  // kept, and the answer settles it there too.
  it.each([false, true])(
    'a sent instruction accepted after its area was opened again does not come back as a draft there, and is not sent twice (StrictMode %s)',
    async (strict) => {
      let answer: (receipt: never) => void = () => {};
      const steer = vi.fn(
        () =>
          new Promise<never>((resolve) => {
            answer = resolve;
          }),
      );
      const session = fakeSession(steer);
      const first = renderPanel(session, WRITER, strict);
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Cite sources' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      first.unmount();
      renderPanel(session, WRITER, strict);
      expect(screen.getByLabelText('Instruction')).toHaveValue('Cite sources');

      await act(async () => answer({ status: 'queued' } as never));

      expect(screen.getByLabelText('Instruction')).toHaveValue('');
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(steer).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    'a sent instruction whose answer is lost after its area was opened again is retried there as that same command (StrictMode %s)',
    async (strict) => {
      let lose: () => void = () => {};
      const session = fakeSession();
      const steer = vi.fn(
        (executionId: string, text: string) =>
          new Promise<never>((_resolve, reject) => {
            lose = () => {
              session.setState({
                unconfirmedCommands: {
                  cmd_lost: {
                    error: 'response lost',
                    command: {
                      schemaVersion: '0.1',
                      commandId: 'cmd_lost',
                      runId: 'run_0001',
                      type: 'steer',
                      payload: { targetExecutionId: executionId, text, delivery: 'next_request' },
                    },
                  },
                },
              });
              reject(new Error('response lost'));
            };
          }),
      );
      const retryCommand = vi.fn(() => new Promise<never>(() => {}));
      session.setState({ steer, retryCommand } as never);
      const first = renderPanel(session, WRITER, strict);
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Cite sources' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      first.unmount();
      renderPanel(session, WRITER, strict);

      await act(async () => lose());

      expect(screen.getByLabelText('Instruction')).toHaveValue('Cite sources');
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(retryCommand).toHaveBeenCalledWith('cmd_lost');
      expect(steer).toHaveBeenCalledTimes(1);
    },
  );

  it('compact entry identifies a particular execution of the same node and its scope', () => {
    const session = fakeSession();
    const projection = emptyProjection('run_0001');
    projection.executionOrder = ['exec_first', 'exec_second'];
    session.setState({ projection });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={session}
          target={{ executionId: 'exec_second', nodeLabel: 'Writer', finished: false }}
          compact
        />
      </IntlProvider>,
    );
    expect(screen.getByText('Agent execution 2')).toBeInTheDocument();
    expect(screen.getByText('this execution only')).toBeInTheDocument();
  });
  it('compact entry puts delivery and scope as chips on the heading row and states nothing twice', () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={fakeSession()}
          target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
          compact
        />
      </IntlProvider>,
    );
    const heading = screen.getByRole('heading', { name: 'Reins · Writer' });
    const row = heading.parentElement?.parentElement as HTMLElement;
    const chips = [...row.querySelectorAll('[data-reins-chip]')];
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Delivery: next model request',
      'Scope: this execution only',
    ]);
    // The chip names stay for screen readers; the value is what shows.
    for (const chip of chips) expect(chip.querySelector('.sr-only')).not.toBeNull();
    // The field keeps its name under the heading, without a visible label or a key hint.
    const box = screen.getByLabelText('Instruction');
    expect(document.querySelector(`label[for="${box.id}"]`)).toHaveClass('sr-only');
    expect(box).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(/Enter sends/)).not.toBeInTheDocument();
  });
  it.each([true, false])(
    'sets the instruction field flush with the heading only in the compact form (compact %s)',
    (compact) => {
      const { container } = render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ReinsPanel
            session={fakeSession()}
            target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
            compact={compact}
          />
        </IntlProvider>,
      );
      const compose = container.querySelector<HTMLElement>('[data-reins-compose]');
      expect(compose?.contains(screen.getByLabelText('Instruction'))).toBe(true);
      // The compact form stands in the page beside its heading, "Agent execution" line and
      // Cancel button, so its field takes no inset of its own; the full panel's card keeps one.
      const inset = /(^|\s)(p[lrx]|ps|pe)-/.test(compose?.className ?? '');
      expect(inset).toBe(!compact);
    },
  );
  it('a missing compact instruction target never exposes run-wide settings as a substitute', () => {
    const session = fakeSession();
    session.setState({
      definition: linearCorral(['worker']),
      projection: { ...emptyProjection('run_0001'), status: 'running' },
    });
    const { container } = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel session={session} target={null} compact />
      </IntlProvider>,
    );
    expect(screen.queryByLabelText('Instruction')).not.toBeInTheDocument();
    // The only button is the title's explanation icon: no settings stand in for a target.
    expect(
      [...container.querySelectorAll('button')].map((button) => button.dataset.termHint),
    ).toEqual(['reins']);
  });
  it('compact instruction entry keeps its target and input without empty activity explanations', () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={fakeSession()}
          target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
          compact
        />
      </IntlProvider>,
    );
    expect(screen.getByLabelText('Instruction')).toBeInTheDocument();
    expect(screen.getByText('Writer')).toBeInTheDocument();
    expect(screen.getByText('next model request')).toBeInTheDocument();
    expect(screen.queryByText(messages.Reins.noHistory)).not.toBeInTheDocument();
    expect(screen.queryByText(messages.Reins.deliveredNote)).not.toBeInTheDocument();
  });
  it.each([false, true])(
    'safe receipt recovery clears only the unchanged submitted draft (edited=%s)',
    async (edited) => {
      const session = fakeSession();
      session.setState({
        steer: async (executionId, text) => {
          session.setState({
            unconfirmedCommands: {
              cmd_lost: {
                error: 'response lost',
                command: {
                  schemaVersion: '0.1',
                  commandId: 'cmd_lost',
                  runId: 'run_0001',
                  type: 'steer',
                  payload: { targetExecutionId: executionId, text, delivery: 'next_request' },
                },
              },
            },
          });
          throw new Error('response lost');
        },
      });
      renderPanel(session);
      fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Original' } });
      await userEvent.click(screen.getByRole('button', { name: 'Send' }));
      if (edited)
        fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Edited' } });
      act(() =>
        session.setState({
          receipts: {
            cmd_lost: {
              commandId: 'cmd_lost',
              runId: 'run_0001',
              status: 'queued',
              target: 'execution:exec_0002',
              requestedBoundary: 'next_request',
              acceptedSeq: 1,
              relatedEventIds: [],
            },
          },
        }),
      );
      expect(screen.getByLabelText('Instruction')).toHaveValue(edited ? 'Edited' : '');
    },
  );

  it('keeps a draft bound to its original execution until the user explicitly moves it', async () => {
    const steer = vi.fn(async () => ({ status: 'queued' }) as never);
    const session = fakeSession(steer);
    const view = renderPanel(session);
    fireEvent.change(screen.getByLabelText('Instruction'), { target: { value: 'Writer only' } });
    view.rerender(
      <IntlProvider locale="en" messages={messages}>
        <ReinsPanel
          session={session}
          target={{ executionId: 'exec_other', nodeLabel: 'Reviewer', finished: false }}
        />
      </IntlProvider>,
    );
    expect(screen.getByLabelText('Instruction')).toHaveValue('Writer only');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText('Instruction'), { key: 'Enter' });
    expect(steer).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Use draft for this execution' }));
    fireEvent.keyDown(screen.getByLabelText('Instruction'), { key: 'Enter' });
    expect(steer).toHaveBeenCalledWith('exec_other', 'Writer only');
  });

  it('always states target, delivery boundary and scope', () => {
    renderPanel(fakeSession());
    expect(screen.getByText('Target').nextSibling).toHaveTextContent(
      'Writer · execution exec_0002',
    );
    expect(screen.getByText('Delivery').nextSibling).toHaveTextContent('next model request');
    expect(screen.getByText('Scope').nextSibling).toHaveTextContent('this execution only');
  });

  it('sends the instruction on Enter', async () => {
    const steer = vi.fn(async () => ({}) as never);
    renderPanel(fakeSession(steer));
    const box = screen.getByLabelText('Instruction');
    await userEvent.type(box, 'Primary sources only.{Enter}');
    expect(steer).toHaveBeenCalledWith('exec_0002', 'Primary sources only.');
  });

  it('does not send while an IME composition is confirming with Enter', () => {
    const steer = vi.fn(async () => ({}) as never);
    renderPanel(fakeSession(steer));
    const box = screen.getByLabelText('Instruction');
    fireEvent.change(box, { target: { value: '1차 자료만' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    expect(steer).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(steer).toHaveBeenCalledWith('exec_0002', '1차 자료만');
  });

  it('keeps Shift+Enter as a new line', () => {
    const steer = vi.fn(async () => ({}) as never);
    renderPanel(fakeSession(steer));
    const box = screen.getByLabelText('Instruction');
    fireEvent.change(box, { target: { value: 'line one' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(steer).not.toHaveBeenCalled();
  });

  // features/execution-monitor.md: the area is titled by its name, Reins, and its target, with
  // the name's explanation icon (features/term-hints.md) right after the title, outside it.
  it.each([false, true])('titles the area Reins and its target (compact %s)', (compact) => {
    const { container } = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={fakeSession()}
          target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
          compact={compact}
        />
      </IntlProvider>,
    );
    expect(screen.getByRole('region', { name: 'Reins · Writer' })).toBeInTheDocument();
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toHaveAccessibleName('Reins · Writer');
    expect(heading.querySelector('[data-term-hint]')).toBeNull();
    const icon = screen.getByRole('button', { name: 'About Reins' });
    expect(icon).toHaveAccessibleDescription(messages.Terms.reins.meaning);
    expect(icon).toHaveAttribute('data-term-hint', 'reins');
    // Directly after the title, on a line of their own that does not wrap.
    expect(heading.nextElementSibling).toBe(icon);
    expect(heading.parentElement).toHaveClass('flex-nowrap');
    // The name is said once; the verbs keep their plain words.
    expect(container.textContent?.match(/Reins/g)).toHaveLength(1);
    expect(screen.getByLabelText(messages.Reins.instruction)).toBeInTheDocument();
  });

  // features/term-hints.md: a title that runs to two lines keeps its icon on the first line, at
  // the height it has on one line. The row sets the heading's line height, and the icon is
  // centred on that one line from the row's top, not on the whole title.
  it.each([false, true])(
    'keeps the icon on the first line of a long title (compact %s)',
    (compact) => {
      const long = 'Implementation reviewer for the release candidate branch';
      render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ReinsPanel
            session={fakeSession()}
            target={{ executionId: 'exec_writer', nodeLabel: long, finished: false }}
            compact={compact}
          />
        </IntlProvider>,
      );
      const heading = screen.getByRole('heading', { level: 2 });
      const icon = screen.getByRole('button', { name: 'About Reins' });
      expect(heading.nextElementSibling).toBe(icon);
      const row = heading.parentElement as HTMLElement;
      expect(row).toHaveClass('items-start', 'text-subtitle');
      expect(row).not.toHaveClass('items-center');
      expect(icon).toHaveClass('my-[calc((1lh-1.5rem)/2)]');
      expect(icon).not.toHaveClass('-my-1');
    },
  );

  it('puts the delivery and scope chips after the icon in the compact form', () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={fakeSession()}
          target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
          compact
        />
      </IntlProvider>,
    );
    const icon = screen.getByRole('button', { name: 'About Reins' });
    const chips = [...document.querySelectorAll('[data-reins-chip]')];
    expect(chips).toHaveLength(2);
    for (const chip of chips)
      expect(icon.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('titles the area Reins alone when nothing is chosen yet, with its icon', () => {
    const { container } = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel session={fakeSession()} target={null} />
      </IntlProvider>,
    );
    expect(screen.getByRole('region', { name: 'Reins' })).toBeInTheDocument();
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading).toHaveAccessibleName('Reins');
    expect(heading.nextElementSibling).toBe(screen.getByRole('button', { name: 'About Reins' }));
    expect(container.textContent?.match(/Reins/g)).toHaveLength(1);
  });

  it('keeps the instruction field the control the run page focuses on opening the area', () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel
          session={fakeSession()}
          target={{ executionId: 'exec_writer', nodeLabel: 'Writer', finished: false }}
          compact
        />
      </IntlProvider>,
    );
    // RunPage focuses the area's first enabled field: the instruction, never the icon.
    const pane = screen.getByRole('region', { name: 'Reins · Writer' });
    expect(pane.querySelector('textarea:not([disabled])')).toBe(
      screen.getByLabelText(messages.Reins.instruction),
    );
  });

  it('explains what to do when there is nothing to steer', () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ReinsPanel session={fakeSession()} target={null} />
      </IntlProvider>,
    );
    expect(
      screen.getByText('Start a run and choose an execution to give an instruction.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Instruction')).not.toBeInTheDocument();
  });

  it('keeps undelivered instructions visible after the execution finishes', () => {
    const session = fakeSession();
    session.setState({
      projection: {
        directiveOrder: ['dir_0001'],
        directives: {
          dir_0001: {
            directiveId: 'dir_0001',
            targetExecutionId: 'exec_0002',
            text: 'Primary sources only.',
            status: 'expired',
          },
        },
      } as never,
    });
    renderPanel(session, { executionId: 'exec_0002', nodeLabel: 'Writer', finished: true });
    expect(screen.getByText('Primary sources only.')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.queryByLabelText('Instruction')).not.toBeInTheDocument();
    expect(
      screen.getByText('This execution has finished. New instructions can no longer be delivered.'),
    ).toBeInTheDocument();
  });
});

function parkedSession(status: string, sendCommand: unknown) {
  const session = fakeSession();
  session.setState({
    sendCommand,
    receipts: {
      cmd_cancel: {
        commandId: 'cmd_cancel',
        runId: 'run_0001',
        status: 'applied',
        commandType: 'cancel',
        acceptedSeq: 12,
        target: 'execution:exec_0002',
        requestedBoundary: 'safe_boundary',
        relatedEventIds: [],
      },
    },
    projection: {
      status,
      controlRevision: 4,
      executionOrder: ['exec_parent', 'exec_0002'],
      directiveOrder: [],
      directives: {},
      tasks: {
        task_2: { taskId: 'task_2', status: 'blocked', activeExecutionId: null, attemptCount: 1 },
      },
      executions: {
        exec_0002: {
          executionId: 'exec_0002',
          taskId: 'task_2',
          nodeId: 'writer',
          status: 'cancelled',
          attemptNo: 1,
          parentExecutionId: 'exec_parent',
        },
        exec_parent: {
          executionId: 'exec_parent',
          status: 'waiting_children',
          waitingOn: { targetIds: ['exec_0002'] },
        },
      },
    } as never,
  } as never);
  return session;
}

it('restarts a cancelled task from Reins at once, with no instruction, under a name that says so; the applied cancel leaves no receipt and nothing says instructions are over', async () => {
  const sendCommand = vi.fn(async () => ({ status: 'applied' }) as never);
  renderPanel(parkedSession('awaiting_user', sendCommand), {
    executionId: 'exec_0002',
    nodeLabel: 'Writer',
    finished: true,
  });
  expect(screen.queryByTestId('receipt-cmd_cancel')).toBeNull();
  expect(screen.queryByText(messages.Reins.receipts)).toBeNull();
  expect(screen.queryByText(messages.Reins.finished)).toBeNull();
  expect(screen.queryByText(messages.Reins.deliveryValue)).toBeNull();
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: messages.Reins.restart })).toBeNull();
  const restart = screen.getByRole('button', { name: messages.Reins.restartPlain });
  expect(restart).toBeEnabled();
  await userEvent.click(restart);
  expect(sendCommand).toHaveBeenCalledTimes(1);
  expect(sendCommand).toHaveBeenCalledWith({
    type: 'restart_task',
    expectedControlRevision: 4,
    payload: { taskId: 'task_2', previousExecutionId: 'exec_0002' },
  });
});

it.each(['awaiting_user', 'paused', 'pausing'])(
  'names the restart by its instruction and honors %s before restarting the latest cancelled attempt',
  async (status) => {
    const sendCommand = vi.fn(async () => ({ status: 'applied' }) as never);
    renderPanel(parkedSession(status, sendCommand), {
      executionId: 'exec_0002',
      nodeLabel: 'Writer',
      finished: true,
    });
    await userEvent.type(
      screen.getByLabelText('Instruction for the new attempt'),
      'Try again with sources',
    );
    const restart = screen.getByRole('button', { name: messages.Reins.restartDirected });
    if (status !== 'awaiting_user') {
      expect(restart).toBeDisabled();
      expect(screen.getByText('Resume the run before restarting this task.')).toBeVisible();
      expect(sendCommand).not.toHaveBeenCalled();
      return;
    }
    await userEvent.click(restart);
    expect(sendCommand).toHaveBeenCalledWith({
      type: 'restart_task',
      expectedControlRevision: 4,
      payload: {
        taskId: 'task_2',
        previousExecutionId: 'exec_0002',
        instruction: 'Try again with sources',
      },
    });
  },
);

it('cancels one execution at once, with no confirmation, and sends one command while its answer is awaited', async () => {
  const session = fakeSession();
  let answer: (receipt: never) => void = () => undefined;
  const sendCommand = vi.fn(
    () =>
      new Promise<never>((resolve) => {
        answer = resolve;
      }),
  );
  session.setState({
    sendCommand,
    projection: {
      ...emptyProjection('run_0001'),
      status: 'running',
      tasks: { task_1: { taskId: 'task_1', label: 'Sources for part 1' } },
      executions: { exec_0002: { executionId: 'exec_0002', status: 'active', taskId: 'task_1' } },
    } as never,
  });
  renderPanel(session);
  const cancel = screen.getByRole('button', { name: 'Cancel: Writer · Sources for part 1' });
  fireEvent.click(cancel);
  fireEvent.click(cancel);
  expect(sendCommand).toHaveBeenCalledTimes(1);
  expect(sendCommand).toHaveBeenCalledWith({
    type: 'cancel',
    payload: {
      scope: { kind: 'execution', executionId: 'exec_0002' },
      reason: 'User cancelled the selected execution',
    },
  });
  expect(screen.queryByRole('button', { name: /confirm/i })).toBeNull();
  expect(cancel).toBeDisabled();
  await act(async () => answer({ status: 'rejected' } as never));
  expect(cancel).toBeEnabled();
});

it('offers no cancel for an execution that is already being cancelled or has ended', () => {
  const session = fakeSession();
  const withStatus = (status: string) => ({
    ...emptyProjection('run_0001'),
    status: 'running' as const,
    executions: { exec_0002: { executionId: 'exec_0002', status, taskId: 'task_1' } } as never,
  });
  session.setState({ projection: withStatus('cancelling') });
  renderPanel(session);
  expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull();
  act(() => session.setState({ projection: withStatus('cancelled') }));
  expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull();
});

function ChosenReins({ session, chosen }: { session: RunSessionStore; chosen: string }) {
  return <ReinsPanel session={session} target={useSteerTarget(session, chosen)} compact />;
}

it('follows the task to its new attempt after a restart sent from Reins: the heading names that attempt, the instruction field takes the focus and nothing says the execution has finished', async () => {
  const sendCommand = vi.fn(async () => ({ status: 'applied' }) as never);
  const session = parkedSession('awaiting_user', sendCommand);
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ChosenReins session={session} chosen="exec_0002" />
    </IntlProvider>,
  );
  expect(screen.getByText('Agent execution 2')).toBeVisible();
  await userEvent.type(screen.getByLabelText(messages.Reins.restartInstruction), 'Use sources');
  await userEvent.click(screen.getByRole('button', { name: messages.Reins.restartDirected }));
  expect(sendCommand).toHaveBeenCalledTimes(1);
  const parked = session.getState().projection as never as {
    executionOrder: string[];
    tasks: Record<string, object>;
    executions: Record<string, object>;
  };
  act(() =>
    session.setState({
      projection: {
        ...parked,
        status: 'running',
        executionOrder: [...parked.executionOrder, 'exec_0003'],
        tasks: {
          task_2: {
            taskId: 'task_2',
            status: 'running',
            activeExecutionId: 'exec_0003',
            attemptCount: 2,
          },
        },
        executions: {
          ...parked.executions,
          exec_0003: {
            executionId: 'exec_0003',
            taskId: 'task_2',
            nodeId: 'writer',
            status: 'active',
            attemptNo: 2,
            parentExecutionId: 'exec_parent',
          },
          exec_parent: {
            executionId: 'exec_parent',
            status: 'waiting_children',
            waitingOn: { targetIds: ['exec_0003'] },
          },
        },
      } as never,
    }),
  );
  expect(screen.getByText('Agent execution 3 · Attempt 2')).toBeVisible();
  expect(screen.queryByText('Agent execution 2')).toBeNull();
  expect(screen.queryByText(messages.Reins.finished)).toBeNull();
  expect(screen.queryByLabelText(messages.Reins.restartInstruction)).toBeNull();
  const field = screen.getByRole('textbox', { name: messages.Reins.instruction });
  expect(field).toHaveValue('');
  expect(field).toHaveFocus();
  expect(screen.getByRole('button', { name: /^Cancel: / })).toBeEnabled();
});

import { emptyProjection, type RunProjection } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import { render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { RunView } from '../src/components/RunView.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { sessionStore } from '../src/stories/fixtures.tsx';

const execution = (
  executionId: string,
  nodeId: string,
  extra: Partial<RunProjection['executions'][string]> = {},
): RunProjection['executions'][string] => ({
  executionId,
  name: nodeId,
  purpose: extra.parentExecutionId ? 'inspect' : 'main',
  taskId: `task_${executionId}`,
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,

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

/** Two Loop rounds of the writer, and a researcher waiting for its two helpers. */
function projection(): RunProjection {
  const base = emptyProjection('run_view');
  const executions = {
    exec_w1: execution('exec_w1', 'writer', { status: 'failed' }),
    exec_w2: execution('exec_w2', 'writer', {
      attemptNo: 2,
      taskId: 'task_exec_w1',
      previousExecutionId: 'exec_w1',
      status: 'active',
    }),
    exec_r: execution('exec_r', 'research', {
      status: 'waiting_children',
      waitingOn: {
        kind: 'children',
        targetIds: ['exec_h1', 'exec_h2'],
        reasonCode: 'awaiting_delegated_tasks',
        since: '2026-10-15T00:00:00.000Z',
        deadline: null,
        required: true,
      },
    }),
    exec_h1: execution('exec_h1', 'research', { parentExecutionId: 'exec_r', depth: 1 }),
    exec_h2: execution('exec_h2', 'research', {
      parentExecutionId: 'exec_r',
      depth: 1,
      status: 'active',
    }),
  };
  return {
    ...base,
    status: 'running',
    executions,
    executionOrder: ['exec_w1', 'exec_w2', 'exec_r', 'exec_h1', 'exec_h2'],
    tasks: {
      [executions.exec_h1.taskId]: {
        ...({ taskId: executions.exec_h1.taskId } as RunProjection['tasks'][string]),
        label: 'Find sources',
      },
    },
    round: 2,
  };
}

function helpers(
  status: Partial<Record<'exec_h1' | 'exec_h2', RunProjection['executions'][string]['status']>>,
): RunProjection {
  const base = projection();
  const executions = { ...base.executions };
  for (const [id, next] of Object.entries(status)) {
    const execution = executions[id];
    if (execution) executions[id] = { ...execution, status: next };
  }
  return { ...base, executions };
}

function renderView(shown: RunProjection = projection()) {
  const session = sessionStore({
    runId: 'run_view',
    snapshot: runSnapshot(),
    projection: shown,
  });
  return render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunView session={session} onInspect={vi.fn()} />
    </IntlProvider>,
  );
}

describe('RunView execution tree', () => {
  it('identifies the request round and each attempt without hiding previous executions', () => {
    renderView();
    expect(screen.getByTestId('execution-exec_w2')).toHaveTextContent('Round 2');
    expect(screen.getByTestId('execution-exec_w2')).toHaveTextContent('Attempt 2');
    expect(screen.getByTestId('execution-exec_w1')).toHaveTextContent('Round 2');
    expect(screen.getByTestId('execution-exec_w1')).not.toHaveTextContent('Attempt 2');
  });

  it('names what a waiting execution waits for, linking the real children', () => {
    renderView(helpers({ exec_h1: 'active' }));
    const parent = screen.getByTestId('execution-exec_r');
    const reason = within(parent).getByTestId('waiting-on');
    expect(reason).toHaveTextContent('Waiting for 2 delegated tasks');
    const links = within(reason).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '#execution-exec_h1',
      '#execution-exec_h2',
    ]);
    // A task's name, else the role's: the ID stays as the link's title.
    expect(links.map((a) => a.textContent)).toEqual(['Find sources', 'research']);
    expect(links.map((a) => a.getAttribute('title'))).toEqual(['exec_h1', 'exec_h2']);
    // Each link points at a row that exists, nested under the waiting parent.
    for (const link of links) {
      const target = document.getElementById(link.getAttribute('href')?.slice(1) ?? '');
      expect(target).not.toBeNull();
      expect(parent.closest('li')?.contains(target)).toBe(true);
    }
  });

  it('names the tool an approval is waited for, never the approval’s id', () => {
    const base = projection();
    const waiting = (approvalId: string) => ({
      ...(base.executions.exec_r as RunProjection['executions'][string]),
      status: 'waiting_approval' as const,
      waitingOn: {
        kind: 'approval' as const,
        targetIds: [approvalId],
        reasonCode: 'approval_requested',
        since: '2026-10-18T00:00:00.000Z',
        deadline: null,
        required: true,
      },
    });
    const { unmount } = renderView({
      ...base,
      executions: { ...base.executions, exec_r: waiting('appr_tool') },
      toolCalls: {
        call_1: { toolCallId: 'call_1', executionId: 'exec_r', name: 'run_command' },
      } as never,
      approvals: {
        appr_tool: { approvalId: 'appr_tool', tool: { toolCallId: 'call_1' } },
      } as never,
    });
    const reason = within(screen.getByTestId('execution-exec_r')).getByTestId('waiting-on');
    expect(reason.textContent).toBe(
      `${messages.Run.waiting.approval}: ${messages.Turn.tool.run_command}`,
    );
    unmount();
    renderView({
      ...base,
      executions: { ...base.executions, exec_r: waiting('appr_output') },
      approvals: { appr_output: { approvalId: 'appr_output' } } as never,
    });
    expect(
      within(screen.getByTestId('execution-exec_r')).getByTestId('waiting-on').textContent,
    ).toBe(messages.Run.waiting.approval);
  });

  it('counts only the delegated tasks still open, and says no wait once all have ended', () => {
    const { unmount } = renderView();
    const reason = within(screen.getByTestId('execution-exec_r')).getByTestId('waiting-on');
    expect(reason).toHaveTextContent('Waiting for 1 delegated task: research');
    expect(within(reason).getAllByRole('link')).toHaveLength(1);
    unmount();
    renderView(helpers({ exec_h1: 'cancelled', exec_h2: 'succeeded' }));
    expect(within(screen.getByTestId('execution-exec_r')).queryByTestId('waiting-on')).toBeNull();
    expect(screen.getByTestId('execution-exec_r')).not.toHaveTextContent('delegated task');
  });

  it('shows what an active execution is writing while its request streams', () => {
    const p = projection();
    const active = p.executions.exec_w2;
    if (!active) throw new Error('fixture');
    active.modelCallIds = ['call_live'];
    p.modelCalls.call_live = {
      modelCallId: 'call_live',
      executionId: 'exec_w2',
      contextSnapshotId: 'ctx',
      profile: 'model-a',
      configRevision: 0,
      directiveIds: [],
      inputArtifactVersionIds: [],
      finished: false,
      rawUsage: null,
      usage: null,
      certainty: null,
    };
    const session = sessionStore({
      runId: 'run_view',
      snapshot: runSnapshot(),
      projection: p,
      streams: { call_live: { text: 'Partial answer', next: 1, broken: false } },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunView session={session} onInspect={vi.fn()} />
      </IntlProvider>,
    );
    expect(
      within(screen.getByTestId('execution-exec_w2')).getByTestId('live-text'),
    ).toHaveTextContent('Partial answer');
    expect(within(screen.getByTestId('execution-exec_w1')).queryByTestId('live-text')).toBeNull();
  });

  it('exposes the run status for people and tests', () => {
    renderView();
    expect(screen.getByTestId('run-status')).toHaveTextContent('Working');
  });

  // workbench.md: a state name shows once on a screen. The header badge says the run's state;
  // the tree's root card does not say it again, and each execution row says its own.
  it('says the run’s state once, in the header, and each execution’s state on its row', () => {
    const { container } = renderView();
    const said = container.querySelectorAll('[data-presence-label="run:run_view"]');
    expect(said).toHaveLength(1);
    expect(screen.getByTestId('run-status').contains(said[0] as Node)).toBe(true);
    const rootCard = container.querySelector('li [data-depth="0"]');
    expect(rootCard).not.toBeNull();
    expect(rootCard?.textContent).not.toContain(messages.Presence.state.working);
    for (const row of container.querySelectorAll('[data-execution-id]')) {
      const id = row.getAttribute('data-execution-id');
      expect(row.querySelectorAll(`[data-presence-label="execution:${id}"]`)).toHaveLength(1);
    }
  });

  it('a run a rejection is stopping says the person rejected, not that they asked to cancel', () => {
    const snapshot = runSnapshot();
    const reasonOf = (statusReason: string) => {
      const session = sessionStore({
        runId: 'run_view',
        snapshot,
        projection: { ...projection(), status: 'cancelling', statusReason },
      });
      const view = render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunView session={session} onInspect={vi.fn()} />
        </IntlProvider>,
      );
      const text = view.container.textContent ?? '';
      view.unmount();
      return text;
    };
    const rejected = reasonOf('rejected: writer');
    expect(rejected).toContain(messages.RunReasons.rejected.replace('{node}', 'writer'));
    expect(rejected).not.toContain(messages.RunReasons.cancel_requested);
    // The person's own cancel still says so.
    expect(reasonOf('cancel_requested')).toContain(messages.RunReasons.cancel_requested);
  });
});

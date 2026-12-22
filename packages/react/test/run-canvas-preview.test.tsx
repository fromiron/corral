import type { ExternalAgentDetail } from '@corral/contracts';
import type { ExecutionView } from '@corral/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps, ComponentType, ReactNode } from 'react';
import { useState } from 'react';
import { IntlProvider } from 'use-intl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { RunCanvas } from '../src/components/RunCanvas.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { RunDisplayProvider } from '../src/run/display.tsx';
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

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

function execution(id: string, nodeId: string): ExecutionView {
  return {
    executionId: id,
    name: nodeId,
    taskId: nodeId,
    purpose: 'main',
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
  };
}

type PreviewControls = { close: () => void; trigger: HTMLElement | null };
const PreviewCanvas = RunCanvas as ComponentType<
  ComponentProps<typeof RunCanvas> & {
    renderNodePreview: (id: string, controls: PreviewControls) => ReactNode;
  }
>;

function setup() {
  const projection = projectionWith({
    executions: { writer: execution('writer', 'write'), reviewer: execution('reviewer', 'review') },
    executionOrder: ['writer', 'reviewer'],
  });
  const session = sessionStore({ runId: 'run_preview', projection });
  const onSelect = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState<string | null>(null);
    return (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <PreviewCanvas
          session={session}
          selectedNodeId={selected}
          onSelectNode={(id) => {
            setSelected(id);
            onSelect(id);
          }}
          renderNodePreview={(id, { close }) => (
            <div>
              <p>Preview {id}</p>
              <button type="button" onClick={close}>
                Close preview
              </button>
            </div>
          )}
        />
      </IntlProvider>
    );
  }
  render(<Harness />);
  const button = (nodeId: string) => {
    const node = document.querySelector<HTMLElement>(`[data-agent-id="${nodeId}"] button`);
    if (!node) throw new Error(`Missing ${nodeId} button`);
    return node;
  };
  return { button, onSelect };
}

it('opens one quick view at a time and moves it to the next selected agent', async () => {
  const { button, onSelect } = setup();
  await act(async () => fireEvent.click(button('write')));
  expect(await screen.findByText('Preview write')).toBeInTheDocument();
  expect(button('write')).toHaveAttribute('aria-pressed', 'true');
  await act(async () => fireEvent.click(button('review')));
  expect(await screen.findByText('Preview review')).toBeInTheDocument();
  expect(screen.queryByText('Preview write')).not.toBeInTheDocument();
  expect(button('review')).toHaveAttribute('aria-pressed', 'true');
  expect(onSelect.mock.calls.map((args) => args[0])).toEqual(['write', 'review']);
});

it('closes on Escape, restores focus to the node, and keeps its selection', async () => {
  const { button } = setup();
  const writer = button('write');
  writer.focus();
  await act(async () => fireEvent.click(writer));
  expect(await screen.findByText('Preview write')).toBeInTheDocument();
  await act(async () => fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' }));
  await waitFor(() => expect(screen.queryByText('Preview write')).not.toBeInTheDocument());
  await waitFor(() => expect(writer).toHaveFocus());
  expect(writer).toHaveAttribute('aria-pressed', 'true');
});

it('closes on an outside click without clearing the selected node', async () => {
  const { button } = setup();
  const writer = button('write');
  const outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.append(outside);
  try {
    await act(async () => fireEvent.click(writer));
    expect(await screen.findByText('Preview write')).toBeInTheDocument();
    await act(async () => {
      fireEvent.pointerDown(outside);
      fireEvent.pointerUp(outside);
      fireEvent.click(outside);
    });
    await waitFor(() => expect(screen.queryByText('Preview write')).not.toBeInTheDocument());
    expect(writer).toHaveAttribute('aria-pressed', 'true');
  } finally {
    outside.remove();
  }
});

function reportedPreview(
  loadExternalAgentDetail?: ComponentProps<typeof RunCanvas>['loadExternalAgentDetail'],
  display: 'map' | 'list' = 'map',
) {
  const lead = execution('lead', 'main');
  lead.reportedAgents = {
    1: { kind: 'agent', agent: 1, parent: 0, origin: 'agent', state: 'completed' },
    2: { kind: 'agent', agent: 2, parent: 1, origin: 'skill', state: 'completed' },
    3: { kind: 'agent', agent: 3, parent: 0, origin: 'agent', state: 'completed' },
  };
  lead.reportedMessages = {
    '2>3': { source: 2, target: 3, count: 2 },
    '3>2': { source: 3, target: 2, count: 1 },
    '1>2': { source: 1, target: 2, count: 4 },
  };
  const session = sessionStore({
    runId: 'run_private',
    projection: projectionWith({
      executions: { lead },
      executionOrder: ['lead'],
    }),
  });
  const view = (past: boolean) => (
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RunDisplayProvider snapshot={past ? session.getState() : null}>
        <RunCanvas
          session={session}
          display={display}
          selectedNodeId={null}
          onSelectNode={() => {}}
          renderNodePreview={() => null}
          {...(loadExternalAgentDetail ? { loadExternalAgentDetail } : {})}
        />
      </RunDisplayProvider>
    </IntlProvider>
  );
  const { rerender } = render(view(false));
  const open = async (n: number) => {
    const attr = display === 'map' ? 'data-agent-id' : 'data-agent-row';
    const button = document.querySelector<HTMLElement>(`[${attr}="acp:lead:${n}"] button`);
    if (!button) throw new Error('No reported node');
    await act(async () => fireEvent.click(button));
    return screen.findByRole('dialog');
  };
  return { open, session, showPast: () => rerender(view(true)) };
}

const detail: ExternalAgentDetail = {
  authority: 'driver_reported',
  task: { text: 'Check release', truncated: false },
  reply: { text: 'Looks good', truncated: true },
  tools: {
    items: [
      { kind: 'read', status: 'completed' },
      { kind: 'edit', status: 'unknown' },
    ],
    truncated: true,
  },
};

it('loads private child evidence only on open and shows provider reports without controls', async () => {
  const load = vi.fn(async () => detail);
  const { open } = reportedPreview(load);
  expect(load).not.toHaveBeenCalled();
  const dialog = await open(1);
  expect(load).toHaveBeenCalledExactlyOnceWith('run_private', 'lead', 1);
  expect(dialog).toHaveTextContent('Reported by the external agent');
  expect(dialog).toHaveTextContent('Check release');
  expect(dialog).toHaveTextContent('Looks good');
  expect(
    within(dialog)
      .getAllByRole('term')
      .map((term) => term.textContent),
  ).toEqual(['Task', 'Tool activity', 'Latest reply']);
  expect(within(dialog).getByText('Read').closest('li')).toHaveTextContent('Completed');
  expect(within(dialog).getByText('Edit').closest('li')).toHaveTextContent('Status not reported');
  expect(dialog.textContent?.match(/Truncated/g)).toHaveLength(2);
  expect(dialog.querySelectorAll('button')).toHaveLength(1);
  expect(dialog.querySelector('textarea,input')).toBeNull();
});

it('shows lineage separately and groups both message directions once per peer', async () => {
  const { open } = reportedPreview();
  const parent = await open(1);
  expect(parent).toHaveTextContent('Started Skill 2');
  const child = await open(2);
  expect(child).toHaveTextContent('Created by Agent 1');
  const peers = within(child).getByRole('table', { name: 'Messages' });
  expect(within(peers).getAllByRole('row')).toHaveLength(2);
  expect(
    within(peers).getByRole('row', { name: 'Agent 3 2 messages sent 1 message received' }),
  ).toBeVisible();
  expect(within(peers).getByRole('row', { name: 'Agent 1 4 messages received' })).toBeVisible();
  expect(peers).not.toHaveTextContent('Skill 2');
});

it('keeps the list preview attached to its visible trigger and restores focus on Escape', async () => {
  const { open } = reportedPreview(async () => detail, 'list');
  const row = screen.getByRole('button', { name: 'Agent 1' });
  row.focus();
  const dialog = await open(1);
  expect(row).toHaveAttribute('aria-controls', dialog.id);
  expect(document.querySelectorAll(`[aria-controls="${dialog.id}"]`)).toHaveLength(1);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' }));
  await waitFor(() => expect(row).toHaveFocus());
});

it('hides loaded child details when switching to a historical graph', async () => {
  const load = vi.fn(async () => detail);
  const { open, showPast } = reportedPreview(load);
  expect(await open(1)).toHaveTextContent('Looks good');
  showPast();
  expect(screen.queryByText('Looks good')).toBeNull();
});

it('never requests future child details in a historical graph', async () => {
  const load = vi.fn(async () => detail);
  const { open, showPast } = reportedPreview(load);
  showPast();
  const historical = await open(2);
  expect(historical).toHaveTextContent('Reported by the external agent');
  expect(load).not.toHaveBeenCalled();
  expect(historical).not.toHaveTextContent('Check release');
});

it('ignores stale private child evidence on a switch, close or run change', async () => {
  function deferred() {
    let resolve!: (value: ExternalAgentDetail) => void;
    const promise = new Promise<ExternalAgentDetail>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const first = deferred();
  const third = deferred();
  const last = deferred();
  const load = vi
    .fn<() => Promise<ExternalAgentDetail | null>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({
      ...detail,
      task: null,
      reply: null,
      tools: { items: [], truncated: false },
    })
    .mockReturnValueOnce(third.promise)
    .mockReturnValueOnce(last.promise);
  const { open, session } = reportedPreview(load);
  await open(1);
  const second = await open(2);
  await act(async () => first.resolve(detail));
  expect(within(second).getAllByText('Not reported')).toHaveLength(3);
  expect(second).not.toHaveTextContent('Check release');
  await open(1);
  await act(async () => fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await open(1);
  await act(async () => third.resolve(detail));
  expect(screen.queryByText('Check release')).toBeNull();
  await act(async () => session.setState({ runId: 'different' }));
  await act(async () => last.resolve(detail));
  expect(screen.queryByText('Check release')).toBeNull();
});

it('keeps a metadata-only preview for missing evidence and distinguishes a failed read', async () => {
  const load = vi
    .fn<() => Promise<ExternalAgentDetail | null>>()
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('private error'));
  const { open } = reportedPreview(load);
  const first = await open(1);
  expect(first).toHaveTextContent('Reported by the external agent');
  expect(first).not.toHaveTextContent(/not reported|unavailable/i);
  const second = await open(2);
  expect(second).toHaveTextContent('Details unavailable');
  expect(second).not.toHaveTextContent('private error');
});

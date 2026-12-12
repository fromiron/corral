import { emptyProjection } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { RunActions } from '../src/components/RunActions.tsx';
import { RunView } from '../src/components/RunView.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';

function renderRun(steps: string[] = ['writer']) {
  const sendCommand = vi.fn(async () => ({ status: 'queued' }) as never);
  const session = createRunSession({} as never);
  session.setState({
    runId: 'run_controls',
    definition: linearCorral(steps),
    projection: { ...emptyProjection('run_controls'), status: 'running' },
    sendCommand,
  });
  render(
    <IntlProvider locale="en" messages={messages}>
      <RunView session={session} onSteer={vi.fn()} />
    </IntlProvider>,
  );
  return { session, sendCommand };
}

/**
 * The stop control and the confirmation's own button carry the same name. The confirmation is
 * the popover's dialog of that name, or the block holding the line saying nothing was sent yet.
 */
function confirmation() {
  const popover = screen.queryByRole('dialog', { name: 'Stop the run' });
  return popover ?? screen.queryByText(/The stop has not been sent/)?.parentElement ?? null;
}
const confirmButton = () =>
  within(confirmation() as HTMLElement).getByRole('button', { name: 'Stop the run' });

describe('run controls', () => {
  it('keeps an unconfirmed command visible and retries its exact ID', () => {
    const { session } = renderRun();
    const retryCommand = vi.fn(async () => ({ status: 'applied' }) as never);
    act(() =>
      session.setState({
        retryCommand,
        unconfirmedCommands: {
          cmd_unknown: {
            error: 'response lost',
            command: {
              schemaVersion: '0.1',
              runId: 'run_controls',
              commandId: 'cmd_unknown',
              type: 'cancel',
              payload: { scope: { kind: 'run' }, reason: 'User cancelled' },
            },
          },
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check receipt and retry safely' }));
    expect(retryCommand).toHaveBeenCalledWith('cmd_unknown');
  });

  it('pauses the whole run through a command without optimistic paused status', () => {
    const { session, sendCommand } = renderRun();
    fireEvent.click(screen.getByRole('button', { name: 'Pause run' }));
    expect(sendCommand).toHaveBeenCalledWith({ type: 'pause', payload: { scope: 'run' } });
    expect(session.getState().projection?.status).toBe('running');
  });
  it('requires an explicit whole-run cancellation confirmation for a Crew flow', () => {
    const { sendCommand } = renderRun(['writer', 'review']);
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }));
    expect(sendCommand).not.toHaveBeenCalled();
    fireEvent.click(confirmButton());
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'User cancelled the run' },
      }),
    );
  });
  it('a cancel confirmation opened for one run never cancels the next run the view follows', () => {
    const sendCommand = vi.fn(async () => ({ status: 'queued' }) as never);
    const session = createRunSession({} as never);
    session.setState({
      runId: 'run_controls',
      projection: { ...emptyProjection('run_controls'), status: 'running' },
      sendCommand,
    });
    // RunActions alone, as a dock or editor shows it: nothing remounts it when the run changes.
    render(
      <IntlProvider locale="en" messages={messages}>
        <RunActions session={session} />
      </IntlProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }));
    act(() =>
      session.setState({
        runId: 'run_next',
        projection: { ...emptyProjection('run_next'), status: 'running' },
      }),
    );
    expect(confirmation()).toBeNull();
    act(() =>
      session.setState({
        runId: 'run_controls',
        projection: { ...emptyProjection('run_controls'), status: 'running' },
      }),
    );
    // Coming back does not revive the earlier confirmation either.
    expect(confirmation()).toBeNull();
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('keeps Pause and Cancel named by their words when a narrow bar shows only their icons', () => {
    const session = createRunSession({} as never);
    session.setState({
      runId: 'run_controls',
      projection: { ...emptyProjection('run_controls'), status: 'running' },
      sendCommand: vi.fn(async () => ({ status: 'queued' }) as never),
    });
    render(
      <IntlProvider locale="en" messages={messages}>
        <RunActions session={session} compact narrowIcons />
      </IntlProvider>,
    );
    for (const name of ['Pause run', 'Stop the run']) {
      const button = screen.getByRole('button', { name });
      // The icon shows and the words leave the layout, not the name.
      expect(button.querySelector('svg')).not.toBeNull();
      expect(button.querySelector('[data-run-action-label]')?.className).toContain('sr-only');
    }
    // Icon-only, Cancel still asks before anything is sent.
    fireEvent.click(screen.getByRole('button', { name: 'Stop the run' }));
    expect(session.getState().sendCommand).not.toHaveBeenCalled();
    fireEvent.click(confirmButton());
    expect(session.getState().sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'cancel' }),
    );
  });

  it('shows Pause and Cancel as words, without icons, where the bar has room', () => {
    const session = createRunSession({} as never);
    session.setState({
      runId: 'run_controls',
      projection: { ...emptyProjection('run_controls'), status: 'running' },
    });
    render(
      <IntlProvider locale="en" messages={messages}>
        <RunActions session={session} compact />
      </IntlProvider>,
    );
    for (const name of ['Pause run', 'Stop the run']) {
      const button = screen.getByRole('button', { name });
      expect(button.querySelector('svg')).toBeNull();
      expect(button.textContent).toBe(name);
    }
  });

  // glossary.md: one name for ending the whole run, on its control and on the confirmation's
  // button; Cancel stays the name for ending one execution.
  it.each([
    ['en', messages, 'Stop the run', 'Keep running'],
    ['ko', ko, '실행 중지', '계속 실행'],
  ] as const)(
    'names the whole-run stop and its confirmation alike in %s',
    (locale, catalogue, stop, keep) => {
      const session = createRunSession({} as never);
      session.setState({
        runId: 'run_controls',
        projection: { ...emptyProjection('run_controls'), status: 'running' },
        sendCommand: vi.fn(async () => ({ status: 'queued' }) as never),
      });
      render(
        <IntlProvider locale={locale} messages={catalogue}>
          <RunActions session={session} />
        </IntlProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: stop }));
      const box = screen.getByRole('status').parentElement as HTMLElement;
      expect(
        within(box)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual([keep, stop]);
      expect(session.getState().sendCommand).not.toHaveBeenCalled();
    },
  );
});

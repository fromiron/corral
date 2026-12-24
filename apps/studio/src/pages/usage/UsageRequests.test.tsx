// @vitest-environment jsdom
import type { ModelsApi } from '@corral/client';
import type { ModelAttempt } from '@corral/contracts';
import { act, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { UsageRequests } from './UsageRequests.tsx';

afterEach(() => vi.unstubAllGlobals());

function row(
  id: string,
  patch: {
    provider?: string;
    modelId?: string;
    startedAt?: string;
    input?: number | null;
    output?: number | null;
    cache?: number | null;
    costStatus?: ModelAttempt['usage']['costStatus'];
    costUsd?: number | null;
    reasoning?: number | null;
    cacheWrite?: number | null;
  } = {},
): ModelAttempt {
  return {
    version: 2,
    attemptId: id,
    intent: { requestId: id, purpose: 'draft', revision: 0, owner: { kind: 'draft', id } },
    provider: patch.provider ?? 'fixture',
    modelId: patch.modelId ?? 'fixture',
    status: 'completed',
    startedAt: patch.startedAt ?? '2026-10-24T00:00:00Z',
    endedAt: '2026-10-24T00:00:01Z',
    payloadHash: null,
    payloadBytes: null,
    firstEventAt: null,
    failure: null,
    usage: {
      version: 2,
      inputTokens: patch.input === undefined ? null : patch.input,
      outputTokens: patch.output === undefined ? 0 : patch.output,
      reasoningTokens: patch.reasoning === undefined ? null : patch.reasoning,
      cacheReadTokens: patch.cache === undefined ? null : patch.cache,
      cacheWriteTokens: patch.cacheWrite === undefined ? null : patch.cacheWrite,
      source: 'reported',
      costStatus: patch.costStatus ?? 'reported',
      costUsd: patch.costUsd === undefined ? 0 : patch.costUsd,
    },
  };
}

const modelsWith = (requests: unknown) => ({ requests }) as unknown as ModelsApi;

async function mount(node: ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (next: ReactNode) => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          {next}
        </IntlProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
  };
  await render(node);
  return {
    container,
    render,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function button(container: HTMLElement, text: string) {
  return [...container.querySelectorAll('button')].find((item) => item.textContent === text);
}

async function press(container: HTMLElement, text: string) {
  const found = button(container, text);
  if (!found) throw new Error(`missing button: ${text}`);
  await act(async () => {
    found.click();
  });
}

it('loads the first bounded page when shown and keeps subscription, unknown and reported zero apart', async () => {
  const requests = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        row('subscription', { costStatus: 'subscription', costUsd: null }),
        row('unknown', { costStatus: 'unknown', costUsd: null }),
        row('zero', { costStatus: 'reported', costUsd: 0 }),
      ],
      nextCursor: 1,
    })
    .mockRejectedValueOnce(new Error('offline'));
  const view = await mount(<UsageRequests models={modelsWith(requests)} />);
  try {
    expect(requests).toHaveBeenCalledTimes(1);
    expect(requests).toHaveBeenCalledWith({ limit: 50 }, expect.any(AbortSignal));
    expect(view.container.textContent).toContain('Subscription');
    expect(view.container.textContent).toContain('Unknown');
    expect(view.container.textContent).toContain('Reported $0.00');
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(3);
    await press(view.container, 'Load older requests');
    expect(requests).toHaveBeenLastCalledWith({ before: 1, limit: 50 }, expect.any(AbortSignal));
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Could not load');
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(3);
  } finally {
    await view.unmount();
  }
});

it('adds older pages below and shows an unknown token count as unknown, not zero', async () => {
  const requests = vi
    .fn()
    .mockResolvedValueOnce({
      items: [row('a', { modelId: 'one', input: 10, output: null, cache: 0 })],
      nextCursor: 7,
    })
    .mockResolvedValueOnce({
      items: [row('d', { modelId: 'two', input: 0, costStatus: 'estimated', costUsd: 0 })],
      nextCursor: null,
    });
  const view = await mount(<UsageRequests models={modelsWith(requests)} />);
  try {
    const cells = () =>
      [...view.container.querySelectorAll('tbody tr')].map((line) =>
        [...line.querySelectorAll('td')].slice(2).map((cell) => cell.textContent),
      );
    expect(cells()).toEqual([['10', 'Unknown', '0', 'Reported $0.00']]);
    await press(view.container, 'Load older requests');
    expect(requests).toHaveBeenLastCalledWith({ before: 7, limit: 50 }, expect.any(AbortSignal));
    expect(cells()).toEqual([
      ['10', 'Unknown', '0', 'Reported $0.00'],
      ['0', '0', 'Unknown', 'Estimated $0.00'],
    ]);
    expect(button(view.container, 'Load older requests')).toBeUndefined();
  } finally {
    await view.unmount();
  }
});

it('still shows the first page when it mounts under StrictMode', async () => {
  const requests = vi.fn().mockResolvedValue({ items: [row('first')], nextCursor: null });
  const models = modelsWith(requests);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    // StrictMode must wrap the root (as main.tsx does) for React to replay mount effects.
    await act(async () => {
      root.render(
        <StrictMode>
          <IntlProvider locale="en" messages={messages} timeZone="UTC">
            <UsageRequests models={models} />
          </IntlProvider>
        </StrictMode>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    // The replayed cleanup aborts the first read; the replayed effect reads again.
    const signals = requests.mock.calls.map(([, signal]) => signal as AbortSignal);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

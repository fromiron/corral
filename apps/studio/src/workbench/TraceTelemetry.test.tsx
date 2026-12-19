// @vitest-environment jsdom
import { emptyProjection, type RunProjection } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { TraceContext, TraceUsage } from './TraceTelemetry.tsx';

const snapshot = runSnapshot();
function render(content: ReactNode) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      {content}
    </IntlProvider>,
  );
  return host;
}
const call = (output: number | null) =>
  ({
    modelCallId: 'request',
    executionId: 'outside',
    contextSnapshotId: 'snapshot',
    profile: 'test',
    configRevision: 0,
    directiveIds: [],
    inputArtifactVersionIds: [],
    finished: true,
    usage:
      output === null
        ? null
        : { inputTokens: 0, cachedInputTokens: 0, outputTokens: output, reasoningTokens: null },
    rawUsage: null,
    certainty: output === null ? 'unknown' : 'reported',
  }) satisfies RunProjection['modelCalls'][string];
function usage(projection: RunProjection) {
  return render(
    <TraceUsage projection={projection} snapshot={snapshot} trace={null} onOpenUsage={() => {}} />,
  );
}

it('names executions but says missing context once instead of drawing repeated empty meters', () => {
  const host = render(
    <TraceContext
      projection={emptyProjection('run')}
      snapshot={snapshot}
      rows={['lead', 'writer'].map((executionId) => ({
        executionId,
        purpose: executionId === 'lead' ? 'main' : 'inspect',
        tokens: null,
        measured: false,
        window: 200000,
      }))}
    />,
  );
  expect(host.querySelectorAll('[data-trace-context]')).toHaveLength(2);
  expect(host.textContent?.match(/Not recorded/g)).toHaveLength(1);
  expect(host.querySelector('[role=progressbar]')).toBeNull();
});

it('uses measured and estimated context only with the recorded per-execution window', () => {
  const host = render(
    <TraceContext
      projection={emptyProjection('run')}
      snapshot={snapshot}
      rows={[
        { executionId: 'lead', purpose: 'main', tokens: 100, measured: false, window: 1000 },
        { executionId: 'writer', purpose: 'inspect', tokens: 0, measured: true, window: null },
      ]}
    />,
  );
  expect(
    host
      .querySelector('[data-trace-context="lead"] [role=progressbar]')
      ?.getAttribute('aria-valuenow'),
  ).toBe('10');
  expect(host.querySelector('[data-trace-context="lead"]')?.textContent).toContain('~100');
  expect(host.querySelector('[data-trace-context="writer"] [role=progressbar]')).toBeNull();
  expect(host.querySelector('[data-trace-context="writer"]')?.textContent).toContain('0 tokens');
});

it('separates prepared input from reported input and excludes it from usage totals', () => {
  const projection = emptyProjection('run');
  projection.modelCalls.request = {
    ...call(9),
    preparedInput: { estimatedInputTokens: 1234, measurement: 'usage-anchor-v2' },
  };
  const host = usage(projection);
  expect(host.querySelector('[data-trace-usage="input"] dd')?.textContent).toBe('0');
  expect(host.querySelector('[data-trace-usage="estimate"] dd')?.textContent).toBe('1,234');
  expect(host.querySelector('strong')?.textContent).toBe('9');
});

it('labels an ACP total and separates cached input without inventing a missing breakdown', () => {
  const p = emptyProjection('run');
  p.usage.outside = {
    usageId: 'outside',
    kind: 'external_acp',
    profileId: 'test',
    attemptNo: 1,
    inputTokens: 26,
    outputTokens: 4,
    totalTokens: 130,
    costMicros: null,
    unobserved: ['model_request_payload', 'provider_cost', 'per_call_permits'],
  };
  const request: RunProjection['modelCalls'][string] = call(4);
  request.usage = {
    inputTokens: 26,
    outputTokens: 4,
    cachedInputTokens: null,
    reasoningTokens: null,
  };
  p.modelCalls.request = request;
  const past = usage(p);
  expect(past.querySelector('strong')?.textContent).toBe('130');
  expect(past.querySelector('[data-trace-usage="cached"] dd')?.textContent).toBe('Not reported');
  expect(past.textContent).toContain('30 tokens from input and output');
  request.usage.inputTokens = 126;
  request.usage.cachedInputTokens = 100;
  const current = usage(p);
  expect(current.querySelector('strong')?.textContent).toBe('130');
  expect(current.querySelector('[data-trace-usage="uncached"] dd')?.textContent).toBe('26');
  expect(current.textContent).not.toContain('30 tokens from input and output');
});

it('preserves missing output reports versus a genuine reported zero', () => {
  const projection = emptyProjection('run');
  const unknown = usage({ ...projection, modelCalls: { request: call(null) } });
  const zero = usage({ ...projection, modelCalls: { request: call(0) } });
  expect(unknown.querySelector('[data-trace-usage="output"] dd')?.textContent).toBe('Not reported');
  expect(zero.querySelector('[data-trace-usage="output"] dd')?.textContent).toBe('0');
  expect(unknown.querySelector('[data-trace-usage-agent]')?.textContent).not.toMatch(/\b0\b/);
});

it('marks simulation without representing unobserved provider metrics as numeric readouts', () => {
  const projection = emptyProjection('run');
  const host = usage({ ...projection, mode: 'mock', modelCalls: { request: call(0) } });
  expect(host.querySelector('[data-testid="trace-provider-metrics"]')?.textContent).toContain(
    messages.TraceProviderUsage.simulation,
  );
  expect(host.querySelector('[data-testid="trace-provider-metrics"] dl')).toBeNull();
});

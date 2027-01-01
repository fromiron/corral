// @vitest-environment jsdom
import type { RunEvent } from '@corral/contracts';
import { emptyProjection } from '@corral/core';
import { ExecutionToolGroup } from '@corral/react/components';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'use-intl';
import { expect, it, onTestFinished } from 'vitest';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { RunTabShownContext, showRunView } from './shownRunView.ts';
import { TurnProcess } from './TurnProcess.tsx';

it.each(['en', 'ko'] as const)(
  'names the exact read result version while keeping unknown targets and failure states (%s)',
  (locale) => {
    const projection = emptyProjection('run_process');
    projection.status = 'failed';
    projection.executionOrder = ['lead'];
    projection.executions.lead = {
      executionId: 'lead',
      purpose: 'main',
      name: 'lead',
      status: 'failed',
    } as (typeof projection.executions)[string];
    projection.artifacts.artv_report = {
      artifactVersionId: 'artv_report',
      artifactId: 'report',
      version: 2,
      parentVersionId: null,
      name: 'Security report',
      contract: 'text',
      contentHash: 'a'.repeat(64),
      byteLength: 12,
      authorExecutionId: 'lead',
      modelCallId: null,
      contextSnapshotId: null,
      submitted: true,
      configRevision: 1,
      criteriaVersionId: null,
      inputArtifactVersionIds: [],
    };
    const events = ['artv_report', 'artv_missing'].flatMap((id) => [
      {
        type: 'tool.requested',
        actor: { kind: 'agent', id: 'lead' },
        payload: {
          executionId: 'lead',
          toolCallId: id,
          name: 'read_artifact',
          validatedArgs: { artifactVersionId: id },
        },
      },
      {
        type: 'tool.finished',
        actor: { kind: 'agent', id: 'lead' },
        payload: { executionId: 'lead', toolCallId: id, error: 'The read failed.' },
      },
    ]) as unknown as RunEvent[];
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <IntlProvider locale={locale} messages={locale === 'en' ? en : ko}>
        <TurnProcess
          events={events}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
        />
      </IntlProvider>,
    );
    // The row names the tool and describes its exact target; arguments stay in its details.
    const text = container.textContent ?? '';
    expect(text).toContain(locale === 'en' ? 'Read' : '읽기');
    expect(text).toContain(
      locale === 'en' ? 'Security report · v2 · Failed' : 'Security report · 버전 2 · 실패',
    );
    expect(text).not.toContain(locale === 'en' ? 'artv_report · Failed' : 'artv_report · 실패');
    expect(text).toContain(locale === 'en' ? 'artv_missing · Failed' : 'artv_missing · 실패');
  },
);

// features/permission-surface.md "허용 근거": the run says its mode and where it came from once; a
// row says what it was allowed on only when that is not the run's mode.
it.each(['en', 'ko'] as const)(
  'the run says its mode once, and a row says its basis only when it is not that mode (%s)',
  (locale) => {
    const projection = emptyProjection('run_granted');
    projection.status = 'succeeded';
    projection.executionOrder = ['lead'];
    projection.executions.lead = {
      executionId: 'lead',
      purpose: 'main',
      name: 'lead',
      status: 'succeeded',
    } as (typeof projection.executions)[string];
    const actor = { kind: 'agent', id: 'lead' };
    const lifecycle = (toolCallId: string, basis: Record<string, unknown> | null, end = {}) => [
      {
        type: 'tool.requested',
        actor,
        payload: {
          executionId: 'lead',
          toolCallId,
          name: 'run_command',
          validatedArgs: { command: 'npm test' },
          ...(basis?.kind === 'conversation_grant'
            ? { intent: 'Rerun the tests after the fix' }
            : {}),
        },
      },
      ...(basis
        ? [
            {
              type: 'tool.authorized',
              actor,
              payload: {
                executionId: 'lead',
                toolCallId,
                attemptNo: 1,
                target: {
                  tool: 'run_command',
                  kind: 'worktree',
                  id: 'copy_one',
                  argumentsHash: 'd'.repeat(64),
                },
                basis,
                ...(basis.kind === 'mode' ? {} : { approvalId: 'appr_0001' }),
                fingerprint: 'f'.repeat(64),
              },
            },
          ]
        : []),
      end,
    ];
    const finished = (toolCallId: string) => ({
      type: 'tool.finished',
      actor,
      payload: { executionId: 'lead', toolCallId, resultRef: null, error: null },
    });
    const events = [
      {
        type: 'run.started',
        actor: { kind: 'system', id: 'corral' },
        payload: { permissionMode: 'accept_checks', permissionModeSource: 'project' },
      },
      ...lifecycle(
        'call_mode',
        {
          kind: 'mode',
          mode: 'accept_checks',
          source: 'project',
          policyVersion: 'role-allowlist@2',
        },
        finished('call_mode'),
      ),
      ...lifecycle(
        'call_again',
        { kind: 'conversation_grant', originRunId: 'run_origin' },
        finished('call_again'),
      ),
      ...lifecycle('call_declined', null, {
        type: 'tool.blocked',
        actor,
        payload: { executionId: 'lead', toolCallId: 'call_declined', reason: 'approval_declined' },
      }),
      ...lifecycle('call_refused', null, {
        type: 'tool.finished',
        actor,
        payload: {
          executionId: 'lead',
          toolCallId: 'call_refused',
          resultRef: null,
          error: 'tool_refused',
        },
      }),
      ...lifecycle('call_waiting', null, {
        type: 'tool.allowed',
        actor,
        payload: { executionId: 'lead', toolCallId: 'call_waiting' },
      }),
      ...lifecycle('call_once', { kind: 'approval' }, finished('call_once')),
      ...lifecycle('call_kept', { kind: 'approval' }, finished('call_kept')),
    ] as unknown as RunEvent[];
    projection.approvals.appr_once = {
      approvalId: 'appr_once',
      status: 'approved',
      scope: 'once',
      tool: { toolCallId: 'call_once' },
    } as (typeof projection.approvals)[string];
    projection.approvals.appr_kept = {
      approvalId: 'appr_kept',
      status: 'approved',
      scope: 'conversation',
      tool: { toolCallId: 'call_kept' },
    } as (typeof projection.approvals)[string];
    projection.approvals.appr_refused = {
      approvalId: 'appr_refused',
      status: 'rejected',
      tool: { toolCallId: 'call_refused' },
    } as (typeof projection.approvals)[string];
    projection.approvals.appr_waiting = {
      approvalId: 'appr_waiting',
      status: 'pending',
      tool: { toolCallId: 'call_waiting' },
    } as (typeof projection.approvals)[string];
    const messages = locale === 'en' ? en : ko;
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <IntlProvider locale={locale} messages={messages}>
        <TurnProcess
          events={events}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
        />
      </IntlProvider>,
    );
    const rows = [...container.querySelectorAll('.turn-process-row')].map(
      (row) => row.textContent ?? '',
    );
    const done = messages.Transcript.tool.finished;
    const said = container.querySelectorAll('[data-run-permission]');
    expect(said).toHaveLength(1);
    expect(said[0]?.textContent).toBe(
      `${messages.Permission.label} ${messages.Composer.permissionMode.accept_checks} · ${messages.Permission.source.project}`,
    );
    expect(rows).toHaveLength(7);
    expect(rows[0]).toBe('npm test');
    expect(rows[0]).not.toContain(done);
    for (const mark of Object.values(messages.Permission.basis))
      expect(rows[0]).not.toContain(mark);
    // The agent's own words for why, first on the line, when it gave them (llm-runtime.md).
    expect(rows[1]).toContain(
      `Rerun the tests after the fix · npm test · ${done} · ${messages.Permission.basis.conversation_grant}`,
    );
    expect(rows[1]?.split(messages.Permission.detail.conversation_grantEarlier)).toHaveLength(2);
    expect(rows[2]).toContain(`npm test · ${messages.Permission.reason.approval_declined}`);
    // A run recorded before declines ended as blocked keeps the refused finish it recorded.
    expect(rows[3]).toContain(
      `npm test · ${messages.Transcript.tool.failed} · ${messages.Permission.reason.tool_refused}`,
    );
    expect(rows[4]).toContain(`npm test · ${messages.Permission.asking}`);
    const allowed = `npm test · ${done} · ${messages.Permission.basis.approval}`;
    expect(rows[5]).toContain(`${allowed}${messages.Permission.detail.approval}`);
    expect(rows[6]).toContain(`${allowed}${messages.Permission.detail.approvalConversation}`);
    expect(container.textContent).not.toContain('appr_0001');
    expect(container.textContent).not.toContain('f'.repeat(64));
  },
);

it('keeps a request’s reasoning in its request details', () => {
  const projection = emptyProjection('run_reasoning');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
    modelCallIds: ['c1'],
  } as unknown as (typeof projection.executions)[string];
  projection.modelCalls = {
    c1: { modelCallId: 'c1', executionId: 'lead', finished: true },
  } as unknown as typeof projection.modelCalls;
  const events = [
    {
      type: 'model.request_prepared',
      runSeq: 1,
      actor: { kind: 'agent', id: 'lead' },
      payload: {
        executionId: 'lead',
        modelCallId: 'c1',
        directiveIds: [],
        inputArtifactVersionIds: [],
        profile: 'model-a',
        reasoning: {
          preparationId: 'prep_1',
          requested: { mode: 'fixed', level: 'low' },
          resolved: 'low',
          source: 'fixed',
        },
      },
    },
  ] as unknown as RunEvent[];
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <IntlProvider locale="en" messages={en}>
      <TurnProcess
        events={events}
        projection={projection}
        streams={{}}
        label={(purpose, recorded) => recorded ?? purpose}
        open
        onOpenChange={() => {}}
      />
    </IntlProvider>,
  );
  const summary = container.querySelector('[data-testid="reasoning-summary"]');
  expect(summary?.textContent).toContain('low → low · Manual');
  expect(summary?.closest('[hidden]')).not.toBeNull();
  // The row is itself the way to its details.
  const opener = summary
    ?.closest('.turn-process-row')
    ?.querySelector('button[aria-label^="Details of"]');
  expect(opener?.getAttribute('aria-expanded')).toBe('false');
  expect(opener?.getAttribute('aria-label')).toBe('Details of Model request 1 · Response complete');
  expect(container.textContent).not.toContain('Request details');
});

it('shows each request’s applied level and wire check without opening the row', () => {
  const projection = emptyProjection('run_level');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
    modelCallIds: ['fixed', 'plain', 'missing'],
  } as unknown as (typeof projection.executions)[string];
  projection.modelCalls = {
    fixed: {
      modelCallId: 'fixed',
      executionId: 'lead',
      finished: true,
      reasoningWire: { kind: 'effort', value: 'high' },
    },
    plain: {
      modelCallId: 'plain',
      executionId: 'lead',
      finished: true,
      reasoningWire: { kind: 'omitted', value: null },
    },
    missing: { modelCallId: 'missing', executionId: 'lead', finished: true },
  } as unknown as typeof projection.modelCalls;
  const prepared = (modelCallId: string, runSeq: number, reasoning?: Record<string, unknown>) => ({
    type: 'model.request_prepared',
    runSeq,
    actor: { kind: 'agent', id: 'lead' },
    payload: {
      executionId: 'lead',
      modelCallId,
      directiveIds: [],
      inputArtifactVersionIds: [],
      profile: 'model-a',
      ...(reasoning ? { reasoning } : {}),
    },
  });
  const events = [
    prepared('fixed', 1, {
      preparationId: 'prep_fixed',
      requested: { mode: 'fixed', level: 'high' },
      resolved: 'high',
      source: 'fixed',
    }),
    prepared('plain', 2, {
      preparationId: 'prep_plain',
      requested: { mode: 'provider_default' },
      resolved: null,
      source: 'provider-default',
    }),
    prepared('missing', 3),
  ] as unknown as RunEvent[];
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <IntlProvider locale="ko" messages={ko}>
      <TurnProcess
        events={events}
        projection={projection}
        streams={{}}
        label={(purpose, recorded) => recorded ?? purpose}
        open
        onOpenChange={() => {}}
      />
    </IntlProvider>,
  );
  const labels = [...container.querySelectorAll('[data-testid="reasoning-level"]')];
  expect(labels.map((label) => label.textContent)).toEqual([
    '높음 · 확인됨: high',
    '공급자 기본값 · 확인됨',
    '추론 설정 미기록',
  ]);
  for (const label of labels) expect(label.closest('[hidden]')).toBeNull();
  expect(labels[2]?.textContent).not.toContain('공급자 기본값');
  // The row already says the record is missing; the details do not say it again.
  expect(container.textContent?.split('추론 설정 미기록')).toHaveLength(2);
  // The longer record stays folded. An empty verified send is not called omitted.
  const summaries = [...container.querySelectorAll('[data-testid="reasoning-summary"]')];
  expect(summaries.map((summary) => summary.textContent)).toEqual([
    '추론 노력: high → high · 수동 · 요청 확인: high',
    '추론 노력: 공급자 기본값 → 공급자 기본값 · 공급자 기본 · 요청 확인: 공급자 기본값',
  ]);
  for (const summary of summaries) expect(summary.closest('[hidden]')).not.toBeNull();
  expect(container.textContent).not.toContain('생략');
});

it('lists routine reads directly and says the model requests in one line, keeping a helper’s source and a failure reachable', async () => {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const projection = emptyProjection('compact');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
    modelCallIds: ['m1', 'm2'],
  } as unknown as (typeof projection.executions)[string];
  projection.artifacts.report = {
    name: 'notes',
    artifactVersionId: 'report',
    authorExecutionId: 'lead',
  } as (typeof projection.artifacts)[string];
  const events: unknown[] = [];
  for (const id of ['m1', 'm2', 'error']) {
    if (id !== 'error') {
      projection.modelCalls[id] = {
        modelCallId: id,
        executionId: 'lead',
        finished: true,
        inputArtifactVersionIds: ['report'],
      } as unknown as (typeof projection.modelCalls)[string];
      events.push({
        type: 'model.request_prepared',
        payload: {
          executionId: 'lead',
          modelCallId: id,
          directiveIds: [],
          inputArtifactVersionIds: ['report'],
        },
      });
    }
    events.push(
      {
        type: 'tool.requested',
        actor: { kind: 'agent', id: 'lead' },
        payload: {
          executionId: 'lead',
          toolCallId: id,
          name: 'read',
          validatedArgs: id === 'm2' ? { hash: 'a'.repeat(64), bytes: 70 } : { path: id + '.ts' },
        },
      },
      {
        type: 'tool.finished',
        payload: {
          executionId: 'lead',
          toolCallId: id,
          resultRef: 'result_' + id,
          error: id === 'error' ? 'tool_timeout' : null,
        },
      },
    );
  }
  projection.executionOrder.push('helper');
  projection.executions.helper = {
    ...projection.executions.lead,
    executionId: 'helper',
    purpose: 'inspect',
    name: 'helper',
    modelCallIds: [],
  } as (typeof projection.executions)[string];
  projection.artifacts.helper = {
    ...projection.artifacts.report,
    artifactVersionId: 'helper',
    name: 'helper notes',
    authorExecutionId: 'helper',
  } as (typeof projection.artifacts)[string];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const loaded: string[] = [];
  await act(async () =>
    root.render(
      <IntlProvider locale="ko" messages={ko}>
        <TurnProcess
          events={events as RunEvent[]}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
          toolTargets={
            new Map([
              ['m2', 'src/m2.ts'],
              ['unknown', 'other.ts'],
            ])
          }
          toolBody={{
            of: () => 'kept',
            load: (ref) => {
              loaded.push(ref);
            },
          }}
        />
      </IntlProvider>,
    ),
  );
  const visible = () =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => !b.closest('[hidden],[inert]'),
    );
  const click = async (part: string) => {
    const button = visible().find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent)?.includes(part),
    );
    expect(button, part).toBeTruthy();
    await act(async () => button?.click());
  };
  expect(visible().some((b) => b.textContent?.includes('모델 요청 1'))).toBe(false);
  const rows = () =>
    [...container.querySelectorAll('.turn-process-row')].map((row) => row.textContent ?? '');
  expect(
    rows().some(
      (row) => row.includes('error.ts') && row.includes(ko.Permission.reason.tool_timeout),
    ),
  ).toBe(true);
  const helper = () =>
    [...container.querySelectorAll('span')].some(
      (el) => el.textContent === 'helper notes' && !el.closest('[hidden],[inert]'),
    );
  expect(helper()).toBe(false);
  await click('helper');
  expect(helper()).toBe(true);
  expect(rows().filter((row) => row.includes('.ts'))).toEqual([
    'm1.ts 읽음',
    'm2.ts 읽음',
    expect.stringContaining('error.ts'),
  ]);
  expect(container.querySelector('[title="src/m2.ts"]')?.textContent).toBe('m2.ts 읽음');
  expect(loaded).toEqual([]);
  expect(container.textContent).not.toContain('other.ts');
  expect(container.textContent?.split('모델 요청 2건')).toHaveLength(2);
  expect(container.textContent).not.toContain('모델 요청 1');
  expect(container.textContent).not.toContain('a'.repeat(64));
  await act(async () => root.unmount());
  container.remove();
});

it('opens a step’s details from its row, by pointer or keyboard, with no details label', async () => {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const projection = emptyProjection('run_rows');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
  } as (typeof projection.executions)[string];
  const events = [
    {
      type: 'tool.requested',
      actor: { kind: 'agent', id: 'lead' },
      payload: {
        executionId: 'lead',
        toolCallId: 'test',
        name: 'run_command',
        validatedArgs: { command: 'pnpm test' },
      },
    },
    {
      type: 'tool.finished',
      actor: { kind: 'agent', id: 'lead' },
      payload: { executionId: 'lead', toolCallId: 'test', resultRef: 'result_test' },
    },
  ] as unknown as RunEvent[];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={en}>
        <TurnProcess
          events={events}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
          toolBody={{
            of: () => ({
              text: JSON.stringify({ exitCode: 0, output: { text: '12 passed', hash: 'f00d' } }),
            }),
            load: () => {},
          }}
        />
      </IntlProvider>,
    ),
  );
  const row = container.querySelector('.turn-process-row');
  expect(row?.textContent).not.toContain('Tool details');
  const opener = row?.querySelector<HTMLButtonElement>('button[aria-expanded]');
  expect(opener?.getAttribute('aria-label')).toBe('Details of Run command · pnpm test · Done');
  // The chevron says it opens; the panel it controls is closed and out of the tab order.
  expect(opener?.querySelector('svg')).not.toBeNull();
  const panel = container.querySelector(
    `#${CSS.escape(opener?.getAttribute('aria-controls') ?? '')}`,
  );
  expect(panel?.hasAttribute('inert') || panel?.hasAttribute('hidden')).toBe(true);
  await act(async () => opener?.click());
  expect(opener?.getAttribute('aria-expanded')).toBe('true');
  expect(panel?.hasAttribute('inert')).toBe(false);
  expect(panel?.textContent).toContain('12 passed');
  expect(panel?.textContent).not.toContain('Arguments');
  expect(panel?.textContent).not.toContain('f00d');
  expect(panel?.querySelector('button[aria-expanded]')).toBeNull();
  expect(panel?.textContent).not.toContain('run_command');
  // A native button: Enter and Space toggle it from the keyboard.
  expect(opener?.tagName).toBe('BUTTON');
  expect(opener?.getAttribute('type')).toBe('button');
  await act(async () => root.unmount());
  container.remove();
});

it.each(['en', 'ko'] as const)(
  'a pending ask leaves the wait to the composer notice: the header shows time, the row no state (%s)',
  (locale) => {
    const projection = emptyProjection('run_ask');
    projection.status = 'awaiting_user';
    projection.startedAt = '2026-11-10T00:00:00.000Z';
    projection.executionOrder = ['lead'];
    projection.executions.lead = {
      executionId: 'lead',
      purpose: 'main',
      name: 'lead',
      status: 'waiting_approval',
      attemptNo: 1,
    } as (typeof projection.executions)[string];
    const tool = (toolCallId: string, name: string) => ({
      type: 'tool.requested',
      actor: { kind: 'agent', id: 'lead' },
      payload: { executionId: 'lead', toolCallId, name, validatedArgs: {} },
    });
    const events = [
      tool('plan', 'update_plan'),
      {
        type: 'tool.finished',
        actor: { kind: 'agent', id: 'lead' },
        payload: { executionId: 'lead', toolCallId: 'plan' },
      },
      tool('ask', 'ask_user'),
      {
        type: 'tool.allowed',
        actor: { kind: 'runtime', id: 'runtime' },
        payload: { executionId: 'lead', toolCallId: 'ask' },
      },
      {
        type: 'user_input.requested',
        recordedAt: '2026-11-10T00:00:05.000Z',
        actor: { kind: 'runtime', id: 'runtime' },
        payload: {
          requestId: 'question',
          executionId: 'lead',
          attemptNo: 1,
          bodyRef: 'body_question',
          schemaHash: 'b'.repeat(64),
          deadline: '2026-11-10T00:01:00.000Z',
        },
      },
    ] as unknown as RunEvent[];
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <IntlProvider locale={locale} messages={locale === 'en' ? en : ko}>
        <TurnProcess
          events={events}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
        />
      </IntlProvider>,
    );
    // What each row shows: its label and its line, not the folded details.
    const rows = [...container.querySelectorAll('.turn-process-row')].map(
      (row) =>
        `${row.querySelector('span')?.textContent ?? ''} ${row.querySelector('button[aria-expanded]')?.textContent ?? ''}`,
    );
    const messages = locale === 'en' ? en : ko;
    const ask = rows.find((row) => row.includes(messages.Turn.tool.ask_user));
    // The pill and the notice above the composer say the run waits; the turn does not.
    expect(ask).not.toContain(messages.Presence.state.awaiting_user);
    expect(ask).not.toContain(messages.Transcript.question.open);
    expect(ask).not.toContain(messages.Transcript.tool.allowed);
    // Nor does it open the question: its text shows only in that notice.
    const askRow = [...container.querySelectorAll('.turn-process-row')].find((row) =>
      row.querySelector('span')?.textContent?.includes(messages.Turn.tool.ask_user),
    );
    expect(askRow?.querySelector('button[aria-expanded]')).toBeNull();
    expect(rows).toHaveLength(1);
    // Like any other state, the head's time is the time the turn worked, to its last record.
    const header = container.querySelector('[data-testid="turn-process-header"]')?.textContent;
    expect(header).not.toContain(messages.Presence.state.awaiting_user);
    expect(header).toBe(locale === 'en' ? '5s' : '5초');
  },
);

function teamLog(shownRunId: string | null) {
  const projection = emptyProjection('run_team');
  projection.status = 'running';
  projection.executionOrder = ['lead', 'helper'];
  for (const id of ['lead', 'helper'])
    projection.executions[id] = {
      executionId: id,
      purpose: id === 'lead' ? 'main' : 'inspect',
      name: id,
      status: 'running',
    } as unknown as (typeof projection.executions)[string];
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <IntlProvider locale="en" messages={en}>
      <RunTabShownContext.Provider value={shownRunId}>
        <TurnProcess
          events={[]}
          projection={projection}
          streams={{}}
          label={(purpose, recorded) => recorded ?? purpose}
          open
          onOpenChange={() => {}}
        />
      </RunTabShownContext.Provider>
    </IntlProvider>,
  );
  const row = container.querySelector('[data-chat-part="role:helper"]');
  return {
    word: row?.querySelector('[data-presence-label="execution:helper"]')?.textContent ?? null,
    mark: row?.querySelector('[data-presence]')?.getAttribute('aria-label') ?? null,
  };
}

it('a role row says its state in words while no overview of its run is on screen', () => {
  expect(teamLog(null)).toEqual({ word: 'Working', mark: null });
  // The run's tab is selected, but a detail or a result covers its views.
  expect(teamLog('run_team')).toEqual({ word: 'Working', mark: null });
  showRunView('run_team', 'graph');
  expect(teamLog('run_team')).toEqual({ word: 'Working', mark: null });
  showRunView('run_team', 'summary');
  expect(teamLog('run_other')).toEqual({ word: 'Working', mark: null });
});

it('a role row yields its state word to the overview shown beside it, keeping the mark', () => {
  showRunView('run_team', 'summary');
  expect(teamLog('run_team')).toEqual({ word: null, mark: 'Working' });
});

it('opens the check log the model received as plain lines', () => {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <IntlProvider locale="en" messages={en}>
      <ExecutionToolGroup
        detailsOnly
        tools={[
          {
            kind: 'tool',
            seq: 1,
            toolCallId: 'call_log',
            name: 'ci_logs',
            status: 'finished',
            detail: null,
            resultRef: 'result_log',
            args: { jobId: '50' },
          },
        ]}
        body={{
          of: () => ({
            text: JSON.stringify({ jobId: '50', text: '298: ok\n299: <b>broken</b>' }),
          }),
          load: () => {},
        }}
      />
    </IntlProvider>,
  );
  expect(container.textContent).toContain('298: ok\n299: <b>broken</b>');
  expect(container.querySelector('b')).toBeNull();
});

async function mount(element: ReactNode) {
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const click = async (text: RegExp) => {
    const button = [...container.querySelectorAll('button')].find((one) =>
      text.test(one.textContent ?? ''),
    );
    expect(button, String(text)).toBeTruthy();
    await act(async () => button?.click());
  };
  return { container, click };
}

const lead = (toolCallId: string, name: string, error: string | null = null, resultRef = '') => [
  {
    type: 'tool.requested',
    actor: { kind: 'agent', id: 'lead' },
    payload: {
      executionId: 'lead',
      toolCallId,
      name,
      validatedArgs: { hash: 'a'.repeat(64), bytes: 70 },
    },
  },
  {
    type: 'tool.finished',
    actor: { kind: 'agent', id: 'lead' },
    payload: { executionId: 'lead', toolCallId, resultRef: resultRef || null, error },
  },
];

it('folds quiet work between failures, leaves out housekeeping and says each failure once', async () => {
  const projection = emptyProjection('run_folds');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
  } as (typeof projection.executions)[string];
  projection.toolCalls.gone = {
    toolCallId: 'gone',
    executionId: 'lead',
    name: 'preview_app',
    reason: 'the server never answered',
    errorCode: null,
  } as unknown as (typeof projection.toolCalls)[string];
  const previews = ['open', 'click1', 'click2', 'see', 'shot'];
  const events = [
    ...lead('plan', 'update_plan'),
    ...lead('tools', 'load_tools'),
    ...lead('wait', 'await_tasks').slice(0, 1),
    ...previews.flatMap((id) => lead(id, 'preview_action', null, `result_${id}`)),
    ...lead('missing', 'preview_action', null, 'result_missing'),
    ...lead('gone', 'preview_app', 'tool_failed'),
    ...lead('search', 'run_command', null, 'result_search'),
    ...lead('test', 'run_command', null, 'result_test'),
  ] as unknown as RunEvent[];
  const action = (toolCallId: string, name: string, target?: string, failed = false) =>
    [
      toolCallId,
      {
        toolCallId,
        action: name,
        ...(target ? { target } : {}),
        ...(failed ? { failed: true as const } : {}),
      },
    ] as const;
  const image = `/api/v1/sessions/session_row/preview-evidence/${'b'.repeat(64)}`;
  const view = await mount(
    <IntlProvider locale="ko" messages={ko}>
      <TurnProcess
        events={events}
        projection={projection}
        streams={{}}
        label={(purpose, recorded) => recorded ?? purpose}
        open
        onOpenChange={() => {}}
        toolTargets={
          new Map([
            ['click1', '확인 버튼'],
            ['search', 'rg'],
            ['test', 'pnpm test'],
          ])
        }
        exitCodes={new Map([['test', 1]])}
        actions={
          new Map([
            action('open', 'browser_navigate', '/board'),
            action('click1', 'browser_click', '확인 버튼'),
            action('click2', 'browser_click'),
            action('see', 'browser_verify_text_visible'),
            action('shot', 'browser_take_screenshot'),
            action('missing', 'browser_verify_list_visible', undefined, true),
          ])
        }
        toolBody={{
          of: () => ({
            text: JSON.stringify({ result: { content: [{ type: 'image', url: image }] } }),
          }),
          load: () => {},
        }}
      />
    </IntlProvider>,
  );
  const rows = () =>
    [...view.container.querySelectorAll('.turn-process-row')].map((row) => row.textContent ?? '');
  expect(rows()).toEqual([
    '미리보기 · 페이지 이동 1 · 클릭 2 · 화면 확인 1 · 화면 캡처 1',
    expect.stringContaining('화면 확인 실패'),
    expect.stringContaining('미리보기 열기'),
    'rg',
    expect.stringContaining('명령 실행 pnpm test · 종료 코드 1'),
  ]);
  expect(view.container.textContent).not.toContain('계획');
  expect(view.container.textContent).not.toContain('도구 불러오기');
  expect(view.container.textContent).not.toContain('a'.repeat(64));

  await view.click(/^미리보기 · 페이지 이동/);
  const group = view.container.querySelector('section[aria-label^="미리보기 · 페이지 이동"]');
  expect(
    [...(group?.querySelectorAll('button') ?? [])].map((button) => button.textContent),
  ).toEqual(['화면 캡처']);
  expect(group?.textContent).toContain('클릭 확인 버튼');
  await view.click(/^화면 캡처/);
  expect(group?.querySelector('img')?.getAttribute('src')).toBe(image);
  await view.click(/^미리보기 열기/);
  expect(view.container.textContent?.split('the server never answered')).toHaveLength(2);
});

it('says which models and levels answered in the one line of model requests', async () => {
  const projection = emptyProjection('run_models');
  projection.status = 'succeeded';
  projection.executionOrder = ['lead'];
  projection.executions.lead = {
    executionId: 'lead',
    purpose: 'main',
    name: 'lead',
    status: 'succeeded',
  } as (typeof projection.executions)[string];
  const request = (modelCallId: string, profile: string, resolved: string) => {
    projection.modelCalls[modelCallId] = {
      modelCallId,
      executionId: 'lead',
      finished: true,
      profile,
    } as unknown as (typeof projection.modelCalls)[string];
    return {
      type: 'model.request_prepared',
      payload: {
        executionId: 'lead',
        modelCallId,
        directiveIds: [],
        inputArtifactVersionIds: [],
        profile,
        reasoning: {
          preparationId: modelCallId,
          requested: { mode: 'fixed', level: resolved },
          resolved,
          source: 'fixed',
        },
      },
    };
  };
  const draw = async (events: unknown[]) =>
    (
      await mount(
        <IntlProvider locale="ko" messages={ko}>
          <TurnProcess
            events={events as RunEvent[]}
            projection={projection}
            streams={{}}
            label={(purpose, recorded) => recorded ?? purpose}
            open
            onOpenChange={() => {}}
          />
        </IntlProvider>,
      )
    ).container.textContent;
  const same = [request('one', 'model-a', 'high'), request('two', 'model-a', 'high')];
  expect(await draw([...same, ...lead('read', 'read_file')])).toContain(
    '모델 요청 2건 model-a · 높음',
  );
  expect(
    await draw([...same, request('three', 'model-b', 'low'), ...lead('read', 'read_file')]),
  ).toContain('모델 요청 3건 model-a · 높음 2건, model-b · 낮음 1건');
});

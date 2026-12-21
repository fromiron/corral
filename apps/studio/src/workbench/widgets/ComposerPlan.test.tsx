// @vitest-environment jsdom
import { WorkPlan } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ComposerPlan } from './ChatWidgets.tsx';
import type { ChatWidgetModel } from './useChatWidgets.tsx';

const fixture = vi.hoisted(() => ({ model: null as ChatWidgetModel | null }));
vi.mock('./useChatWidgets.tsx', () => ({ useChatWidget: () => fixture.model }));

const disposals: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => {
  for (const dispose of disposals.splice(0)) act(dispose);
  vi.unstubAllGlobals();
});

function planStatus(revision = 1): ChatWidgetModel['plan']['status'] {
  const plan = WorkPlan.parse({
    scope: 'execution',
    executionId: 'exec_plan',
    attemptNo: 1,
    revision,
    criteriaVersionId: 'criteria_plan',
    items: Array.from({ length: 7 }, (_, index) => ({
      id: `item_${index + 1}`,
      title: `Plan item ${index + 1}${revision > 1 && index === 6 ? ' updated' : ''}`,
      status: index === 0 ? 'in_progress' : 'pending',
    })),
  });
  return { state: 'ready', plan, total: 7, completed: 0, planFinished: false, runFinished: false };
}

async function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(() => {
    root.unmount();
    container.remove();
  });
  fixture.model = {
    sessionId: 'session_plan',
    runId: 'run_plan',
    live: true,
    action: { visible: false },
    activity: { text: 'working', elapsedMs: 10, frozen: false, runId: 'run_plan' },
    plan: { ownerStatus: 'active', status: planStatus(), runStatus: 'running', retry: vi.fn() },
  } as unknown as ChatWidgetModel;

  const paint = () =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ComposerPlan />
          <textarea aria-label="Request" defaultValue="Keep this draft and cursor" />
        </IntlProvider>,
      ),
    );
  await paint();
  return {
    container,
    update: async (patch: Partial<ChatWidgetModel['plan']>) => {
      if (!fixture.model) throw new Error('missing model');
      fixture.model = { ...fixture.model, plan: { ...fixture.model.plan, ...patch } };
      await paint();
    },
  };
}

it('shows all steps and preserves the draft and cursor when the plan changes', async () => {
  const { container, update } = await mount();
  const text = container.querySelector('textarea')!;
  text.focus();
  text.value = 'Another direction';
  text.setSelectionRange(2, 5);
  expect(container.querySelectorAll('[data-plan-item]')).toHaveLength(7);
  await update({ status: { state: 'loading' } });
  expect(container.textContent).toContain(messages.Widgets.planLoading);
  expect(container.textContent).not.toContain('Plan item 1');
  await update({ status: planStatus(2) });
  expect(container.textContent).toContain('Plan item 7 updated');
  expect(document.activeElement).toBe(text);
  expect([text.value, text.selectionStart, text.selectionEnd]).toEqual(['Another direction', 2, 5]);
});

it.each(['paused', 'waiting_approval'] as const)(
  'shows the plan at rest when the agent is %s',
  async (ownerStatus) => {
    const { container, update } = await mount();
    expect(container.querySelectorAll('[data-plan-item] .shimmer-text')).toHaveLength(1);
    await update({ ownerStatus });
    expect(container.querySelectorAll('[data-plan-item]')).toHaveLength(7);
    expect(container.querySelector('[data-plan-item] .shimmer-text')).toBeNull();
  },
);

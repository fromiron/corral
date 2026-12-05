// @vitest-environment jsdom
import type { PlanCriterion, PlanExecutionOptions } from '@corral/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const translate = vi.hoisted(() =>
  Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
    { has: () => true },
  ),
);
vi.mock('use-intl', () => ({ useTranslations: () => translate }));
vi.mock('@corral/react/components', async (original) => ({
  ...(await original<typeof import('@corral/react/components')>()),
  ModelSelect: ({ label, value, options, onValueChange, disabled }: any) => (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {options.map((option: any) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </select>
  ),
}));

const { PlanOptionsPanel } = await import('./PlanOptionsPanel.tsx');

const lines = (count: number): PlanCriterion[] =>
  Array.from({ length: count }, (_, i) => ({
    itemId: `item_${i + 1}`,
    text: `Criterion ${i + 1}`,
  }));
const source = (criteria: PlanCriterion[]) => ({
  corralId: 'plan_test',
  name: 'Plan',
  brief: 'Ship the feature',
  criteria,
});
const models = [
  { id: 'model-a', name: 'Model A', description: '' },
  { id: 'model-b', name: 'Model B', description: '' },
];

let root: Root | null = null;
let host: HTMLElement;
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
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
});

function mount(props: {
  criteria: PlanCriterion[];
  suggested?: Partial<PlanExecutionOptions>;
  permission?: boolean;
}) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <PlanOptionsPanel
        source={source(props.criteria)}
        models={models}
        {...(props.suggested ? { suggested: props.suggested } : {})}
        permission={props.permission ? <div data-testid="permission">permission</div> : null}
      >
        {(plan) => (
          <button
            type="button"
            data-testid="launch"
            disabled={!plan.launchable}
            data-options={JSON.stringify(plan.options)}
          >
            launch
          </button>
        )}
      </PlanOptionsPanel>,
    ),
  );
}
const control = (name: string) => {
  const found = host.querySelector<HTMLElement>(`[data-plan-control="${name}"]`);
  if (!found) throw new Error(`no ${name} control`);
  return found;
};
const launch = () => {
  const found = host.querySelector<HTMLButtonElement>('[data-testid="launch"]');
  if (!found) throw new Error('no launch button');
  return found;
};
const launched = () => JSON.parse(launch().dataset.options ?? '{}') as PlanExecutionOptions;
const press = (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press');
  act(() => (element as HTMLElement).click());
};
const checkbox = (label: string) =>
  host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${label}"]`);
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === text);

it('marks what the model suggested until the person edits it; the permission stays outside', () => {
  mount({
    criteria: lines(2),
    suggested: { pattern: 'research_write_review', finalApproval: true },
    permission: true,
  });
  expect(control('pattern').textContent).toContain('suggested');
  expect(control('finalApproval').textContent).toContain('suggested');
  expect(control('reviewRounds').textContent).not.toContain('suggested');
  const group = host.querySelector('[data-plan-suggestable]');
  const permission = host.querySelector('[data-testid="permission"]');
  expect(group?.contains(permission)).toBe(false);
  expect(permission?.closest('[data-plan-control]')).toBeNull();
  press(control('finalApproval').querySelector('[role="switch"]'));
  expect(control('finalApproval').textContent).not.toContain('suggested');
  expect(control('pattern').textContent).toContain('suggested');
  expect(launched()).toMatchObject({ pattern: 'research_write_review', finalApproval: false });
  expect(launch().disabled).toBe(false);
});

it('a single agent has no review rounds, and the plan works without a meeting decision', () => {
  mount({ criteria: lines(1) });
  const single = control('pattern').querySelector(
    '[data-preview-card-radio][aria-label="patterns.single"]',
  );
  press(single);
  expect(host.querySelector('[data-plan-control="reviewRounds"]')).toBeNull();
  expect(launched()).toMatchObject({ pattern: 'single' });
  expect(launched().reviewRounds).toBeUndefined();
  expect(launch().disabled).toBe(false);
});

it('a conflicting choice disables its control, says why and how to fix, and keeps the last valid plan', () => {
  mount({ criteria: lines(2) });
  expect(host.textContent).not.toContain('lastValid');
  press(checkbox('slots.reviewer'));
  const rounds = control('reviewRounds');
  const describedBy = rounds.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  expect(host.ownerDocument.getElementById(describedBy ?? '')?.textContent).toBe(
    'conflict.reviewer_disabled',
  );
  for (const radio of rounds.querySelectorAll('[role="radio"][aria-label]'))
    expect(radio.getAttribute('aria-disabled')).toBe('true');
  expect(host.querySelector('[data-plan-header]')?.textContent).toContain('lastValid');
  expect(launch().disabled).toBe(true);
  press(button('undo'));
  expect(host.textContent).not.toContain('lastValid');
  expect(control('reviewRounds').getAttribute('aria-describedby')).toBeNull();
  expect(launch().disabled).toBe(false);
});

it('more than six criteria lock Launch until the person chooses at most six, never cutting any', () => {
  mount({ criteria: lines(8) });
  expect(host.textContent).toContain('limit(8)');
  expect(launch().disabled).toBe(true);
  const counter = host.querySelector('[aria-live="polite"]');
  expect(counter?.textContent).toBe('chosen(0)');
  for (let i = 1; i <= 6; i++) press(checkbox(`Criterion ${i}`));
  expect(counter?.textContent).toBe('chosen(6)');
  expect(checkbox('Criterion 7')?.getAttribute('aria-disabled')).toBe('true');
  expect(checkbox('Criterion 8')?.getAttribute('aria-disabled')).toBe('true');
  press(checkbox('Criterion 8'));
  expect(counter?.textContent).toBe('chosen(6)');
  expect(launch().disabled).toBe(false);
  expect(launched().selectedCriterionIds).toEqual([
    'item_1',
    'item_2',
    'item_3',
    'item_4',
    'item_5',
    'item_6',
  ]);
  const leftOut = host.querySelector('details[data-plan-left-out]');
  expect(leftOut?.hasAttribute('open')).toBe(false);
  expect(leftOut?.querySelector('summary')?.textContent).toBe('leftOut(2)');
  expect(leftOut?.textContent).toContain('Criterion 7');
  expect(leftOut?.textContent).toContain('Criterion 8');
});

it('a criterion over 200 characters is marked and edited in place, not cut', async () => {
  const long = 'x'.repeat(230);
  mount({
    criteria: [
      { itemId: 'item_1', text: 'Short one' },
      { itemId: 'item_2', text: long },
    ],
  });
  expect(host.textContent).toContain('tooLong(230)');
  expect(launch().disabled).toBe(true);
  press(button('edit'));
  const field = host.querySelector<HTMLTextAreaElement>('textarea');
  expect(field?.value).toBe(long);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      'Now short',
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  press(button('save'));
  expect(host.textContent).not.toContain('tooLong');
  expect(launch().disabled).toBe(false);
  expect(launched().editedCriteria).toEqual([{ itemId: 'item_2', text: 'Now short' }]);
});

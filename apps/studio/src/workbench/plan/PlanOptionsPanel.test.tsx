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
const { PlanOptionsPanel } = await import('./PlanOptionsPanel.tsx');

const lines = (count: number): PlanCriterion[] =>
  Array.from({ length: count }, (_, i) => ({
    itemId: `item_${i + 1}`,
    text: `Criterion ${i + 1}`,
  }));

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

function mount(props: { criteria: PlanCriterion[] }) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <PlanOptionsPanel criteria={props.criteria}>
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

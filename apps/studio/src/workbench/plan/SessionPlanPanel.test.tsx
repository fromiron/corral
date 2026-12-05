// @vitest-environment jsdom
import type { WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ services: {} as any }));
const translate = vi.hoisted(() =>
  Object.assign(
    (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
    { has: () => true },
  ),
);
vi.mock('use-intl', () => ({ useTranslations: () => translate }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../useModels.ts', () => ({ useModelProfiles: () => null }));

const { SessionPlanPanel } = await import('./SessionPlanPanel.tsx');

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

it('a work session’s plan takes at most six criteria and saves as the conversation’s Crew', async () => {
  const save = vi.fn(async (request: any) => ({
    ok: true,
    record: { corralId: request.createId },
    changed: { definition: true },
  }));
  const updateSession = vi.fn(async () => ({ ok: true }));
  fixture.services = {
    mode: 'browser',
    live: false,
    repository: { save, updateSession, getSession: vi.fn(async () => ({ revision: 7 })) },
  };
  const session = {
    sessionId: 'session_1',
    projectId: 'project',
    title: 'Checkout',
    objective: 'Ship the checkout',
    revision: 5,
    criteria: Array.from({ length: 7 }, (_, i) => `Line ${i + 1}`),
  } as unknown as WorkSession;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<SessionPlanPanel session={session} />));
  const launch = () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'launch');
  expect(host.querySelector('[data-plan-header] h3')).toBeNull();
  expect(host.textContent).toContain('limit(7)');
  expect(launch()?.disabled).toBe(true);
  for (let i = 1; i <= 6; i++)
    act(() =>
      host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Line ${i}"]`)?.click(),
    );
  expect(launch()?.disabled).toBe(false);
  await act(async () => launch()?.click());
  const request = save.mock.calls[0]?.[0];
  expect(request.createId).toMatch(/^plan_cmd_/);
  expect(request.definition.id).toBe(request.createId);
  expect(updateSession).toHaveBeenCalledWith('session_1', {
    corralId: request.createId,
    criteria: ['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5', 'Line 6'],
    expectedRevision: 7,
  });
  expect(host.textContent).toContain('launched');
});

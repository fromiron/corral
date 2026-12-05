// @vitest-environment jsdom
import type { MeetingView } from '@corral/contracts';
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
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', () => ({
  useTranslations: () => translate,
  useFormatter: () => ({ dateTime: () => 'time' }),
}));
vi.mock('./useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('./AutoModelMenu.tsx', () => ({ AutoModelMenu: () => <span>model</span> }));
vi.mock('./PermissionModePicker.tsx', () => ({
  PermissionModePicker: () => <div data-testid="permission">permission</div>,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: any) => <a href="#t">{children}</a>,
}));

const { MeetingHandoff } = await import('./MeetingHandoff.tsx');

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
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

async function mount(criteria: string[]) {
  const send = vi.fn(async (_id: string, _request: any) => ({
    handoff: { state: 'drafted', targetSessionId: 'work' },
  }));
  fixture.services = {
    mode: 'browser',
    live: false,
    meetingHandoffs: { send, receipt: vi.fn(async () => ({ handoff: null })), list: vi.fn() },
    harnesses: { projectTools: vi.fn(async () => null) },
    repository: { list: vi.fn(async () => []), listSessions: vi.fn(async () => []) },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const decision = {
    versionId: 'v1',
    content: { goal: 'Ship it', acceptanceCriteria: criteria },
  } as unknown as NonNullable<MeetingView['decisions']>[number];
  await act(async () =>
    root?.render(
      <MeetingHandoff
        session={{ sessionId: 'meeting', projectId: 'project' } as WorkSession}
        decision={decision}
        onChange={async () => {}}
      />,
    ),
  );
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === text);
  await act(async () => button('open')?.click());
  return { send, button };
}
const lines = (count: number) => Array.from({ length: count }, (_, i) => `Criterion ${i + 1}`);

it('more than six criteria open the plan and hold Start until six are chosen', async () => {
  const f = await mount(lines(8));
  expect(host.textContent).toContain('limit(8)');
  expect(f.button('heading')).toBeUndefined();
  expect(f.button('start')?.disabled).toBe(true);
  const permission = host.querySelector('[data-testid="permission"]');
  expect(host.querySelector('[data-plan-suggestable]')?.contains(permission)).toBe(false);
  for (let i = 1; i <= 6; i++)
    await act(async () =>
      host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Criterion ${i}"]`)?.click(),
    );
  expect(f.button('start')?.disabled).toBe(false);
  await act(async () => f.button('start')?.click());
  expect(f.send.mock.calls[0]?.[1]).toMatchObject({
    execution: { kind: 'auto' },
    planOptions: {
      pattern: 'write_review',
      selectedCriterionIds: expect.arrayContaining([expect.stringMatching(/^item_/)]),
    },
  });
  expect(f.send.mock.calls[0]?.[1].planOptions.selectedCriterionIds).toHaveLength(6);
});

it('a short decision hands off without a plan until the person opens it', async () => {
  const f = await mount(lines(2));
  expect(host.querySelector('[data-plan-suggestable]')).toBeNull();
  await act(async () => f.button('start')?.click());
  expect(f.send.mock.calls[0]?.[1]).not.toHaveProperty('planOptions');
  for (const [, request] of f.send.mock.calls) expect(request.execution.kind).toBe('auto');
});

it('an opened plan travels with the handoff', async () => {
  const f = await mount(lines(2));
  await act(async () => f.button('heading')?.click());
  expect(f.button('heading')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[data-plan-header] h3')?.textContent).toBe('heading');
  await act(async () =>
    host.querySelector<HTMLElement>('[data-plan-control="finalApproval"] [role="switch"]')?.click(),
  );
  await act(async () => f.button('draft')?.click());
  expect(f.send.mock.calls[0]?.[1].planOptions).toMatchObject({ finalApproval: true });
});

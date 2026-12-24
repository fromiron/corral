// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RuntimeCheckpointView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { RuntimeRecovery } from './RuntimeRecovery.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', async () => {
  const { createStore } = await import('zustand');
  const store = createStore(() => ({ projection: null }));
  return { useServices: () => ({ runFor: () => store, ...fixture.services }) };
});
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children,
  useNavigate: () => () => {},
  useRouter: () => ({ invalidate: async () => {} }),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * Every blocker the coordinator can put on a runtime checkpoint, read from its source: the
 * preview pushes them one by one, and the list falls back to one when a checkpoint cannot be
 * loaded. The contract types them as strings, so the catalog has nothing else to check against.
 */
function serverBlockers() {
  const source = readFileSync(
    join(import.meta.dirname, '../../../../packages/core/src/coordinator.ts'),
    'utf8',
  );
  const pushed = [...source.matchAll(/\bblockers\.push\(\s*'([a-z_]+)'\s*\)/g)].map(
    (match) => match[1] as string,
  );
  const listed = [...source.matchAll(/\bblockers:\s*\[([^\]]*)\]/g)].flatMap((match) =>
    [...(match[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((value) => value[1] as string),
  );
  return [...new Set([...pushed, ...listed])].sort();
}

it('has a sentence in both catalogs for every blocker the server can send', () => {
  const blockers = serverBlockers();
  // The source still reads as this test expects it to.
  expect(blockers).toEqual(expect.arrayContaining(['already_resumed', 'checkpoint_corrupt']));
  for (const [locale, messages] of [
    ['en', en],
    ['ko', ko],
  ] as const) {
    const catalog = messages.RuntimeRecovery.blockers as Record<string, string>;
    const missing = blockers.filter((blocker) => !catalog[blocker]?.trim());
    expect({ locale, missing }).toEqual({ locale, missing: [] });
  }
});

it('names manual verification for an interrupted effect and disables the checkpoint start', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const checkpoint = {
    checkpointId: 'checkpoint_unknown',
    contextHash: 'a'.repeat(64),
    tree: null,
    runtime: 'pi-core',
    createdAt: '2026-11-10T00:00:00Z',
    ready: false,
    blockers: ['unsettled_effects'],
  } as unknown as RuntimeCheckpointView;
  const resumeRuntime = vi.fn();
  fixture.services = {
    workspaces: { runtimeCheckpoints: async () => [checkpoint], resumeRuntime },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  cleanups.push(async () => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <RuntimeRecovery runId="run_1" sessionId={null} />
      </IntlProvider>,
    ),
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    en.RuntimeRecovery.manualVerification,
  );
  const start = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === en.RuntimeRecovery.continue,
  );
  expect(start?.disabled).toBe(true);
  start?.click();
  expect(resumeRuntime).not.toHaveBeenCalled();
});

it('writes the checkpoint time in the chosen language, not the browser’s', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const createdAt = '2026-11-10T16:08:27Z';
  const checkpoint = {
    checkpointId: 'checkpoint_1',
    contextHash: 'a'.repeat(64),
    tree: null,
    runtime: 'pi-core',
    createdAt,
    ready: true,
    blockers: [],
  } as unknown as RuntimeCheckpointView;
  fixture.services = { workspaces: { runtimeCheckpoints: async () => [checkpoint] } };
  for (const [locale, messages] of [
    ['en', en],
    ['ko', ko],
  ] as const) {
    const container = document.createElement('div');
    const root = createRoot(container);
    cleanups.push(async () => act(async () => root.unmount()));
    await act(async () =>
      root.render(
        <IntlProvider locale={locale} messages={messages} timeZone="UTC">
          <RuntimeRecovery runId="run_1" sessionId={null} />
        </IntlProvider>,
      ),
    );
    const expected = new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(createdAt));
    expect(container.textContent).toContain(`pi-core · ${expected}`);
  }
});

it('offers the nearest usable checkpoint first and hands the other actions a quieter place', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const at = (id: string, ready: boolean) =>
    ({
      checkpointId: id,
      contextHash: id.repeat(64).slice(0, 64),
      tree: null,
      runtime: 'pi-core',
      createdAt: '2026-11-10T00:00:00Z',
      ready,
      blockers: ready ? [] : ['newer_instruction'],
      manifestHash: 'm',
      sourceSeq: 3,
    }) as unknown as RuntimeCheckpointView;
  const resumeRuntime = vi.fn(async (_request: { checkpointId: string }) => ({ runId: 'run_2' }));
  fixture.services = {
    workspaces: {
      runtimeCheckpoints: async () => [at('a', false), at('b', true), at('c', true)],
      resumeRuntime,
    },
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  cleanups.push(async () => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <RuntimeRecovery
          runId="run_1"
          sessionId="session_1"
          actions={(continuable) => <button type="button">{continuable ? 'quiet' : 'main'}</button>}
        />
      </IntlProvider>,
    ),
  );
  expect(container.querySelector('details')?.open).toBe(false);
  const [first, second] = container.querySelectorAll('button');
  expect(first?.textContent).toBe(en.RuntimeRecovery.resume);
  expect(second?.textContent).toBe('quiet');
  await act(async () => first?.click());
  expect(resumeRuntime.mock.calls[0]?.[0].checkpointId).toBe('b');
});

it('stays out of the conversation when no checkpoint was kept', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fixture.services = { workspaces: { runtimeCheckpoints: async () => [] } };
  const container = document.createElement('div');
  const root = createRoot(container);
  cleanups.push(async () => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <RuntimeRecovery runId="run_1" sessionId="session_1" />
      </IntlProvider>,
    ),
  );
  expect(container.childElementCount).toBe(0);
});

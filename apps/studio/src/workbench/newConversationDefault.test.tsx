// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { ModelChoice } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useNewConversationDefault } from './newConversationDefault.ts';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

async function show(server: { choice: ModelChoice | null; revision: string }) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fixture.services = {
    models: {
      newConversationModel: async () => ({ ...server }),
      setNewConversationModel: async (choice: ModelChoice, revision: string) => {
        if (revision !== server.revision) throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
        Object.assign(server, { choice, revision: `${revision}+` });
        return { ...server };
      },
    },
  };
  let held: ReturnType<typeof useNewConversationDefault> | undefined;
  function Probe() {
    held = useNewConversationDefault();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  return () => held as NonNullable<typeof held>;
}

it('saves over a settings change that left the default alone', async () => {
  const server = { choice: { modelProfile: 'a' } as ModelChoice | null, revision: '1' };
  const held = await show(server);
  expect(held().choice).toEqual({ modelProfile: 'a' });
  server.revision = 'other-setting-changed';
  await act(async () => held().save({ modelProfile: 'b' }));
  expect(server.choice).toEqual({ modelProfile: 'b' });
  expect(held().choice).toEqual({ modelProfile: 'b' });
});

it('does not replace a default chosen elsewhere, and shows that one', async () => {
  const server = { choice: null as ModelChoice | null, revision: '1' };
  const held = await show(server);
  Object.assign(server, { choice: { modelProfile: 'elsewhere' }, revision: '2' });
  await act(async () => {
    await expect(held().save({ modelProfile: 'mine' })).rejects.toThrow();
  });
  expect(server.choice).toEqual({ modelProfile: 'elsewhere' });
  expect(held().choice).toEqual({ modelProfile: 'elsewhere' });
});

it('tells a default that could not be read from one that was never chosen, and reads it again', async () => {
  const server = { choice: { modelProfile: 'beta' } as ModelChoice | null, revision: '1' };
  const answers: Promise<unknown>[] = [
    Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down')),
  ];
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const newConversationModel = vi.fn(async () => (await answers.shift()) ?? { ...server });
  fixture.services = { models: { newConversationModel } };
  let held: ReturnType<typeof useNewConversationDefault> | undefined;
  const Probe = () => {
    held = useNewConversationDefault();
    return null;
  };
  const root = createRoot(document.createElement('div'));
  let answer = (_: unknown) => {};
  await act(async () => root.render(<Probe />));
  expect(held).toMatchObject({ state: 'failed', choice: null });
  answers.push(new Promise((resolve) => (answer = resolve)));
  await act(async () => void held?.reload());
  expect(held?.state).toBe('failed');
  await act(async () => answer(undefined));
  expect(held).toMatchObject({ state: 'ready', choice: { modelProfile: 'beta' } });
  answers.push(Promise.reject(new ApiError(503, 'STORAGE_UNAVAILABLE', 'down')));
  await act(async () => held?.reload());
  expect(held).toMatchObject({ state: 'ready', choice: { modelProfile: 'beta' } });
  await act(async () => root.unmount());
});

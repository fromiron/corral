// @vitest-environment jsdom
import { createMemoryHistory } from '@tanstack/react-router';
import { expect, it } from 'vitest';
import { createStudioRouter } from './router.tsx';

const met = { name: '코리', face: 'horse', revision: 1, updatedAt: '2026-12-24T00:00:00.000Z' };

async function open(entry: string, services: object) {
  const repository = {
    listProjects: async () => [{ projectId: 'default', archivedAt: null }],
    listSessions: async () => [],
  };
  const router = createStudioRouter({ repository, ...services } as never);
  router.update({
    ...router.options,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  await router.load();
  return router.state.location.pathname;
}

it('opens the assistant first only until it has been met', async () => {
  const assistant = (profile: () => Promise<unknown>) => ({ assistant: { profile } });
  expect(
    await open(
      '/',
      assistant(async () => null),
    ),
  ).toBe('/assistant');
  expect(
    await open(
      '/',
      assistant(() => Promise.reject(new Error('unreadable'))),
    ),
  ).toBe('/assistant');
  expect(
    await open(
      '/',
      assistant(async () => met),
    ),
  ).toBe('/projects/default');
  expect(
    await open(
      '/?newSession=true',
      assistant(async () => null),
    ),
  ).toBe('/projects/default');
  expect(await open('/', { assistant: undefined })).toBe('/projects/default');
});

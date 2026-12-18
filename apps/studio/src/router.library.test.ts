// @vitest-environment jsdom
import { createMemoryHistory } from '@tanstack/react-router';
import { expect, it } from 'vitest';
import { createStudioRouter } from './router.tsx';

async function open(entries: string[]) {
  const repository = { listProjects: async () => [{ projectId: 'project_a', archivedAt: null }] };
  const router = createStudioRouter({ repository } as never);
  const history = createMemoryHistory({
    initialEntries: entries,
    initialIndex: entries.length - 1,
  });
  router.update({ ...router.options, history });
  await router.load();
  return { router, history };
}

it('opens Playbooks for /library, keeping its search', async () => {
  const { router, history } = await open(['/inbox', '/library?project=project_a']);
  expect(router.state.location.pathname).toBe('/library/playbooks');
  expect(router.state.location.search).toEqual({ project: 'project_a' });
  expect(history.length).toBe(2);
  history.back();
  await router.load();
  expect(router.state.location.pathname).toBe('/inbox');
});

it('opens the skills view with the project and return destination', async () => {
  const { router } = await open(['/library/skills?project=a&returnTo=%2Fsessions%2Fs']);
  expect(router.state.matches.at(-1)?.routeId).toBe('/library/skills');
  expect(router.state.matches.at(-1)?.search).toMatchObject({
    project: 'a',
    returnTo: '/sessions/s',
  });
});

// @vitest-environment jsdom

import { builtinPlaybooks } from '@corral/core';
import { afterEach, expect, it, vi } from 'vitest';
import { createStudioServices } from './services.tsx';
import { selectionOf } from './workbench/playbook.ts';

vi.stubGlobal(
  'Worker',
  class extends EventTarget {
    postMessage(input: { method?: string; id: number }) {
      if (input.method === 'listRuns')
        this.dispatchEvent(
          new MessageEvent('message', { data: { type: 'result', id: input.id, value: [] } }),
        );
    }
    terminate() {}
  },
);

afterEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});

it.each([
  ['/', true],
  ['/demo', false],
] as const)(
  'keeps model and playbook preferences with the conversation in browser mode %s',
  async (path, persistent) => {
    window.history.replaceState(null, '', path);
    const services = await createStudioServices();
    const project = await services.repository.createProject({ name: 'My project' });
    if (!project.ok) throw new Error(project.message);
    const { projectId } = project.project;
    const book = builtinPlaybooks()[0];
    if (!book) throw new Error('No built-in playbook');
    const made = await services.repository.createSession({
      projectId,
      title: 'Write',
      choice: { modelProfile: 'model-a' },
      playbook: selectionOf(book),
    });
    if (!made.ok) throw new Error(made.message);
    expect(await services.repository.listSessions(projectId)).toMatchObject([made.session]);
    services.disposeRuns();
    const reopened = await createStudioServices();
    expect(reopened.persistent).toBe(persistent);
    expect(await reopened.repository.listSessions(projectId)).toMatchObject(
      persistent ? [made.session] : [],
    );
    reopened.disposeRuns();
  },
);

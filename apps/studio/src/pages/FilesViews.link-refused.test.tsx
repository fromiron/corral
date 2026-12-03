// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsLifecycle, SettingsOperationStatus } from '../workbench/SettingsLifecycle.tsx';
import { WorkFolderSection } from './FilesViews.tsx';

// docs/specs/workbench.md#문맥형-설정: a refused link says why in the form, the reason goes when
// the path changes, and the form's own refusal leaves no settings receipt behind.

const fixture = vi.hoisted(() => ({
  services: {
    mode: 'server',
    workspaces: {
      binding: async () => null,
      bind: async (): Promise<unknown> => null,
    },
  },
}));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const reactRoot = createRoot(container);
  const root = createRootRoute({
    component: () => (
      <SettingsLifecycle>
        <SettingsOperationStatus />
        <WorkFolderSection projectId="project" />
      </SettingsLifecycle>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/' })]),
    history: createMemoryHistory({ initialEntries: ['/?settings=workspace'] }),
  });
  await act(async () => {
    reactRoot.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RouterProvider router={router} />
      </IntlProvider>,
    );
    await router.load();
  });
  cleanups.push(async () => {
    await act(async () => reactRoot.unmount());
    container.remove();
  });
  const field = () => {
    const input = container.querySelector<HTMLInputElement>(
      `input[aria-label="${messages.Files.pathLabel}"]`,
    );
    if (!input) throw new Error('path field expected');
    return input;
  };
  const type = (value: string) =>
    act(async () => {
      const input = field();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const link = () =>
    act(async () => {
      field().form?.requestSubmit();
    });
  return { container, type, link };
}

it.each([
  [
    new ApiError(404, 'TARGET_NOT_FOUND', 'that folder does not exist'),
    messages.Projects.folderRefused.TARGET_NOT_FOUND,
  ],
  [
    new ApiError(400, 'SCHEMA_INVALID', 'the folder path must be absolute'),
    messages.Projects.folderRefused.relative,
  ],
  [
    new ApiError(404, 'TARGET_NOT_FOUND', 'that path is not a folder'),
    messages.Projects.folderRefused.notFolder,
  ],
  [
    new ApiError(403, 'CAPABILITY_DENIED', 'Corral cannot read that folder'),
    messages.Projects.folderRefused.unreadable,
  ],
])(
  'a refused link (%s) says why, with no settings receipt, until another path is typed',
  async (refusal, sentence) => {
    fixture.services.workspaces.bind = async () => {
      throw refusal;
    };
    const view = await mount();
    await view.type('/work/missing');
    await view.link();
    const alert = view.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(sentence);
    expect(view.container.querySelector('[data-testid="settings-operations"]')).toBeNull();
    await view.type('/work/other');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  },
);

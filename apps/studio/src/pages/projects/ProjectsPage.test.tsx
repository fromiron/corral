// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type { ProjectSummary } from '@corral/core';
import { act, type ReactNode, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ProjectsPage } from './ProjectsPage.tsx';

const project = (projectId: string, name: string, change: Partial<ProjectSummary> = {}) =>
  ({
    projectId,
    name,
    description: '',
    revision: 3,
    createdAt: '2026-11-10T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    archivedAt: null,
    ...change,
  }) as ProjectSummary;

const fixture = vi.hoisted(() => ({
  hash: '',
  data: { projects: [] as ProjectSummary[], runs: [] as { projectId: string }[] },
  redraw: () => {},
  navigate: vi.fn(),
  invalidate: vi.fn(async () => {}),
  services: {} as Record<string, unknown>,
}));
vi.mock('../../router.tsx', () => ({
  projectsRoute: {
    useLoaderData: () => {
      const [, redraw] = useReducer((count: number) => count + 1, 0);
      fixture.redraw = redraw;
      return fixture.data;
    },
  },
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#project">{children}</a>,
  useNavigate: () => fixture.navigate,
  useRouter: () => ({ invalidate: fixture.invalidate }),
  useRouterState: ({ select }: { select: (state: { location: { hash: string } }) => unknown }) =>
    select({ location: { hash: fixture.hash } }),
}));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../projects.ts', () => ({
  projectName: (project: { name: string }) => project.name,
  projectOfRun: (run: { projectId: string }) => run.projectId,
  projectsChanged() {},
  useCurrentProject: () => null,
}));
vi.mock('../../desktop.tsx', () => ({ desktop: null }));
vi.mock('../../workbench/GitCloneFolder.tsx', () => ({ GitCloneFolder: () => null }));

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  fixture.hash = '';
  fixture.navigate.mockReset();
  fixture.invalidate.mockClear();
  fixture.data = {
    projects: [
      project('default', 'My project'),
      project('project_b', 'Billing service'),
      project('project_c', 'Old notes', { archivedAt: '2026-11-09T00:00:00.000Z' }),
    ],
    runs: [],
  };
  fixture.services = {
    mode: 'browser',
    workspaces: null,
    repository: {
      createProject: vi.fn(async () => ({ ok: true, project: project('project_new', 'New') })),
      updateProject: vi.fn(async () => ({ ok: true })),
    },
  };
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

async function show(hash = '') {
  fixture.hash = hash;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ProjectsPage />
      </IntlProvider>,
    ),
  );
  await settle();
  return container;
}

/** The new-project form, wherever its dialog is portaled. */
const form = () => document.querySelector<HTMLFormElement>('form#new-project');
const nameField = () =>
  [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])].find(
    (input) => document.querySelector(`label[for="${input.id}"]`)?.textContent === 'Name',
  ) ??
  form()?.querySelector<HTMLInputElement>('input') ??
  null;
const button = (scope: ParentNode, name: string) => {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const type = (control: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('lists the projects first, as a table, with one New project action and no form', async () => {
  const container = await show();
  // One name for the screen: the path bar's "All projects", kept as the outline's heading only.
  const heading = container.querySelector('h1');
  expect(heading?.textContent).toBe(messages.Shell.allProjects);
  expect(heading?.className).toContain('sr-only');
  expect(form()).toBeNull();
  expect(container.textContent).not.toContain('A project keeps its teams and runs apart');
  const rows = [...container.querySelectorAll('table tbody tr')];
  expect(rows.map((row) => row.querySelector('a')?.textContent)).toEqual([
    'My project',
    'Billing service',
  ]);
  // The default project cannot be archived; the others can.
  expect(rows[0]?.querySelector('button')).toBeNull();
  expect(rows[1]?.querySelector('button')?.getAttribute('aria-label')).toBe(
    `${messages.Projects.archive}: Billing service`,
  );
  expect(button(container, messages.Projects.new).textContent).toBe(messages.Projects.new);
});

it('lists the run count of each project, including a project with no runs', async () => {
  fixture.data = {
    ...fixture.data,
    runs: [{ projectId: 'default' }, { projectId: 'default' }],
  };
  const container = await show();
  const meta = [...container.querySelectorAll('table tbody tr')].map(
    (row) => row.querySelectorAll('td')[1]?.textContent,
  );
  expect(meta).toEqual(['2 runs', '0 runs']);
});

it('New project opens a dialog holding the form, its name focused', async () => {
  const container = await show();
  await act(async () => button(container, messages.Projects.new).click());
  await settle();
  expect(form()).not.toBeNull();
  expect(form()?.getAttribute('aria-label')).toBe(messages.Projects.new);
  expect(document.activeElement).toBe(nameField());
});

it('creates the project with the same repository call and opens it', async () => {
  const container = await show();
  await act(async () => button(container, messages.Projects.new).click());
  await settle();
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[1] as HTMLInputElement, 'Billing for client A');
  await act(async () => form()?.requestSubmit());
  await settle();
  const repository = fixture.services.repository as Record<string, ReturnType<typeof vi.fn>>;
  expect(repository.createProject).toHaveBeenCalledTimes(1);
  expect(repository.createProject).toHaveBeenCalledWith({
    name: 'Client A',
    description: 'Billing for client A',
  });
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/projects/$projectId',
    params: { projectId: 'project_new' },
  });
});

it('keeps what was typed when the dialog is closed by accident, and returns focus to New project', async () => {
  const container = await show();
  const trigger = button(container, messages.Projects.new);
  await act(async () => trigger.click());
  await settle();
  await type(nameField() as HTMLInputElement, 'Half typed');
  expect(document.activeElement).toBe(nameField());
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  // The popup leaves once its exit animation's fallback timer runs.
  await act(async () => vi.waitFor(() => expect(form()).toBeNull(), { timeout: 3000 }));
  expect(document.activeElement).toBe(trigger);
  await act(async () => trigger.click());
  await settle();
  expect(nameField()?.value).toBe('Half typed');
});

it('archives and restores a project with its revision, as before', async () => {
  const container = await show();
  const repository = fixture.services.repository as Record<string, ReturnType<typeof vi.fn>>;
  await act(async () => button(container, `${messages.Projects.archive}: Billing service`).click());
  await settle();
  expect(repository.updateProject).toHaveBeenLastCalledWith('project_b', {
    archived: true,
    expectedRevision: 3,
  });
  await act(async () => button(container, 'Show archived (1)').click());
  await act(async () => button(container, `${messages.Projects.restore}: Old notes`).click());
  await settle();
  expect(repository.updateProject).toHaveBeenLastCalledWith('project_c', {
    archived: false,
    expectedRevision: 3,
  });
  expect(fixture.invalidate).toHaveBeenCalled();
});

it('opens the dialog at its name when reached from New project in the sidebar menu', async () => {
  await show('new-project');
  expect(form()?.id).toBe('new-project');
  expect(nameField()).not.toBeNull();
  expect(document.activeElement).toBe(nameField());
});

it('leaves the dialog closed when the projects page opens without the hash', async () => {
  await show('');
  expect(form()).toBeNull();
});

it('a creation failure leaves editable fields and does not offer to open a nonexistent project', async () => {
  const bind = vi.fn();
  fixture.services = {
    ...fixture.services,
    mode: 'server',
    workspaces: { bind },
    repository: { createProject: async () => ({ ok: false, message: 'Storage unavailable' }) },
  };
  await show('new-project');
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[2] as HTMLInputElement, '/work/client-a');
  await act(async () => form()?.requestSubmit());
  await settle();
  expect(form()?.querySelector('[role="alert"]')?.textContent).toContain('Storage unavailable');
  expect(form()?.getAttribute('aria-label')).toBe(messages.Projects.new);
  expect(form()?.textContent).not.toContain(messages.Projects.openWithoutFolder);
  expect(nameField()?.value).toBe('Client A');
  expect(nameField()?.disabled).toBe(false);
  expect(inputs[2]?.value).toBe('/work/client-a');
  expect(bind).not.toHaveBeenCalled();
  expect(fixture.navigate).not.toHaveBeenCalled();
});

it('a refused folder link keeps the dialog open with the cause, and linking again makes no second project', async () => {
  const bind = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(404, 'TARGET_NOT_FOUND', 'that folder does not exist'))
    .mockResolvedValueOnce({ projectId: 'project_new' });
  const configure = vi.fn(async () => ({ projectId: 'project_new' }));
  fixture.services = { ...fixture.services, mode: 'server', workspaces: { bind, configure } };
  const container = await show();
  await act(async () => button(container, messages.Projects.new).click());
  await settle();
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[2] as HTMLInputElement, '/work/clinet-a');
  await act(async () => form()?.requestSubmit());
  await settle();
  expect(form()).not.toBeNull();
  expect(form()?.textContent).toContain(messages.Projects.folderRefused.TARGET_NOT_FOUND);
  expect(form()?.getAttribute('aria-label')).toBe('Project created · Folder not linked');
  expect(form()?.textContent).toContain(
    'The project will stay in the list if you close this dialog.',
  );
  expect(fixture.navigate).not.toHaveBeenCalled();
  const footer = form() as HTMLFormElement;
  expect(button(footer, messages.Projects.openWithoutFolder)).toBeDefined();
  const folderInput = [...footer.querySelectorAll<HTMLInputElement>('input')][2];
  await type(folderInput as HTMLInputElement, '/work/client-a');
  expect(form()?.textContent).not.toContain(messages.Projects.folderRefused.TARGET_NOT_FOUND);
  expect(form()?.textContent).toContain(
    'The project will stay in the list if you close this dialog.',
  );
  await act(async () => button(footer, messages.Projects.linkAgain).click());
  await settle();
  const repository = fixture.services.repository as Record<string, ReturnType<typeof vi.fn>>;
  expect(repository.createProject).toHaveBeenCalledTimes(1);
  expect(bind).toHaveBeenLastCalledWith('project_new', '/work/client-a');
  expect(configure).not.toHaveBeenCalled();
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/projects/$projectId',
    params: { projectId: 'project_new' },
  });
});

it('links the chosen folder with the project and asks for no trust', async () => {
  const bind = vi.fn(async () => ({ projectId: 'project_new' }));
  const configure = vi.fn(async () => ({ projectId: 'project_new' }));
  fixture.services = { ...fixture.services, mode: 'server', workspaces: { bind, configure } };
  const container = await show();
  await act(async () => button(container, messages.Projects.new).click());
  await settle();
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[2] as HTMLInputElement, '/work/client-a');
  expect(form()?.querySelector('[role="switch"]')).toBeNull();
  await act(async () => form()?.requestSubmit());
  await settle();
  expect(bind).toHaveBeenCalledWith('project_new', '/work/client-a');
  expect(configure).not.toHaveBeenCalled();
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/projects/$projectId',
    params: { projectId: 'project_new' },
  });
});

it('a refused folder link can be left for the project without a folder', async () => {
  const bind = vi.fn(async () => {
    throw new ApiError(400, 'SCHEMA_INVALID', 'choose a project folder');
  });
  fixture.services = { ...fixture.services, mode: 'server', workspaces: { bind } };
  const container = await show();
  await act(async () => button(container, messages.Projects.new).click());
  await settle();
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[2] as HTMLInputElement, '/');
  await act(async () => form()?.requestSubmit());
  await settle();
  expect(form()?.textContent).toContain(messages.Projects.folderRefused.SCHEMA_INVALID);
  await act(async () =>
    button(form() as HTMLFormElement, messages.Projects.openWithoutFolder).click(),
  );
  await settle();
  const repository = fixture.services.repository as Record<string, ReturnType<typeof vi.fn>>;
  expect(repository.createProject).toHaveBeenCalledTimes(1);
  expect(bind).toHaveBeenCalledTimes(1);
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: '/projects/$projectId',
    params: { projectId: 'project_new' },
  });
});

it('a dialog closed after a refused folder link reads the list again, so the new project shows', async () => {
  const bind = vi.fn(async () => {
    throw new ApiError(404, 'TARGET_NOT_FOUND', 'that folder does not exist');
  });
  fixture.services = { ...fixture.services, mode: 'server', workspaces: { bind } };
  const container = await show();
  const trigger = button(container, messages.Projects.new);
  await act(async () => trigger.click());
  await settle();
  const inputs = [...(form()?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  await type(inputs[0] as HTMLInputElement, 'Client A');
  await type(inputs[2] as HTMLInputElement, '/work/missing');
  await act(async () => form()?.requestSubmit());
  await settle();
  fixture.invalidate.mockClear();
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  await act(async () => vi.waitFor(() => expect(form()).toBeNull(), { timeout: 3000 }));
  expect(fixture.invalidate).toHaveBeenCalled();
  await act(async () => trigger.click());
  await settle();
  expect(nameField()?.value).toBe('');
  expect(form()?.textContent).not.toContain(messages.Projects.folderRefused.TARGET_NOT_FOUND);
  const repository = fixture.services.repository as Record<string, ReturnType<typeof vi.fn>>;
  expect(repository.createProject).toHaveBeenCalledTimes(1);
});

it('says when each project was saved in the studio relative time, "Just now" under a minute', async () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  fixture.data = {
    ...fixture.data,
    projects: [
      project('default', 'My project', { updatedAt: ago(3_000) }),
      project('project_b', 'Billing service', { updatedAt: ago(0) }),
      project('project_d', 'Release notes', { updatedAt: ago(2 * 3_600_000) }),
    ],
  };
  const container = await show();
  const saved = [...container.querySelectorAll('tbody tr')].map(
    (row) => row.querySelectorAll('td')[2]?.textContent,
  );
  // One wording for "just saved" across the studio, never "3 seconds ago" beside "now".
  expect(saved).toEqual([messages.Sessions.justNow, messages.Sessions.justNow, '2 hours ago']);
});

it('hands the focus to the project beside it when the archived row leaves the list', async () => {
  const container = await show();
  fixture.invalidate.mockImplementationOnce(async () => {
    fixture.data = {
      ...fixture.data,
      projects: fixture.data.projects.map((item) =>
        item.projectId === 'project_b' ? { ...item, archivedAt: '2026-11-11T00:00:00.000Z' } : item,
      ),
    };
    fixture.redraw();
  });
  const archive = button(container, `${messages.Projects.archive}: Billing service`);
  archive.focus();
  await act(async () => archive.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.activeElement?.closest('tr')?.textContent).toContain('My project');
});

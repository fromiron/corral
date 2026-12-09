// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { WorkbenchTasks } from './WorkbenchTasks.tsx';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...props
  }: {
    to: string;
    params: { sessionId: string };
    search: Record<string, string>;
    children?: ReactNode;
  }) => (
    <a
      {...props}
      href={`${to.replace('$sessionId', params.sessionId)}?${new URLSearchParams(search)}`}
    >
      {children}
    </a>
  ),
}));

const fixture = vi.hoisted(() => ({ workspaces: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({
  useServices: () => ({ mode: 'server', workspaceId: 'host', workspaces: fixture.workspaces }),
}));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <WorkbenchTasks sessionId="session" projectId="project" />
      </IntlProvider>,
    ),
  );
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) => element.getAttribute('aria-label') === name,
    );
  return { container, button };
}

const task = (state: string) => ({
  operationId: 'task_1',
  script: 'dev',
  command: 'vite',
  packageManager: 'pnpm',
  state,
  createdAt: 'x',
  updatedAt: 'x',
});

it('lists scripts without running them and starts one only on request', async () => {
  let tasks: ReturnType<typeof task>[] = [];
  const startTask = vi.fn(async () => {
    tasks = [task('running')];
    return tasks[0];
  });
  const stopTask = vi.fn(async () => {
    tasks = [task('cancelled')];
    return tasks[0];
  });
  fixture.workspaces = {
    worktree: vi.fn(async () => ({ bindingId: 'binding', copyGeneration: 2, missing: false })),
    tasks: vi.fn(async () => ({
      candidates: { packageManager: 'pnpm', scripts: [{ name: 'dev', command: 'vite' }] },
      tasks,
    })),
    taskOutput: vi.fn(async () => ({
      text: 'ready on 5173',
      nextOffset: 13,
      bytes: 13,
      truncated: false,
    })),
    startTask,
    stopTask,
  };
  const f = await mount();
  expect(f.container.textContent).toContain('dev');
  expect(startTask).not.toHaveBeenCalled();
  await act(async () => f.button('Run dev')?.click());
  expect(startTask).toHaveBeenCalledWith('session', {
    operationId: expect.stringMatching(/^task_/),
    target: {
      hostId: 'host',
      projectId: 'project',
      bindingId: 'binding',
      sessionId: 'session',
      copyGeneration: 2,
    },
    script: 'dev',
  });
  expect(f.container.textContent).toContain('ready on 5173');
  await act(async () => f.button('Stop dev')?.click());
  expect(stopTask).toHaveBeenCalledWith('session', 'task_1');
});

it.each([
  ['terminal_active', messages.Errors.terminalActive],
  ['terminal_cleanup_unconfirmed', messages.Errors.terminalUnconfirmed],
] as const)(
  'a start the terminal holds back says so and leads to the terminal (%s)',
  async (reason, sentence) => {
    fixture.workspaces = {
      worktree: vi.fn(async () => ({ bindingId: 'binding', copyGeneration: 2, missing: false })),
      tasks: vi.fn(async () => ({
        candidates: { packageManager: 'pnpm', scripts: [{ name: 'dev', command: 'vite' }] },
        tasks: [],
      })),
      startTask: vi.fn(async () => {
        throw new ApiError(
          409,
          'RUN_ALREADY_ACTIVE',
          'working copy terminal writer terminal_7f3a has not released ownership',
          { reason },
        );
      }),
    };
    const f = await mount();
    await act(async () => f.button('Run dev')?.click());
    const alert = f.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(sentence);
    expect(alert?.textContent).not.toMatch(/terminal_7f3a|RUN_ALREADY_ACTIVE|working copy/);
    expect(alert?.querySelector('a')?.getAttribute('href')).toBe(
      '/sessions/session?panel=terminal',
    );
    expect(alert?.querySelector('a')?.textContent).toBe(messages.Refusal.openTerminal);
  },
);

it('a script that exited with a failure says its exit code', async () => {
  fixture.workspaces = {
    tasks: vi.fn(async () => ({
      candidates: { packageManager: 'pnpm', scripts: [{ name: 'dev', command: 'vite' }] },
      tasks: [{ ...task('failed'), exitCode: 1 }],
    })),
    taskOutput: vi.fn(async () => ({ text: '', nextOffset: 0, bytes: 0, truncated: false })),
  };
  const f = await mount();
  expect(f.container.textContent).toContain('Failed · exit code 1');
});

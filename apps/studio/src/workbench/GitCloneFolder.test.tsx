// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { GitCloneFolder } from './GitCloneFolder.tsx';

vi.mock('../services.tsx', () => ({ useServices: () => ({ mode: 'server' }) }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const operation = (id: string, more: Record<string, unknown>) => ({
  id,
  commandId: `clone_${id}`,
  destination: `/work/${id}`,
  progress: '',
  cleanupConfirmed: false,
  partialDirectory: false,
  ...more,
});

async function mount(answer: (path: string, init?: RequestInit) => Response) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), 'http://studio.test').pathname;
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'fixture' });
    return answer(path, init);
  });
  vi.stubGlobal('fetch', fetch);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <GitCloneFolder onSelect={() => {}} />
      </IntlProvider>,
    ),
  );
  return { container, fetch };
}

it('says each clone by its state in its own words, never the server’s progress text', async () => {
  const view = await mount(() =>
    Response.json({
      operations: [
        operation('a', { state: 'running', progress: 'Receiving objects:  42% (21/50)' }),
        operation('b', { state: 'failed', error: { code: 'GIT_CLONE_AUTH_REQUIRED' } }),
        operation('c', { state: 'cancelled' }),
        operation('d', { state: 'interrupted' }),
        operation('e', { state: 'failed', error: { code: 'GIT_NOT_INSTALLED' } }),
      ],
    }),
  );
  await vi.waitFor(
    () => expect(view.container.textContent).toContain(messages.GitClone.state.interrupted),
    { timeout: 10_000 },
  );
  const text = view.container.textContent ?? '';
  expect(text).toContain(`${messages.GitClone.state.receiving} 42%`);
  expect(text).toContain(messages.Errors.cloneAuth);
  expect(text).toContain(messages.Errors.cloneCancelled);
  expect(text).toContain(messages.Errors.gitMissing);
  expect(text).not.toContain('Receiving objects');
});

it('puts a refused destination under its field, and editing the field clears it', async () => {
  const view = await mount((_path, init) =>
    init?.method === 'POST'
      ? Response.json({ error: { code: 'GIT_CLONE_DESTINATION_EXISTS' } }, { status: 409 })
      : Response.json({ operations: [] }),
  );
  const [source, destination] = [...view.container.querySelectorAll('input')];
  const type = (input: HTMLInputElement | undefined, value: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type(source, 'https://example.test/repo.git');
  await type(destination, '/work/repo');
  await act(async () =>
    [...view.container.querySelectorAll('button')]
      .find((button) => button.textContent === messages.GitClone.start)
      ?.click(),
  );
  await vi.waitFor(() => expect(destination?.getAttribute('aria-invalid')).toBe('true'), {
    timeout: 10_000,
  });
  const said = document.getElementById(destination?.getAttribute('aria-describedby') ?? '');
  expect(said?.textContent).toBe(messages.Errors.cloneExists);
  await type(destination, '/work/other');
  expect(destination?.hasAttribute('aria-invalid')).toBe(false);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

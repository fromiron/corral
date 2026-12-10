// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ServerUnreachable } from '../../sessionConnection.ts';
import { ErrorView, PageErrorView, SessionMissingView } from './RootLayout.tsx';

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
  useRouter: () => ({ invalidate: async () => {} }),
}));

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0)) await undo();
  vi.unstubAllGlobals();
});

async function show(error: unknown) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages}>
        <ErrorView error={error as Error} reset={() => {}} />
      </IntlProvider>,
    ),
  );
  return container.querySelector('[role="alert"] h2')?.textContent;
}

it('says a refusal for too many requests in its own words, not the server’s', async () => {
  expect(await show(new ApiError(429, 'LIMIT_REACHED', 'local request rate exceeded'))).toBe(
    messages.Studio.tooManyRequests,
  );
});

it('says any other failure in its own words too, never the server’s or a proxy’s', async () => {
  expect(await show(new ApiError(500, 'UNKNOWN', 'disk is full'))).toBe(messages.Studio.pageFailed);
  expect(await show(new ApiError(409, 'LIMIT_REACHED', 'the queue is full'))).toBe(
    messages.Errors.limit,
  );
  expect(await show(new ApiError(502, 'UNKNOWN', 'Bad Gateway'))).toBe(messages.Errors.unreachable);
});

it('says an unreachable server in the page’s words alone', async () => {
  expect(await show(new ServerUnreachable())).toBe(messages.Studio.connectionFailed);
});

it.each(['at startup', 'inside a page'])(
  'reopens the current desktop workspace after session expiry %s',
  async (where) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const reopenWorkspace = vi.fn(async () => {});
    vi.stubGlobal('corralDesktop', { reopenWorkspace });
    const container = document.createElement('div');
    const root = createRoot(container);
    cleanup.push(async () => {
      await act(async () => root.unmount());
    });
    await act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          {where === 'at startup' ? (
            <SessionMissingView />
          ) : (
            <PageErrorView
              error={new ApiError(401, 'SESSION_INVALID', 'expired')}
              reset={() => {}}
            />
          )}
        </IntlProvider>,
      ),
    );
    const action = container.querySelector('button');
    expect(action?.textContent).toBe('Reopen workspace');
    await act(async () => action?.click());
    expect(reopenWorkspace).toHaveBeenCalledOnce();
  },
);

it('is every page’s error view, so a page that fails keeps the sidebar and top bar', async () => {
  const { createStudioRouter } = await import('../../router.tsx');
  const router = createStudioRouter({} as Parameters<typeof createStudioRouter>[0]);
  expect(router.options.defaultErrorComponent).toBe(PageErrorView);
});

it('leaves an expired session to the layout’s one notice when a page under it fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const render = (error: Error) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <PageErrorView error={error} reset={() => {}} />
        </IntlProvider>,
      ),
    );
  await render(new ApiError(401, 'SESSION_INVALID', 'session expired'));
  expect(container.textContent).not.toContain(messages.Studio.sessionMissing);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('button')?.textContent).toBe(messages.Studio.retryConnection);
  await render(new ServerUnreachable());
  expect(container.querySelector('[role="alert"] h2')?.textContent).toBe(
    messages.Studio.connectionFailed,
  );
});

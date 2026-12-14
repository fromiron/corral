// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { stubBrowser } from '../../pages/session/sessionShell.fixture.tsx';
import { SitePermissionsDialog } from './BrowserMenuDialogs.tsx';
import { createFakeBrowserBridge } from './fakeBrowserBridge.ts';

// A studio dialog's ✕ is named in the app's language, not the kit's English "Close".

vi.mock('../../services.tsx', () => ({
  useServices: () => ({
    workspaces: { worktree: async () => ({ bindingId: 'bound', copyGeneration: 3 }) },
    harnesses: {
      projectTools: async () => ({
        visualScenarios: [
          {
            scenarioId: 'dashboard',
            revision: 2,
            name: 'Dashboard',
            serviceCommandId: 'local-app',
            route: '/dashboard',
          },
        ],
      }),
    },
  }),
}));

const disposals: (() => Promise<void>)[] = [];
beforeEach(() => {
  const restore = stubBrowser();
  disposals.push(async () => restore());
});
afterEach(async () => {
  for (const dispose of disposals.splice(0).reverse()) await dispose();
  vi.unstubAllGlobals();
});

it('한국어에서 대화상자의 ✕는 "닫기"라는 이름이다 (반례: 킷의 영어 "Close")', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="ko" messages={ko} timeZone="UTC">
        <SitePermissionsDialog
          bridge={createFakeBrowserBridge()}
          projectId="project_a"
          origin="https://meet.example"
          onClose={() => {}}
        />
      </IntlProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const dialog = document.querySelector('[role="dialog"]');
  const names = [...(dialog?.querySelectorAll('button') ?? [])].map(
    (button) => button.getAttribute('aria-label') ?? button.textContent?.trim(),
  );
  expect(names).toContain(ko.Common.close);
  expect(names).not.toContain('Close');
});

it('선택한 테스트 로그인 이름과 시나리오만 메인 프로세스에 전달한다', async () => {
  const { TestSignInDialog } = await import('./TestSignInDialog.tsx');
  const save = vi.fn(async () => {});
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="ko" messages={ko} timeZone="UTC">
        <TestSignInDialog
          tabId="app_tab"
          origin="http://127.0.0.2:5182"
          sessionId="session"
          projectId="project"
          epoch={3}
          save={save}
          onClose={() => {}}
        />
      </IntlProvider>,
    ),
  );
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('Dashboard');
  const button = dialog?.querySelector<HTMLButtonElement>('button[type="submit"]');
  expect(button?.disabled).toBe(true);
  const enter = async (name: string, value: string) => {
    const input = dialog?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    const assign = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!input || !assign) throw new Error('Expected sign-in field');
    await act(async () => {
      assign.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await enter('cookies', 'app_test, csrf_test');
  await enter('signedInText', '로그아웃');
  expect(button?.disabled).toBe(false);
  await act(async () => button?.click());
  expect(save).toHaveBeenCalledExactlyOnceWith(
    'app_tab',
    {
      sessionId: 'session',
      projectId: 'project',
      origin: 'http://127.0.0.2:5182',
      bindingId: 'bound',
      copyGeneration: 3,
      scenarioId: 'dashboard',
      scenarioRevision: 2,
      signedInText: '로그아웃',
      cookies: ['app_test', 'csrf_test'],
      localStorage: [],
      indexedDB: [],
    },
    3,
  );
});

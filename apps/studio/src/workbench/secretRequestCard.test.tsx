// @vitest-environment jsdom
import type { Receipt } from '@corral/contracts';
import type { ApprovalView } from '@corral/core';
import { SecretRequestCard } from '@corral/react/components';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { projectionWith, sessionStore } from '../../../../packages/react/src/stories/fixtures.tsx';

const approval = (envSlots: string[]) =>
  ({
    approvalId: 'approval_secret',
    kind: 'user_action',
    subjectVersionIds: ['secret_body'],
    criteriaVersionId: null,
    status: 'pending',
    tool: {
      purpose: 'secret',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'effect_1',
      toolCallId: 'tool_1',
      bodyRef: 'secret_body',
      fingerprint: 'a'.repeat(64),
      deadline: '2099-10-18T00:00:00.000Z',
    },
    secretRequest: {
      requestId: 'approval_secret',
      hostId: 'host',
      runId: 'run_story',
      executionId: 'exec_1',
      attemptNo: 1,
      effectId: 'effect_1',
      operationId: 'op_1',
      workspaceRef: { kind: 'session', sessionId: 'session_1' },
      copyGeneration: 1,
      planFingerprint: 'c'.repeat(64),
      commandPreview: 'npm publish',
      shell: 'bash',
      cwd: '.',
      workspaceKind: 'worktree',
      envSlots,
      reason: '',
      revision: 3,
    },
  }) as unknown as ApprovalView;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(envSlots: string[], receipt: Receipt = { status: 'applied' } as Receipt) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const respondToSecret = vi.fn(async () => receipt);
  const session = sessionStore({
    projection: projectionWith({
      status: 'awaiting_user',
      approvals: { approval_secret: approval(envSlots) },
    }),
    respondToSecret,
  });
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
        <SecretRequestCard session={session} />
      </IntlProvider>,
    ),
  );
  const field = (name: string) => {
    const label = [...container.querySelectorAll('label')].find(
      (node) => node.textContent === name,
    );
    return container.querySelector<HTMLInputElement>(`#${CSS.escape(label?.htmlFor ?? '')}`);
  };
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === name,
    );
  const type = async (input: HTMLInputElement | null, value: string) =>
    act(async () => {
      input?.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const enter = async (target: Element | null, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      target?.dispatchEvent(event);
    });
    return event;
  };
  return { respondToSecret, field, button, type, enter };
}

it('moves Enter to the next empty slot, then to Pass, and never passes the values itself', async () => {
  const f = await mount(['NPM_TOKEN', 'GITHUB_TOKEN', 'SENTRY_TOKEN']);
  const [npm, github, sentry] = ['NPM_TOKEN', 'GITHUB_TOKEN', 'SENTRY_TOKEN'].map(f.field);
  await f.type(github ?? null, 'gh_value');
  await f.type(npm ?? null, 'npm_value');
  await f.enter(npm ?? null);
  expect(document.activeElement).toBe(sentry);
  await f.type(sentry ?? null, 'sentry_value');
  await f.enter(sentry ?? null);
  expect(document.activeElement).toBe(f.button('Pass'));
  expect(f.respondToSecret).not.toHaveBeenCalled();
});

it('leaves the focus while a word is composed, on a held key and with a modifier', async () => {
  const f = await mount(['NPM_TOKEN', 'GITHUB_TOKEN']);
  const npm = f.field('NPM_TOKEN');
  await f.type(npm, 'npm_value');
  await f.enter(npm, { isComposing: true });
  await f.enter(npm, { repeat: true });
  await f.enter(npm, { ctrlKey: true });
  expect(document.activeElement).toBe(npm);
  const held = await f.enter(f.button('Pass') ?? null, { repeat: true });
  expect(held.defaultPrevented).toBe(true);
  expect(f.respondToSecret).not.toHaveBeenCalled();
});

it('brings the focus back to the first slot after a refusal that can be tried again', async () => {
  const f = await mount(['NPM_TOKEN', 'GITHUB_TOKEN'], {
    status: 'rejected',
    error: { message: 'The host is busy' },
  } as Receipt);
  await f.type(f.field('NPM_TOKEN'), 'npm_value');
  await f.type(f.field('GITHUB_TOKEN'), 'gh_value');
  await act(async () => {
    f.button('Pass')?.focus();
    f.button('Pass')?.click();
  });
  await act(async () => {});
  expect(document.activeElement).toBe(f.field('NPM_TOKEN'));
});

it('keeps the focus off the slots when the request is no longer current', async () => {
  const f = await mount(['NPM_TOKEN'], {
    status: 'rejected',
    error: { code: 'REVISION_CONFLICT', message: 'owner moved' },
  } as unknown as Receipt);
  await f.type(f.field('Value'), 'npm_value');
  await act(async () => {
    f.button('Pass')?.focus();
    f.button('Pass')?.click();
  });
  await act(async () => {});
  expect(document.activeElement).not.toBe(f.field('Value'));
});

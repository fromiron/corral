// @vitest-environment jsdom
import {
  DEFAULT_PR_BODY_SETTINGS,
  type PrBodySettings,
  type PullRequestImagesConfig,
  pullRequestSections,
} from '@corral/contracts';
import { renderPrBlock } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { SettingsNavigationContext } from '../../workbench/navigation.ts';
import { PullRequestBodySettingsPage } from './PullRequestBodySettingsPage.tsx';
import { prBlockInner, SAMPLE_INPUT, SAMPLE_RENDER, samplePrBody } from './prBodySample.ts';

// docs/specs/features/pull-requests.md, "PR에 싣는 것": the pane is the sample, and its
// switches save one project's settings.

const services = vi.hoisted(() => ({ automation: undefined as unknown, mode: 'server' }));
vi.mock('../../services.tsx', () => ({ useServices: () => services }));
vi.mock('../../workbench/SettingsLifecycle.tsx', () => ({
  useSettingsTask: () => async (task: () => Promise<unknown>) => task(),
  useSettingsForm: () => async () => true,
}));

Element.prototype.getAnimations ??= () => [];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
  services.mode = 'server';
});

type Save = (projectId: string, settings: PrBodySettings) => Promise<{ settings: PrBodySettings }>;
const echo: Save = async (_projectId, settings) => ({ settings });

async function mount({
  stored = {},
  save = echo,
  capture = { mode: 'off' },
  read,
}: {
  stored?: Record<string, PrBodySettings>;
  save?: Save;
  capture?: PullRequestImagesConfig;
  read?: (projectId: string) => Promise<{ settings: PrBodySettings }>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const savePrBody = vi.fn(save);
  services.automation = {
    prBody:
      read ??
      (async (projectId: string) => ({
        settings: stored[projectId] ?? DEFAULT_PR_BODY_SETTINGS,
      })),
    savePrBody,
    prImages: async () => ({ config: capture, originRepository: 'acme/widgets' }),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const show = async (projectId: string) => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <SettingsNavigationContext.Provider
            value={{
              projects: [],
              projectId,
              returnTo: '/projects',
              search: {},
              link: (section) => ({ to: '/settings', search: { section }, resetScroll: false }),
            }}
          >
            <PullRequestBodySettingsPage />
          </SettingsNavigationContext.Provider>
        </IntlProvider>,
      );
    });
    await act(async () => {});
  };
  await show('alpha');
  const control = (key: keyof PrBodySettings) =>
    container.querySelector<HTMLElement>(`[data-pr-body-switch="${key}"] [role="switch"]`);
  const checked = (key: keyof PrBodySettings) => control(key)?.getAttribute('aria-checked');
  const flip = async (key: keyof PrBodySettings) => {
    await act(async () => {
      control(key)?.click();
    });
  };
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent === label,
    );
  const part = (key: string) => container.querySelector(`[data-pr-body-part="${key}"]`);
  return { container, savePrBody, show, control, checked, flip, button, part };
}

function gate() {
  const waiting: { settle: () => void; fail: () => void }[] = [];
  const save: Save = (_projectId, settings) =>
    new Promise((resolve, reject) => {
      waiting.push({
        settle: () => resolve({ settings }),
        fail: () => reject(new Error('offline')),
      });
    });
  return { waiting, save };
}

it('draws the block the server would write, cut into the parts each switch covers', () => {
  for (const settings of [
    DEFAULT_PR_BODY_SETTINGS,
    { ...DEFAULT_PR_BODY_SETTINGS, attempts: false, claims: false },
    { ...DEFAULT_PR_BODY_SETTINGS, testing: false, summaryOrigin: false },
    { ...DEFAULT_PR_BODY_SETTINGS, evidence: false },
  ]) {
    const block = prBlockInner(renderPrBlock(SAMPLE_INPUT, settings, SAMPLE_RENDER));
    const written = [...pullRequestSections(block)].map((section) =>
      block.slice(section.start, section.end).split('\n').slice(1).join('\n'),
    );
    const shown = samplePrBody(settings, 'one_click')
      .filter((section) => section.on && section.key && section.key !== 'decisionOnOneClick')
      .map((section) =>
        section.parts
          .filter((part) => part.on)
          .flatMap((part) => part.lines)
          .join('\n'),
      );
    expect(shown).toEqual(written);
    expect(written.length).toBe(
      [settings.testing, settings.proofBrief, settings.evidence].filter(Boolean).length,
    );
  }
  const parts = samplePrBody(DEFAULT_PR_BODY_SETTINGS, 'one_click').at(-1)?.parts ?? [];
  expect(parts.map((part) => part.key)).toEqual([
    null,
    'attempts',
    'files',
    'claims',
    'howItRan',
    'summaryOrigin',
  ]);
  for (const part of parts) expect(part.lines.join('').trim()).not.toBe('');
});

it('shows a flip at once and saves the whole set with one PUT', async () => {
  const held = gate();
  const view = await mount({ save: held.save });
  expect(view.container.querySelectorAll('h1, h2')).toHaveLength(1);
  expect(view.checked('attempts')).toBe('true');
  expect(view.part('attempts')?.querySelector('table')).toBeTruthy();

  await view.flip('attempts');
  expect(view.checked('attempts')).toBe('false');
  expect(view.part('attempts')?.querySelector('table')).toBeNull();
  expect(view.savePrBody).toHaveBeenCalledTimes(1);
  expect(view.savePrBody).toHaveBeenCalledWith('alpha', {
    ...DEFAULT_PR_BODY_SETTINGS,
    attempts: false,
  });
  await act(async () => held.waiting[0]?.settle());
  expect(view.checked('attempts')).toBe('false');
  expect(view.savePrBody).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

it('holds a second flip made during a save and sends it next', async () => {
  const held = gate();
  const view = await mount({ save: held.save });
  await view.flip('attempts');
  await view.flip('claims');
  await view.flip('files');
  expect([view.checked('attempts'), view.checked('claims'), view.checked('files')]).toEqual([
    'false',
    'false',
    'false',
  ]);
  expect(view.control('claims')?.matches('[disabled], [aria-disabled="true"]')).toBe(false);
  expect(view.savePrBody).toHaveBeenCalledTimes(1);

  await act(async () => held.waiting[0]?.settle());
  expect(view.savePrBody).toHaveBeenCalledTimes(2);
  expect(view.savePrBody).toHaveBeenLastCalledWith('alpha', {
    ...DEFAULT_PR_BODY_SETTINGS,
    attempts: false,
    claims: false,
    files: false,
  });
  await act(async () => held.waiting[1]?.settle());
  expect([view.checked('attempts'), view.checked('claims'), view.checked('files')]).toEqual([
    'false',
    'false',
    'false',
  ]);
  expect(view.savePrBody).toHaveBeenCalledTimes(2);
});

it('goes back to the saved value when a save fails, and says so once with a way to retry', async () => {
  const held = gate();
  const view = await mount({ save: held.save });
  await view.flip('testing');
  expect(view.checked('testing')).toBe('false');
  await act(async () => held.waiting[0]?.fail());
  expect(view.checked('testing')).toBe('true');
  const alerts = view.container.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.textContent).toBe(
    messages.PullRequestBody.saveFailed + messages.PullRequestBody.retry,
  );

  await act(async () => view.button(messages.PullRequestBody.retry)?.click());
  expect(view.checked('testing')).toBe('false');
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
  expect(view.savePrBody).toHaveBeenCalledTimes(2);
  await act(async () => held.waiting[1]?.settle());
  expect(view.checked('testing')).toBe('false');
});

it('never shows one project the values of another', async () => {
  const reads = new Map<string, (settings: PrBodySettings) => void>();
  const view = await mount({
    read: (projectId) =>
      new Promise((resolve) => reads.set(projectId, (settings) => resolve({ settings }))),
  });
  await act(async () => reads.get('alpha')?.({ ...DEFAULT_PR_BODY_SETTINGS, attempts: false }));
  expect(view.checked('attempts')).toBe('false');

  await view.show('beta');
  expect(view.container.querySelectorAll('[role="switch"]')).toHaveLength(0);
  await act(async () => reads.get('beta')?.(DEFAULT_PR_BODY_SETTINGS));
  expect(view.checked('attempts')).toBe('true');
  expect(view.savePrBody).not.toHaveBeenCalled();
});

it('gives Decision a switch only on the one-click view', async () => {
  const view = await mount();
  const decision = () => view.container.querySelector('[data-pr-body-section="decision"]');
  expect(view.button(messages.Git.ship.commitPushPr)?.getAttribute('aria-pressed')).toBe('true');
  expect(view.checked('decisionOnOneClick')).toBe('false');
  expect(decision()?.querySelector('h3')?.textContent).toBe('Decision');
  expect(decision()?.textContent).not.toContain('Acceptance criteria');

  await act(async () => view.button(messages.Git.ship.pr)?.click());
  expect(view.control('decisionOnOneClick')).toBeNull();
  expect(decision()?.textContent).toContain('Acceptance criteria');
  expect(view.savePrBody).not.toHaveBeenCalled();
});

it('offers the report commit only where captures have a destination, and no switch works in the demo', async () => {
  const off = await mount();
  expect(off.control('reportCommit')).toBeNull();
  const set = await mount({ capture: { mode: 'same_repo_branch', branch: 'corral-proof-assets' } });
  expect(set.checked('reportCommit')).toBe('false');

  services.mode = 'browser';
  const demo = await mount();
  expect(demo.control('attempts')?.matches('[disabled], [aria-disabled="true"]')).toBe(true);
  await demo.flip('attempts');
  expect(demo.checked('attempts')).toBe('true');
  expect(demo.savePrBody).not.toHaveBeenCalled();
});

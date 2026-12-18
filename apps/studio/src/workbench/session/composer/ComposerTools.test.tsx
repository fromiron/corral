// @vitest-environment jsdom
import type { PlaybookSelection } from '@corral/contracts';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { usePlaybookPicker } from './PlaybookPicker.tsx';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

function Picker() {
  const [pinned, pin] = useState<PlaybookSelection | null>(null);
  const [draft, setDraft] = useState<PlaybookSelection | null | undefined>();
  const box = useRef<HTMLTextAreaElement | null>(null);
  const picker = usePlaybookPicker({
    draft,
    pinned,
    setDraft,
    pin: async (value) => {
      pin(value);
      return true;
    },
    disabled: false,
    returnTo: box,
    onChoose: () => {},
    error: null,
  });
  return (
    <>
      <button type="button" onClick={picker.open}>
        Choose
      </button>
      {picker.chip}
      {picker.dialog}
      <textarea ref={box} />
      <output>
        {picker.current?.kind === 'saved' ? picker.current.ref.id : picker.current?.kind}
      </output>
    </>
  );
}
async function renderPicker() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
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
        <Picker />
      </IntlProvider>,
    ),
  );

  const chip = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="playbook-selection"]');
  const output = () => container.querySelector('output')?.textContent;
  const click = async (name?: string) => {
    const target = name
      ? [
          ...(document.querySelector('[role="dialog"]') ?? document).querySelectorAll('button'),
        ].find((button) => button.textContent?.startsWith(name))
      : chip();
    if (!target) throw new Error('Missing ' + name);
    await act(async () => target.click());
  };
  return { output, click, chip, t: messages.Playbooks };
}
it('edits conditions on the draft and drops them when switching back to the original', async () => {
  const { click, output, t } = await renderPicker();
  await click('Choose');
  await click(t.names['fix-bug']);
  await click();
  const approval = () =>
    [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')].find(
      (el) => el.getAttribute('aria-label') === t.approval,
    );
  if (!approval()) throw Error('Missing adoption control');
  await act(async () => approval()!.click());
  await click(t.apply);
  expect(output()).toBe('draft');
  await click();
  expect(approval()!.getAttribute('aria-checked')).toBe('true');
  await click(t.change);
  await click(t.names['fix-bug']);
  expect(output()).toBe('fix-bug');
  await click();
  expect(approval()!.getAttribute('aria-checked')).toBe('false');
});
it('selects once, pins, skips one request, then restores or removes the pin', async () => {
  const { click, output, chip, t } = await renderPicker();
  await click('Choose');
  await click(t.names['fix-bug']);
  expect(output()).toBe('fix-bug');
  expect(chip()?.textContent).toContain(t.once);
  await click();
  await click(t.pin);
  expect(chip()?.textContent).toContain(t.pinned);
  await click();
  await click(t.skip);
  expect(output()).toBe('');
  expect(chip()?.textContent).toContain(t.skipped);
  await click();
  await click(t.restore);
  expect(output()).toBe('fix-bug');
  await click();
  await click(t.unpin);
  expect(chip()).toBeNull();
  expect(output()).toBe('');
});

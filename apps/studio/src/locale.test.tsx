// @vitest-environment jsdom
import { koMessages } from '@corral/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from './locale.tsx';

afterEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('says an empty required field in the chosen language, and lets it go once filled', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('corral:locale', 'ko');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <LocaleProvider>
        <form>
          <input required aria-label="Name" />
        </form>
      </LocaleProvider>,
    ),
  );
  const field = container.querySelector('input') as HTMLInputElement;
  expect(field.checkValidity()).toBe(false);
  expect(field.validationMessage).toBe(koMessages.Studio.fillField);
  field.value = 'Alpha';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  expect(field.validationMessage).toBe('');
  expect(field.checkValidity()).toBe(true);
  await act(async () => root.unmount());
});

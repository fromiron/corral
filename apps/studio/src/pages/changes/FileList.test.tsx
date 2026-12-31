// @vitest-environment jsdom

import type { FileChangeView } from '@corral/client';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { changeGroups } from '../../workbench/changeGroups.ts';
import { useReviewMarks } from '../../workbench/reviewMarks.ts';
import { stubViewport } from '../../workbench/session/viewport.testing.ts';
import { FileList, foldedFile } from './FileList.tsx';

it('keeps both controls usable for distant changes and restores full rows on approach or focus', async ({
  onTestFinished,
}) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const viewport = stubViewport();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });
  const file = (path: string, runs = ['first']): FileChangeView => ({
    path,
    status: 'added',
    additions: 3,
    deletions: 0,
    binary: false,
    provenance: 'external_observed',
    beforeBlob: null,
    afterBlob: path,
    runs,
  });
  const changes = {
    files: [
      ...Array.from({ length: 120 }, (_, i) => file(`src/file-${i}.ts`)),
      file('src/shared.ts', ['first', 'second']),
      file('pnpm-lock.yaml'),
    ],
    runs: ['first', 'second'],
    from: 'before',
    to: 'after',
    unavailable: null,
  };
  function List() {
    const [selected, choose] = useState<string | null>(null);
    return (
      <FileList
        changes={changes}
        groups={changeGroups(changes, foldedFile)}
        runLabel={(run) => run}
        compareLabel={(run) => `Compare ${run}`}
        onRun={() => {}}
        selected={selected}
        reviewed={useReviewMarks('host', 'session')}
        onChoose={choose}
        finding
        detail={(path) => <p>Diff of {path}</p>}
      />
    );
  }
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <List />
      </IntlProvider>,
    );
  });
  function button(selector: string) {
    const element = host.querySelector<HTMLButtonElement>(`button${selector}`);
    if (!element) throw new Error(`Missing button ${selector}`);
    return element;
  }
  const row = (path: string) => button(`[data-review-file="${path}"]`);
  const target = row('src/file-119.ts');
  const mark = button('[aria-label="Reviewed · src/file-119.ts"]');
  const label = 'src/file-119.ts · Added · +3 −0 · Changed by a command or outside Corral';
  const full = target.querySelectorAll('*').length;
  expect(viewport.count()).toBe(1);
  await viewport.scroll(() => false);
  expect(target.querySelectorAll('*').length).toBeLessThan(full);
  expect(target.textContent).toContain(label);
  expect(host.querySelectorAll('button[data-review-file="src/shared.ts"]')).toHaveLength(2);
  expect(row('src/shared.ts').textContent).not.toContain('+3');
  const generated = row('pnpm-lock.yaml');
  const fold = generated.closest('details');
  if (!fold) throw new Error('Missing generated files group');
  expect(fold.open).toBe(false);
  await act(async () => {
    fold.open = true;
    generated.focus({ preventScroll: true });
  });
  expect(document.activeElement).toBe(generated);
  expect(generated.querySelector('[title="Added"]')).not.toBeNull();
  await act(async () => mark.click());
  expect(mark.getAttribute('aria-pressed')).toBe('true');
  expect(target.textContent).toContain(`${label} · Reviewed`);
  await act(async () => mark.focus({ preventScroll: true }));
  expect(document.activeElement).toBe(mark);
  expect(target.querySelectorAll('*')).toHaveLength(full);
  await act(async () => mark.blur());
  expect(target.querySelectorAll('*').length).toBeLessThan(full);
  await viewport.scroll((element) => element.contains(target));
  expect(target.querySelectorAll('*')).toHaveLength(full);
  await act(async () => target.focus({ preventScroll: true }));
  await viewport.scroll(() => false);
  expect(document.activeElement).toBe(target);
  expect(target.querySelectorAll('*')).toHaveLength(full);
  await act(async () => target.click());
  expect(target.getAttribute('aria-expanded')).toBe('true');
  await act(async () => target.blur());
  expect(target.closest('li')?.textContent).toContain('Diff of src/file-119.ts');
  expect(target.querySelectorAll('*')).toHaveLength(full);
  const filter = host.querySelector('input');
  if (!filter) throw new Error('Missing filter');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      filter,
      'shared.ts',
    );
    filter.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelectorAll('button[data-review-file]')).toHaveLength(2);
  expect(viewport.count()).toBe(0);
  expect(row('src/shared.ts').textContent).toContain('Command or outside');
  expect(row('src/shared.ts').querySelector('svg')).not.toBeNull();
});

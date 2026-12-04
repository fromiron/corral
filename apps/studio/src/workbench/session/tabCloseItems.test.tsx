// @vitest-environment jsdom
import { TabsClosable } from '@corral/react/components';
import { File } from '@corral/react/icons';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider, useTranslations } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { tabCloseItems } from './tabCloseItems.tsx';

// features/session-panel.md 탭의 오른쪽 버튼 메뉴: three items for the tab the list was opened
// on; the two that close several name the strip's other tabs, or those to its right, and stand
// unavailable when there are none. The focus stands on that tab before the item acts.

Element.prototype.getAnimations ??= () => [];
const disposals: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
  vi.unstubAllGlobals();
});

async function strip(ids: string[]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const focused: (string | undefined)[] = [];
  const onClose = vi.fn(() => focused.push(document.activeElement?.id));
  const onCloseMany = vi.fn(() => focused.push(document.activeElement?.id));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  function Strip() {
    const t = useTranslations('SessionPanel');
    return (
      <TabsClosable
        aria-label="패널 탭"
        idPrefix="panel"
        tabs={ids.map((id) => ({ id, label: id, icon: File }))}
        selectedId={ids[0] ?? null}
        onSelect={() => {}}
        onClose={() => {}}
        closeLabel={(tab) => `${tab.label} 닫기`}
        tabMenu={(tab) =>
          tabCloseItems({ t, idPrefix: 'panel', id: tab.id, stripOrder: ids, onClose, onCloseMany })
        }
      />
    );
  }
  await act(async () =>
    root.render(
      <IntlProvider locale="ko" messages={messages} timeZone="UTC">
        <Strip />
      </IntlProvider>,
    ),
  );
  const open = async (id: string) => {
    const tab = document.getElementById(`panel-tab-${id}`);
    await act(async () => {
      tab?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }),
      );
    });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  };
  const item = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (row) => row.getAttribute('aria-label') === name || row.textContent?.includes(name),
    );
  const choose = (name: string) => act(async () => item(name)?.click());
  return { open, item, choose, onClose, onCloseMany, focused };
}

it('closes the tab the list was opened on', async () => {
  const { open, choose, onClose, focused } = await strip(['a', 'b', 'c']);
  await open('b');
  await choose('닫기');
  expect(onClose).toHaveBeenCalledWith('b');
  expect(focused).toEqual(['panel-tab-b']);
});

it('names every other tab, or the tabs to the right', async () => {
  const { open, choose, onCloseMany, focused } = await strip(['a', 'b', 'c', 'd']);
  await open('b');
  await choose('다른 탭 닫기');
  expect(onCloseMany).toHaveBeenLastCalledWith(['a', 'c', 'd'], 'b');
  await open('b');
  await choose('오른쪽 탭 닫기');
  expect(onCloseMany).toHaveBeenLastCalledWith(['c', 'd'], 'b');
  expect(focused).toEqual(['panel-tab-b', 'panel-tab-b']);
});

it('offers neither several-tab item on the only tab', async () => {
  const { open, item, choose, onCloseMany } = await strip(['a']);
  await open('a');
  expect(item('다른 탭 닫기')?.getAttribute('aria-disabled')).toBe('true');
  expect(item('오른쪽 탭 닫기')?.getAttribute('aria-disabled')).toBe('true');
  expect(item('닫기')?.getAttribute('aria-disabled')).not.toBe('true');
  await choose('다른 탭 닫기');
  expect(onCloseMany).not.toHaveBeenCalled();
});

it('offers no tabs to the right on the last tab', async () => {
  const { open, item } = await strip(['a', 'b']);
  await open('b');
  expect(item('오른쪽 탭 닫기')?.getAttribute('aria-disabled')).toBe('true');
  expect(item('다른 탭 닫기')?.getAttribute('aria-disabled')).not.toBe('true');
});

it('gives each item its place in the list, so the highlight and the arrows follow it', async () => {
  const { open } = await strip(['a', 'b', 'c']);
  await open('b');
  const places = [...document.querySelectorAll('[role="menuitem"]')].map((row) =>
    row.getAttribute('data-fluid-hover-index'),
  );
  expect(places).toEqual(['0', '1', '2']);
});

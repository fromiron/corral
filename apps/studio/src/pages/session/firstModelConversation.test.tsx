// @vitest-environment jsdom
import { createKeyValueCorralRepository } from '@corral/core';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { createShellWorld, mountShell, stubBrowser } from './sessionShell.fixture.tsx';

vi.mock('../models/ModelSettingsPage.tsx', () => ({
  ModelSettingsPage() {
    const settings = useSettingsNavigation();
    return (
      <button type="button" onClick={() => settings.finishFirstModel?.()}>
        Done
      </button>
    );
  },
}));
beforeEach(() => {
  stubBrowser();
  localStorage.clear();
  sessionStorage.clear();
});
it.each([true, false])(
  'opens and focuses the first composer on model completion only in an empty workspace (empty %s)',
  async (empty) => {
    const world = await createShellWorld();
    if (empty)
      world.services.repository = createKeyValueCorralRepository(sessionStorage, {
        clock: { nowIso: () => '2026-12-09T00:00:00Z', monotonicMs: () => 0 },
        newCorralId: () => 'team',
      });
    const shell = await mountShell(world, ['/projects/default?settings=models']);
    try {
      const done = () =>
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Done');
      await vi.waitFor(() => expect(done()).toBeDefined());
      await act(async () => done()!.click());
      if (!empty) {
        expect(shell.router.state.location.search.settings).toBe('models');
        return;
      }
      await vi.waitFor(
        () => expect(shell.router.state.location.pathname).toMatch(/^\/sessions\//),
        { timeout: 10_000 },
      );
      await vi.waitFor(() =>
        expect(document.activeElement?.matches('[data-composer-input]')).toBe(true),
      );
      expect(await world.services.repository.listSessions('default')).toHaveLength(1);
      expect(shell.router.state.location.search.settings).toBeUndefined();
    } finally {
      await shell.unmount();
      vi.unstubAllGlobals();
    }
  },
);

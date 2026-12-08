// @vitest-environment jsdom
import type { PermissionMode, SessionPermissionSetting } from '@corral/contracts';
import { Gate } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { projectRequest } from '../projects-api.ts';
import { usePermissionSetting } from './usePermissionSetting.ts';

vi.mock('../projects-api.ts', () => ({ projectRequest: vi.fn() }));

it('returns confirmed settings after save, cross-tab updates, conflicts and late reads', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const scope = { kind: 'conversation', sessionId: 'session_one' } as const;
  let query!: ReturnType<typeof usePermissionSetting<typeof scope>>;
  let inherited: PermissionMode = 'auto';
  let stored: PermissionMode | null = null;
  let revision = 0;
  let late: Promise<SessionPermissionSetting> | null = null;
  const view = (): SessionPermissionSetting => ({
    permissionMode: stored,
    revision,
    effective: stored
      ? { mode: stored, source: 'conversation' }
      : { mode: inherited, source: 'project' },
  });
  vi.mocked(projectRequest).mockImplementation(async (_path, body) => {
    if (body) {
      const update = body as { permissionMode: PermissionMode | null; expectedRevision: number };
      if (update.expectedRevision !== revision)
        throw new Error('Permission setting revision changed');
      stored = update.permissionMode;
      revision++;
    } else if (late) {
      const pending = late;
      late = null;
      return pending;
    }
    return view();
  });
  function ReadSetting() {
    query = usePermissionSetting(scope);
    return null;
  }
  try {
    await act(async () => root.render(<ReadSetting />));
    expect(query.value?.effective).toEqual({ mode: 'auto', source: 'project' });
    const firstRead = view();
    const delayed = new Gate();
    late = delayed.wait().then(() => firstRead);
    const inFlight = query.reload();
    await act(async () => {
      await query.save('legacy');
    });
    expect(query.value).toEqual({
      revision: 1,
      permissionMode: 'legacy',
      effective: { mode: 'legacy', source: 'conversation' },
    });
    await act(async () => {
      delayed.open();
      await inFlight;
    });
    expect(query.value?.permissionMode).toBe('legacy');
    await act(async () => {
      await query.save(null);
    });
    inherited = 'accept_edits';
    await act(async () =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'corral:permission-settings-changed' }),
      ),
    );
    expect(query.value).toEqual({
      revision: 2,
      permissionMode: null,
      effective: { mode: 'accept_edits', source: 'project' },
    });
    revision++;
    stored = 'ask';
    await act(async () => {
      await expect(query.save('auto')).rejects.toThrow('revision changed');
    });
    expect(query.value).toEqual({
      revision: 3,
      permissionMode: 'ask',
      effective: { mode: 'ask', source: 'conversation' },
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

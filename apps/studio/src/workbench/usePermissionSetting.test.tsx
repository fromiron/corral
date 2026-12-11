// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import type { PermissionMode, SessionPermissionSetting } from '@corral/contracts';
import { Gate } from '@corral/testkit';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePermissionSetting } from './usePermissionSetting.ts';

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
    default: { mode: inherited, source: 'project' },
    effective: stored
      ? { mode: stored, source: 'conversation' }
      : { mode: inherited, source: 'project' },
  });
  let failure: { code: string; status: number } | null = null;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (failure)
      return Response.json(
        { error: { code: failure.code, message: 'server refusal' } },
        { status: failure.status },
      );
    if (init.method === 'POST') {
      const update = JSON.parse(String(init.body));
      if (update.expectedRevision !== revision)
        return Response.json(
          { error: { code: 'REVISION_CONFLICT', message: 'revision changed' } },
          { status: 409 },
        );
      stored = update.permissionMode;
      revision++;
    } else if (late) {
      const pending = late;
      late = null;
      return Response.json(await pending);
    }
    return Response.json(view());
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
      default: { mode: 'auto', source: 'project' },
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
      default: { mode: 'accept_edits', source: 'project' },
    });
    revision++;
    stored = 'ask';
    await act(async () => {
      await expect(query.save('auto')).rejects.toMatchObject({
        code: 'REVISION_CONFLICT',
        status: 409,
      });
    });
    expect(query.value).toEqual({
      revision: 3,
      permissionMode: 'ask',
      effective: { mode: 'ask', source: 'conversation' },
      default: { mode: 'accept_edits', source: 'project' },
    });
    for (const [code, status] of [
      ['SCHEMA_INVALID', 400],
      ['TARGET_NOT_FOUND', 404],
      ['SESSION_INVALID', 401],
      ['ORIGIN_REJECTED', 403],
    ] as const) {
      failure = { code, status };
      await act(async () => {
        await query.reload();
      });
      expect(query.error).toBeInstanceOf(ApiError);
      expect(query.error).toMatchObject({ code, status });
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it('reports the built-in auto default in the in-browser demo, where no server resolves it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const scope = { kind: 'conversation', sessionId: 'demo_session', simulated: true } as const;
  let query!: ReturnType<typeof usePermissionSetting<typeof scope>>;
  function ReadSetting() {
    query = usePermissionSetting(scope);
    return null;
  }
  try {
    await act(async () => root.render(<ReadSetting />));
    expect(query.value).toMatchObject({
      permissionMode: null,
      default: { mode: 'auto', source: 'builtin' },
      effective: { mode: 'auto', source: 'builtin' },
    });
    await act(async () => {
      await query.save('ask');
    });
    expect(query.value?.effective).toEqual({ mode: 'ask', source: 'conversation' });
    await act(async () => {
      await query.save(null);
    });
    expect(query.value?.effective).toEqual({ mode: 'auto', source: 'builtin' });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

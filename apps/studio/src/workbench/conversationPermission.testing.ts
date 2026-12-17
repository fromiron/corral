import type { PermissionMode } from '@corral/contracts';
import type { Gate } from '@corral/testkit';
import { vi } from 'vitest';

export function permissionServer(stored: PermissionMode | null = null) {
  const server = {
    stored,
    revision: 1,
    hold: null as Gate | null,
    refuse: false,
    mismatch: false,
    unread: false,
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/session') return Response.json({ csrfToken: 'test' });
    if (path.endsWith('/permission-grants')) return Response.json({ grants: [] });
    if (!path.includes('/permission-mode') || server.unread) throw new TypeError('fetch failed');
    if (init.method === 'POST') {
      await server.hold?.wait();
      if (server.refuse)
        return Response.json(
          { error: { code: 'REVISION_CONFLICT', message: 'revision changed' } },
          { status: 409 },
        );
      if (!server.mismatch) server.stored = JSON.parse(String(init.body)).permissionMode;
      server.revision++;
    }
    return Response.json({
      permissionMode: server.stored,
      revision: server.revision,
      default: { mode: 'auto', source: 'project' },
      effective: server.stored
        ? { mode: server.stored, source: 'conversation' }
        : { mode: 'auto', source: 'project' },
    });
  });
  return server;
}

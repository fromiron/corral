// @vitest-environment jsdom
import { WorkspacesApi } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useNeedsYou } from './needsYouData.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

const fetch = vi.fn<typeof globalThis.fetch>();
const workspaces = new WorkspacesApi({ baseUrl: '', fetch });
vi.mock('../services.tsx', () => ({ useServices: () => ({ workspaces }) }));
it('shares one needs-you read across the global badge and project and keeps terminal identity and read failures', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const row = { sessionId: 'session', sessionTitle: 'title', runId: null, detail: null };
  const rows: NeedsYouItem[] = [
    { ...row, kind: 'decision', projectId: 'p', runId: 'run', detail: 'paused' },
    { ...row, kind: 'uncertain_terminal', projectId: 'p', terminalId: 'term' },
    { ...row, kind: 'decision', projectId: 'other', runId: 'run_other' },
    { ...row, kind: 'uncertain_write', projectId: 'other', detail: '2' },
  ];
  fetch.mockResolvedValueOnce(Response.json(rows));
  let global!: ReturnType<typeof useNeedsYou>, project!: ReturnType<typeof useNeedsYou>;
  function Probe() {
    global = useNeedsYou();
    project = useNeedsYou('p');
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(global).toEqual({ state: 'ready', value: rows });
    expect(project).toEqual({ state: 'ready', value: rows.slice(0, 2) });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/inbox');
    fetch.mockResolvedValueOnce(
      Response.json({ error: { code: 'STORAGE_UNAVAILABLE' } }, { status: 503 }),
    );
    await act(async () => readWorkspaceAgain());
    expect(project).toMatchObject({
      state: 'failed',
      error: { code: 'STORAGE_UNAVAILABLE' },
      value: rows.slice(0, 2),
    });
    fetch.mockResolvedValueOnce(Response.json([rows[2]]));
    await act(async () => readWorkspaceAgain());
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(project).toEqual({ state: 'ready', value: [] });
    expect(global.value).toEqual([rows[2]]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  readWorkspaceAgain();
  expect(fetch).toHaveBeenCalledTimes(3);
});

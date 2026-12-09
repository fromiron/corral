// @vitest-environment jsdom
import { WorkspacesApi } from '@corral/client';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useRunIntegrationRevert } from './runResultData.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';

const fetch = vi.fn<typeof globalThis.fetch>();
const http = { baseUrl: '', fetch };
const services = { mode: 'server', workspaces: new WorkspacesApi(http) };
vi.mock('../services.tsx', () => ({ useServices: () => services }));

const roots: ReturnType<typeof createRoot>[] = [];
async function observe<T>(hook: () => T) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  let value: T;
  function Probe() {
    value = hook();
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return () => value;
}
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  fetch.mockReset();
  vi.unstubAllGlobals();
});

it('reads the distinct revert receipt, retains its bounded refusal and refreshes after a workspace change', async () => {
  fetch.mockResolvedValueOnce(
    Response.json({ error: { code: 'REVISION_CONFLICT', message: 'private' } }, { status: 409 }),
  );
  const result = await observe(() => useRunIntegrationRevert('session/one', 'op/1'));
  expect(result()).toMatchObject({ state: 'failed', error: { code: 'REVISION_CONFLICT' } });
  expect(fetch.mock.calls[0]?.[0]).toBe(
    '/api/v1/sessions/session%2Fone/integrations/op%2F1/revert',
  );
  const receipt = { integrationId: 'i', state: 'partial', files: [] };
  fetch.mockResolvedValueOnce(Response.json(receipt));
  await act(async () => readWorkspaceAgain());
  expect(result()).toEqual({ state: 'ready', value: receipt });
});

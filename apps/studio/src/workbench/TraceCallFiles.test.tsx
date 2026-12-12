// @vitest-environment jsdom
import type { ChangeSetView } from '@corral/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { WorkspacesClient } from '../demo/workspaces-client.ts';
import { TraceCallFiles } from './TraceCallFiles.tsx';

beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterAll(() => vi.unstubAllGlobals());

it('keeps command-window and unreadable comparisons honest, including a slow previous selection', async () => {
  const { promise, resolve } = Promise.withResolvers<ChangeSetView>();
  const base: ChangeSetView = { from: 'a', to: 'b', unavailable: null, files: [] };
  const changes = vi
    .fn<WorkspacesClient['changes']>()
    .mockReturnValueOnce(promise)
    .mockResolvedValueOnce({
      ...base,
      callEvidence: { kind: 'command_window' },
      files: [
        {
          path: 'other-worker.ts',
          provenance: 'managed_agent',
          status: 'added',
          binary: false,
          additions: 1,
          deletions: 0,
          beforeBlob: null,
          afterBlob: 'b',
        },
      ],
    })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...base, unavailable: 'snapshot_missing' })
    .mockResolvedValueOnce(base);
  const el = document.createElement('div');
  const root = createRoot(el);
  const show = (toolCallId: string) =>
    act(async () => {
      root.render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <TraceCallFiles
            workspaces={{ changes }}
            sessionId="s"
            runId="r"
            toolCallId={toolCallId}
          />
        </IntlProvider>,
      );
    });
  try {
    await show('write');
    expect(el.textContent).toContain('Checking file changes');
    await show('command');
    expect(changes).toHaveBeenCalledWith('s', { kind: 'call', runId: 'r', toolCallId: 'command' });
    expect(el.textContent).toContain('before and after the command');
    await act(async () =>
      resolve({ ...base, callEvidence: { kind: 'file_operation', paths: ['prior-selection.ts'] } }),
    );
    expect(el.textContent).not.toMatch(/prior-selection.ts|other-worker.ts|Confirmed file changes/);
    await show('failed-read');
    expect(el.textContent).toContain('File change evidence is unavailable.');
    await show('missing-snapshot');
    expect(el.textContent).toContain('File change evidence is unavailable.');
    await show('unattributed');
    expect(el.textContent).toContain('No file changes were confirmed for this call.');
  } finally {
    act(() => root.unmount());
  }
});

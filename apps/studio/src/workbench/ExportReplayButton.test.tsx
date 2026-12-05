// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { ExportReplayButton } from './ExportReplayButton.tsx';

// docs/specs/features/demo-release.md 공개 실행 기록: a local file, never an upload or a link.

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const archive = {
  format: 'corral-history',
  formatVersion: 1,
  visibility: 'public',
  inertFallback: true,
  status: 'succeeded',
  lastSeq: 0,
  events: [],
  counts: { executions: 0, artifacts: 0, modelCalls: 0 },
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function show() {
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExportReplayButton runId="run_42" />
      </IntlProvider>,
    ),
  );
  const button = [...container.querySelectorAll('button')].find(
    (each) => each.textContent === messages.ReplayArchive.export,
  );
  if (!button) throw new Error('no export button');
  return button;
}

describe('ExportReplayButton', () => {
  it('saves the run’s public archive as a local JSON file', async () => {
    const exportRunArchive = vi.fn(async () => archive);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fixture.services = { mode: 'server', workspaces: { exportRunArchive } };
    const saved: { blob?: Blob; download?: string; href?: string } = {};
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      saved.blob = blob as Blob;
      return 'blob:corral/replay';
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.download = this.download;
      saved.href = this.href;
    });
    const button = await show();
    await act(async () => button.click());
    expect(exportRunArchive).toHaveBeenCalledWith('run_42');
    expect(saved.href).toBe('blob:corral/replay');
    expect(saved.download).toMatch(/^corral-replay-.*\.json$/);
    expect(JSON.parse((await saved.blob?.text()) ?? '')).toEqual(archive);
    expect(revoke).toHaveBeenCalledWith('blob:corral/replay');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('says so when the run cannot be exported', async () => {
    fixture.services = {
      mode: 'server',
      workspaces: { exportRunArchive: vi.fn(async () => Promise.reject(new Error('no such run'))) },
    };
    const button = await show();
    await act(async () => button.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      messages.ReplayArchive.exportFailed,
    );
  });
});

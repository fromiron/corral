import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from '@playwright/test';

const binary = process.argv[2];
assert(binary, 'Pass the packaged desktop executable');
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[0] !== 'ELECTRON_RUN_AS_NODE' && typeof entry[1] === 'string',
  ),
);
const data = await mkdtemp(join(tmpdir(), 'corral-packaged-canvas-'));
try {
  const instance = await _electron.launch({
    executablePath: resolve(binary),
    env,
    args: [`--data-dir=${data}`, '--mock-only'],
    chromiumSandbox: true,
  });
  try {
    const page = await instance.firstWindow();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/assistant$/, { timeout: 30000 });
    const result = await page.evaluate(async () => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const headers = { 'x-corral-csrf': csrfToken, 'content-type': 'application/json' };
      const created = await fetch('/api/v1/interactive-canvases', {
        method: 'POST',
        headers,
        body: JSON.stringify({ html: '<button onclick="this.textContent=2">1</button>' }),
      });
      if (!created.ok) throw new Error('Canvas registration failed');
      const descriptor = await created.json();
      const bridge = (
        window as unknown as {
          corralDesktop: { openInteractiveCanvas(id: string): Promise<{ inertFallback: boolean }> };
        }
      ).corralDesktop;
      const opened = await bridge.openInteractiveCanvas(descriptor.id);
      const removed = await fetch('/api/v1/interactive-canvases/' + descriptor.id, {
        method: 'DELETE',
        headers: { 'x-corral-csrf': csrfToken },
      });
      return {
        opened,
        provenance: descriptor.provenance,
        inert: descriptor.inertFallback,
        removed: removed.status,
      };
    });
    assert.deepEqual(result, {
      opened: { inertFallback: false },
      provenance: 'generated_preview',
      inert: true,
      removed: 204,
    });
    console.log('Packaged Studio registration, isolated canvas frame and disposal passed.');
  } finally {
    await instance.close();
  }
} finally {
  await rm(data, { recursive: true, force: true });
}

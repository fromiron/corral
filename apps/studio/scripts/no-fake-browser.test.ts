import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('checks a production bundle under a path with spaces and rejects the fake bridge', () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral studio build '));
  try {
    const script = join(directory, 'scripts', 'no-fake-browser.mjs');
    const asset = join(directory, 'dist', 'assets', 'studio.js');
    mkdirSync(join(directory, 'scripts'));
    mkdirSync(join(directory, 'dist', 'assets'), { recursive: true });
    copyFileSync(new URL('./no-fake-browser.mjs', import.meta.url), script);
    const check = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });

    writeFileSync(asset, 'export {};');
    const clean = check();
    expect(clean.status, clean.stderr).toBe(0);

    writeFileSync(asset, 'export const marker = "corral-fake-browser-bridge-5c1e";');
    const leaked = check();
    expect(leaked.status, leaked.stderr).toBe(1);
    expect(leaked.stderr).toContain(join('assets', 'studio.js'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

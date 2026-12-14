import type { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { LspRunner } from '../src/files/lsp.ts';
import { HostProcessCapacityError, spawnOwnedProcess } from '../src/processes/owned-process.ts';
import { systemTimers } from '../src/runtime.ts';

const dirs: string[] = [];
// Windows queries include native Job helper startup before the LSP handshake.
vi.setConfig({ testTimeout: 45000 });
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(mode = 'normal') {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-lsp-'));
  dirs.push(cwd);
  return {
    cwd,
    argv: [
      process.execPath,
      fileURLToPath(new URL('./fixtures/lsp-server.mjs', import.meta.url)),
      mode,
    ],
    timeoutMs: process.platform === 'win32' ? 10000 : 1000,
    document: {
      uri: pathToFileURL(join(cwd, 'source.ts')).href,
      text: '😀value\n',
      languageId: 'typescript',
      version: 1,
    },
  };
}
const live = { aborted: false, onCancel: () => () => {} };
it('validates the query before granting and starts no language server if the grant fails', async () => {
  const spawn = vi.fn(spawnOwnedProcess as typeof import('node:child_process').spawn);
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers, spawn });
  const input = { ...fixture(), operation: 'definition' as const };
  const grant = vi.fn(() => {
    throw new Error('grant failed');
  });
  await expect(runner.query(input, live, grant)).rejects.toThrow(/position/);
  expect(grant).not.toHaveBeenCalled();
  await expect(
    runner.query({ ...input, position: { line: 0, character: 1 } }, live, grant),
  ).rejects.toThrow();
  expect(grant).toHaveBeenCalledOnce();
  expect(spawn).not.toHaveBeenCalled();
});

it('keeps a bound server warm, reauthorizes every document and retires it with its generation', async () => {
  const start = vi.fn((...args: Parameters<typeof spawn>) =>
    (spawnOwnedProcess as typeof spawn)(...args),
  );
  const grant = vi.fn();
  const runner = new LspRunner({
    clock: new FakeClock(),
    timers: systemTimers,
    spawn: start,
    idleMs: 150,
  });
  const input = { ...fixture(), operation: 'diagnostics' as const, binding: 'copy-1-generation-1' };
  try {
    for (const text of ['first', 'second'])
      expect(
        await runner.query({ ...input, document: { ...input.document, text } }, live, grant),
      ).toMatchObject({ kind: 'diagnostics', diagnostics: [{ message: 'Fixture diagnostic' }] });
    expect(grant).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(1);
    await expect(
      runner.query(input, live, () => {
        throw Error('no grant');
      }),
    ).rejects.toThrow();
    expect(start).toHaveBeenCalledTimes(1);
    await runner.query({ ...input, binding: 'copy-1-generation-2' }, live, grant);
    expect(start).toHaveBeenCalledTimes(2);
    await expect
      .poll(
        () =>
          start.mock.results.every((r) => r.value.signalCode != null || r.value.exitCode != null),
        { timeout: 12000 },
      )
      .toBe(true);
    await runner.query(input, live, grant);
    expect(start).toHaveBeenCalledTimes(3);
  } finally {
    await runner.dispose?.();
  }
});

it('obtains rename and resolved code-action edits without applying them or running commands', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  const input = fixture();
  const rename = await runner.query(
    { ...input, operation: 'rename', position: { line: 0, character: 2 }, newName: 'renamed' },
    live,
  );
  expect(rename).toMatchObject({
    kind: 'edits',
    actions: [
      {
        title: 'Rename to renamed',
        edit: {
          documentChanges: [
            {
              textDocument: { uri: input.document.uri, version: 1 },
              edits: [{ newText: 'renamed' }],
            },
          ],
        },
      },
    ],
  });
  const actions = await runner.query(
    {
      ...input,
      operation: 'code_actions',
      range: { start: { line: 0, character: 2 }, end: { line: 0, character: 7 } },
    },
    live,
  );
  expect(actions).toMatchObject({
    kind: 'edits',
    actions: [
      {
        title: 'Resolved fix',
        edit: { changes: { [input.document.uri]: [{ newText: 'fixed' }] } },
      },
      { title: 'Command only', unsupported: 'command' },
    ],
  });
});
it('server exception text never becomes a public tool error', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  await expect(
    runner.query({ ...fixture('initialize_error'), operation: 'diagnostics' }, live),
  ).rejects.toThrow('language server query failed');
});
it('identifies host capacity and the LSP deadline even when the Coordinator deadline has not fired', async () => {
  const input = { ...fixture('no_diagnostics'), operation: 'diagnostics' as const };
  const runner = new LspRunner({
    clock: new FakeClock(),
    timers: systemTimers,
    spawn: () => {
      throw new HostProcessCapacityError();
    },
  });
  await expect(runner.query(input, live)).rejects.toMatchObject({
    reason: 'tool_capacity',
    code: 'RESOURCE_CAPACITY',
  });
  await expect(
    new LspRunner({ clock: new FakeClock(), timers: systemTimers }).query(input, live),
  ).rejects.toMatchObject({ reason: 'tool_timeout', code: 'TARGET_TERMINAL' });
});
it('uses public LSP initialization, full document sync and UTF-16 positions for definition/references', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  for (const operation of ['definition', 'references'] as const) {
    const input = fixture();
    const result = await runner.query(
      { ...input, operation, position: { line: 0, character: 2 } },
      live,
    );
    expect(result).toMatchObject({
      kind: 'locations',
      locations: [
        {
          uri: input.document.uri,
          range: { start: { line: 0, character: 2 }, end: { line: 0, character: 2 } },
        },
      ],
    });
  }
});
it('bounds document symbols after filtering and accepts flat local locations', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  const query = (mode: string, q?: string) =>
    runner.query({ ...fixture(mode), operation: 'symbols', ...(q ? { query: q } : {}) }, live);
  const all = await query('many_symbols');
  expect(all.truncated).toBe(true);
  if (all.kind !== 'symbols') throw Error('missing document symbols');
  expect(all.symbols).toHaveLength(48);
  expect(await query('many_symbols', 'METHOD64')).toMatchObject({
    truncated: false,
    kind: 'symbols',
    symbols: [{ name: 'method64' }],
  });
  expect(await query('flat_symbols')).toMatchObject({
    kind: 'symbols',
    symbols: [{ name: 'value' }],
  });
  await expect(query('no_symbols')).rejects.toThrow(/support/);
  await expect(query('wrong_symbols')).rejects.toThrow(/file|document/);
});

it('supports both push and pull diagnostics, without allowing server-initiated edits', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  for (const mode of ['normal', 'pull', 'apply_edit']) {
    const result = await runner.query({ ...fixture(mode), operation: 'diagnostics' }, live);
    expect(result).toMatchObject({
      kind: 'diagnostics',
      diagnostics: [{ message: mode === 'apply_edit' ? 'applied=false' : 'Fixture diagnostic' }],
    });
  }
});
it.each([
  'initialize_error',
  'initialize_hang',
  'no_diagnostics',
  'wrong_version',
  'utf8',
  'oversized',
])('%s never becomes a clean diagnostic result', async (mode) => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  await expect(runner.query({ ...fixture(mode), operation: 'diagnostics' }, live)).rejects.toThrow(
    /language server|diagnostic|version|UTF-16|limit/i,
  );
});
it('preserves the diagnostic timeout when the server exits during shutdown', async () => {
  const runner = new LspRunner({ clock: new FakeClock(), timers: systemTimers });
  await expect(
    runner.query({ ...fixture('exit_on_shutdown'), operation: 'diagnostics' }, live),
  ).rejects.toThrow('language server diagnostic timeout');
});
it('cancellation terminates the owned server and cannot publish a late result', async () => {
  const controller = new AbortController();
  let pid = 0;
  const runner = new LspRunner({
    clock: new FakeClock(),
    timers: systemTimers,
    spawn: (...args: Parameters<typeof spawn>) => {
      const child = (spawnOwnedProcess as typeof spawn)(...args);
      pid = child.pid ?? 0;
      child.stderr?.once('data', () => controller.abort());
      return child;
    },
  });
  await expect(
    runner.query(
      { ...fixture('query_hang'), operation: 'definition', position: { line: 0, character: 2 } },
      {
        get aborted() {
          return controller.signal.aborted;
        },
        onCancel(fn: () => void) {
          controller.signal.addEventListener('abort', fn);
          return () => controller.signal.removeEventListener('abort', fn);
        },
      },
    ),
  ).rejects.toThrow(/cancelled/);
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid, 0)).toThrow();
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, runRequest, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it('inspects and exports run history without modifying the database', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'corral-cli-history-'));
  directories.push(cwd);
  mkdirSync(join(cwd, '.corral-state'));
  const file = join(cwd, '.corral-state', 'corral.db');
  const writable = openDatabase(file);
  const coordinator = new Coordinator({
    clock: new FakeClock(),
    ids: new SequentialIdFactory(),
    store: new SqliteRunStore(writable),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
  });
  const started = coordinator.startRun(runRequest());
  if (!started.runId) throw new Error('expected a completed history fixture');
  await waitForProjection(
    new InProcessTransport(coordinator),
    started.runId,
    (p) => p.status === 'succeeded',
  );
  writable.close();
  const before = readFileSync(file);
  const output: string[] = [];
  const io = {
    cwd,
    write: (line: string) => output.push(line),
    signal: new AbortController().signal,
  };
  expect(await runCli(['inspect', started.runId], io), output.join('\n')).toBe(0);
  expect(JSON.parse(output.at(-1) ?? '{}').status).toBe('succeeded');
  expect(await runCli(['export', started.runId, '--private'], io)).toBe(0);
  expect(JSON.parse(output.at(-1) ?? '{}')).toMatchObject({
    visibility: 'private',
    runId: started.runId,
  });
  expect(await runCli(['export', started.runId], io)).toBe(0);
  expect(JSON.parse(output.at(-1) ?? '{}').visibility).toBe('public');
  expect(readFileSync(file)).toEqual(before);
});

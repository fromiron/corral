import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { acpTerminalPrompt } from '../src/client-terminals.ts';

const cwd = resolve('terminal-test-workspace');
const sessionId = 'owned-session';
const exitStatus = { exitCode: 0, signal: null };

describe('ACP client terminals', () => {
  it('starts only in the active session and keeps truncated output at a UTF-8 boundary', async () => {
    const handle = {
      output: () => ({ output: 'a🍊b', truncated: false, exitStatus }),
      waitForExit: async () => exitStatus,
      kill: vi.fn(async () => {}),
    };
    const start = vi.fn(async () => handle);
    const prompt = acpTerminalPrompt({ cwd, sessionId, start });
    const create = {
      sessionId,
      command: 'node',
      args: ['script.js', '; literal argument'],
      cwd: join(cwd, 'nested'),
      env: [{ name: 'FIXTURE_VALUE', value: 'local fixture' }],
      outputByteLimit: 4,
    };
    await expect(
      prompt.request('terminal/create', { ...create, sessionId: 'other-session' }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      prompt.request('terminal/create', { ...create, cwd: join(cwd, '..') }),
    ).rejects.toMatchObject({ code: -32602 });
    expect(start).not.toHaveBeenCalled();

    const id = await prompt.request('terminal/create', create);
    expect(start).toHaveBeenCalledExactlyOnceWith({
      command: create.command,
      args: create.args,
      cwd: 'nested',
      env: { FIXTURE_VALUE: 'local fixture' },
    });
    const request = { ...id, sessionId };
    await expect(prompt.request('terminal/output', request)).resolves.toEqual({
      output: 'b',
      truncated: true,
      exitStatus,
    });
    await expect(prompt.request('terminal/wait_for_exit', request)).resolves.toEqual(exitStatus);
    await expect(prompt.request('terminal/kill', request)).resolves.toEqual({});
    await expect(prompt.request('terminal/release', request)).resolves.toEqual({});
    await expect(prompt.request('terminal/output', request)).rejects.toMatchObject({
      code: -32602,
    });
    expect(handle.kill).toHaveBeenCalledTimes(1);
  });

  it('kills a late create and never carries its ID into the next prompt', async () => {
    const handle = {
      output: () => ({ output: '', truncated: false }),
      waitForExit: async () => exitStatus,
      kill: vi.fn(async () => {}),
    };
    let finishOpening!: (value: typeof handle) => void;
    const pending = new Promise<typeof handle>((resolve) => {
      finishOpening = resolve;
    });
    const prompt = acpTerminalPrompt({ cwd, sessionId, start: () => pending });
    const opening = prompt.request('terminal/create', { sessionId, command: 'node' });
    const closing = prompt.close();
    finishOpening(handle);
    await expect(opening).rejects.toMatchObject({ code: -32602 });
    await closing;
    expect(handle.kill).toHaveBeenCalledTimes(1);
    await expect(
      prompt.request('terminal/create', { sessionId, command: 'node' }),
    ).rejects.toMatchObject({ code: -32602 });
  });
});

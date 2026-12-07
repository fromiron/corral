import { resolve } from 'node:path';
import type { CorralServer } from '@corral/server';
import { expect, it, vi } from 'vitest';
import { createEditorLauncher } from '../src/editor-launcher.ts';
import { desktopIpcHandler } from '../src/security.ts';

const path = resolve('/managed/copy (one); $literal');
const executable = resolve('/host/bin/code');

function setup() {
  const detect = vi.fn((editorId: string) => (editorId === 'vscode' ? { executable } : null));
  const resolveTarget = vi
    .fn<CorralServer['desktopEditorTarget']>()
    .mockResolvedValue({ ok: true, path });
  const spawn = vi.fn(async () => {});
  const reveal = vi.fn(async () => '');
  let preferred: 'vscode' | null = null;
  const launcher = createEditorLauncher({
    detect,
    resolveTarget,
    spawn,
    reveal,
    preferredEditor: () => preferred,
    rememberEditor: (id) => {
      if (id === 'vscode') preferred = id;
    },
  });
  return { launcher, detect, resolveTarget, spawn, reveal };
}

it('reports installed editor IDs, remembers the selection, and spawns with fixed arguments', async () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  expect(await launcher.listEditors()).toEqual({ editors: ['vscode'], preferredEditor: null });
  expect(await launcher.preferEditor('cursor')).toEqual({
    ok: false,
    reason: 'editor_unavailable',
  });
  expect(await launcher.preferEditor('vscode')).toEqual({ ok: true });
  expect(await launcher.listEditors()).toEqual({ editors: ['vscode'], preferredEditor: 'vscode' });
  expect(await launcher.openWorktree('session_1', 'vscode', 4)).toEqual({ ok: true });
  expect(resolveTarget).toHaveBeenCalledExactlyOnceWith('session_1', 4);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(executable, [path], {
    shell: false,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  expect(await launcher.revealWorktree('session_1', 4)).toEqual({ ok: true });
  expect(reveal).toHaveBeenCalledExactlyOnceWith(path);
  expect(await launcher.listEditors()).toEqual({ editors: ['vscode'], preferredEditor: 'vscode' });
});

it.each(['../code', 'code; echo unexpected', 'ssh://host/path', 'toString'])(
  'rejects an editor ID outside the allowlist (%s) before lookup',
  async (id) => {
    const { launcher, detect, resolveTarget, spawn } = setup();
    expect(await launcher.openWorktree('session_1', id, 4)).toEqual({
      ok: false,
      reason: 'editor_unavailable',
    });
    expect(await launcher.preferEditor(id)).toEqual({ ok: false, reason: 'editor_unavailable' });
    expect(detect).not.toHaveBeenCalled();
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  },
);

it('rejects paths in place of a session ID and malformed generations', async () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  for (const sessionId of ['../session_1', 'session_1; echo unexpected', 'ssh://host/path']) {
    expect(await launcher.openWorktree(sessionId, 'vscode', 4)).toEqual({
      ok: false,
      reason: 'worktree_missing',
    });
  }
  expect(await launcher.revealWorktree('session_1', '4')).toEqual({
    ok: false,
    reason: 'generation_mismatch',
  });
  expect(resolveTarget).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();
});

it.each(['untrusted_project', 'worktree_missing', 'generation_mismatch'] as const)(
  'blocks both kinds of launch when the host returns %s',
  async (reason) => {
    const { launcher, resolveTarget, spawn, reveal } = setup();
    const refusal = { ok: false, reason } as const;
    resolveTarget.mockResolvedValue(refusal);
    expect(await launcher.openWorktree('session_1', 'vscode', 4)).toEqual(refusal);
    expect(await launcher.revealWorktree('session_1', 4)).toEqual(refusal);
    expect(spawn).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  },
);

it('reports native launch errors without returning the host path', async () => {
  const { launcher, spawn, reveal } = setup();
  spawn.mockRejectedValueOnce(new Error(path));
  reveal.mockResolvedValueOnce(path);
  const refusal = { ok: false, reason: 'launch_failed' };
  expect(await launcher.openWorktree('session_1', 'vscode', 4)).toEqual(refusal);
  expect(await launcher.revealWorktree('session_1', 4)).toEqual(refusal);
});

it('rejects editor requests from another web contents, a subframe, or an untrusted origin', () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  const origin = 'http://127.0.0.1:4317';
  const frame = { url: `${origin}/sessions/session_1` };
  const contents = { mainFrame: frame };
  const owner = () => ({ contents, origin, startup: 'corral://startup/' });
  const open = desktopIpcHandler(owner, launcher.openWorktree);
  const show = desktopIpcHandler(owner, launcher.revealWorktree);
  expect(() => open({ sender: {}, senderFrame: frame }, 'session_1', 'vscode', 4)).toThrow(
    'Untrusted desktop request',
  );
  expect(() =>
    open({ sender: contents, senderFrame: { ...frame } }, 'session_1', 'vscode', 4),
  ).toThrow('Untrusted desktop request');
  frame.url = 'https://elsewhere.example/';
  expect(() => show({ sender: contents, senderFrame: frame }, 'session_1', 4)).toThrow(
    'Untrusted desktop request',
  );
  expect(resolveTarget).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();
});

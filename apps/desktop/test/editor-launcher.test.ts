import { resolve } from 'node:path';
import type { CorralServer } from '@corral/server';
import { expect, it, vi } from 'vitest';
import type { EditorId } from '../src/editor-bridge.ts';
import { createEditorLauncher } from '../src/editor-launcher.ts';
import { desktopIpcHandler } from '../src/security.ts';

const path = resolve('/managed/copy (one); $literal');
const executable = resolve('/host/bin/code');
const bindingId = 'binding_1';

function setup() {
  const detect = vi.fn((editorId: string) =>
    editorId === 'vscode' || editorId === 'zed' ? { executable } : null,
  );
  const resolveTarget = vi
    .fn<CorralServer['desktopEditorTarget']>()
    .mockResolvedValue({ ok: true, path });
  const spawn = vi.fn(async () => {});
  const reveal = vi.fn(async () => '');
  const preferences: { preferredEditor?: EditorId } = {};
  const persistPreferences = vi.fn(() => true);
  const launcher = createEditorLauncher({
    detect,
    resolveTarget,
    spawn,
    reveal,
    preferences,
    persistPreferences,
  });
  return { launcher, detect, resolveTarget, spawn, reveal, persistPreferences };
}

it('reports installed editor IDs, remembers the selection, and spawns with fixed arguments', async () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  expect(await launcher.listEditors()).toEqual({
    editors: ['vscode', 'zed'],
    preferredEditor: null,
  });
  expect(await launcher.preferEditor('cursor')).toEqual({
    ok: false,
    reason: 'editor_unavailable',
  });
  expect(await launcher.preferEditor('vscode')).toEqual({ ok: true });
  expect(await launcher.listEditors()).toEqual({
    editors: ['vscode', 'zed'],
    preferredEditor: 'vscode',
  });
  expect(await launcher.openWorktree('session_1', 'vscode', 4, bindingId)).toEqual({ ok: true });
  expect(resolveTarget).toHaveBeenCalledExactlyOnceWith('session_1', 4, bindingId);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(executable, [path], {
    shell: false,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  expect(await launcher.revealWorktree('session_1', 4, bindingId)).toEqual({ ok: true });
  expect(reveal).toHaveBeenCalledExactlyOnceWith(path);
  expect(await launcher.listEditors()).toEqual({
    editors: ['vscode', 'zed'],
    preferredEditor: 'vscode',
  });
});

it('reports a failed preference save and restores the previously saved editor', async () => {
  const { launcher, persistPreferences } = setup();
  expect(await launcher.preferEditor('vscode')).toEqual({ ok: true });
  persistPreferences.mockReturnValueOnce(false);
  const result = await launcher.preferEditor('zed');
  expect({ result, preferredEditor: (await launcher.listEditors()).preferredEditor }).toEqual({
    result: { ok: false, reason: 'preference_save_failed' },
    preferredEditor: 'vscode',
  });
  expect(await launcher.preferEditor('zed')).toEqual({ ok: true });
  expect((await launcher.listEditors()).preferredEditor).toBe('zed');
});

it.each(['../code', 'code; echo unexpected', 'ssh://host/path', 'toString'])(
  'rejects an editor ID outside the allowlist (%s) before lookup',
  async (id) => {
    const { launcher, detect, resolveTarget, spawn } = setup();
    expect(await launcher.openWorktree('session_1', id, 4, bindingId)).toEqual({
      ok: false,
      reason: 'editor_unavailable',
    });
    expect(await launcher.preferEditor(id)).toEqual({ ok: false, reason: 'editor_unavailable' });
    expect(detect).not.toHaveBeenCalled();
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  },
);

it('rejects malformed session and copy identities', async () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  for (const sessionId of ['../session_1', 'session_1; echo unexpected', 'ssh://host/path']) {
    expect(await launcher.openWorktree(sessionId, 'vscode', 4, bindingId)).toEqual({
      ok: false,
      reason: 'worktree_missing',
    });
  }
  expect(await launcher.revealWorktree('session_1', '4', bindingId)).toEqual({
    ok: false,
    reason: 'generation_mismatch',
  });
  for (const invalidBinding of [undefined, '../binding_1']) {
    expect(await launcher.openWorktree('session_1', 'vscode', 4, invalidBinding)).toEqual({
      ok: false,
      reason: 'generation_mismatch',
    });
  }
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
    expect(await launcher.openWorktree('session_1', 'vscode', 4, bindingId)).toEqual(refusal);
    expect(await launcher.revealWorktree('session_1', 4, bindingId)).toEqual(refusal);
    expect(spawn).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  },
);

it('reports native launch errors without returning the host path', async () => {
  const { launcher, spawn, reveal } = setup();
  spawn.mockRejectedValueOnce(new Error(path));
  reveal.mockResolvedValueOnce(path);
  const refusal = { ok: false, reason: 'launch_failed' };
  expect(await launcher.openWorktree('session_1', 'vscode', 4, bindingId)).toEqual(refusal);
  expect(await launcher.revealWorktree('session_1', 4, bindingId)).toEqual(refusal);
});

it('rejects editor requests from another web contents, a subframe, or an untrusted origin', () => {
  const { launcher, resolveTarget, spawn, reveal } = setup();
  const origin = 'http://127.0.0.1:4317';
  const frame = { url: `${origin}/sessions/session_1` };
  const contents = { mainFrame: frame };
  const owner = () => ({ contents, origin, startup: 'corral://startup/' });
  const open = desktopIpcHandler(owner, launcher.openWorktree);
  const show = desktopIpcHandler(owner, launcher.revealWorktree);
  expect(() =>
    open({ sender: {}, senderFrame: frame }, 'session_1', 'vscode', 4, bindingId),
  ).toThrow('Untrusted desktop request');
  expect(() =>
    open({ sender: contents, senderFrame: { ...frame } }, 'session_1', 'vscode', 4, bindingId),
  ).toThrow('Untrusted desktop request');
  frame.url = 'https://elsewhere.example/';
  expect(() => show({ sender: contents, senderFrame: frame }, 'session_1', 4, bindingId)).toThrow(
    'Untrusted desktop request',
  );
  expect(resolveTarget).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();
});

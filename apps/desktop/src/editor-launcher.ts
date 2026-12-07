import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { CorralServer } from '@corral/server';
import {
  EDITOR_NAMES,
  type EditorId,
  type EditorLaunchFailure,
  type EditorLaunchResult,
  type EditorList,
} from './editor-bridge.ts';

const EDITORS = {
  vscode: { cli: 'code', mac: 'Visual Studio Code.app', windows: 'Microsoft VS Code/Code.exe' },
  cursor: { cli: 'cursor', mac: 'Cursor.app', windows: 'cursor/Cursor.exe' },
  windsurf: { cli: 'windsurf', mac: 'Windsurf.app', windows: 'Windsurf/Windsurf.exe' },
  zed: { cli: 'zed', mac: 'Zed.app', windows: 'Zed/zed.exe' },
  antigravity: {
    cli: 'antigravity',
    mac: 'Antigravity.app',
    windows: 'Antigravity/Antigravity.exe',
  },
} satisfies Record<EditorId, { cli: string; mac: string; windows: string }>;

interface EditorCommand {
  executable: string;
  appBundle?: string;
}

const SPAWN_OPTIONS = {
  shell: false,
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
} as const;

type SpawnEditor = (
  executable: string,
  argv: string[],
  options: typeof SPAWN_OPTIONS,
) => Promise<void>;

interface LauncherOptions {
  detect?: (editorId: EditorId) => EditorCommand | null;
  spawn?: SpawnEditor;
  resolveTarget: (
    ...args: Parameters<CorralServer['desktopEditorTarget']>
  ) => Promise<Awaited<ReturnType<CorralServer['desktopEditorTarget']>> | null>;
  reveal: (path: string) => Promise<string>;
  preferences: { preferredEditor?: EditorId };
  persistPreferences: () => boolean;
}

export function parseEditorId(value: unknown): EditorId | null {
  return typeof value === 'string' && Object.hasOwn(EDITORS, value) ? (value as EditorId) : null;
}

function localPath(path: string): boolean {
  return process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

function isFile(path: string, access = constants.F_OK): boolean {
  try {
    accessSync(path, access);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function detectEditor(id: EditorId): EditorCommand | null {
  const editor = EDITORS[id];
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(localPath);
  if (process.platform === 'win32') {
    const executable = editor.windows.split('/').at(-1) as string;
    const programs = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs');
    const installs = [programs, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      .filter((path): path is string => Boolean(path && localPath(path)))
      .map((path) => join(path, editor.windows));
    const found = [...installs, ...pathDirs.map((path) => join(path, executable))].find((path) =>
      isFile(path),
    );
    return found ? { executable: found } : null;
  }
  if (process.platform === 'darwin') {
    for (const applications of ['/Applications', join(homedir(), 'Applications')]) {
      const appBundle = join(applications, editor.mac);
      if (isFile(join(appBundle, 'Contents', 'Info.plist')))
        return { executable: '/usr/bin/open', appBundle };
    }
  }
  const found = pathDirs
    .map((path) => join(path, editor.cli))
    .find((path) => isFile(path, constants.X_OK));
  return found ? { executable: found } : null;
}

const spawnEditor: SpawnEditor = (executable, argv, options) =>
  new Promise((resolve, reject) => {
    const process = spawn(executable, argv, options);
    process.once('error', reject);
    process.once('spawn', () => {
      process.unref();
      resolve();
    });
  });

const refused = (reason: EditorLaunchFailure): EditorLaunchResult => ({ ok: false, reason });
const identifier = /^[A-Za-z0-9_-]{1,160}$/;

export function createEditorLauncher({
  detect = detectEditor,
  spawn: start = spawnEditor,
  resolveTarget,
  reveal,
  preferences,
  persistPreferences,
}: LauncherOptions) {
  async function withWorktree(
    sessionId: unknown,
    generation: unknown,
    bindingId: unknown,
    open: (path: string) => Promise<EditorLaunchResult>,
  ): Promise<EditorLaunchResult> {
    if (typeof sessionId !== 'string' || !identifier.test(sessionId))
      return refused('worktree_missing');
    if (
      typeof generation !== 'number' ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      typeof bindingId !== 'string' ||
      !identifier.test(bindingId)
    )
      return refused('generation_mismatch');
    try {
      const target = await resolveTarget(sessionId, generation, bindingId);
      if (!target) return refused('launch_failed');
      if (!target.ok) return refused(target.reason);
      if (!localPath(target.path)) return refused('worktree_missing');
      return await open(target.path);
    } catch {
      return refused('launch_failed');
    }
  }

  return {
    listEditors(): EditorList {
      return {
        editors: (Object.keys(EDITOR_NAMES) as EditorId[]).filter((id) => detect(id) !== null),
        preferredEditor: preferences.preferredEditor ?? null,
      };
    },
    preferEditor(value: unknown): EditorLaunchResult {
      const id = parseEditorId(value);
      if (!id || !detect(id)) return refused('editor_unavailable');
      const previous = preferences.preferredEditor;
      preferences.preferredEditor = id;
      if (persistPreferences()) return { ok: true };
      preferences.preferredEditor = previous;
      return refused('preference_save_failed');
    },
    async openWorktree(
      sessionId: unknown,
      editorId: unknown,
      expectedGeneration: unknown,
      expectedBindingId: unknown,
    ): Promise<EditorLaunchResult> {
      const id = parseEditorId(editorId);
      const command = id && detect(id);
      if (!command) return refused('editor_unavailable');
      return withWorktree(sessionId, expectedGeneration, expectedBindingId, async (path) => {
        const argv = command.appBundle ? ['-a', command.appBundle, path] : [path];
        await start(command.executable, argv, SPAWN_OPTIONS);
        return { ok: true };
      });
    },
    revealWorktree(
      sessionId: unknown,
      expectedGeneration: unknown,
      expectedBindingId: unknown,
    ): Promise<EditorLaunchResult> {
      return withWorktree(sessionId, expectedGeneration, expectedBindingId, async (path) =>
        (await reveal(path)) ? refused('launch_failed') : { ok: true },
      );
    },
  };
}

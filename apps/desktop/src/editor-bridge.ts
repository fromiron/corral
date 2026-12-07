export const EDITOR_NAMES = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  zed: 'Zed',
  antigravity: 'Antigravity',
} as const;

export type EditorId = keyof typeof EDITOR_NAMES;

export type EditorLaunchFailure =
  | 'untrusted_project'
  | 'worktree_missing'
  | 'generation_mismatch'
  | 'editor_unavailable'
  | 'launch_failed';

export type EditorLaunchResult = { ok: true } | { ok: false; reason: EditorLaunchFailure };

export interface EditorList {
  editors: EditorId[];
  preferredEditor: EditorId | null;
}

export interface EditorBridge {
  listEditors(): Promise<EditorList>;
  preferEditor(editorId: EditorId): Promise<EditorLaunchResult>;
  openWorktree(
    sessionId: string,
    editorId: EditorId,
    expectedGeneration: number,
  ): Promise<EditorLaunchResult>;
  revealWorktree(sessionId: string, expectedGeneration: number): Promise<EditorLaunchResult>;
}

import type { TextRange, WorkspaceTarget } from '@corral/contracts';

type Documents = {
  open(sessionId: string, path: string): Promise<string>;
  getState(): {
    documents: Record<string, { target: WorkspaceTarget; path: string } | undefined>;
  };
};

export async function openAnswerFile(
  documents: Documents,
  sessionId: string,
  openDocument: (target: WorkspaceTarget, path: string, range?: TextRange) => boolean,
  path: string,
  line?: number,
): Promise<void> {
  const key = await documents.open(sessionId, path);
  const entry = documents.getState().documents[key];
  const range = line ? { startLine: line, startColumn: 1, endLine: line, endColumn: 1 } : undefined;
  if (!entry || !openDocument(entry.target, entry.path, range))
    throw new Error(`Cannot open ${path}`);
}

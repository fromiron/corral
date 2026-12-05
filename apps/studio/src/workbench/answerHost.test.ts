import { describe, expect, it, vi } from 'vitest';
import { openAnswerFile } from './answerHost.ts';

// chat-widgets-contract.md §2.1 VIS-08: the host reads the file in the conversation's copy first.

const target = {
  hostId: 'local',
  projectId: 'project',
  bindingId: 'binding',
  sessionId: 'session',
  copyGeneration: 1,
};
const documents = (open: (sessionId: string, path: string) => Promise<string>) => ({
  open,
  getState: () => ({ documents: { key: { target, path: 'src/parser.ts' } } }),
});

describe('openAnswerFile', () => {
  it('opens the copy’s file in a document tab at the bound line', async () => {
    const openDocument = vi.fn(() => true);
    const read = vi.fn(async () => 'key');
    await openAnswerFile(documents(read), 'session', openDocument, 'src/parser.ts', 12);
    expect(read).toHaveBeenCalledWith('session', 'src/parser.ts');
    expect(openDocument).toHaveBeenCalledWith(target, 'src/parser.ts', {
      startLine: 12,
      startColumn: 1,
      endLine: 12,
      endColumn: 1,
    });
  });

  it('fails without opening a tab when the host cannot read the file', async () => {
    const openDocument = vi.fn(() => true);
    await expect(
      openAnswerFile(
        documents(async () => Promise.reject(new Error('missing'))),
        'session',
        openDocument,
        'src/gone.ts',
      ),
    ).rejects.toThrow();
    expect(openDocument).not.toHaveBeenCalled();
  });

  it('fails when no tab could be opened for it', async () => {
    await expect(
      openAnswerFile(
        documents(async () => 'key'),
        'session',
        () => false,
        'src/parser.ts',
      ),
    ).rejects.toThrow();
  });
});

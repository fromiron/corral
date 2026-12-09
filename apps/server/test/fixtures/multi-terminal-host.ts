import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { WorkspaceService } from '../../src/files/service.ts';

const root = process.argv[2]!;
const db = openDatabase(join(root, 'workspace.db'));
const files = new WorkspaceService({
  db,
  clock: new FakeClock(),
  hostId: 'host',
  worktreeRoot: join(root, 'copies'),
  forbidden: [],
});
try {
  await files.bind('default', join(root, 'original'));
  await files.configure('default', { trusted: true });
  await files.createWorktree('terminal_session', 'default');
  const target = files.workspaceTarget('terminal_session');
  const views = [];
  for (const operationId of ['term_one', 'term_two']) {
    const view = await files.terminals.create(target.sessionId, {
      operationId,
      target,
      shellId: 'bash',
      cols: 80,
      rows: 24,
    });
    const running = await new Promise<boolean>((resolve) => {
      const stream = files.terminals.subscribe(
        target.sessionId,
        operationId,
        { generation: view.generation, afterSeq: 0 },
        (event) => {
          if (event.type === 'status' && event.terminal.state !== 'starting') {
            stream.close();
            resolve(event.terminal.state === 'running');
          }
        },
      );
      const current = files.terminals.get(target.sessionId, operationId);
      if (current.state !== 'starting') {
        stream.close();
        resolve(current.state === 'running');
      }
    });
    if (!running) throw new Error('PTY did not start');
    views.push({ terminalId: operationId, generation: view.generation, target });
  }
  process.on('message', async () => {
    await files.dispose();
    db.close();
    process.disconnect?.();
  });
  process.send?.({ views });
} catch (error) {
  await files.dispose();
  db.close();
  process.send?.({ error: error instanceof Error ? error.message : 'PTY fixture failed' });
  process.disconnect?.();
}

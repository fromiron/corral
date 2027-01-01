import type { StudioServices } from '../services.tsx';

type Client = NonNullable<StudioServices['workspaces']>;

function batchFolderRead<T>(load: (client: Client, id: string) => Promise<T>) {
  const batches = new WeakMap<
    Client,
    Map<string, { event: Event | undefined; read: Promise<T> }>
  >();
  return (client: Client, id: string, event?: Event) => {
    let batch = batches.get(client);
    if (!batch) {
      batch = new Map();
      batches.set(client, batch);
      queueMicrotask(() => batches.delete(client));
    }
    const prior = batch.get(id);
    if (prior && prior.event === event) return prior.read;
    const read = load(client, id);
    batch.set(id, { event, read });
    return read;
  };
}

export const readFolderBinding = batchFolderRead((client, projectId) => client.binding(projectId));
export const readWorkingCopy = batchFolderRead((client, sessionId) => client.worktree(sessionId));

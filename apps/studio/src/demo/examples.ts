import type { CorralRepository } from '@corral/core';
import type { WorkspacesClient } from './workspaces-client.ts';

export async function createDemoExamples(
  repository: CorralRepository,
  workspaces: WorkspacesClient | null,
  text: {
    projects: [string, string];
    sessions: [string, string, string, string, string, string];
  },
): Promise<string | null> {
  let first: string | null = null;
  for (const [index, name] of text.projects.entries()) {
    const created = await repository.createProject({ name });
    if (!created.ok) return first;
    const projectId = created.project.projectId;
    first ??= projectId;
    const sessions: string[] = [];
    for (const objective of text.sessions.slice(index * 3, index * 3 + 3)) {
      const result = await repository.createSession({ projectId, title: '', objective });
      if (result.ok) sessions.push(result.session.sessionId);
    }
    if (index === 1 && workspaces) {
      await workspaces.bind(projectId, 'demo://example-repo').catch(() => null);
      if (sessions[0]) await workspaces.createWorktree(sessions[0]).catch(() => null);
    }
  }
  return first;
}

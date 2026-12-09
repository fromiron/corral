import type { WorkspaceBindingView, WorktreeView } from '@corral/client';
import type { ContentSearchTarget } from '@corral/contracts';
import { remembered } from '../pages/Workbench.tsx';

export function usesSourceFolder(sessionId: string, binding: WorkspaceBindingView) {
  return (
    !binding.isGit || remembered<string>(`corral:work-place:${sessionId}`, 'worktree') === 'direct'
  );
}

export function contentSearchTarget(
  hostId: string | undefined,
  projectId: string,
  sessionId: string,
  copy: WorktreeView | null | undefined,
  binding: WorkspaceBindingView | null | undefined,
): ContentSearchTarget | null {
  if (copy && !copy.removedAt)
    return hostId && !copy.missing
      ? {
          hostId,
          projectId,
          sessionId,
          bindingId: copy.bindingId,
          copyGeneration: copy.copyGeneration,
        }
      : null;
  if (
    binding?.trusted &&
    !binding.missing &&
    binding.projectId === projectId &&
    usesSourceFolder(sessionId, binding)
  )
    return { kind: 'project', id: projectId, bindingId: binding.bindingId };
  return null;
}

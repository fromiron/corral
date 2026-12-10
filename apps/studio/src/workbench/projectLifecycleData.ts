import { ApiError, RestCorralRepository } from '@corral/client';
import type { ProjectLifecycleCommand } from '@corral/contracts';
import type { ProjectSummary } from '@corral/core';
import { useRef } from 'react';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { useServerApi } from './useServerApi.ts';
import { serverResult } from './workspaceReading.ts';

export function useProjectLifecycle() {
  const api = useServerApi(RestCorralRepository);
  const { repository, workspaces } = useServices();
  const unfinished = useRef(new Map<string, ProjectLifecycleCommand>());
  const unbound = useRef(new Map<string, string>());

  async function change(project: ProjectSummary, action: 'remove' | 'pin' | 'unpin') {
    const key = JSON.stringify([project.projectId, action]);
    let request = unfinished.current.get(key);
    if (!request) {
      const stamp = { commandId: newCommandId(), expectedRevision: project.revision };
      request =
        action === 'remove'
          ? { ...stamp, type: 'remove_project' }
          : { ...stamp, type: 'pin_project', pinned: action === 'pin' };
      unfinished.current.set(key, request);
    }
    try {
      const result = await serverResult(api?.projectCommand(project.projectId, request));
      unfinished.current.delete(key);
      projectsChanged();
      return result;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500) unfinished.current.delete(key);
      throw failure;
    }
  }

  async function addFolder(name: string, path: string) {
    if (!workspaces) throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'STORAGE_UNAVAILABLE');
    let id = unbound.current.get(path);
    if (!id) {
      const result = await repository.createProject({ name });
      if (!result.ok) throw result;
      id = result.project.projectId;
      unbound.current.set(path, id);
      projectsChanged();
    }
    await workspaces.bind(id, path);
    unbound.current.delete(path);
    projectsChanged();
    return id;
  }
  return { change, addFolder };
}

import { RestCorralRepository } from '@corral/client';
import { useCallback, useMemo } from 'react';
import { useServices } from '../services.tsx';
import { type ComposerSources, githubPin } from './composerMenu.ts';
import { loadSkillCatalog, usableSkill } from './harness/skillCatalog.ts';
import { useServerApi } from './useServerApi.ts';
import { serverResult } from './workspaceReading.ts';

export function useRegenerateTitle(sessionId: string) {
  const api = useServerApi(RestCorralRepository);
  return useCallback(
    (operationId: string, expectedRevision: number) =>
      serverResult(api?.regenerateTitle(sessionId, { operationId, expectedRevision })),
    [api, sessionId],
  );
}

export function useComposerSources(sessionId: string) {
  const api = useServerApi(RestCorralRepository);
  const { harnesses } = useServices();
  return useMemo(
    (): ComposerSources | undefined =>
      api
        ? {
            github: async (query) =>
              (await api.githubCandidates(sessionId, query)).items.map((item) => ({
                ...githubPin(item.number),
                label: `#${item.number} ${item.title}`,
                githubKind: item.kind,
              })),
            ...(harnesses
              ? {
                  skills: async () => {
                    const catalog = await loadSkillCatalog(harnesses);
                    return catalog.entries
                      .filter((entry) => usableSkill(entry, catalog))
                      .map(({ name, resourceHash, entry, description }) => ({
                        name,
                        resourceHash,
                        entry,
                        description,
                      }));
                  },
                }
              : {}),
          }
        : undefined,
    [api, harnesses, sessionId],
  );
}

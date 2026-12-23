import { ModelProfileSnapshot } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';

export function useModelDisplayName() {
  const t = useTranslations('Composer.modelPicker');
  return useCallback(
    (id: string, mode: RunProjection['mode'] | undefined, snapshot?: ModelProfileSnapshot) => {
      if (snapshot?.modelId) return snapshot.modelId;
      if (mode !== 'mock' || (snapshot && snapshot.auth !== 'mock')) return id;
      const variant = id === 'model-a' ? 'A' : id === 'model-b' ? 'B' : null;
      return variant ? t('simulationVariant', { variant }) : id;
    },
    [t],
  );
}

export interface ObservedAgentModel {
  name: string;
  provider: string | null;
  identified: boolean;
}

/** Resolve the pinned model at each execution/request revision, including execution_future changes. */
export function observedAgentModels(
  projection: RunProjection | null,
  executionIds: readonly string[],
  displayName?: ReturnType<typeof useModelDisplayName>,
): ObservedAgentModel[] {
  if (!projection) return [];
  const models = new Map<string, ObservedAgentModel>();
  for (const id of executionIds) {
    const execution = projection.executions[id];
    if (!execution) continue;
    const calls = execution.modelCallIds.flatMap((call) => projection.modelCalls[call] ?? []);
    const records = calls.length
      ? calls.map((call) => ({ profile: call.profile, revision: call.configRevision }))
      : [{ profile: execution.modelProfile, revision: execution.configRevision }];
    for (const record of records) {
      if (!record.profile) continue;
      let snapshot = projection.modelProfiles[record.profile];
      let revision = -1;
      for (const patch of Object.values(projection.patches)) {
        if (
          patch.kind !== 'execution_future' ||
          patch.scope.purpose !== execution.purpose ||
          patch.controlRevision > record.revision ||
          patch.controlRevision <= revision
        )
          continue;
        const parsed = ModelProfileSnapshot.safeParse(patch.after.modelSnapshot);
        if (!parsed.success || parsed.data.profile !== record.profile) continue;
        snapshot = parsed.data;
        revision = patch.controlRevision;
      }
      const key = snapshot?.modelId
        ? JSON.stringify([snapshot.provider, snapshot.modelId])
        : `profile:${record.profile}`;
      models.set(key, {
        name:
          displayName?.(record.profile, projection.mode, snapshot) ??
          snapshot?.modelId ??
          record.profile,
        provider: snapshot?.provider ?? null,
        identified: !!snapshot?.modelId,
      });
    }
  }
  return [...models.values()];
}

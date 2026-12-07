import { inheritsProviderReasoning, type RoleRunOverrides } from '@corral/contracts';

import {
  fontWeights,
  ModelSelect,
  profileChoices,
  ReasoningSelect,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import type { ProfileInfo, RoleModel } from './useModels.ts';

/** This request only; changing a team's defaults remains an editor action. */
export function RunRoleOverrides({
  roles,
  profiles,
  value,
  onChange,
}: {
  roles: RoleModel[];
  profiles: ProfileInfo[] | null;
  value: RoleRunOverrides;
  onChange: (value: RoleRunOverrides) => void;
}) {
  const t = useTranslations('Reasoning');
  const tm = useTranslations('ModelSelect');
  const [open, setOpen] = useState(false);
  if (!roles.length) return null;
  return (
    <details
      className="rounded-lg fill-group p-2 text-caption"
      data-testid="run-role-overrides"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('runOverrides')}
      </summary>
      {open ? (
        <div className="mt-2 flex flex-col gap-3">
          {roles.map((role) => {
            const override = value[role.roleId] ?? {};
            const savedProfile = profiles?.find((p) => p.profileId === role.profileId);
            const profile = profiles?.find(
              (p) => p.profileId === (override.modelProfile ?? role.profileId),
            );
            const update = (change: typeof override) => {
              const next = { ...value };
              if (Object.keys(change).length) next[role.roleId] = change;
              else delete next[role.roleId];
              onChange(next);
            };
            return (
              <fieldset key={role.roleId} className="flex flex-col gap-1">
                <legend style={{ fontVariationSettings: fontWeights.semibold }}>{role.name}</legend>
                <ModelSelect
                  label={`${role.name} · ${t('model')}`}
                  value={override.modelProfile ?? ''}
                  onValueChange={(modelProfile) => {
                    const next = { ...override };
                    if (modelProfile) next.modelProfile = modelProfile;
                    else delete next.modelProfile;
                    update(next);
                  }}
                  options={[
                    { id: '', name: `${t('inherit')} · ${role.profileId}`, description: '' },
                    ...profileChoices(profiles ?? [], {
                      profiles: tm('profiles'),
                      unavailable: tm('unavailable'),
                    }),
                  ]}
                />
                <ReasoningSelect
                  inherit
                  value={override.reasoning}
                  capabilities={profile?.reasoningCapabilities}
                  onChange={(policy) => {
                    const next = { ...override };
                    if (policy) next.reasoning = policy;
                    else delete next.reasoning;
                    update(next);
                  }}
                />
                <span className="text-muted-foreground">
                  {t('saved')}:{' '}
                  {role.reasoning?.mode === 'fixed'
                    ? role.reasoning.level
                    : t(
                        role.reasoning?.mode ??
                          (inheritsProviderReasoning(
                            savedProfile?.provider,
                            savedProfile?.reasoningCapabilities,
                          )
                            ? 'provider_default'
                            : 'legacy'),
                      )}
                </span>
              </fieldset>
            );
          })}
        </div>
      ) : null}
    </details>
  );
}

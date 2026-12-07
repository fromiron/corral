import { type AutoModelChoice, inheritsProviderReasoning } from '@corral/contracts';

import {
  type ModelOption,
  ModelPicker,
  type ModelPickerChoice,
  profileChoices,
} from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { reasoningFrom, reasoningValue } from './autoChoice.ts';
import type { ProfileInfo } from './useModels.ts';

export function AutoModelMenu({
  value,
  profiles,
  showReasoning,
  disabled,
  open,
  onOpenChange,
  onChange,
  missingName,
}: {
  value: AutoModelChoice;
  profiles: ProfileInfo[];
  showReasoning: boolean;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: AutoModelChoice) => void;
  /** What a profile no longer listed is called; by default its id. */
  missingName?: string;
}) {
  const t = useTranslations('Sessions'),
    tq = useTranslations('Reasoning'),
    tc = useTranslations('Composer'),
    tn = useTranslations('Connections');
  const profile = profiles.find((p) => p.profileId === value.modelProfile);
  const inheritsDefault = inheritsProviderReasoning(
    profile?.provider,
    profile?.reasoningCapabilities,
  );
  const effort =
    value.reasoning?.mode === 'fixed'
      ? tq(`level.${value.reasoning.level}`)
      : tq(value.reasoning?.mode ?? (inheritsDefault ? 'provider_default' : 'legacy'));
  const visibleEffort =
    showReasoning &&
    value.reasoning &&
    !(inheritsDefault && value.reasoning.mode === 'provider_default')
      ? effort
      : null;
  const fixedLevel = value.reasoning?.mode === 'fixed' ? value.reasoning.level : null;
  const description = [
    tc('nextRequest'),
    profile?.label ?? missingName ?? value.modelProfile,
    visibleEffort,
  ]
    .filter(Boolean)
    .join(' · ');
  const levels: ModelPickerChoice[] = (profile?.reasoningCapabilities?.levels ?? []).map(
    (level) => ({
      value: level,
      label: tq(`level.${level}`),
    }),
  );
  if (fixedLevel !== null && !levels.some((option) => option.value === fixedLevel))
    levels.push({
      value: fixedLevel,
      label: `${effort} · ${tc('unsupportedReasoning')}`,
      disabled: true,
    });
  const options: ModelPickerChoice[] = [
    ...(inheritsDefault
      ? []
      : [{ value: '', label: tq('legacy'), shortLabel: tc('modelPicker.policyDefault') }]),
    {
      value: 'provider_default',
      label: tq('provider_default'),
      disabled: !inheritsDefault && !profile?.reasoningCapabilities?.providerDefault,
    },
    ...levels,
  ];
  const requested =
    !value.reasoning && inheritsDefault ? 'provider_default' : reasoningValue(value.reasoning);
  // Named profiles first, then one group per connected provider (features/model-connections.md).
  const models: ModelOption[] = profileChoices(profiles, {
    profiles: tc('modelPicker.profiles'),
    unavailable: tc('modelPicker.unavailable'),
  });
  if (!profile)
    models.unshift({
      id: value.modelProfile,
      name: missingName ?? value.modelProfile,
      description: tc('modelPicker.missing'),
      disabled: true,
    });

  return (
    <ModelPicker
      models={models}
      value={value.modelProfile}
      onValueChange={(modelProfile) => {
        if (!disabled) onChange({ ...value, modelProfile });
      }}
      open={open}
      onOpenChange={onOpenChange}
      disabled={disabled}
      side="top"
      align="end"
      triggerDescription={description}
      labels={{
        model: t('autoModel'),
        settings: tc('modelPicker.settings'),
        trigger: (name) => (name ? t('autoModelNamed', { name }) : t('autoModel')),
        empty: tc('modelPicker.empty'),
        // The same mark, by the same name, as a connection's model list.
        image: tn('image'),
      }}
      footerText={tc('nextRequest')}
      search={{
        label: tc('modelPicker.search'),
        noMatch: (query) => tc('modelPicker.noMatch', { query }),
      }}
      reasoning={
        showReasoning
          ? {
              label: tc('modelPicker.reasoning'),
              ariaLabel: tq('label'),
              value: requested,
              options,
              onValueChange: (next) => {
                if (
                  disabled ||
                  !options.some((option) => option.value === next && !option.disabled)
                )
                  return;
                const reasoning = reasoningFrom(next);
                onChange({ modelProfile: value.modelProfile, ...(reasoning ? { reasoning } : {}) });
              },
              ...(value.reasoning?.mode === 'fixed'
                ? {
                    effort: {
                      label: tc('modelPicker.effort'),
                      value: value.reasoning.level,
                      options: levels,
                    },
                  }
                : {}),
            }
          : null
      }
    />
  );
}

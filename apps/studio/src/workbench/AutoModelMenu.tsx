import {
  type AutoModelChoice,
  type ExternalAgentView,
  inheritsProviderReasoning,
} from '@corral/contracts';

import {
  Button,
  type ModelOption,
  ModelPicker,
  type ModelPickerChoice,
  profileChoices,
  Tooltip,
} from '@corral/react/components';
import { Gauge } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { reasoningFrom, reasoningValue } from './autoChoice.ts';
import { externalModelOptionId, useExternalModelOptions } from './externalModelOptions.ts';
import { useSettingsNavigation } from './navigation.ts';
import type { ProfileInfo } from './useModels.ts';

export function AutoModelMenu({
  value,
  profiles,
  agents,
  showReasoning,
  limitShortcut,
  disabled,
  open,
  onOpenChange,
  onChange,
  missingName,
}: {
  value: AutoModelChoice;
  profiles: ProfileInfo[];
  agents?: ExternalAgentView[];
  showReasoning: boolean;
  limitShortcut?: boolean;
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
    tn = useTranslations('Connections'),
    te = useTranslations('ExternalAgents'),
    ti = useTranslations('Inspector');
  const { showLimits } = useSettingsNavigation();
  const usage = useTranslations('WorkspaceUsage');
  const chosen = value.externalAgent;
  const { options: externals, agentDetails } = useExternalModelOptions(agents ?? []);
  const agent = agents?.find((item) => item.agentId === chosen?.agentId);
  const chosenId = chosen
    ? externalModelOptionId(chosen.agentId, chosen.config?.model.value)
    : null;
  const chosenOption = externals.find((item) => item.option.id === chosenId)?.option;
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
  const description = (
    chosen
      ? [tc('nextRequest'), agent?.name ?? chosen.agentId, chosen.config?.model.value]
      : [tc('nextRequest'), profile?.label ?? missingName ?? value.modelProfile, visibleEffort]
  )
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
  if (externals.length || chosen)
    for (const model of models)
      if (model.group) model.group = te('nativeGroup', { group: model.group });
  models.push(...externals.map((item) => item.option));
  if (chosen && chosenId && !chosenOption)
    models.push({
      ...agentDetails(agent).tag,
      id: chosenId,
      name: chosen.config?.model.value ?? agent?.name ?? chosen.agentId,
      description: !agent
        ? te('unavailable')
        : chosen.config
          ? te('modelUnavailable')
          : ti('agentDefault'),
      group: te('defaultGroup'),
      disabled: true,
    });
  if (!profile && !chosen)
    models.unshift({
      id: value.modelProfile,
      name: missingName ?? value.modelProfile,
      description: tc('modelPicker.missing'),
      disabled: true,
    });

  const provider = limitShortcut && !chosen && profile?.available ? profile.provider : undefined;
  const label = provider
    ? usage('checkLimits', { provider: profile?.providerName || provider })
    : '';
  const picker = (
    <ModelPicker
      models={models}
      value={chosenId ?? value.modelProfile}
      onValueChange={(id) => {
        if (disabled) return;
        const external = externals.find((item) => item.option.id === id);
        const { externalAgent: _agent, ...own } = value;
        onChange(
          external
            ? { modelProfile: value.modelProfile, externalAgent: external.choice }
            : { ...own, modelProfile: id },
        );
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
        showReasoning && !chosen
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
  if (!provider || !showLimits) return picker;
  return (
    <>
      {picker}
      <Tooltip content={label}>
        <Button
          type="button"
          variant="ghost"
          size="icon-compact"
          aria-label={label}
          disabled={disabled}
          onClick={(event) => showLimits(provider, event.currentTarget)}
        >
          <Gauge aria-hidden="true" className="size-3.5" />
        </Button>
      </Tooltip>
    </>
  );
}

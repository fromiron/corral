import {
  type ExternalAgentView,
  inheritsProviderReasoning,
  type ModelChoice,
} from '@corral/contracts';

import {
  Button,
  type ModelOption,
  ModelPicker,
  type ModelPickerChoice,
  type ModelPickerReasoning,
  ModelSelect,
  profileChoices,
  Tooltip,
} from '@corral/react/components';
import { Gauge } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { useRef } from 'react';
import { useTranslations } from 'use-intl';
import {
  externalModelOptionId,
  useAgentReasoning,
  useExternalModelOptions,
} from './externalModelOptions.ts';
import { reasoningFrom, reasoningValue } from './modelChoice.ts';
import { useModelFavorites } from './modelFavorites.ts';
import { usageProviderItem, useSettingsNavigation } from './navigation.ts';
import type { ProfileInfo } from './useModels.ts';

function labelSources(
  models: ModelOption[],
  profiles: ProfileInfo[],
  labels: { apiKey: string; subscription: string; environment?: string },
) {
  const byId = new Map(profiles.map((profile) => [profile.profileId, profile]));
  const groups = Map.groupBy(models, (model) => model.name.trim().toLowerCase());
  for (const group of groups.values()) {
    const subscriptions: ModelOption[] = [];
    for (const model of group) {
      const profile = byId.get(model.id);
      if (labels.environment && profile?.environmentCredential)
        model.sourceDetail = labels.environment;
      else if (profile?.credentialSource === 'codex-cli') model.sourceDetail = 'Codex CLI';
      else if (profile?.provider === 'openai' || profile?.provider === 'openai-codex') {
        if (profile.method === 'api_key') model.sourceDetail = labels.apiKey;
        else if (
          profile.method === 'oauth' &&
          (profile.provider === 'openai' || profile.credentialSource === 'corral')
        )
          subscriptions.push(model);
        else
          model.sourceDetail =
            profile.providerName ?? (group.length > 1 ? model.source?.label : undefined);
      } else if (group.length > 1 && model.source?.label !== model.name)
        model.sourceDetail = model.source?.label;
    }
    const multipleProviders = subscriptions.some(
      (model) => model.source?.id !== subscriptions[0]?.source?.id,
    );
    for (const model of subscriptions)
      model.sourceDetail =
        multipleProviders && model.source
          ? `${model.source.label} · ${labels.subscription}`
          : labels.subscription;
  }
}

export function AutoModelMenu({
  value,
  profiles,
  agents,
  showReasoning,
  showEnvironmentCredential,
  limitShortcut,
  readOnly = false,
  field,
  disabled,
  open,
  onOpenChange,
  onChange,
  missingName,
  simulation,
}: {
  value: ModelChoice;
  profiles: ProfileInfo[];
  agents?: ExternalAgentView[];
  showReasoning: boolean;
  showEnvironmentCredential?: boolean;
  limitShortcut?: boolean;
  readOnly?: boolean;
  disabled: boolean;
  field?: { kind: 'meeting' | 'compare'; label: string; placeholder?: string | undefined };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: ModelChoice) => void;
  /** What a profile no longer listed is called; by default its id. */
  missingName?: string;
  simulation?: 'demo' | 'server' | null;
}) {
  const t = useTranslations('Sessions'),
    tq = useTranslations('Reasoning'),
    tc = useTranslations('Composer'),
    tn = useTranslations('Connections'),
    te = useTranslations('ExternalAgents');
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  const usage = useTranslations('WorkspaceUsage');
  const saved = useRef(new Map<string, ModelChoice>());
  const catalog = {
    ...useModelFavorites(),
    all: tc('modelPicker.all'),
    starred: tc('modelPicker.favorites'),
    noFavorites: tc('modelPicker.noFavorites'),
    noEligible: tc('modelPicker.noEligible'),
    warning: te('warning'),
    scope: te('executionScope'),
  };
  const chosen = value.externalAgent;
  const { options: externals, agentDetails } = useExternalModelOptions(
    agents ?? [],
    readOnly || field?.kind === 'meeting',
  );
  const agent = agents?.find((item) => item.agentId === chosen?.agentId);
  const acpReasoning = useAgentReasoning(value, agent, onChange);
  const chosenId = chosen
    ? externalModelOptionId(chosen.agentId, chosen.config?.model.value)
    : null;
  const chosenOption = externals.find((item) => item.option.id === chosenId)?.option;
  const profile = profiles.find((p) => p.profileId === value.modelProfile);
  const simulated = simulation && !chosen && !profiles.length;
  const name = simulated
    ? tc('modelPicker.demo')
    : (profile?.label ?? missingName ?? value.modelProfile);
  const empty = simulated
    ? tc(simulation === 'demo' ? 'modelPicker.demoEmpty' : 'modelPicker.simulationEmpty')
    : tc('modelPicker.empty');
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
      ? [
          tc('nextRequest'),
          agent?.name ?? chosen.agentId,
          chosen.config?.model.value,
          chosen.config?.reasoning?.value,
        ]
      : [
          tc('nextRequest'),
          name,
          profile?.modelId && !name?.includes(profile.modelId) ? profile.modelId : null,
          visibleEffort,
        ]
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
    ...(inheritsDefault ? [] : [{ value: '', label: tq('legacy') }]),
    {
      value: 'provider_default',
      label: tq('provider_default'),
      disabled: !inheritsDefault && !profile?.reasoningCapabilities?.providerDefault,
    },
    ...levels,
  ];
  const requested =
    !value.reasoning && inheritsDefault ? 'provider_default' : reasoningValue(value.reasoning);
  const models: ModelOption[] = profileChoices(profiles, {
    profiles: tc('modelPicker.profiles'),
    unavailable: tc('modelPicker.unavailable'),
    environment: tn('environmentCredential'),
  });
  if (externals.length || chosen)
    for (const model of models)
      if (model.group) model.group = te('nativeGroup', { group: model.group });
  models.push(...externals.map((item) => item.option));
  labelSources(models, profiles, {
    apiKey: tc('modelPicker.openaiApiKey'),
    subscription: tc('modelPicker.chatgptSubscription'),
    ...(showEnvironmentCredential ? { environment: tn('environmentCredential') } : {}),
  });
  if (chosen && chosenId && !chosenOption)
    models.push({
      ...agentDetails(agent).tag,
      id: chosenId,
      name: chosen.config?.model.value ?? agent?.name ?? chosen.agentId,
      description: !agent
        ? te('unavailable')
        : chosen.config
          ? te('modelUnavailable')
          : te('agentDefault'),
      group: te('defaultGroup'),
      disabled: true,
    });
  if (!profile && !chosen && value.modelProfile && (!simulated || externals.length))
    models.unshift({
      id: value.modelProfile,
      name,
      description: simulated ? empty : tc('modelPicker.missing'),
      disabled: true,
    });

  const provider = limitShortcut && !chosen && profile?.available ? profile.provider : undefined;
  const label = provider
    ? usage('checkLimits', { provider: profile?.providerName || provider })
    : '';
  const reasoningControl: ModelPickerReasoning | null =
    !showReasoning || simulated
      ? null
      : chosen
        ? acpReasoning
        : {
            label: tc('modelPicker.reasoning'),
            ariaLabel: tq('label'),
            value: requested,
            options,
            onValueChange: (next) => {
              if (disabled || !options.some((option) => option.value === next && !option.disabled))
                return;
              const reasoning = reasoningFrom(next);
              onChange({ modelProfile: value.modelProfile, ...(reasoning ? { reasoning } : {}) });
            },
            ...(fixedLevel ? { effort } : {}),
          };
  const pick = (id: string) => {
    if (disabled || id === (chosenId ?? value.modelProfile)) return;
    const identity = (key: string) => {
      const item = profiles.find((p) => p.profileId === key);
      return JSON.stringify([key, item?.provider, item?.modelId]);
    };
    if (showReasoning) saved.current.set(identity(chosenId ?? value.modelProfile), value);
    const previous = showReasoning ? saved.current.get(identity(id)) : undefined;
    const external = externals.find((item) => item.option.id === id);
    if (external) {
      const config = external.choice.config;
      const prior = previous?.externalAgent?.config;
      const restore = config && prior?.reasoning && prior.model.configId === config.model.configId;
      onChange({
        modelProfile:
          field?.kind === 'meeting' || !value.modelProfile
            ? external.choice.agentId
            : value.modelProfile,
        externalAgent: restore
          ? { ...external.choice, config: { ...config, reasoning: prior.reasoning } }
          : external.choice,
      });
    } else {
      const reasoning = previous
        ? previous.reasoning
        : !field && !chosen
          ? value.reasoning
          : undefined;
      onChange({ modelProfile: id, ...(reasoning ? { reasoning } : {}) });
    }
  };
  if (field)
    return (
      <ModelSelect
        label={field.label}
        placeholder={field.placeholder}
        className="min-w-0 flex-1"
        open={open}
        onOpenChange={onOpenChange}
        value={chosenId ?? value.modelProfile}
        options={models}
        catalog={catalog}
        disabled={disabled}
        onValueChange={pick}
        reasoning={reasoningControl}
      />
    );
  const placeholder = simulated && !models.length;
  const picker = (
    <ModelPicker
      models={models}
      {...(placeholder
        ? { placeholder: name, footer: false }
        : {
            catalog,
            footerText: tc('nextRequest'),
            ...(missingName && !value.modelProfile ? { placeholder: missingName } : {}),
          })}
      value={placeholder ? '' : (chosenId ?? value.modelProfile)}
      onValueChange={pick}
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
        empty,
        // The same mark, by the same name, as a connection's model list.
        image: tn('image'),
      }}
      search={{
        label: tc('modelPicker.search'),
        noMatch: (query) => tc('modelPicker.noMatch', { query }),
      }}
      reasoning={reasoningControl}
    />
  );
  if (!provider) return picker;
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
          onClick={() =>
            void navigate(settings.link('usage', undefined, usageProviderItem(provider)))
          }
        >
          <Gauge aria-hidden="true" className="size-3.5" />
        </Button>
      </Tooltip>
    </>
  );
}

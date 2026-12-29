import type { ExternalAgentView, ModelChoice } from '@corral/contracts';
import { modelNameAlone } from '@corral/core';
import { useModelDisplayName } from '@corral/react';
import { ModelSelect } from '@corral/react/components';
import { useState } from 'react';
import { useServices } from '../services.tsx';
import { AutoModelMenu } from './AutoModelMenu.tsx';
import { useExternalAgents } from './automation.ts';
import { externalModelOptionId, useExternalModelOptions } from './externalModelOptions.ts';
import { sessionRunMode } from './modelChoice.ts';
import { useModelProfiles } from './useModels.ts';

export function useFirstExternalChoice(agents: readonly ExternalAgentView[]): ModelChoice | null {
  const first = useExternalModelOptions(agents, true).options.find((o) => !o.option.disabled);
  return first ? { modelProfile: first.choice.agentId, externalAgent: first.choice } : null;
}

export function useMeetingModels(disabled: boolean) {
  const { mode, live } = useServices();
  const profiles = useModelProfiles();
  const modelName = useModelDisplayName();
  const liveModels = sessionRunMode(mode, live) === 'live';
  const agents = useExternalAgents().value?.agents ?? [];
  const { options: externalOptions } = useExternalModelOptions(liveModels ? agents : [], true);
  const available = liveModels
    ? (profiles ?? []).filter((profile) => profile.available).map((p) => p.profileId)
    : ['model-a', 'model-b'];
  const [openField, setOpenField] = useState<string | null>(null);
  const spare = useFirstExternalChoice(liveModels ? agents : []);
  const pick = (index: number): ModelChoice => {
    const modelProfile = available[index % available.length];
    return modelProfile ? { modelProfile } : (spare ?? { modelProfile: '' });
  };
  const externalOption = ({ externalAgent: agent }: ModelChoice) =>
    agent
      ? externalOptions.find(
          (o) => o.option.id === externalModelOptionId(agent.agentId, agent.config?.model.value),
        )?.option
      : undefined;
  const nameOf = (choice: ModelChoice) => {
    const profile = liveModels
      ? profiles?.find((entry) => entry.profileId === choice.modelProfile)
      : undefined;
    return (
      externalOption(choice)?.name ??
      (profile && modelNameAlone(profile)) ??
      (profile && profile.label !== choice.modelProfile ? profile.label : undefined)
    );
  };
  const field = (
    label: string,
    choice: ModelChoice,
    onChange: (choice: ModelChoice) => void,
    placeholder?: string,
  ) =>
    liveModels ? (
      <AutoModelMenu
        value={choice}
        profiles={profiles ?? []}
        agents={agents}
        disabled={disabled}
        field={{ kind: 'meeting', label, placeholder }}
        open={openField === label}
        onOpenChange={(open) =>
          setOpenField((current) => (open ? label : current === label ? null : current))
        }
        showReasoning={!!choice.modelProfile}
        onChange={onChange}
      />
    ) : (
      <ModelSelect
        label={label}
        placeholder={placeholder}
        value={choice.modelProfile}
        options={available.map((id) => ({ id, name: modelName(id, 'mock'), description: '' }))}
        onValueChange={(modelProfile) => onChange({ modelProfile })}
      />
    );
  return {
    live: liveModels,
    field,
    pick,
    nameOf,
    loading: liveModels && profiles === null,
    none:
      liveModels &&
      profiles !== null &&
      !available.length &&
      !externalOptions.some((o) => !o.option.disabled),
    isAvailable: (choice: ModelChoice) =>
      choice.externalAgent
        ? externalOption(choice)?.disabled === false
        : available.includes(choice.modelProfile),
  };
}

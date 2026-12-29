import { readableModelName } from '@corral/core';
import { useTranslations } from 'use-intl';
import {
  type AgentMark,
  type ModelOption,
  ModelPicker,
  type ModelPickerProps,
  type ModelPickerReasoning,
} from './index.ts';

/** A model profile as the pickers list it; the fields past `label` come from the server. */
export interface ProfileChoice {
  profileId: string;
  label: string;
  available: boolean;
  /** A named profile, or a model of a connected provider (no profile needed). */
  source?: 'profile' | 'connection' | undefined;
  provider?: string | undefined;
  providerName?: string | undefined;
  modelId?: string | undefined;
  modelName?: string | null | undefined;
  /** Whether the model takes images: true only when that is confirmed. */
  imageInput?: boolean | null | undefined;
  environmentCredential?: boolean | undefined;
}

/** The kit's brand mark for a provider, where it has one; otherwise its initial shows. */
export function providerMark(providerId: string | undefined): AgentMark | undefined {
  if (!providerId) return undefined;
  if (providerId === 'openai' || providerId === 'openai-codex' || providerId === 'azure-openai')
    return 'openai';
  if (providerId === 'anthropic') return 'claude';
  if (providerId.startsWith('google') || providerId === 'gemini') return 'gemini';
  if (providerId === 'mistral') return 'mistral';
  if (providerId === 'github-copilot') return 'github';
  if (providerId === 'vercel-ai-gateway') return 'vercel';
  return undefined;
}

/** Keep saved IDs selectable under their provider. Show aliases only to distinguish duplicates. */
export function profileChoices(
  profiles: readonly ProfileChoice[],
  labels: { profiles: string; unavailable: string; environment: string },
): ModelOption[] {
  const groups = new Map<string, ModelOption[]>();
  const pairs = Map.groupBy(profiles, (p) => `${p.provider}\0${p.modelId}`);
  for (const profile of profiles) {
    const group = profile.providerName ?? profile.provider ?? labels.profiles;
    const mark = providerMark(profile.provider);
    const own =
      profile.source === 'profile' &&
      (pairs.get(`${profile.provider}\0${profile.modelId}`)?.length ?? 0) > 1
        ? profile.profileId
        : '';
    const option: ModelOption = {
      id: profile.profileId,
      ...(profile.provider
        ? {
            source: {
              id: `pi:${profile.provider}`,
              label: profile.providerName || profile.provider,
            },
          }
        : {}),
      name:
        profile.modelId && (profile.modelName || profile.providerName)
          ? readableModelName({ modelId: profile.modelId, modelName: profile.modelName })
          : (profile.modelName ?? profile.label),
      description: [
        own,
        profile.available ? '' : labels.unavailable,
        profile.environmentCredential ? labels.environment : '',
      ]
        .filter(Boolean)
        .join(' · '),
      group,
      ...(profile.available && profile.environmentCredential
        ? { groupDetail: labels.environment }
        : {}),
      keywords: [profile.profileId, profile.modelId, profile.providerName, profile.provider]
        .filter(Boolean)
        .join(' '),
      ...(mark ? { mark } : {}),
      ...(profile.providerName ? { markText: profile.providerName } : {}),
      // Only a confirmed image input is marked; text-only and unknown look alike.
      ...(profile.imageInput === true ? { imageInput: true } : {}),
    };
    const current = groups.get(group);
    if (current) current.push(option);
    else groups.set(group, [option]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .flatMap(([, options]) => options);
}

/**
 * A model chosen in a form (a meeting participant, a schedule): a field that opens
 * the searchable, grouped model list. A saved value that is no longer listed stays visible as a
 * choice that cannot be picked again.
 */
export function ModelSelect({
  id,
  label,
  value,
  options,
  onValueChange,
  disabled = false,
  reasoning,
  catalog,
  missingLabel,
  placeholder,
  open,
  onOpenChange,
  className,
}: {
  id?: string;
  /** The field's name; the trigger reads "label: model". */
  label: string;
  value: string;
  options: ModelOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  reasoning?: ModelPickerReasoning | null;
  catalog?: ModelPickerProps['catalog'];
  /** The note on a saved value that is not listed. */
  missingLabel?: string;
  /** The trigger's text while nothing is chosen. */
  placeholder?: string;
  /** The list's open state, for a form that opens it itself (such as on adding a row). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const t = useTranslations('ModelSelect');
  const tc = useTranslations('Connections');
  const models =
    value && !options.some((option) => option.id === value)
      ? [
          {
            id: value,
            name: value,
            description: missingLabel ?? t('missing'),
            disabled: true,
          },
          ...options,
        ]
      : options;
  return (
    <ModelPicker
      {...(id ? { triggerId: id } : {})}
      {...(className ? { className } : {})}
      trigger="field"
      footer={false}
      reasoning={reasoning ?? null}
      closeOnSelect={!catalog}
      {...(catalog ? { catalog } : {})}
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
      {...(placeholder ? { placeholder } : {})}
      models={models}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (!disabled && next !== value) onValueChange(next);
      }}
      search={{ label: t('search'), noMatch: (query) => t('noMatch', { query }) }}
      labels={{
        model: label,
        settings: label,
        trigger: (name) => `${label}: ${name}`,
        empty: t('empty'),
        // The same mark, by the same name, as a connection's model list.
        image: tc('image'),
      }}
    />
  );
}

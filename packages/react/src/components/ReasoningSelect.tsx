import {
  inheritsProviderReasoning,
  type ReasoningCapabilities,
  ReasoningLevel,
  type ReasoningPolicy,
} from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { fontWeights, Select } from './index.ts';

export function ReasoningSelect({
  value,
  capabilities,
  provider,
  onChange,
  inherit = false,
}: {
  value?: ReasoningPolicy | null;
  capabilities?: ReasoningCapabilities | undefined;
  provider?: string | null | undefined;
  onChange: (policy: ReasoningPolicy | null) => void;
  inherit?: boolean;
}) {
  const t = useTranslations('Reasoning');
  const inheritsDefault = !inherit && inheritsProviderReasoning(provider, capabilities);
  const selected =
    value?.mode === 'fixed'
      ? value.level
      : (value?.mode ?? (inheritsDefault ? 'provider_default' : ''));
  const levels = capabilities?.levels ?? ReasoningLevel.options;
  const unsupported = value?.mode === 'fixed' && !levels.includes(value.level);
  return (
    <div className="flex flex-col gap-1 text-caption">
      <span style={{ fontVariationSettings: fontWeights.semibold }}>{t('label')}</span>
      <Select
        label={t('label')}
        value={selected}
        onValueChange={(choice) => {
          onChange(
            !choice
              ? null
              : choice === 'provider_default'
                ? { mode: choice }
                : { mode: 'fixed', level: ReasoningLevel.parse(choice) },
          );
        }}
        options={[
          ...(inheritsDefault ? [] : [{ value: '', label: t(inherit ? 'inherit' : 'legacy') }]),
          {
            value: 'provider_default',
            label: t('provider_default'),
            disabled: capabilities?.providerDefault === false,
          },
          ...(unsupported
            ? [{ value: value.level, label: `${value.level} (${t('unsupported')})` }]
            : []),
          ...levels.map((level) => ({ value: level, label: t(`level.${level}`) })),
        ]}
      />
      {unsupported ? (
        <p role="alert" className="text-warning">
          {t('unsupportedHint')}
        </p>
      ) : null}
    </div>
  );
}

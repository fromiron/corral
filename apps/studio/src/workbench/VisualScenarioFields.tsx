import type { VisualScenarioConfig } from '@corral/contracts';
import {
  Button,
  Checkbox,
  Collapse,
  DisclosureChevron,
  Input,
  Select,
} from '@corral/react/components';
import { type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';

export type CaptureFields = Pick<
  VisualScenarioConfig,
  'route' | 'viewports' | 'themes' | 'readiness' | 'component'
>;

export const desktop = { label: 'desktop', width: 1440, height: 900 };
const mobile = { label: 'mobile', width: 390, height: 844 };
export const captureOption =
  'rounded-lg border border-border-subtle [--border:var(--muted-foreground)]';

export function captureIssue(field: PropertyKey | undefined) {
  switch (field) {
    case 'route':
      return 'invalidRoute';
    case 'component':
      return 'invalidComponent';
    case 'readiness':
      return 'invalidReadiness';
    case 'viewports':
    case 'themes':
      return 'invalidVariants';
    default:
      return 'invalidCapture';
  }
}

function toggle<T>(values: T[], value: T) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

export function VisualScenarioFields({
  value,
  initialViewports,
  relatedPath,
  disabled,
  onChange,
  extraOption,
}: {
  value: CaptureFields;
  initialViewports: CaptureFields['viewports'];
  relatedPath?: string | null | undefined;
  disabled: boolean;
  onChange: (patch: Partial<CaptureFields>) => void;
  extraOption?: ReactNode;
}) {
  const t = useTranslations('BriefCapture');
  const routeHint = useId();
  const { component, readiness, viewports, themes } = value;
  const sizes = [
    ...initialViewports,
    ...[desktop, mobile].filter(
      (preset) => !initialViewports.some((item) => item.label.toLowerCase() === preset.label),
    ),
  ];
  const screenName = (label: string) => {
    const key = label.toLowerCase();
    return key === 'desktop' || key === 'mobile' ? t(key) : label;
  };
  return (
    <>
      <label className="flex min-w-0 flex-col gap-1">
        {t('route')}
        <Input
          name="route"
          aria-describedby={relatedPath ? routeHint : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={2048}
          value={value.route}
          onChange={(event) => onChange({ route: event.target.value })}
        />
      </label>
      {relatedPath ? (
        <p id={routeHint} className="m-0 text-caption wrap-anywhere text-muted-foreground">
          {t('related', { path: relatedPath })}
        </p>
      ) : null}
      <div className="grid min-w-0 gap-3 @min-[26rem]/capture:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <fieldset className="min-w-0">
          <legend className="mb-1">{t('viewports')}</legend>
          <div className="flex flex-wrap gap-1">
            {sizes.map((size) => {
              const checked = viewports.some((item) => item.label === size.label);
              return (
                <Checkbox
                  className={captureOption}
                  key={size.label}
                  label={`${screenName(size.label)} · ${size.width}×${size.height}`}
                  checked={checked}
                  disabled={disabled || (!checked && viewports.length >= 4)}
                  onToggle={() =>
                    onChange({
                      viewports: checked
                        ? viewports.filter((item) => item.label !== size.label)
                        : [...viewports, size],
                    })
                  }
                />
              );
            })}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className="mb-1">{t('themes')}</legend>
          <div className="flex flex-wrap gap-1">
            {(['light', 'dark'] as const).map((theme) => (
              <Checkbox
                className={captureOption}
                key={theme}
                label={t(theme)}
                checked={themes.includes(theme)}
                disabled={disabled}
                onToggle={() => onChange({ themes: toggle(themes, theme) })}
              />
            ))}
          </div>
        </fieldset>
      </div>
      <CaptureTiming readiness={readiness} disabled={disabled} onChange={onChange} />
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap gap-1">
          <Checkbox
            className={captureOption}
            label={t('component')}
            checked={Boolean(component)}
            disabled={disabled}
            onToggle={() =>
              onChange({ component: component ? undefined : { selector: '', state: 'default' } })
            }
          />
          {extraOption}
        </div>
        {component ? (
          <div className="grid min-w-0 gap-3 @min-[26rem]/capture:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <label className="flex min-w-0 flex-col gap-1">
              {t('selector')}
              <Input
                name="selector"
                autoComplete="off"
                spellCheck={false}
                placeholder="button[type=submit]"
                maxLength={500}
                value={component.selector}
                onChange={(event) =>
                  onChange({ component: { ...component, selector: event.target.value } })
                }
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              {t('state')}
              <Select
                label={t('state')}
                disabled={disabled}
                value={component.state}
                options={(['default', 'hover', 'focus'] as const).map((state) => ({
                  value: state,
                  label: t(state),
                }))}
                onValueChange={(state: typeof component.state) =>
                  onChange({ component: { ...component, state } })
                }
              />
            </label>
          </div>
        ) : null}
      </div>
    </>
  );
}

function CaptureTiming({
  readiness,
  disabled,
  onChange,
}: {
  readiness: CaptureFields['readiness'];
  disabled: boolean;
  onChange: (patch: Partial<CaptureFields>) => void;
}) {
  const t = useTranslations('BriefCapture');
  const id = useId();
  const [open, setOpen] = useState(false);
  const valid =
    readiness.value.trim() && readiness.timeoutMs >= 100 && readiness.timeoutMs <= 60000;
  const condition =
    readiness.kind === 'text'
      ? 'timingText'
      : readiness.value.trim() === 'body'
        ? 'timingPage'
        : 'timingElement';
  return (
    <div className="min-w-0">
      <Button
        variant="ghost"
        size="row"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className="w-full text-foreground"
      >
        <DisclosureChevron open={open} size={12} className="shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
          <span>{t('timing')}</span>
          <span className="text-caption text-muted-foreground">
            {valid ? t(condition, { seconds: readiness.timeoutMs / 1000 }) : t('timingIncomplete')}
          </span>
        </span>
      </Button>
      <Collapse id={id} open={open} hideWhenClosed fitWhileOpen className="-mx-1">
        <fieldset
          disabled={!open || disabled}
          className="grid min-w-0 gap-3 p-1 @min-[26rem]/capture:grid-cols-3"
        >
          <label className="flex min-w-0 flex-col gap-1">
            {t('readyWhen')}
            <Select
              label={t('readyWhen')}
              value={readiness.kind}
              disabled={disabled}
              options={
                [
                  { value: 'selector', label: t('readySelector') },
                  { value: 'text', label: t('readyText') },
                ] as const
              }
              onValueChange={(kind: typeof readiness.kind) =>
                onChange({ readiness: { ...readiness, kind } })
              }
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            {t('readyValue')}
            <Input
              name="readiness"
              autoComplete="off"
              spellCheck={false}
              maxLength={500}
              value={readiness.value}
              onChange={(event) =>
                onChange({ readiness: { ...readiness, value: event.target.value } })
              }
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            {t('readySeconds')}
            <Input
              type="number"
              name="readySeconds"
              min={0.1}
              max={60}
              step={0.001}
              value={readiness.timeoutMs ? readiness.timeoutMs / 1000 : ''}
              onChange={(event) =>
                onChange({
                  readiness: {
                    ...readiness,
                    timeoutMs: Math.round(Number(event.target.value) * 1000),
                  },
                })
              }
            />
          </label>
        </fieldset>
      </Collapse>
    </div>
  );
}

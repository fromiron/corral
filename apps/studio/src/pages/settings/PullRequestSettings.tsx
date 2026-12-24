import type { PrBodySettings, PrOpenVia, PullRequestImagesConfig } from '@corral/contracts';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRingInset,
  fontWeights,
  SafeMarkdown,
  Switch,
} from '@corral/react/components';
import { useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../../workbench/reading.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { PullRequestImagesSettings } from './PullRequestImagesSettings.tsx';
import { type SamplePart, type SampleSection, samplePrBody } from './prBodySample.ts';

type SwitchKey = keyof PrBodySettings;
const VIEWS = [
  ['one_click', 'commitPushPr'],
  ['dialog', 'pr'],
] as const satisfies readonly (readonly [PrOpenVia, string])[];
const SWITCH_ONLY = '-mr-3 [&>span:last-child]:sr-only';

export function PullRequestSettings({ projectId }: { projectId: string }) {
  const t = useTranslations('PullRequestBody');
  const n = useTranslations('Navigation');
  const ship = useTranslations('Git.ship');
  const [open, setOpen] = useState(false);
  const sample = useId();
  const { automation, mode } = useServices();
  const target = useSettingsRowTarget();
  const runTask = useSettingsTask(`pr-body:${projectId}`);
  const read = useReading(`pr-body:${projectId}`, '', () =>
    automation ? automation.prBody(projectId) : Promise.resolve(null),
  );
  const images = useReading(`pr-body-images:${projectId}`, '', () =>
    automation ? automation.prImages(projectId) : Promise.resolve(null),
  );
  const [saved, setSaved] = useState<PrBodySettings | null>(null);
  const [shown, setShown] = useState<PrBodySettings | null>(null);
  const [failed, setFailed] = useState<PrBodySettings | null>(null);
  const [capture, setCapture] = useState<PullRequestImagesConfig['mode'] | null>(null);
  const [via, setVia] = useState<PrOpenVia>('one_click');
  const flight = useRef<{ held: PrBodySettings | null } | null>(null);
  const stored = saved ?? ('value' in read ? read.value?.settings : null) ?? null;
  const settings = shown ?? stored;
  const sections = useMemo(() => (settings ? samplePrBody(settings, via) : []), [settings, via]);
  if (!automation || !settings)
    return read.state === 'failed' ? (
      <p role="alert" className="text-body text-danger">
        {read.message}
      </p>
    ) : null;
  const send = async (first: PrBodySettings) => {
    const own = { held: null as PrBodySettings | null };
    flight.current = own;
    let sending = first;
    try {
      for (;;) {
        const body = sending;
        const result = await runTask(() => automation.savePrBody(projectId, body));
        setSaved(result.settings);
        if (!own.held) break;
        sending = own.held;
        own.held = null;
      }
    } catch {
      setFailed(own.held ?? sending);
    } finally {
      flight.current = null;
      setShown(null);
    }
  };
  const change = (next: PrBodySettings) => {
    setFailed(null);
    setShown(next);
    if (flight.current) flight.current.held = next;
    else void send(next);
  };
  const disabled = mode !== 'server';
  const toggle = (key: SwitchKey, label: string) => (
    <Switch
      label={label}
      checked={settings[key]}
      disabled={disabled}
      data-pr-body-switch={key}
      onToggle={() => change({ ...settings, [key]: !settings[key] })}
      className={SWITCH_ONLY}
    />
  );
  const captureMode =
    capture ?? ('value' in images ? images.value?.config.mode : undefined) ?? 'off';
  const body = (part: SamplePart) =>
    part.lines.some((line) => line.trim()) ? <SafeMarkdown text={part.lines.join('\n')} /> : null;
  const section = (item: SampleSection) => (
    <section key={item.id} data-pr-body-section={item.id} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-9 items-center justify-between gap-4 border-b border-border">
        <h3
          className={`min-w-0 text-title ${item.on ? 'text-foreground' : 'text-muted-foreground'}`}
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {item.name}
          {item.on && item.tail ? (
            <span
              className="text-muted-foreground"
              style={{ fontVariationSettings: fontWeights.normal }}
            >
              {` · ${item.tail}`}
            </span>
          ) : null}
        </h3>
        {item.key ? toggle(item.key, item.name) : null}
      </div>
      {item.on
        ? item.parts.map((part) =>
            part.key ? (
              <div key={part.key} data-pr-body-part={part.key} className="flex min-w-0 flex-col">
                <div className="flex min-h-9 items-center justify-between gap-4">
                  <h4
                    className={`text-body ${part.on ? 'text-foreground' : 'text-muted-foreground'}`}
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {t(`parts.${part.key}`)}
                  </h4>
                  {toggle(part.key, t(`parts.${part.key}`))}
                </div>
                {part.on ? body(part) : null}
              </div>
            ) : (
              <div key="head" className="min-w-0">
                {body(part)}
              </div>
            ),
          )
        : null}
    </section>
  );
  return (
    <SettingsGroup {...target('pull-requests')} title={n('pullRequests')}>
      <section {...target('pr-rewrite')} className="settings-row">
        <div>
          <h3>{t('rewriteOnNewHead')}</h3>
        </div>
        {toggle('rewriteOnNewHead', t('rewriteOnNewHead'))}
      </section>
      <div {...target('pr-images')}>
        <PullRequestImagesSettings
          projectId={projectId}
          onConfig={(config) => setCapture(config.mode)}
        />
      </div>
      {captureMode === 'off' ? null : (
        <section {...target('pr-report')} className="settings-row">
          <div>
            <h3>{t('reportCommit')}</h3>
          </div>
          {toggle('reportCommit', t('reportCommit'))}
        </section>
      )}
      <div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={sample}
          className={cn(
            'flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-body transition-colors hover:bg-hover motion-reduce:transition-none',
            focusRingInset,
          )}
          onClick={() => setOpen(!open)}
        >
          <span className="min-w-0 flex-1">{t('body')}</span>
          <DisclosureChevron open={open} />
        </button>
        {failed ? (
          <p role="alert" className="flex items-center gap-2 px-4 pb-3 text-body text-danger">
            {t('saveFailed')}
            <Button size="compact" variant="tertiary" onClick={() => change(failed)}>
              {t('retry')}
            </Button>
          </p>
        ) : null}
        <Collapse id={sample} open={open} hideWhenClosed>
          <div className="flex min-w-0 flex-col gap-4 px-4 pt-1 pb-5">
            <fieldset className="flex min-w-0 flex-wrap items-center gap-1">
              <legend className="sr-only">{t('route')}</legend>
              {VIEWS.map(([value, label]) => (
                <Button
                  key={value}
                  size="compact"
                  variant={via === value ? 'secondary' : 'ghost'}
                  aria-pressed={via === value}
                  onClick={() => setVia(value)}
                >
                  {ship(label)}
                </Button>
              ))}
            </fieldset>
            <article
              data-pr-body-sample={via}
              className="flex min-w-0 flex-col gap-6 [&_:is(th,td)]:[overflow-wrap:normal] [&_th]:whitespace-nowrap"
            >
              {sections.map(section)}
            </article>
          </div>
        </Collapse>
      </div>
    </SettingsGroup>
  );
}

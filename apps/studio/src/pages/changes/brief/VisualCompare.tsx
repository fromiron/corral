import type { BriefScenarioView } from '@corral/client';
import type { ProofAuthProfile, VisualCompareBlock } from '@corral/contracts';
import {
  Button,
  fontWeights,
  Select,
  Slider,
  shortTree,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { BriefBlock, UnavailableNotice } from './BriefBlock.tsx';

type Pair = VisualCompareBlock['pairs'][number];
type Mode = 'curtain' | 'side' | 'diff';

const PERCENT = Array.from({ length: 101 }, (_, n) => n);
const unique = <T,>(values: T[]) => [...new Set(values)];
const ratio = (pair: Pair) => ({ aspectRatio: `${pair.head.width} / ${pair.head.height}` });

export function VisualCompare({
  block,
  scenarios = [],
  imageUrl,
  onCapture,
  profiles,
  onForget,
  setupAction,
}: {
  block: VisualCompareBlock;
  scenarios?: readonly BriefScenarioView[];
  imageUrl: (captureId: string) => string;
  onCapture?: ((scenarioId: string, profileId?: string) => Promise<unknown>) | undefined;
  onForget?: ((scenarioId: string, profileId: string) => Promise<unknown>) | undefined;
  profiles?: readonly ProofAuthProfile[] | undefined;
  setupAction?: ReactNode;
}) {
  const t = useTranslations('ProofBrief.visual');
  const [chosen, setChosen] = useState<{ scenario?: string; viewport?: string; theme?: string }>(
    {},
  );
  const [mode, setMode] = useState<Mode>('curtain');
  const [capture, setCapture] = useState<{ busy: boolean; failed: string | null }>({
    busy: false,
    failed: null,
  });
  const scenarioIds = unique([
    ...block.pairs.map((pair) => pair.scenarioId),
    ...scenarios.map((scenario) => scenario.scenarioId),
  ]);
  const scenarioId =
    chosen.scenario && scenarioIds.includes(chosen.scenario) ? chosen.scenario : scenarioIds[0];
  const pairs = block.pairs.filter((pair) => pair.scenarioId === scenarioId);
  const viewports = unique(pairs.map((pair) => pair.viewport.label));
  const viewport =
    chosen.viewport && viewports.includes(chosen.viewport) ? chosen.viewport : viewports[0];
  const themes = unique(
    pairs.filter((pair) => pair.viewport.label === viewport).map((pair) => pair.theme),
  );
  const theme =
    chosen.theme && themes.includes(chosen.theme as Pair['theme'])
      ? (chosen.theme as Pair['theme'])
      : themes[0];
  const pair = pairs.find((item) => item.viewport.label === viewport && item.theme === theme);
  const status = block.scenarioStatuses
    ? block.scenarioStatuses.find((item) => item.scenarioId === scenarioId)?.provenance
    : block.provenance;
  const name = (id: string) => scenarios.find((item) => item.scenarioId === id)?.name ?? id;
  const configured = scenarios.some((item) => item.scenarioId === scenarioId);
  const profile = profiles?.find(
    (item) =>
      item.scenarioId === scenarioId &&
      scenarios.some((s) => s.scenarioId === scenarioId && s.revision === item.scenarioRevision),
  );
  const take = async (action: 'anonymous' | 'signed' | 'forget' = 'anonymous') => {
    if (!onCapture || !scenarioId) return;
    setCapture({ busy: true, failed: null });
    try {
      if (action === 'anonymous') await onCapture(scenarioId);
      else if (profile) {
        if (action === 'forget') await onForget?.(scenarioId, profile.profileId);
        else {
          const outcome = (await onCapture(scenarioId, profile.profileId)) as
            | VisualCompareBlock
            | undefined;
          if (
            outcome?.provenance?.kind === 'unavailable' &&
            outcome.provenance.reason === 'auth_unavailable'
          )
            throw new Error();
        }
      }
      setCapture({ busy: false, failed: null });
    } catch (cause) {
      setCapture({
        busy: false,
        failed:
          action !== 'anonymous'
            ? t('privateFailure')
            : cause instanceof Error
              ? cause.message
              : String(cause),
      });
    }
  };
  const captureButton =
    configured && onCapture ? (
      <Button
        variant={pair ? 'tertiary' : 'secondary'}
        loading={capture.busy}
        disabled={capture.busy}
        onClick={() => void take()}
      >
        {t('capture')}
      </Button>
    ) : null;
  const choice = (
    key: 'scenario' | 'viewport' | 'theme',
    options: { value: string; label: string }[],
    value: string | undefined,
  ) =>
    options.length > 1 && value ? (
      <div className="min-w-0 @max-[36rem]/block:basis-full">
        <Select
          variant="chip"
          label={t(key)}
          value={value}
          onValueChange={(next) => setChosen((was) => ({ ...was, [key]: next }))}
          options={options}
          className="@max-[36rem]/block:w-full"
        />
      </div>
    ) : options[0] ? (
      <span className="text-caption text-muted-foreground">{options[0].label}</span>
    ) : null;
  const unavailable =
    status?.kind === 'unavailable' ? status : ({ kind: 'unavailable', reason: 'not_run' } as const);
  return (
    <BriefBlock
      title={t('title')}
      provenance={pair?.provenance ?? status ?? block.provenance}
      testId="brief-visual"
    >
      {scenarioIds.length > 1 || pair ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {choice(
            'scenario',
            scenarioIds.map((id) => ({ value: id, label: name(id) })),
            scenarioId,
          )}
          {choice(
            'viewport',
            viewports.map((label) => {
              const sized = pairs.find((item) => item.viewport.label === label)?.viewport;
              return {
                value: label,
                label: sized ? `${label} · ${sized.width}×${sized.height}` : label,
              };
            }),
            viewport,
          )}
          {choice(
            'theme',
            themes.map((value) => ({ value, label: t(`themes.${value}`) })),
            theme,
          )}
          {pair ? <span className="ml-auto">{captureButton}</span> : null}
        </div>
      ) : null}
      {pair?.private ? (
        <p className="m-0 text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('private')}
        </p>
      ) : null}
      {profile && onCapture ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 basis-full text-caption text-muted-foreground">
            {t('signedHint', { origin: profile.origin })}
          </p>
          <Button variant="secondary" disabled={capture.busy} onClick={() => void take('signed')}>
            {t('captureSigned')}
          </Button>
          {onForget ? (
            <Button variant="tertiary" disabled={capture.busy} onClick={() => void take('forget')}>
              {t('forgetSignIn')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {capture.failed ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {t('captureFailed', { message: capture.failed })}
        </p>
      ) : null}
      {pair ? (
        <Tabs
          value={mode}
          onValueChange={(value) => setMode(value as Mode)}
          className="flex min-w-0 flex-col gap-3"
        >
          <TabsList aria-label={t('views')} className={tabStripList}>
            {(['curtain', 'side', 'diff'] as const).map((value) => (
              <TabItem
                key={value}
                value={value}
                label={t(`modes.${value}`)}
                className={tabStripItem}
              />
            ))}
          </TabsList>
          <TabPanel value="curtain">
            <Curtain pair={pair} imageUrl={imageUrl} />
          </TabPanel>
          <TabPanel value="side">
            <SideBySide pair={pair} imageUrl={imageUrl} />
          </TabPanel>
          <TabPanel value="diff">
            <PixelDiff pair={pair} imageUrl={imageUrl} />
          </TabPanel>
        </Tabs>
      ) : (
        <UnavailableNotice
          provenance={unavailable}
          block="visual"
          action={unavailable.reason === 'scenario_not_configured' ? setupAction : captureButton}
        />
      )}
    </BriefBlock>
  );
}

function useImages(pair: Pair, imageUrl: (captureId: string) => string) {
  const t = useTranslations('ProofBrief.visual');
  const theme = t(`themes.${pair.theme}`);
  const image = (side: 'base' | 'head') => {
    const shot = pair[side];
    return {
      src: imageUrl(shot.captureId),
      alt: t('alt', {
        side: t(side),
        sha: shortTree(side === 'base' ? pair.baseTree : pair.headTree),
        width: shot.width,
        height: shot.height,
        theme,
      }),
    };
  };
  return { base: image('base'), head: image('head') };
}

function Curtain({ pair, imageUrl }: { pair: Pair; imageUrl: (captureId: string) => string }) {
  const t = useTranslations('ProofBrief.visual');
  const [split, setSplit] = useState(50);
  const { base, head } = useImages(pair, imageUrl);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        data-testid="curtain"
        className="relative max-h-[70vh] w-full overflow-hidden rounded-lg bg-muted"
        style={ratio(pair)}
      >
        <img src={base.src} alt={base.alt} className="absolute inset-0 size-full object-contain" />
        <img
          src={head.src}
          alt={head.alt}
          data-split={split}
          className="absolute inset-0 size-full object-contain"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 w-px bg-foreground"
          style={{ left: `${split}%` }}
        />
      </div>
      <div className="flex justify-between gap-2 text-caption text-muted-foreground">
        <span>
          {t('head')} · <span className="font-mono">{shortTree(pair.headTree)}</span>
        </span>
        <span>
          {t('base')} · <span className="font-mono">{shortTree(pair.baseTree)}</span>
        </span>
      </div>
      <div className="flex min-h-11 items-center">
        <Slider
          steps={PERCENT}
          showValue={false}
          value={split}
          onChange={(value) => setSplit(value as number)}
          label={t('split')}
          formatValue={(n) => t('headShare', { n })}
          className="mb-0"
        />
      </div>
    </div>
  );
}

function SideBySide({ pair, imageUrl }: { pair: Pair; imageUrl: (captureId: string) => string }) {
  const t = useTranslations('ProofBrief.visual');
  const images = useImages(pair, imageUrl);
  return (
    <div data-testid="side-by-side" className="grid min-w-0 gap-3 @min-[36rem]/block:grid-cols-2">
      {(['base', 'head'] as const).map((side) => (
        <figure key={side} className="m-0 flex min-w-0 flex-col gap-1">
          <div className="overflow-hidden rounded-lg bg-muted">
            <img
              src={images[side].src}
              alt={images[side].alt}
              className="block h-auto w-full max-w-full"
            />
          </div>
          <figcaption className="text-caption text-muted-foreground">
            {t(side)} ·{' '}
            <span className="font-mono">
              {shortTree(side === 'base' ? pair.baseTree : pair.headTree)}
            </span>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

function PixelDiff({ pair, imageUrl }: { pair: Pair; imageUrl: (captureId: string) => string }) {
  const t = useTranslations('ProofBrief.visual');
  const format = useFormatter();
  const { base, head } = useImages(pair, imageUrl);
  const changed = pair.pixelDiffRatio;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p data-testid="pixel-share" className="m-0 text-body">
        {changed === undefined
          ? t('sizesDiffer')
          : changed === 0
            ? t('noneChanged')
            : t('changed', {
                share: format.number(changed, { style: 'percent', maximumSignificantDigits: 2 }),
              })}
      </p>
      <div
        className="relative max-h-[70vh] w-full overflow-hidden rounded-lg bg-muted"
        style={ratio(pair)}
      >
        <img src={base.src} alt={base.alt} className="absolute inset-0 size-full object-contain" />
        <img
          src={head.src}
          alt={head.alt}
          className="absolute inset-0 size-full object-contain mix-blend-difference"
        />
      </div>
    </div>
  );
}

import { ApiError, type BriefScenarioView } from '@corral/client';
import type { ProofAuthProfile, VisualCapturePair, VisualCompareBlock } from '@corral/contracts';
import { Button, fontWeights, Select, useNow } from '@corral/react/components';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { BriefBlock, UnavailableNotice } from './BriefBlock.tsx';
import { CaptureImages } from './CaptureImages.tsx';

type CaptureAction = 'anonymous' | 'signed' | 'forget';

const unique = <T,>(values: T[]) => [...new Set(values)];
const viewportLabel = (view: VisualCapturePair['viewport']) =>
  `${view.label} · ${view.width}×${view.height}`;

export function VisualCompare({
  block,
  scenarios = [],
  imageUrl,
  onCapture,
  profiles,
  onForget,
  setupAction,
  framed = true,
  expandable = false,
  showBoth = false,
}: {
  block: VisualCompareBlock;
  scenarios?: readonly BriefScenarioView[];
  imageUrl: (captureId: string) => string;
  onCapture?: ((scenarioId: string, profileId?: string) => Promise<unknown>) | undefined;
  onForget?: ((scenarioId: string, profileId: string) => Promise<unknown>) | undefined;
  profiles?: readonly ProofAuthProfile[] | undefined;
  setupAction?: ReactNode;
  framed?: boolean;
  expandable?: boolean;
  showBoth?: boolean;
}) {
  const t = useTranslations('ProofBrief.visual');
  const tc = useTranslations('BriefCapture');
  const change = useTranslations('BriefChange');
  const missing = useTranslations('ProofBrief.unavailable');
  const [chosen, setChosen] = useState<{ scenario?: string; viewport?: string; theme?: string }>(
    {},
  );
  const [busy, setBusy] = useState<CaptureAction | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string }>();
  const pending = useRef(false);
  const scenarioIds = unique([
    ...block.pairs.map((pair) => pair.scenarioId),
    ...(block.scenarioStatuses ?? []).map((status) => status.scenarioId),
    ...(onCapture ? scenarios.map((scenario) => scenario.scenarioId) : []),
  ]);
  const scenarioId =
    chosen.scenario && scenarioIds.includes(chosen.scenario)
      ? chosen.scenario
      : (block.pairs.find((item) => item.provenance.kind === 'observed')?.scenarioId ??
        scenarioIds[0]);
  const scenario = scenarios.find((item) => item.scenarioId === scenarioId);
  const pairs = block.pairs.filter((pair) => pair.scenarioId === scenarioId);
  const viewports = unique(pairs.map((pair) => pair.viewport.label));
  const viewport =
    chosen.viewport && viewports.includes(chosen.viewport) ? chosen.viewport : viewports[0];
  const themes = unique(
    pairs.filter((pair) => pair.viewport.label === viewport).map((pair) => pair.theme),
  );
  const theme = themes.find((value) => value === chosen.theme) ?? themes[0];
  const pair = pairs.find((item) => item.viewport.label === viewport && item.theme === theme);
  const record = block.scenarioStatuses?.find((item) => item.scenarioId === scenarioId);
  const privateCapture =
    pair?.private || record?.private || (!block.scenarioStatuses && block.private);
  const component = pair?.componentState
    ? tc('componentTitle', { state: tc(pair.componentState) })
    : null;
  const scenarioOptions = scenarioIds.map((id, index) => ({
    value: id,
    label:
      scenarios.find((item) => item.scenarioId === id)?.name ??
      tc('captureNumber', { number: index + 1 }),
  }));
  const status = block.scenarioStatuses ? record?.provenance : block.provenance;
  const revision = pair?.scenarioRevision ?? record?.scenarioRevision;
  const configured =
    scenario &&
    !(status?.kind === 'unavailable' && status.reason === 'scenario_not_configured') &&
    (revision === undefined || scenario.revision === revision);
  const profile = configured
    ? profiles?.find(
        (item) => item.scenarioId === scenarioId && scenario.revision === item.scenarioRevision,
      )
    : undefined;
  const now = useNow(30_000, Boolean(profile && onCapture));
  const validLogin = profile && Date.parse(profile.expiresAt) > now;
  const take = async (action: CaptureAction) => {
    if (!onCapture || !scenarioId || !configured || pending.current) return;
    if (action === 'signed' && !validLogin) return;
    pending.current = true;
    setBusy(action);
    setFailure(undefined);
    try {
      if (action === 'forget') {
        if (profile && onForget) await onForget(scenarioId, profile.profileId);
        return;
      }
      const outcome = (
        action === 'anonymous'
          ? await onCapture(scenarioId)
          : profile && (await onCapture(scenarioId, profile.profileId))
      ) as VisualCompareBlock | undefined;
      const source = outcome?.provenance;
      if (source?.kind === 'unavailable') {
        const message =
          source.reason === 'not_run'
            ? missing('notRun.visual')
            : missing(`reason.${source.reason}`);
        setFailure({ id: scenarioId, text: action === 'signed' ? t('privateFailure') : message });
      }
    } catch (cause) {
      const message =
        cause instanceof ApiError
          ? tc(
              cause.code === 'REVISION_CONFLICT'
                ? 'stale'
                : cause.code === 'REPOSITORY_TRUST_REQUIRED'
                  ? 'trustRequired'
                  : 'unconfirmed',
            )
          : cause instanceof Error
            ? cause.message
            : tc('unconfirmed');
      setFailure({
        id: scenarioId,
        text: action === 'anonymous' ? t('captureFailed', { message }) : t('privateFailure'),
      });
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };

  const choice = (
    key: 'scenario' | 'viewport' | 'theme',
    options: { value: string; label: string }[],
    value: string | undefined,
  ) =>
    options.length > 1 && value ? (
      <Select
        variant="chip"
        label={t(key)}
        value={value}
        disabled={busy !== null}
        onValueChange={(next) => {
          setFailure(undefined);
          setChosen((was) => ({ ...was, [key]: next }));
        }}
        options={options}
        className="max-w-full @max-[24rem]/block:w-full"
      />
    ) : options[0] ? (
      <span className="min-w-0 text-caption text-muted-foreground wrap-anywhere">
        {options[0].label}
      </span>
    ) : null;
  const unavailable =
    status?.kind === 'unavailable' ? status : ({ kind: 'unavailable', reason: 'not_run' } as const);
  const captureButton =
    configured && onCapture ? (
      <Button
        variant={pair ? 'tertiary' : 'secondary'}
        loading={busy === 'anonymous'}
        disabled={busy !== null}
        onClick={() => void take('anonymous')}
      >
        {pair && scenario ? tc('again', { name: scenario.name }) : t('capture')}
      </Button>
    ) : null;
  return (
    <BriefBlock
      framed={framed}
      title={pair?.provenance.kind === 'observed' ? change('observed') : t('title')}
      provenance={pair?.provenance ?? status ?? block.provenance}
      testId="brief-visual"
    >
      {scenarioIds.length || pair ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {scenario || scenarioIds.length > 1
            ? choice('scenario', scenarioOptions, scenarioId)
            : null}
          {choice(
            'viewport',
            viewports.map((label) => {
              const sized = pairs.find((item) => item.viewport.label === label)?.viewport;
              return {
                value: label,
                label: sized ? viewportLabel(sized) : label,
              };
            }),
            viewport,
          )}
          {choice(
            'theme',
            themes.map((value) => ({ value, label: t(`themes.${value}`) })),
            theme,
          )}
          {component ? (
            <span className="text-caption text-muted-foreground">{component}</span>
          ) : null}
        </div>
      ) : null}
      {privateCapture ? (
        <p className="m-0 text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('private')}
        </p>
      ) : null}
      {pair ? (
        <CaptureImages
          key={`${pair.base.captureId}:${pair.head.captureId}`}
          pair={pair}
          description={[
            scenarioOptions.find((item) => item.value === pair.scenarioId)?.label,
            viewportLabel(pair.viewport),
            t(`themes.${pair.theme}`),
            component,
            privateCapture ? t('private') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          imageUrl={imageUrl}
          expandable={expandable}
          showBoth={showBoth || !!pair.componentState}
        />
      ) : unavailable.reason === 'not_run' ? (
        <div
          data-testid="unavailable-visual"
          data-reason="not_run"
          className="flex min-w-0 flex-wrap items-center gap-2"
        >
          <p className="m-0 text-caption text-muted-foreground">
            {missing('notRun.visual')}
            {captureButton ? ` ${missing('notRunNext.visual')}` : ''}
          </p>
          {captureButton}
        </div>
      ) : (
        <UnavailableNotice
          provenance={unavailable}
          block="visual"
          action={
            unavailable.reason === 'scenario_not_configured'
              ? onCapture && setupAction
              : captureButton
          }
        />
      )}
      {pair && captureButton ? (
        <div className="flex flex-wrap items-center gap-2">{captureButton}</div>
      ) : null}
      {profile && onCapture ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="m-0 basis-full text-caption text-muted-foreground wrap-anywhere">
            {validLogin ? t('signedHint', { origin: profile.origin }) : tc('expired')}
          </p>
          {validLogin ? (
            <Button
              variant="secondary"
              loading={busy === 'signed'}
              disabled={busy !== null}
              onClick={() => void take('signed')}
            >
              {t('captureSigned')}
            </Button>
          ) : null}
          {onForget ? (
            <Button
              variant="tertiary"
              loading={busy === 'forget'}
              disabled={busy !== null}
              onClick={() => void take('forget')}
            >
              {t('forgetSignIn')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {failure && onCapture && failure.id === scenarioId ? (
        <p role="alert" className="m-0 text-caption text-destructive wrap-anywhere">
          {failure.text}
        </p>
      ) : null}
    </BriefBlock>
  );
}

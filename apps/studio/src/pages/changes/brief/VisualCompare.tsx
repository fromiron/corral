import { ApiError, type BriefScenarioView } from '@corral/client';
import type { ProofAuthProfile, VisualCapturePair, VisualCompareBlock } from '@corral/contracts';
import { Button, fontWeights, Select, useNow } from '@corral/react/components';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { missingNpm, useCaptureText } from '../../../workbench/autoCaptureMessages.ts';
import {
  preferredVisualPair,
  visualScenarioKey,
  visualScenarios,
} from '../../../workbench/visualPairs.ts';
import { BriefBlock, UnavailableNotice } from './BriefBlock.tsx';
import { CaptureImages } from './CaptureImages.tsx';

type CaptureAction = 'anonymous' | 'signed' | 'forget';

const unique = <T,>(values: T[]) => [...new Set(values)];
const viewportLabel = (view: VisualCapturePair['viewport']) =>
  `${view.label} · ${view.width}×${view.height}`;

export function VisualCompare({
  block,
  scenarios = [],
  preferred = preferredVisualPair(block.pairs),
  imageUrl,
  autoRetry,
  onCapture,
  profiles,
  onForget,
  setupAction,
  framed = true,
  expandable = false,
  showBoth = false,
}: {
  block: VisualCompareBlock;
  preferred?: VisualCapturePair | undefined;
  scenarios?: readonly BriefScenarioView[];
  imageUrl: (captureId: string) => string;
  autoRetry?: { scenarioId: string; retry: () => Promise<void> } | undefined;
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
  const capture = useCaptureText();
  const change = useTranslations('BriefChange');
  const missing = useTranslations('ProofBrief.unavailable');
  const [chosen, setChosen] = useState<{ scenario?: string; viewport?: string; theme?: string }>(
    {},
  );
  const [busy, setBusy] = useState<CaptureAction | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string }>();
  const pending = useRef(false);
  const choices = visualScenarios(block, onCapture ? scenarios : []);
  const preferredKey = preferred && visualScenarioKey(preferred);
  const selected =
    choices.find((item) => item.key === chosen.scenario) ??
    choices.find((item) => item.key === preferredKey) ??
    choices[0];
  const scenarioId = selected?.scenarioId;
  const scenario = scenarios.find((item) => item.scenarioId === scenarioId);
  const pairs = block.pairs.filter((pair) => visualScenarioKey(pair) === selected?.key);
  const suggested = preferredKey === selected?.key ? preferred : preferredVisualPair(pairs);
  const viewports = unique(pairs.map((pair) => pair.viewport.label));
  const viewport =
    chosen.viewport && viewports.includes(chosen.viewport)
      ? chosen.viewport
      : suggested?.viewport.label;
  const variants = pairs.filter((pair) => pair.viewport.label === viewport);
  const themes = unique(variants.map((pair) => pair.theme));
  const viewportPair =
    suggested?.viewport.label === viewport ? suggested : preferredVisualPair(variants);
  const theme = themes.find((value) => value === chosen.theme) ?? viewportPair?.theme;
  const pair =
    viewportPair?.theme === theme
      ? viewportPair
      : preferredVisualPair(variants.filter((item) => item.theme === theme));
  const record = block.scenarioStatuses?.find((item) => visualScenarioKey(item) === selected?.key);
  const privateCapture = selected?.private || (!pair && !block.scenarioStatuses && block.private);
  const routeSource = pair?.routeSource ? capture(`source.${pair.routeSource}`) : null;
  const component = pair?.componentState
    ? tc('componentTitle', { state: tc(pair.componentState) })
    : null;
  const scenarioOptions = choices.map((choice, index) => {
    const name =
      scenarios.find((item) => item.scenarioId === choice.scenarioId)?.name ??
      tc('captureNumber', { number: index + 1 });
    return {
      value: choice.key,
      label: choice.mixed
        ? `${name} · ${capture(choice.private ? 'signedIn' : 'anonymous')}`
        : name,
    };
  });
  const status = block.scenarioStatuses ? record?.provenance : block.provenance;
  const revision = pair?.scenarioRevision ?? record?.scenarioRevision;
  const synthetic = scenarioId?.startsWith('auto_option_');
  const retry =
    synthetic && pair && autoRetry?.scenarioId === pair.scenarioId ? autoRetry.retry : undefined;
  const configured =
    scenario &&
    !synthetic &&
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
    if (!selected || !scenarioId || pending.current) return;
    if (action === 'signed' && !validLogin) return;
    pending.current = true;
    setBusy(action);
    setFailure(undefined);
    try {
      if (retry) {
        await retry();
        return;
      }
      if (!configured || !onCapture) return;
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
        const message = missingNpm(source)
          ? capture('npmRefused.runtime_unavailable')
          : source.reason === 'not_run'
            ? missing('notRun.visual')
            : missing(`reason.${source.reason}`);
        setFailure({ id: selected.key, text: action === 'signed' ? t('privateFailure') : message });
      }
    } catch (cause) {
      if (retry) {
        setFailure({
          id: selected.key,
          text: capture(
            cause instanceof ApiError && cause.code === 'REVISION_CONFLICT'
              ? 'stale'
              : 'retryFailed',
          ),
        });
        return;
      }
      const message =
        action === 'anonymous' &&
        cause instanceof ApiError &&
        cause.code === 'CAPABILITY_DENIED' &&
        missingNpm(cause)
          ? capture('npmRefused.runtime_unavailable')
          : cause instanceof ApiError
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
        id: selected.key,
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
    retry || (configured && onCapture) ? (
      <Button
        variant={pair ? 'tertiary' : 'secondary'}
        loading={busy === 'anonymous'}
        disabled={busy !== null}
        onClick={() => void take('anonymous')}
      >
        {retry
          ? capture('retry')
          : pair && scenario
            ? tc('again', { name: scenario.name })
            : t('capture')}
      </Button>
    ) : null;
  return (
    <BriefBlock
      framed={framed}
      title={pair?.provenance.kind === 'observed' ? change('observed') : t('title')}
      provenance={pair?.provenance ?? status ?? block.provenance}
      testId="brief-visual"
    >
      {choices.length || pair ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {scenario || choices.length > 1
            ? choice('scenario', scenarioOptions, selected?.key)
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
          {routeSource ? (
            <span className="text-caption text-muted-foreground">{routeSource}</span>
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
            scenarioOptions.find((item) => item.value === selected?.key)?.label,
            viewportLabel(pair.viewport),
            t(`themes.${pair.theme}`),
            component,
            routeSource,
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
      {failure && (onCapture || retry) && failure.id === selected?.key ? (
        <p role="alert" className="m-0 text-caption text-destructive wrap-anywhere">
          {failure.text}
        </p>
      ) : null}
    </BriefBlock>
  );
}

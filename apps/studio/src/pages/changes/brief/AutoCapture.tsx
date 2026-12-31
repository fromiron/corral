import { ApiError } from '@corral/client';
import {
  type AutoCaptureOffer,
  isStorybookCaptureRoute,
  ProofAutoCaptureRetryRequestSchema,
  type ProofBriefAutoCapture,
  type ProofBriefView,
} from '@corral/contracts';
import { Button, Input } from '@corral/react/components';
import { Bot, X } from '@corral/react/icons';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import { OfferSummary, offerDecision } from '../../../workbench/AutoCaptureOffer.tsx';
import { missingNpm, useCaptureText } from '../../../workbench/autoCaptureMessages.ts';
import { capturePending } from '../../../workbench/backgroundChecks.ts';
import type { visualFocus } from '../../../workbench/visualPairs.ts';
import { readSessionReviewAgain } from '../../../workbench/workspaceEvents.ts';

type Client = NonNullable<StudioServices['workspaces']>;
type Screens = ReturnType<typeof visualFocus>;
type Action = 'approve' | 'decline' | 'once' | 'retry';
const storyExample = '/iframe.html?id=button--primary';

async function prepareCaptureOnce(
  client: Client,
  brief: ProofBriefView,
  offer: AutoCaptureOffer,
  runId?: string,
) {
  if (brief.autoCapture?.needsRoutePrompt) return;
  const options = await client.proofCaptureOptions(brief.sessionId, undefined, runId);
  const candidate = options.candidates.find((candidate) => candidate.id === offer.candidateId);
  if (
    !candidate ||
    options.baseTree !== brief.baseTree ||
    options.headTree !== brief.headTree ||
    (brief.guideContext && options.copyGeneration !== brief.guideContext.copyGeneration) ||
    (candidate.source === 'static') !== (offer.recipe.source === 'static') ||
    candidate.command !== offer.recipe.command ||
    (candidate.cwd ?? '.') !== offer.recipe.cwd ||
    (candidate.preparation ?? null) !== offer.recipe.preparation ||
    candidate.route !== offer.route ||
    candidate.viewports.length !== offer.viewports.length ||
    candidate.viewports.some((view, index) => view.label !== offer.viewports[index])
  )
    return;
  const { route, readiness, viewports, themes } = candidate;
  return {
    operationId: `capture_${crypto.randomUUID()}`,
    ...(runId ? { runId } : {}),
    candidateId: candidate.id,
    fingerprint: options.fingerprint,
    route,
    readiness,
    viewports,
    themes,
  };
}

export function AutoCaptureNotice({
  brief,
  projectId,
  screens,
  historicalRunId,
}: {
  brief: ProofBriefView;
  projectId?: string | undefined;
  screens: Screens;
  historicalRunId?: string | undefined;
}) {
  const t = useCaptureText();
  const { workspaces } = useServices();
  const { autoCapture: auto, sessionId } = brief;
  const offer = auto?.offer;
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState('');
  const [route, setRoute] = useState<string>();
  const routeHint = useId();
  const manualHint = useId();
  const pending = useRef(false);
  const editable = !!projectId && !!workspaces;
  const showOffer =
    editable &&
    offer &&
    workspaces.decideProjectAutoCapture &&
    (!offer.sessionId || offer.sessionId === sessionId);
  const running = capturePending(auto);
  const canRetry =
    editable && workspaces.retryProofAutoCapture && auto?.canRetry !== false && !running && !offer;
  const correctRoute =
    canRetry &&
    auto?.status === 'failed' &&
    auto.canRetry &&
    (auto.needsRoutePrompt || auto.failureStage === 'readiness');
  const prompt =
    canRetry &&
    auto?.state === 'approved' &&
    auto.needsRoutePrompt &&
    !correctRoute &&
    !screens.related;
  const canSpecify =
    canRetry && screens.unchanged && !screens.related && auto?.status !== 'failed' && !prompt;
  const specifyRoute = prompt || correctRoute || (canSpecify && route !== undefined);
  const routeValue = route ?? (correctRoute ? auto.route : undefined) ?? '';
  const storybook = auto?.storybook ?? auto?.route?.startsWith('/iframe.html?');
  async function submit(action: Action) {
    if (!workspaces || !projectId || pending.current) return;
    pending.current = true;
    setBusy(action);
    setError('');
    try {
      if (action === 'retry') {
        if (!workspaces.retryProofAutoCapture || !canRetry) return;
        const reuseRoute =
          correctRoute && !auto.needsRoutePrompt && routeValue.trim() === auto.route?.trim();
        const request = ProofAutoCaptureRetryRequestSchema.safeParse({
          operationId: `capture_${crypto.randomUUID()}`,
          runId: auto?.runId,
          ...(specifyRoute && !reuseRoute ? { route: routeValue } : {}),
        });
        if (
          !request.success ||
          (request.data.route &&
            (storybook
              ? !isStorybookCaptureRoute(request.data.route)
              : /[?#]/.test(request.data.route)))
        ) {
          setError(storybook ? t('invalidStory', { example: storyExample }) : t('invalid'));
          return;
        }
        await workspaces.retryProofAutoCapture(sessionId, request.data);
        setRoute(undefined);
      } else {
        if (!showOffer || !offer || !auto || !workspaces.decideProjectAutoCapture) return;
        const once =
          action === 'once'
            ? await prepareCaptureOnce(workspaces, brief, offer, historicalRunId)
            : null;
        if (action === 'once' && !once) {
          setError(t('stale'));
          return;
        }
        const decision = offerDecision(
          offer,
          sessionId,
          auto.revision,
          action === 'once' ? 'decline' : action,
        );
        const result = await workspaces.decideProjectAutoCapture(projectId, decision);
        if (once && result.state === 'declined') {
          const block = await workspaces.captureProofBriefOnce(sessionId, once);
          if (block.provenance.kind === 'unavailable' || !block.pairs.length)
            setError(
              offer.recipe.source !== 'static' &&
                block.provenance.kind === 'unavailable' &&
                missingNpm(block.provenance)
                ? t('npmRefused.runtime_unavailable')
                : t(`failure.${block.failureStage ?? 'other'}`),
            );
        }
      }
      readSessionReviewAgain(workspaces, sessionId, 'brief');
    } catch (cause) {
      if (
        action === 'once' &&
        offer?.recipe.source !== 'static' &&
        cause instanceof ApiError &&
        cause.code === 'CAPABILITY_DENIED' &&
        (missingNpm(cause) ||
          (offer?.recipe.preparation === 'npm_ci' &&
            (cause.reason === 'runtime_unavailable' ||
              cause.reason === 'preparation_inputs_unsupported')))
      ) {
        setError(
          t(
            cause.reason === 'preparation_inputs_unsupported'
              ? 'npmRefused.preparation_inputs_unsupported'
              : 'npmRefused.runtime_unavailable',
          ),
        );
      } else {
        setError(
          t(
            cause instanceof ApiError && cause.code === 'REVISION_CONFLICT'
              ? 'stale'
              : action === 'retry' || action === 'once'
                ? 'retryFailed'
                : 'saveFailed',
          ),
        );
      }
      readSessionReviewAgain(workspaces, sessionId, 'brief');
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  }
  const retry = canRetry ? (
    <Button
      variant="tertiary"
      size="compact"
      disabled={!!busy}
      loading={busy === 'retry'}
      type={specifyRoute ? 'submit' : 'button'}
      onClick={specifyRoute ? undefined : () => void submit('retry')}
    >
      {t(prompt ? 'captureScreen' : 'retry')}
    </Button>
  ) : null;
  const path = auto?.route?.split(/[?#]/)[0];
  const omitted = auto?.omitted;
  const reused = screens.preferred?.reusedFrom;
  const routeSource = auto?.routeSource;
  const showRouteSource =
    (!showOffer || (!offer.routeSource && !offer.screens?.length)) &&
    (!prompt || auto.status !== 'skipped') &&
    ((!screens.featured && !reused) || screens.preferred?.routeSource !== routeSource);
  return (
    <>
      {showOffer && offer ? (
        <section
          aria-label={t('title')}
          className="relative flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3 [&>div:first-child]:pe-8"
        >
          <OfferSummary offer={offer} needsRoutePrompt={!!auto.needsRoutePrompt} />
          <Button
            variant="ghost"
            size="icon-compact"
            className="absolute end-2 top-2"
            aria-label={t('dismiss')}
            disabled={!!busy}
            onClick={() => void submit('decline')}
          >
            <X aria-hidden />
          </Button>
          {offer.screens?.length && !auto.needsRoutePrompt ? (
            <p id={manualHint} className="m-0 text-caption text-muted-foreground wrap-anywhere">
              {t('manualOnce', { route: offer.route })}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button
              size="row"
              className="justify-center px-3"
              loading={busy === 'approve'}
              disabled={!!busy}
              onClick={() => void submit('approve')}
            >
              {t(auto.needsRoutePrompt ? 'approveForRoute' : 'approve')}
            </Button>
            {auto.needsRoutePrompt ? null : (
              <Button
                variant="secondary"
                size="row"
                className="justify-center px-3"
                loading={busy === 'once'}
                aria-describedby={offer.screens?.length ? manualHint : undefined}
                disabled={!!busy}
                onClick={() => void submit('once')}
              >
                {t('once')}
              </Button>
            )}
          </div>
        </section>
      ) : running ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {t('capturing')}
        </p>
      ) : auto?.status === 'failed' ? (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-warning"
        >
          {missingNpm(auto)
            ? t('npmRefused.runtime_unavailable')
            : t(`failure.${auto.failureStage ?? brief.visualCompare.failureStage ?? 'other'}`)}
          {specifyRoute ? null : retry}
        </div>
      ) : auto?.status === 'skipped' &&
        !offer &&
        !prompt &&
        !(reused && auto.skipCode === 'no_visual_changes') ? (
        <p role="status" className="m-0 text-caption text-muted-foreground wrap-anywhere">
          {t(`skipped.${auto.skipCode ?? 'other'}`)}
        </p>
      ) : null}
      {omitted
        ? (['scope_changed', 'unavailable'] as const).map((reason) => {
            const base = omitted.sessionBase === reason;
            const start = omitted.runStart === reason;
            if (!base && !start) return null;
            const version = t(
              base && start ? 'version.both' : base ? 'version.sessionBase' : 'version.runStart',
            );
            return (
              <p
                key={reason}
                role="status"
                className="m-0 text-caption text-muted-foreground wrap-anywhere"
              >
                {t(`omitted.${reason}`, { version })}
              </p>
            );
          })
        : null}
      {auto ? <ScreenSelection auto={auto} /> : null}
      {routeSource && showRouteSource ? (
        <p className="m-0 text-caption text-muted-foreground wrap-anywhere">
          {path ? (
            <>
              <code>{path}</code> ·{' '}
            </>
          ) : null}
          {t(`source.${routeSource}`)}
        </p>
      ) : null}
      {screens.uncertain ? <p className="m-0 text-caption text-warning">{t('uncertain')}</p> : null}
      {screens.unchanged ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground wrap-anywhere">
          <span>
            {screens.related
              ? t('relatedUnchanged')
              : path === '/'
                ? t('unchangedHome')
                : path
                  ? t('unchangedRoute', { route: path })
                  : t('unchanged')}
          </span>
          {canSpecify ? (
            <Button
              variant="ghost"
              size="compact"
              className="text-foreground"
              aria-expanded={route !== undefined}
              disabled={!!busy}
              onClick={() => {
                setRoute(route === undefined ? '' : undefined);
                setError('');
              }}
            >
              {t('specify')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {specifyRoute ? (
        <form
          className="flex min-w-0 flex-wrap items-center gap-2 text-foreground"
          onSubmit={(event) => {
            event.preventDefault();
            void submit('retry');
          }}
        >
          <p id={routeHint} className="m-0 basis-full text-caption text-muted-foreground">
            {t(prompt ? 'prompt' : 'remember')}
          </p>
          <Input
            aria-label={t('route')}
            aria-describedby={routeHint}
            name="route"
            className="min-w-0 flex-1 basis-32"
            maxLength={2048}
            placeholder={storybook ? storyExample : '/checkout'}
            autoComplete="off"
            spellCheck={false}
            value={routeValue}
            onChange={(event) => {
              setRoute(event.target.value);
              setError('');
            }}
            disabled={!!busy}
          />
          {retry}
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
    </>
  );
}

function ScreenSelection({ auto }: { auto: ProofBriefAutoCapture }) {
  const t = useCaptureText();
  const brief = useTranslations('BriefChange');
  const { screenFailure, screenReport, screenRetried, unselectedDetails, unselectedScreens } = auto;
  const agentSelected = auto.routeSource === 'agent_proposal' || auto.routeSource === 'agent_retry';
  const usedRules =
    !agentSelected &&
    !auto.needsRoutePrompt &&
    (auto.status === 'completed' || auto.status === 'failed');
  const reason = screenFailure
    ? screenFailure === 'identical' && screenReport !== 'present' && !agentSelected
      ? t('identicalCapture')
      : t(`screenFailure.${screenFailure}`)
    : usedRules && (screenReport === 'missing' || screenReport === 'unavailable')
      ? t(screenReport === 'missing' ? 'reportMissing' : 'reportUnavailable')
      : null;
  const count = unselectedDetails?.length || unselectedScreens?.length;
  const heading = t(unselectedDetails?.length ? 'missingScreens' : 'unselected');
  const items = unselectedDetails?.length ? (
    <ul className="mt-1 grid min-w-0 gap-1 p-0">
      {unselectedDetails.map(({ name, reason, claimed }) => (
        <li key={name} className="min-w-0">
          <code className="text-foreground">{name}</code> · {t(`unselectedReason.${reason}`)}
          {claimed ? (
            <span className="flex items-start gap-1">
              <Bot aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t('claimed')}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  ) : (
    unselectedScreens?.join(', ')
  );
  return (
    <>
      {auto.noVisibleChange ? (
        <p className="m-0 flex min-w-0 items-start gap-1 text-caption text-muted-foreground wrap-anywhere">
          <Bot aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">
            {brief('agent')} · {t('noVisibleChange')} {auto.noVisibleChange}
          </span>
        </p>
      ) : null}
      {screenRetried || reason ? (
        <p role="status" className="m-0 text-caption text-muted-foreground wrap-anywhere">
          {[screenRetried && t('retried'), reason, reason && usedRules && t('fallback')]
            .filter(Boolean)
            .join(' ')}
        </p>
      ) : null}
      {count ? (
        <div className="min-w-0 text-caption text-muted-foreground wrap-anywhere">
          {count > 3 ? (
            <details>
              <summary className="cursor-pointer py-2">
                {heading} ({count})
              </summary>
              {items}
            </details>
          ) : (
            <>
              {heading}
              {unselectedDetails?.length ? null : ' · '}
              {items}
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

export function SecondaryScreens({ screens, children }: { screens: Screens; children: ReactNode }) {
  const t = useTranslations('ProofBrief.visual');
  return screens.secondary ? (
    <details className="min-w-0">
      <summary className="cursor-pointer py-2 text-body">{t('title')}</summary>
      {children}
    </details>
  ) : (
    children
  );
}

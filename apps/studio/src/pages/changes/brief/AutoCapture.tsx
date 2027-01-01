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
import {
  GuidanceDetails,
  guidanceDecision,
  OfferApproval,
  OfferSummary,
  offerDecision,
  offerKey,
} from '../../../workbench/AutoCaptureOffer.tsx';
import {
  missingNpm,
  screenSequence,
  useCaptureText,
} from '../../../workbench/autoCaptureMessages.ts';
import { capturePending } from '../../../workbench/backgroundChecks.ts';
import type { visualFocus } from '../../../workbench/visualPairs.ts';
import { readSessionReviewAgain } from '../../../workbench/workspaceEvents.ts';
import type { placedScreens } from './BriefComposition.tsx';

type Client = NonNullable<StudioServices['workspaces']>;
type Screens = ReturnType<typeof visualFocus>;
type Placed = ReturnType<typeof placedScreens>;
type Action = 'approve' | 'decline' | 'once' | 'retry' | 'guidance';
const storyExample = '/iframe.html?id=button--primary';

function canCompareOnce(offer: AutoCaptureOffer, needsRoutePrompt?: boolean) {
  return !needsRoutePrompt && offer.recipe.source !== 'suggested';
}

async function prepareCaptureOnce(
  client: Client,
  brief: ProofBriefView,
  offer: AutoCaptureOffer,
  runId?: string,
) {
  if (!canCompareOnce(offer, brief.autoCapture?.needsRoutePrompt)) return;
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

function routeRequest(
  { autoCapture: auto }: ProofBriefView,
  screens: Screens,
  projectId: string | undefined,
  client: StudioServices['workspaces'],
) {
  const canRetry =
    !!projectId &&
    !!client?.retryProofAutoCapture &&
    auto?.canRetry !== false &&
    !capturePending(auto) &&
    !auto?.offer;
  const failedSearch = auto?.screenCalls !== undefined && !!auto.screenFailure;
  const correctRoute =
    canRetry &&
    !failedSearch &&
    auto?.status === 'failed' &&
    !!auto.canRetry &&
    (!!auto.needsRoutePrompt || auto.failureStage === 'readiness');
  const prompt =
    canRetry &&
    !failedSearch &&
    auto?.state === 'approved' &&
    !!auto.needsRoutePrompt &&
    !correctRoute &&
    !screens.related;
  return { canRetry, correctRoute, prompt, failedSearch };
}

export function AutoCaptureNotice({
  brief,
  projectId,
  screens,
  placed,
  historicalRunId,
}: {
  brief: ProofBriefView;
  placed?: Placed | undefined;
  projectId?: string | undefined;
  screens: Screens;
  historicalRunId?: string | undefined;
}) {
  const t = useCaptureText();
  const { workspaces } = useServices();
  const { autoCapture: auto, sessionId } = brief;
  const offer = auto?.offer;
  const manual = offer && canCompareOnce(offer, auto.needsRoutePrompt);
  const [busy, setBusy] = useState<Action>();
  const [error, setError] = useState('');
  const [route, setRoute] = useState<string>();
  const routeHint = useId();
  const manualHint = useId();
  const guidanceHint = useId();
  const pending = useRef(false);
  const editable = !!projectId && !!workspaces;
  const showOffer =
    editable &&
    offer &&
    workspaces.decideProjectAutoCapture &&
    (!offer.sessionId || offer.sessionId === sessionId);
  const guidanceHash =
    editable &&
    workspaces.decideProjectAutoCapture &&
    !offer &&
    auto?.state === 'approved' &&
    auto.guidanceNotice
      ? auto.scopeHash
      : undefined;
  const running = capturePending(auto);
  const { screenCalls, screenFailure, missedScreens, lastScreen } = auto ?? {};
  const unresolved = !!missedScreens?.length;
  const listed = missedScreens?.filter((screen) => !placed?.has(screen)) ?? [];
  const failedSearch = screenCalls !== undefined && !!screenFailure;
  const { canRetry, correctRoute, prompt } = routeRequest(brief, screens, projectId, workspaces);
  const showScreenResult = unresolved || failedSearch ? !running : screens.unchanged;
  const canSpecify =
    canRetry &&
    (failedSearch ||
      (unresolved && !correctRoute && !prompt) ||
      (screens.unchanged && !screens.related && auto?.status !== 'failed' && !prompt));
  const specifyRoute = prompt || correctRoute || (canSpecify && route !== undefined);
  const routeValue = route ?? (correctRoute ? auto?.route : undefined) ?? '';
  const storybook = auto?.storybook ?? auto?.route?.startsWith('/iframe.html?');
  async function submit(action: Action, guidedScreens = false) {
    if (!workspaces || !projectId || pending.current) return;
    pending.current = true;
    setBusy(action);
    setError('');
    try {
      if (action === 'retry') {
        if (!workspaces.retryProofAutoCapture || !canRetry) return;
        const reuseRoute =
          correctRoute && !auto?.needsRoutePrompt && routeValue.trim() === auto?.route?.trim();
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
      } else if (action === 'guidance') {
        if (!auto || !guidanceHash || !workspaces.decideProjectAutoCapture) return;
        await workspaces.decideProjectAutoCapture(
          projectId,
          guidanceDecision(auto.revision, guidanceHash, guidedScreens),
        );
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
          guidedScreens,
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
  const size = (label: string) => {
    const name = label.toLowerCase();
    return name === 'desktop' || name === 'mobile' ? t(name) : label;
  };
  const reached = (route?: string) =>
    lastScreen && workspaces ? (
      <figure className="m-0 flex min-w-0 flex-col gap-1 text-caption">
        <figcaption className="wrap-anywhere">
          {t('reached')}
          {route ? (
            <>
              {' '}
              · <code>{route}</code>
            </>
          ) : null}
        </figcaption>
        <img
          src={workspaces.proofCaptureImageUrl(sessionId, lastScreen.captureId)}
          alt={t('reached')}
          width={lastScreen.width}
          height={lastScreen.height}
          loading="lazy"
          className="max-h-40 w-auto max-w-full self-start rounded-lg border border-border object-contain"
        />
      </figure>
    ) : null;
  const path = auto?.route?.split(/[?#]/)[0];
  const reused = screens.preferred?.reusedFrom;
  const routeSource = auto?.routeSource;
  const showRouteSource =
    !failedSearch &&
    !unresolved &&
    (!showOffer || (!offer.routeSource && !offer.screens?.length)) &&
    (!prompt || auto?.status !== 'skipped') &&
    ((!screens.featured && !reused) || screens.preferred?.routeSource !== routeSource);
  return (
    <>
      {guidanceHash ? (
        <section
          aria-label={t('guidanceNotice')}
          className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3"
        >
          <h3 className="m-0 text-body">{t('guidanceNotice')}</h3>
          <p className="m-0 text-body">{t('guidanceOff')}</p>
          <GuidanceDetails id={guidanceHint} />
          <div className="flex min-w-0 flex-wrap gap-2">
            <Button
              size="row"
              variant="secondary"
              aria-describedby={guidanceHint}
              disabled={!!busy}
              onClick={() => void submit('guidance', true)}
            >
              {t('enableGuidance')}
            </Button>
            <Button
              size="row"
              variant="tertiary"
              disabled={!!busy}
              onClick={() => void submit('guidance', false)}
            >
              {t('keepOff')}
            </Button>
          </div>
        </section>
      ) : null}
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
          {offer.screens?.length && manual ? (
            <p id={manualHint} className="m-0 text-caption text-muted-foreground wrap-anywhere">
              {t('manualOnce', { route: offer.route })}
            </p>
          ) : null}
          <OfferApproval
            key={offerKey(offer, auto.revision)}
            offer={offer}
            loading={busy === 'approve'}
            disabled={!!busy}
            needsRoutePrompt={!!auto.needsRoutePrompt}
            onApprove={(guidedScreens) => void submit('approve', guidedScreens)}
          >
            {manual ? (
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
            ) : null}
          </OfferApproval>
        </section>
      ) : running ? (
        <p
          role="status"
          className={placed?.pending ? 'sr-only' : 'm-0 text-caption text-muted-foreground'}
        >
          {t('capturing')}
        </p>
      ) : auto?.status === 'failed' && !failedSearch ? (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-warning"
        >
          {missingNpm(auto)
            ? t('npmRefused.runtime_unavailable')
            : t(`failure.${auto.failureStage ?? brief.visualCompare.failureStage ?? 'other'}`)}
          {specifyRoute ? null : retry}
        </div>
      ) : null}
      {auto && !failedSearch && !unresolved ? (
        <SelectionReason auto={auto} screens={screens} explained={placed?.identical} />
      ) : null}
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
      {!failedSearch && screens.uncertain ? (
        <p className="m-0 text-caption text-warning">{t('uncertain')}</p>
      ) : null}
      {showScreenResult ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground wrap-anywhere">
          {listed.length || (failedSearch && !unresolved) ? (
            <section
              role="status"
              aria-label={t('missed')}
              className="flex min-w-0 basis-full flex-col gap-2"
            >
              <h3 className="m-0 text-body text-foreground">{t('missed')}</h3>
              {unresolved ? (
                <ul className="m-0 grid min-w-0 list-none gap-3 p-0">
                  {listed.map((screen) => (
                    <ProposedScreen
                      key={JSON.stringify([
                        screen.focus,
                        screen.route,
                        screen.actions,
                        screen.ready,
                      ])}
                      screen={screen}
                      agent={auto?.screenReport === 'present'}
                      confirmedElsewhere={!!screen.viewports}
                    >
                      <span>
                        {[
                          screen.viewports
                            ? t('missedAt', { viewports: screen.viewports.map(size).join(' · ') })
                            : null,
                          screen.previousOnly ? t('previousUnavailable') : null,
                          screen.reason ? t(`screenFailure.${screen.reason}`) : t('notCaptured'),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {screen.reached ? reached() : null}
                    </ProposedScreen>
                  ))}
                </ul>
              ) : (
                <p className="m-0">
                  {auto?.route ? (
                    <>
                      <code>{auto.route}</code> ·{' '}
                    </>
                  ) : null}
                  {screenFailure === 'identical'
                    ? t('sameScreen')
                    : t(`screenFailure.${screenFailure ?? 'unavailable'}`)}
                </p>
              )}
              {missedScreens?.some((screen) => screen.reached) ? null : reached(lastScreen?.route)}
            </section>
          ) : unresolved || placed?.identical ? null : (
            <span>
              {screens.related
                ? t('relatedUnchanged')
                : path === '/'
                  ? t('unchangedHome')
                  : path
                    ? t('unchangedRoute', { route: path })
                    : t('unchanged')}
            </span>
          )}
          {unresolved || failedSearch ? (
            screenCalls !== undefined ? (
              <span>{t('screenCalls', { count: screenCalls })}</span>
            ) : null
          ) : null}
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
      {!running && !unresolved && !failedSearch ? reached(lastScreen?.route) : null}
    </>
  );
}

function SelectionReason({
  auto,
  screens,
  explained = false,
}: {
  auto: ProofBriefAutoCapture;
  screens: Screens;
  explained?: boolean | undefined;
}) {
  const t = useCaptureText();
  const { screenCalls, screenFailure, screenReport, screenRetried } = auto;
  const calls =
    screenCalls !== undefined
      ? t('screenCalls', { count: screenCalls })
      : screenRetried && t('retried');
  const agentSelected = auto.routeSource === 'agent_proposal' || auto.routeSource === 'agent_retry';
  const replayed =
    auto.routeSource === 'saved_method' ||
    (auto.routeSource === 'agent_navigation' &&
      screens.block.pairs.some(
        (pair) => !pair.reusedFrom && pair.routeSource === 'agent_navigation' && pair.screen,
      ));
  const usedRules =
    !agentSelected &&
    !replayed &&
    !auto.needsRoutePrompt &&
    (auto.status === 'completed' || auto.status === 'failed');
  const reason =
    explained && screenFailure === 'identical'
      ? null
      : screenFailure
        ? screenFailure === 'identical' && screenReport !== 'present' && !agentSelected
          ? t('identicalCapture')
          : t(`screenFailure.${screenFailure}`)
        : usedRules && (screenReport === 'missing' || screenReport === 'unavailable')
          ? t(screenReport === 'missing' ? 'reportMissing' : 'reportUnavailable')
          : null;
  return calls || reason ? (
    <p role="status" className="m-0 text-caption text-muted-foreground wrap-anywhere">
      {[calls, reason, reason && usedRules && t('fallback')].filter(Boolean).join(' ')}
    </p>
  ) : null;
}

export function UncapturedScreens({
  brief,
  projectId,
  screens,
  placed,
}: {
  placed?: Placed | undefined;
  brief: ProofBriefView;
  projectId?: string | undefined;
  screens: Screens;
}) {
  const t = useCaptureText();
  const { workspaces } = useServices();
  const auto = brief.autoCapture;
  if (!auto) return null;
  const { omitted, unselectedDetails, unselectedScreens } = auto;
  const proposals = auto.uncapturedProposals?.screens.filter((screen) => !placed?.has(screen));
  const { prompt, failedSearch } = routeRequest(brief, screens, projectId, workspaces);
  const skipped =
    auto.status === 'skipped' &&
    !auto.offer &&
    !prompt &&
    !failedSearch &&
    !(screens.preferred && auto.skipCode === 'no_visual_changes');
  const versions = (['scope_changed', 'unavailable'] as const).flatMap((reason) => {
    const base = omitted?.sessionBase === reason;
    const start = omitted?.runStart === reason;
    if (!base && !start) return [];
    const version = t(
      base && start ? 'version.both' : base ? 'version.sessionBase' : 'version.runStart',
    );
    return [{ reason, text: t(`omitted.${reason}`, { version }) }];
  });
  const count = unselectedDetails?.length || unselectedScreens?.length || 0;
  if (!skipped && !versions.length && !proposals?.length && !count) return null;
  const heading = t(unselectedDetails?.length ? 'missingScreens' : 'unselected');
  const items = unselectedDetails?.length ? (
    <ul className="m-0 grid min-w-0 list-none gap-1 p-0">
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
    <ScreenPaths paths={unselectedScreens ?? []} />
  );
  return (
    <section
      aria-label={t('gaps')}
      data-testid="brief-uncaptured"
      className="flex min-w-0 flex-col gap-2 pt-1 text-caption text-muted-foreground wrap-anywhere"
    >
      {skipped ? (
        <p role="status" className="m-0">
          {t(`skipped.${auto.skipCode ?? 'other'}`)}
        </p>
      ) : null}
      {versions.map(({ reason, text }) => (
        <p key={reason} role="status" className="m-0">
          {text}
        </p>
      ))}
      {proposals?.length ? (
        <div className="grid min-w-0 gap-1">
          <p className="m-0 text-foreground">{t('uncapturedProposals')}</p>
          <ul className="m-0 grid min-w-0 list-none gap-2 p-0">
            {proposals.map((screen) => (
              <ProposedScreen
                key={JSON.stringify([screen.route, screen.actions, screen.ready])}
                screen={screen}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {count > 3 ? (
        <details>
          <summary className="cursor-pointer py-2 text-foreground">
            {heading} ({count})
          </summary>
          {items}
        </details>
      ) : count ? (
        <div className="grid min-w-0 gap-1">
          <p className="m-0 text-foreground">{heading}</p>
          {items}
        </div>
      ) : null}
    </section>
  );
}

type ProposedState = NonNullable<ProofBriefAutoCapture['uncapturedProposals']>['screens'][number];

function ProposedScreen({
  screen,
  agent = false,
  confirmedElsewhere = false,
  children,
}: {
  screen: ProposedState;
  agent?: boolean;
  confirmedElsewhere?: boolean;
  children?: ReactNode;
}) {
  const t = useCaptureText();
  const change = useTranslations('BriefChange');
  return (
    <li className="grid min-w-0 gap-1">
      {screen.focus === screen.route || confirmedElsewhere ? null : (
        <span className="flex min-w-0 items-start gap-1.5 text-body text-foreground">
          {agent ? (
            <Bot
              role="img"
              aria-label={change('agent')}
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
          {screen.focus}
        </span>
      )}
      <span className="whitespace-pre-wrap">{screenSequence(t, screen, true)}</span>
      {children}
    </li>
  );
}

function ScreenPaths({ paths }: { paths: readonly string[] }) {
  return (
    <ul className="m-0 grid min-w-0 list-none gap-1 p-0">
      {paths.map((path) => (
        <li key={path} className="min-w-0">
          <code className="text-foreground">{path}</code>
        </li>
      ))}
    </ul>
  );
}

export function SecondaryScreens({
  screens,
  folded = screens.secondary,
  children,
}: {
  screens: Screens;
  folded?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('ProofBrief.visual');
  const capture = useCaptureText();
  return folded ? (
    <details className="min-w-0">
      <summary className="cursor-pointer py-2 text-body">
        {screens.otherState ? capture('otherStates') : t('title')}
      </summary>
      {children}
    </details>
  ) : (
    children
  );
}

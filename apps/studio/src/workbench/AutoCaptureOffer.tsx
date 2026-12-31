import type {
  AutoCaptureOffer,
  AutoCaptureRecipeSummary,
  ProjectAutoCaptureDecisionRequest,
} from '@corral/contracts';
import { fontWeights } from '@corral/react/components';
import { useLocale } from 'use-intl';
import { captureInstallCommands, screenSequence, useCaptureText } from './autoCaptureMessages.ts';

export function offerDecision(
  offer: AutoCaptureOffer,
  sessionId: string,
  expectedRevision: number,
  action: 'approve' | 'decline',
): ProjectAutoCaptureDecisionRequest {
  return {
    action,
    operationId: `capture_${crypto.randomUUID()}`,
    sessionId,
    runId: offer.runId,
    expectedHash: offer.scopeHash,
    expectedRevision,
    candidateId: offer.candidateId,
  };
}

export function CaptureRecipe({ recipe }: { recipe: AutoCaptureRecipeSummary }) {
  const t = useCaptureText();
  const direct = recipe.source === 'static';
  const install = direct
    ? t('noInstall')
    : (recipe.installCommand ??
      (recipe.preparation ? captureInstallCommands[recipe.preparation] : t('none')));
  return (
    <dl className="m-0 grid min-w-0 gap-2 rounded-lg bg-muted p-3 text-caption">
      {(
        [
          [direct ? 'method' : 'command', direct ? t('staticMethod') : recipe.command],
          ['cwd', recipe.cwd],
          ['install', install],
        ] as const
      ).map(([key, value]) => (
        <div key={key} className="min-w-0">
          <dt className="text-muted-foreground">{t(key)}</dt>
          <dd dir="ltr" className="m-0 font-mono whitespace-pre-wrap wrap-anywhere">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function OfferSummary({
  offer,
  expanded = false,
  needsRoutePrompt = false,
}: {
  offer: AutoCaptureOffer;
  expanded?: boolean;
  needsRoutePrompt?: boolean;
}) {
  const t = useCaptureText();
  const locale = useLocale();
  const labels = offer.viewports.map((name) => {
    const label = name.toLowerCase();
    return label === 'desktop' || label === 'mobile' ? t(label) : name;
  });
  const viewports = locale === 'ko' ? labels.join('과 ') : new Intl.ListFormat('en').format(labels);
  const recipe = <CaptureRecipe recipe={offer.recipe} />;
  const direct = offer.recipe.source === 'static';
  const screens = offer.screens;
  return (
    <>
      <div className="min-w-0 wrap-anywhere">
        <p className="m-0 text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {screens?.length ? t('proposed') : t('compare', { name: offer.scenarioName })}
        </p>
        <p className="m-0 text-caption text-muted-foreground">
          {screens?.length ? (
            <>
              {t('source.agent_proposal')} · {viewports}
            </>
          ) : (
            <>
              {t('target', {
                route: needsRoutePrompt ? t('pathAfterApproval') : offer.route,
                viewports,
              })}
              {!needsRoutePrompt && offer.routeSource
                ? ` · ${t(`source.${offer.routeSource}`)}`
                : null}
            </>
          )}
        </p>
      </div>
      {screens?.length ? (
        <ol className="m-0 grid min-w-0 list-decimal gap-2 ps-5 text-body wrap-anywhere">
          {screens.map((screen) => (
            <li
              key={JSON.stringify([screen.route, screen.actions, screen.ready])}
              className="min-w-0 whitespace-pre-wrap"
            >
              {screenSequence(t, screen, true)}
            </li>
          ))}
        </ol>
      ) : null}
      {offer.mayRetryScreens ? <p className="m-0 text-body">{t('mayRetry')}</p> : null}
      <p className="m-0 text-body">
        {direct
          ? `${t('staticFiles')} ${t('staticAutomatic')}`
          : t(offer.recipe.installCommand || offer.recipe.preparation ? 'explain' : 'runOnly')}
      </p>
      {offer.changedReasons?.length ? (
        <p className="m-0 text-body text-warning">
          {t('changed', {
            items: new Intl.ListFormat(locale).format(
              offer.changedReasons.map((reason) => t(reason)),
            ),
          })}
        </p>
      ) : null}
      {expanded ? (
        recipe
      ) : (
        <details className="min-w-0 text-caption">
          <summary className="cursor-pointer py-1">
            {t(direct ? 'staticDetails' : 'details')}
          </summary>
          {recipe}
          {offer.previousRecipe ? (
            <>
              <p className="mb-1 mt-2">{t('previous')}</p>
              <CaptureRecipe recipe={offer.previousRecipe} />
            </>
          ) : null}
        </details>
      )}
    </>
  );
}

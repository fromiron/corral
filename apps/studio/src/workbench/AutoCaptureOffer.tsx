import type {
  AutoCaptureOffer,
  AutoCaptureRecipeSummary,
  ProjectAutoCaptureDecisionRequest,
} from '@corral/contracts';
import { fontWeights } from '@corral/react/components';
import { useLocale } from 'use-intl';
import { captureInstallCommands, useCaptureText } from './autoCaptureMessages.ts';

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
  return (
    <dl className="m-0 grid min-w-0 gap-2 rounded-lg bg-muted p-3 text-caption">
      {(
        [
          ['command', recipe.command],
          ['cwd', recipe.cwd],
          [
            'install',
            recipe.installCommand ??
              (recipe.preparation ? captureInstallCommands[recipe.preparation] : t('none')),
          ],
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
}: {
  offer: AutoCaptureOffer;
  expanded?: boolean;
}) {
  const t = useCaptureText();
  const locale = useLocale();
  const labels = offer.viewports.map((name) => {
    const label = name.toLowerCase();
    return label === 'desktop' || label === 'mobile' ? t(label) : name;
  });
  const viewports = locale === 'ko' ? labels.join('과 ') : new Intl.ListFormat('en').format(labels);
  const recipe = <CaptureRecipe recipe={offer.recipe} />;
  return (
    <>
      <div className="min-w-0 wrap-anywhere">
        <p className="m-0 text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('compare', { name: offer.scenarioName })}
        </p>
        <p className="m-0 text-caption text-muted-foreground">
          {t('target', { route: offer.route, viewports })}
        </p>
      </div>
      <p className="m-0 text-body">
        {t(offer.recipe.installCommand || offer.recipe.preparation ? 'explain' : 'runOnly')}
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
          <summary className="cursor-pointer py-1">{t('details')}</summary>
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

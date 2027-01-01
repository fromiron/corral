import type {
  AutoCaptureOffer,
  AutoCaptureRecipeSummary,
  ProjectAutoCaptureDecisionRequest,
} from '@corral/contracts';
import { Button, Checkbox, fontWeights, Switch } from '@corral/react/components';
import { type ReactNode, useId, useState } from 'react';
import { useLocale } from 'use-intl';
import { captureInstallCommands, screenSequence, useCaptureText } from './autoCaptureMessages.ts';

export function offerDecision(
  offer: AutoCaptureOffer,
  sessionId: string,
  expectedRevision: number,
  action: 'approve' | 'decline',
  guidedScreens = false,
): ProjectAutoCaptureDecisionRequest {
  const request = {
    operationId: `capture_${crypto.randomUUID()}`,
    sessionId,
    runId: offer.runId,
    expectedHash: offer.scopeHash,
    expectedRevision,
    candidateId: offer.candidateId,
  };
  return action === 'approve' ? { ...request, action, guidedScreens } : { ...request, action };
}

export function guidanceDecision(
  expectedRevision: number,
  expectedHash: string,
  guidedScreens: boolean,
): ProjectAutoCaptureDecisionRequest {
  return {
    action: 'guidance',
    operationId: `capture_${crypto.randomUUID()}`,
    expectedRevision,
    expectedHash,
    guidedScreens,
  };
}

export function GuidanceDetails({
  id,
  checked = false,
  project = true,
}: {
  id: string;
  checked?: boolean;
  project?: boolean;
}) {
  const t = useCaptureText();
  return (
    <div id={id} className="grid min-w-0 gap-1 text-caption text-muted-foreground wrap-anywhere">
      <p role="status" className="m-0 text-foreground">
        {t(checked ? 'guidanceLimits' : 'mayRetry')}
      </p>
      <p className="m-0">{t('guidanceData')}</p>
      <p className="m-0">
        {t(checked ? 'mayRetry' : 'guidanceLimits')} {project ? t('external') : null}
      </p>
    </div>
  );
}

export function GuidanceOption({
  checked,
  disabled,
  onToggle,
  immediate = false,
}: {
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
  immediate?: boolean;
}) {
  const t = useCaptureText();
  const hint = useId();
  const Control = immediate ? Switch : Checkbox;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Control
        className="w-fit max-w-full"
        label={t('guidedSearch')}
        aria-describedby={hint}
        checked={checked}
        disabled={disabled}
        onToggle={onToggle}
      />
      <GuidanceDetails id={hint} checked={checked} project={immediate} />
    </div>
  );
}

export function offerKey(offer: AutoCaptureOffer, revision: number) {
  return JSON.stringify([
    offer.sessionId,
    offer.runId,
    offer.candidateId,
    offer.scopeHash,
    revision,
  ]);
}

export function OfferApproval({
  offer,
  disabled,
  loading = false,
  needsRoutePrompt = false,
  onApprove,
  children,
}: {
  offer: AutoCaptureOffer;
  disabled: boolean;
  loading?: boolean;
  needsRoutePrompt?: boolean;
  onApprove: (guidedScreens: boolean) => void;
  children?: ReactNode;
}) {
  const t = useCaptureText();
  const [guided, setGuided] = useState(offer.guidedScreens ?? false);
  return (
    <>
      {offer.mayRetryScreens ? (
        <GuidanceOption checked={guided} disabled={disabled} onToggle={() => setGuided(!guided)} />
      ) : (
        <p className="m-0 text-caption text-muted-foreground wrap-anywhere">{t('noRetry')}</p>
      )}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          size="row"
          className="justify-center px-3"
          loading={loading}
          disabled={disabled}
          onClick={() => onApprove(!!offer.mayRetryScreens && guided)}
        >
          {t(needsRoutePrompt ? 'approveForRoute' : 'approve')}
        </Button>
        {children}
      </div>
    </>
  );
}

const recipeRow =
  'flex min-w-0 flex-wrap gap-x-3 [&>dt]:basis-36 [&>dd]:min-w-0 [&>dd]:grow [&>dd]:basis-[14.25rem]';

export function CaptureRecipe({ recipe }: { recipe: AutoCaptureRecipeSummary }) {
  const t = useCaptureText();
  const direct = recipe.source === 'static';
  const install =
    !direct &&
    (recipe.installCommand ??
      (recipe.preparation ? captureInstallCommands[recipe.preparation] : null));
  const installCwd = recipe.installCwd ?? (recipe.preparation ? '.' : t('unspecified'));
  const mayRunCode = recipe.installMayRunCode ?? !recipe.preparation;
  const files = recipe.dependencyFiles;
  const fields = [
    [direct ? t('method') : t('command'), direct ? t('staticMethod') : recipe.command],
    [t('cwd'), recipe.cwd],
    [t('install'), install || t(direct ? 'noInstall' : 'none')],
  ];
  if (install) fields.push([t('installCwd'), installCwd]);
  return (
    <dl className="m-0 grid min-w-0 gap-2 rounded-lg bg-muted p-3 text-caption wrap-anywhere">
      {fields.map(([label, value]) => (
        <div key={label} className={recipeRow}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd dir="ltr" className="m-0 font-mono whitespace-pre-wrap select-text">
            {value}
          </dd>
        </div>
      ))}
      {install ? (
        <div className={recipeRow}>
          <dt className="text-muted-foreground">{t('installEffects')}</dt>
          <dd className="m-0">
            {t(mayRunCode ? 'mayRunCode' : 'noCode')}{' '}
            {t(recipe.installMayUseNetwork === false ? 'noNetwork' : 'mayUseNetwork')}
          </dd>
        </div>
      ) : null}
      {files?.length ? (
        <div className={recipeRow}>
          <dt className="text-muted-foreground">{t('dependencyFiles')}</dt>
          <dd className="m-0">
            <div dir="ltr" className="font-mono whitespace-pre-wrap select-text">
              {files.slice(0, 3).join('\n')}
            </div>
            {files.length > 3 ? (
              <details>
                <summary className="cursor-pointer py-1">
                  {t('morePaths', { count: files.length - 3 })}
                </summary>
                <div dir="ltr" className="font-mono whitespace-pre-wrap select-text">
                  {files.slice(3).join('\n')}
                </div>
              </details>
            ) : null}
          </dd>
        </div>
      ) : null}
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
  const direct = offer.recipe.source === 'static';
  const suggested = offer.recipe.source === 'suggested';
  const recipe = (
    <>
      <div className="grid min-w-0 gap-1 text-caption">
        {suggested || offer.previousRecipe ? (
          <p className="m-0" style={{ fontVariationSettings: fontWeights.semibold }}>
            {t(suggested ? 'suggested' : 'current')}
          </p>
        ) : null}
        <CaptureRecipe recipe={offer.recipe} />
      </div>
      {offer.previousRecipe ? (
        <div className="grid min-w-0 gap-1 text-caption">
          <p className="m-0">{t('previous')}</p>
          <CaptureRecipe recipe={offer.previousRecipe} />
        </div>
      ) : null}
    </>
  );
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
              {t(`source.${offer.routeSource ?? 'agent_proposal'}`)} · {viewports}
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
      {offer.changedReasons?.length ? (
        <p className="m-0 text-body text-warning">
          {t('changed', {
            items: new Intl.ListFormat(locale).format(
              offer.changedReasons.map((reason) => t(reason)),
            ),
          })}
        </p>
      ) : null}
      <p className="m-0 text-body">
        {direct
          ? `${t('staticFiles')} ${t('staticAutomatic')}`
          : `${t(offer.recipe.installCommand || offer.recipe.preparation ? 'explain' : 'runOnly')} ${t('automatic')}`}
      </p>
      {expanded || suggested || offer.changedReasons?.length || offer.previousRecipe ? (
        recipe
      ) : (
        <details className="min-w-0 text-caption">
          <summary className="cursor-pointer py-1">
            {t(direct ? 'staticDetails' : 'details')}
          </summary>
          {recipe}
        </details>
      )}
    </>
  );
}

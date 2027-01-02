import { ApiError } from '@corral/client';
import type { ProjectAutoCaptureDecisionRequest } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  CaptureRecipe,
  GuidanceOption,
  guidanceDecision,
  OfferApproval,
  OfferSummary,
  offerDecision,
  offerKey,
} from '../../workbench/AutoCaptureOffer.tsx';
import { useCaptureText } from '../../workbench/autoCaptureMessages.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from '../../workbench/workspaceReading.ts';

export function AutoCaptureSettings({ projectId, locked }: { projectId: string; locked: boolean }) {
  const { workspaces } = useServices();
  const t = useCaptureText();
  const files = useTranslations('Files');
  const run = useSettingsTask(`auto-capture:${projectId}`);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const read = useWorkspaceReading(['auto-capture', projectId], 0, () =>
    serverResult(workspaces?.projectAutoCapture?.(projectId)),
  );
  const status = read.value;
  const disabled =
    locked || busy || read.state !== 'ready' || !workspaces?.decideProjectAutoCapture;
  const offer = status?.currentOffer;
  const sessionId = offer?.sessionId;
  const scopeHash = status?.scopeHash;
  const changedReasons = offer?.changedReasons ?? status?.changedReasons;
  const toggleGuidance =
    status?.state === 'approved' && scopeHash && !changedReasons?.includes('project_folder_changed')
      ? () => void decide(guidanceDecision(status.revision, scopeHash, !status.guidedScreens))
      : undefined;
  const review = offer && (status?.state !== 'approved' || changedReasons?.length);
  async function decide(request: ProjectAutoCaptureDecisionRequest | undefined) {
    if (!request || disabled || pending.current || !workspaces?.decideProjectAutoCapture) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await run(() => serverResult(workspaces.decideProjectAutoCapture?.(projectId, request)));
    } catch (cause) {
      setError(
        t(cause instanceof ApiError && cause.code === 'REVISION_CONFLICT' ? 'stale' : 'saveFailed'),
      );
    } finally {
      readWorkspaceAgain();
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <SettingsGroup title={t('title')}>
      <div className="flex min-w-0 flex-col items-start gap-3 px-4 py-3 text-body">
        {read.state === 'failed' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span role="alert" className="text-destructive">
              {t('readFailed')}
            </span>
            <Button variant="tertiary" size="compact" onClick={readWorkspaceAgain}>
              {files('retry')}
            </Button>
          </div>
        ) : null}
        {status ? (
          <div className="flex w-full min-w-0 flex-col gap-2">
            <p role="status" className="m-0">
              {t(review && status.state === 'approved' ? 'reapproval' : `state.${status.state}`)}
            </p>
            {status.state === 'approved' && status.approvedRecipe && !(review && sessionId) ? (
              <>
                {status.approvedRecipe.source === 'static' ? (
                  <p className="m-0">{t('staticFiles')}</p>
                ) : null}
                <CaptureRecipe recipe={status.approvedRecipe} />
              </>
            ) : null}
            {toggleGuidance && !review ? (
              <GuidanceOption
                immediate
                checked={!!status.guidedScreens}
                disabled={disabled}
                onToggle={toggleGuidance}
              />
            ) : null}
            {toggleGuidance && review && status.guidedScreens ? (
              <Button
                className="self-start"
                variant="tertiary"
                size="row-compact"
                disabled={disabled}
                onClick={toggleGuidance}
              >
                {t('disableGuidance')}
              </Button>
            ) : null}
            {status.state !== 'off' ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                  variant="tertiary"
                  size="row-compact"
                  disabled={disabled}
                  onClick={() =>
                    void decide({
                      action: 'off',
                      operationId: `capture_${crypto.randomUUID()}`,
                      expectedRevision: status.revision,
                    })
                  }
                >
                  {t('turnOff')}
                </Button>
                <span className="text-caption text-muted-foreground">{t('cancelPending')}</span>
              </div>
            ) : null}
            {offer && review && sessionId ? (
              <div className="flex min-w-0 flex-col gap-3">
                <OfferSummary
                  offer={{
                    ...offer,
                    changedReasons,
                    previousRecipe: offer.previousRecipe ?? status.approvedRecipe ?? undefined,
                  }}
                  expanded
                />
                <OfferApproval
                  key={offerKey(offer, status.revision)}
                  offer={{ ...offer, guidedScreens: status.guidedScreens ?? offer.guidedScreens }}
                  disabled={disabled}
                  onApprove={(guidedScreens) =>
                    void decide(
                      offerDecision(offer, sessionId, status.revision, 'approve', guidedScreens),
                    )
                  }
                />
              </div>
            ) : status.state !== 'approved' ? (
              <p className="m-0 text-caption text-muted-foreground">{t('noOffer')}</p>
            ) : null}
          </div>
        ) : read.state === 'loading' ? (
          <p role="status" className="m-0">
            {t('loading')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-caption text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

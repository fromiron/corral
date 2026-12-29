import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { type RunSessionStore, useAgentName, useModelDisplayName } from '@corral/react';
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  fontWeights,
  HarnessDetails,
  linkClass,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { ProfileContextDetails } from './ProfileContextDetails.tsx';
import { RunChanges } from './RunChanges.tsx';
import { RecoveryRunLink } from './RunRecoveryRecord.tsx';
import { useSkillLabel } from './useSkillLabel.ts';

/**
 * Run info's environment, context, connections and changes, as rows of Run info's one kit
 * accordion: render them inside it.
 */
export function RunStatusCards({
  session,
  sessionId,
  executionId,
}: {
  session: RunSessionStore;
  sessionId: string | null;
  executionId: string | null;
}) {
  const navigation = useSettingsNavigation();
  const t = useTranslations('RunStatus');
  const noInformation = useTranslations('Usage')('noInformation');
  const branchText = useTranslations('MessageBranch');
  const { mode, workspaces } = useServices();
  const skillLabel = useSkillLabel();
  const state = useStore(session);
  const [copy, setCopy] = useState<boolean | null>(null);
  useEffect(() => {
    let current = true;
    setCopy(null);
    if (sessionId)
      void workspaces
        ?.worktree(sessionId)
        .then((value) => {
          if (current) setCopy(Boolean(value && !value.missing));
        })
        .catch(() => {});
    return () => {
      current = false;
    };
  }, [sessionId, workspaces]);
  const { projection, events, snapshot } = state;
  const nameOf = useAgentName(snapshot);
  const modelName = useModelDisplayName();
  if (!projection) return null;
  const selected = executionId ?? projection.executionOrder.at(-1);
  const execution = selected ? projection.executions[selected] : null;
  const request = events
    .filter(
      (event) =>
        event.type === 'model.request_recorded' &&
        projection.modelCalls[event.payload.modelCallId]?.executionId === selected,
    )
    .at(-1);
  const record = request?.type === 'model.request_recorded' ? request.payload : null;
  const model = record
    ? projection.modelProfiles[projection.modelCalls[record.modelCallId]?.profile ?? '']
    : execution?.modelProfile
      ? projection.modelProfiles[execution.modelProfile]
      : null;
  const harnesses = events.find((event) => event.type === 'run.started')?.payload.harnesses;
  const lineage = events.find((event) => event.type === 'run.started')?.payload;
  const failedLoads = events.filter((event) => event.type === 'harness.load_failed');
  return (
    <>
      {projection.recoveryOf ? (
        projection.status === 'interrupted' ? (
          <p className="px-3 py-1 text-caption">
            <RecoveryRunLink
              runId={projection.recoveryOf.sourceRunId}
              sessionId={sessionId}
              direction="previous"
            />
          </p>
        ) : null
      ) : lineage?.branchedFrom?.artifactVersionId || lineage?.resumedFrom ? (
        <p className="px-3 py-1 text-caption">
          <Link
            to="/runs/$runId"
            params={{ runId: (lineage.branchedFrom ?? lineage.resumedFrom)!.runId }}
            search={
              lineage.branchedFrom?.artifactVersionId
                ? { view: 'results', result: lineage.branchedFrom.artifactVersionId }
                : { view: 'run' }
            }
            className={linkClass}
          >
            {branchText('source')}
          </Link>
        </p>
      ) : null}
      <AccordionItem value="environment" data-testid="status-environment">
        <AccordionTrigger>
          {t('environment')} · {t(projection.mode === 'mock' ? 'simulated' : 'live')}
        </AccordionTrigger>
        <AccordionContent>
          <div className="space-y-1 text-caption text-muted-foreground">
            <p>{t(mode === 'browser' ? 'browser' : 'local')}</p>
            <p>{t(snapshot?.input.taskScope === 'review_only' ? 'readOnly' : 'permissions')}</p>
            <p>
              {t(
                Object.values(projection.modelProfiles).some(
                  (profile) => profile.workerIsolation === 'linux-bwrap',
                )
                  ? 'linuxIsolationRequested'
                  : 'noOsIsolation',
              )}
            </p>
            <p>
              {t(
                sessionId
                  ? copy === null
                    ? 'unknownCopy'
                    : copy
                      ? 'managedCopy'
                      : 'noCopy'
                  : 'noSession',
              )}
            </p>
          </div>
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="context" data-testid="status-context">
        <AccordionTrigger>
          {t('context')} ·{' '}
          {record?.contextEstimate
            ? t('estimate', { count: record.contextEstimate.tokens })
            : noInformation}
        </AccordionTrigger>
        <AccordionContent>
          <div className="space-y-2 text-caption">
            <p>
              {execution ? nameOf(execution.purpose, execution.name) : (selected ?? noInformation)}{' '}
              · {t('lastRequest')}
            </p>
            <p>
              {model?.contextWindow
                ? t('capacity', { value: model.contextWindow.toLocaleString() })
                : t('capacityUnreported')}
            </p>
            <ProfileContextDetails
              policy={model?.contextPolicy}
              runtime={
                projection.mode === 'mock'
                  ? 'mock'
                  : (record?.runtime ??
                    (execution && harnesses?.[execution.purpose] ? 'pi-sdk' : 'pi-core'))
              }
            />
            <p className="text-muted-foreground">{t('estimateNote')}</p>
            {record ? (
              <p>
                {record.contextBytes.toLocaleString()} B ·{' '}
                <code>{record.contextHash.slice(0, 12)}</code>
              </p>
            ) : null}
          </div>
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="connections" data-testid="status-connections">
        <AccordionTrigger>
          {t('connections')} · {Object.keys(projection.modelProfiles).length}
        </AccordionTrigger>
        <AccordionContent>
          <div className="space-y-2 text-caption">
            <p className="text-muted-foreground">{t('connectionNote')}</p>
            <ul>
              {Object.values(projection.modelProfiles).map((profile) => {
                const name = modelName(profile.profile, projection.mode, profile);
                const auth = profile.auth === 'external_acp' ? 'ACP' : t(`auth.${profile.auth}`);
                return (
                  <li key={profile.profile}>
                    {profile.auth === 'mock' && !profile.modelId && name !== profile.profile
                      ? name
                      : [profile.profile, profile.modelId, auth].filter(Boolean).join(' · ')}
                  </li>
                );
              })}
            </ul>
            <p>{t('pinnedProfiles', { count: Object.keys(harnesses ?? {}).length })}</p>
            {failedLoads.length ? (
              <p role="status" className="text-destructive">
                {t('failedLoads', { count: failedLoads.length })}
              </p>
            ) : null}
            <Link className={linkClass} {...navigation.link('models')}>
              {t('modelSettings')}
            </Link>
            <HarnessDetails session={session} skillLabel={skillLabel} />
          </div>
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="changes" data-testid="status-changes">
        <AccordionTrigger>{t('changes')}</AccordionTrigger>
        <AccordionContent>
          <div className="text-caption">
            {sessionId && workspaces ? (
              <RunChanges
                key={`${projection.runId}:${projection.status}`}
                sessionId={sessionId}
                runId={projection.runId}
                absent={<p>{t('noCopy')}</p>}
              >
                <p className="text-muted-foreground">
                  {t(TERMINAL_RUN_STATUSES.has(projection.status) ? 'fixedRun' : 'changesSoFar')}
                </p>
              </RunChanges>
            ) : (
              <p>{t('noCopy')}</p>
            )}
          </div>
        </AccordionContent>
      </AccordionItem>
    </>
  );
}

/**
 * One line for the execution detail: how much context its last recorded request carried.
 * Run-wide diagnostics stay in Run info; compaction is sent from /compact and the activity
 * bar's context detail.
 */
export function ExecutionContext({
  session,
  executionId,
}: {
  session: RunSessionStore;
  executionId: string;
}) {
  const t = useTranslations('RunStatus');
  const { projection, events } = useStore(session);
  if (!projection) return null;
  const request = events
    .filter(
      (event) =>
        event.type === 'model.request_recorded' &&
        projection.modelCalls[event.payload.modelCallId]?.executionId === executionId,
    )
    .at(-1);
  const estimate =
    request?.type === 'model.request_recorded' && !request.payload.contextUsage
      ? request.payload.contextEstimate
      : undefined;
  if (!estimate) return null;
  return (
    <section data-testid="execution-context" className="grid gap-1 text-caption">
      <p>
        <span style={{ fontVariationSettings: fontWeights.semibold }}>{t('contextOnly')}</span> ·{' '}
        {t('estimate', { count: estimate.tokens })}
      </p>
    </section>
  );
}

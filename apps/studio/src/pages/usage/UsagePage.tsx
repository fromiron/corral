import type { ModelsApi } from '@corral/client';
import type { UsagePeriod } from '@corral/contracts';
import {
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  EmptyState,
  EmptyView,
  focusRing,
  fontWeights,
  Select,
  Tooltip,
} from '@corral/react/components';
import { RefreshCw } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useContext, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { usageProviderOf, useSettingsNavigation } from '../../workbench/navigation.ts';
import { useReading } from '../../workbench/reading.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { SessionListUpdates } from '../../workbench/useConversationSignals.ts';
import { SettingsLayout } from '../settings/SettingsPage.tsx';
import { UsageLimits } from './UsageLimits.tsx';
import { UsageReport } from './UsageReport.tsx';
import { UsageRequests } from './UsageRequests.tsx';

const PERIODS = ['24h', '7d', '30d', '90d'] as const;

export function UsagePage() {
  const { models } = useServices();
  const t = useTranslations('WorkspaceUsage');
  return models ? (
    <Usage models={models} />
  ) : (
    <SettingsLayout active="usage">
      <main className="settings-content">
        <EmptyState title={t('demo')} />
      </main>
    </SettingsLayout>
  );
}

function Usage({ models }: { models: ModelsApi }) {
  const navigation = useSettingsNavigation();
  const target = useSettingsRowTarget();
  const sessions = useContext(SessionListUpdates)?.sessions ?? [];
  const t = useTranslations('WorkspaceUsage');
  const projects = useTranslations('Projects');
  const [period, selectPeriod] = useState<UsagePeriod>('7d');
  const [projectId, selectProject] = useState('');
  const [provider, selectProvider] = useState(usageProviderOf(navigation.item) ?? '');
  const [version, refresh] = useState(0);
  const retry = () => refresh((value) => value + 1);
  const history = useReading('usage', JSON.stringify([version, period, projectId, provider]), () =>
    models.usageSummary({
      period,
      offset: -new Date().getTimezoneOffset(),
      ...(projectId ? { projectId } : {}),
      ...(provider ? { provider } : {}),
    }),
  );
  const auth = useReading('usage-providers', String(version), async () => {
    const connections = await models.auth();
    return new Map(
      connections
        .filter((c) => c.signedIn && !c.endpointChanged)
        .map((c) => [c.providerId, c.name]),
    );
  });
  const summary = history.value;
  const providers = [
    ...new Set([
      ...(auth.value?.keys() ?? []),
      ...(summary?.availableProviders ?? []),
      ...(provider ? [provider] : []),
    ]),
  ];
  const loading = history.state === 'loading' || auth.state === 'loading';
  const failed = (
    <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-body">
      <span className="text-danger">{t('failed')}</span>
      <Button variant="tertiary" size="compact" onClick={retry}>
        {t('retry')}
      </Button>
    </div>
  );
  return (
    <SettingsLayout
      active="usage"
      aside={
        <>
          <fieldset aria-label={t('period')} className="flex min-w-0 gap-0.5">
            {PERIODS.map((value) => (
              <Button
                key={value}
                size="compact"
                variant="ghost"
                className="px-2 aria-pressed:bg-active aria-pressed:text-foreground"
                aria-pressed={value === period}
                onClick={() => selectPeriod(value)}
              >
                {t(value)}
              </Button>
            ))}
          </fieldset>
          <Tooltip content={t('refresh')}>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={t('refresh')}
              onClick={retry}
              disabled={loading}
            >
              <RefreshCw aria-hidden />
            </Button>
          </Tooltip>
        </>
      }
    >
      <main className="settings-content" aria-busy={loading}>
        <SettingsGroup {...target('usage:limits')} title={t('remainingLimits')} bare>
          {auth.state === 'failed' ? (
            <div className="settings-box">{failed}</div>
          ) : auth.value?.size === 0 ? (
            <EmptyView
              title={t('noProviders')}
              action={{
                label: t('connections'),
                render: (
                  <Link {...navigation.link('models', undefined, 'row:models:connections')} />
                ),
              }}
            />
          ) : auth.value ? (
            <UsageLimits key={version} models={models} providers={auth.value} provider={provider} />
          ) : null}
        </SettingsGroup>
        <SettingsGroup
          title={t('used')}
          bare
          aside={
            <>
              {navigation.projects.length > 1 || projectId ? (
                <Select
                  variant="chip"
                  size="compact"
                  label={t('project')}
                  placeholder={t('projects')}
                  value={projectId}
                  onValueChange={selectProject}
                  options={[
                    { value: '', label: t('projects') },
                    ...navigation.projects.map((project) => ({
                      value: project.projectId,
                      label: projectName(project, projects('defaultName')),
                    })),
                  ]}
                />
              ) : null}
              {providers.length > 1 || provider ? (
                <Select
                  variant="chip"
                  size="compact"
                  label={t('provider')}
                  placeholder={t('providers')}
                  value={provider}
                  onValueChange={selectProvider}
                  options={[
                    { value: '', label: t('providers') },
                    ...providers.map((id) => ({ value: id, label: auth.value?.get(id) ?? id })),
                  ]}
                />
              ) : null}
            </>
          }
        >
          {history.state === 'failed' ? (
            <div className="settings-box">{failed}</div>
          ) : !summary ? (
            <p role="status" className="settings-surface text-body text-muted-foreground">
              {t('loading')}
            </p>
          ) : summary.total.requests ? (
            <UsageReport
              summary={summary}
              names={auth.value}
              sessions={sessions}
              selectProvider={selectProvider}
            />
          ) : (
            <p role="status" className="settings-surface text-body text-muted-foreground">
              {t('noData')}
            </p>
          )}
        </SettingsGroup>
        <Disclosure
          {...target('usage:requests')}
          title={t('requestHistory')}
          open={navigation.item === 'row:usage:requests'}
        >
          <UsageRequests models={models} />
        </Disclosure>
        <p className="text-caption text-muted-foreground">{t('coverage')}</p>
      </main>
    </SettingsLayout>
  );
}

function Disclosure({
  title,
  open: opened,
  children,
  ...props
}: {
  title: string;
  open: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(opened);
  const id = useId();
  return (
    <section {...props} aria-label={title} className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className={cn(
          'flex min-h-8 cursor-pointer items-center gap-2 self-start rounded-lg text-body text-foreground',
          focusRing,
        )}
        style={{ fontVariationSettings: fontWeights.semibold }}
        onClick={() => setOpen(!open)}
      >
        {title}
        <DisclosureChevron open={open} />
      </button>
      <Collapse id={id} open={open} hideWhenClosed>
        {open ? children : null}
      </Collapse>
    </section>
  );
}

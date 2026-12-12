import type { ModelsApi } from '@corral/client';
import type { UsagePeriod } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Select,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  Tooltip,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { RefreshCw } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useReading } from '../../workbench/reading.ts';
import { UsageLimits } from './UsageLimits.tsx';
import { UsageReport } from './UsageReport.tsx';

type Props = {
  initialProvider?: string | undefined;
  sessions: readonly { sessionId: string; title: string }[];
  onClose: () => void;
  finalFocus?: (() => HTMLElement | null) | undefined;
};
const tabs = ['cost', 'tokens', 'limits'] as const;
const periods = ['24h', '7d', '30d', '90d'] as const;

export default function UsageDialog({ sessions, onClose, finalFocus, initialProvider }: Props) {
  const { models } = useServices();
  const title = useTranslations('Usage')('heading');
  const t = useTranslations('WorkspaceUsage');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        size="xl"
        finalFocus={finalFocus}
        className="flex h-[min(90dvh,940px)] max-w-6xl flex-col overflow-hidden p-0"
      >
        {models ? (
          <Overview
            initialProvider={initialProvider}
            models={models}
            sessions={sessions}
            onClose={onClose}
          />
        ) : (
          <div className="grid gap-6 p-6">
            <DialogTitle>{title}</DialogTitle>
            <p>{t('demo')}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Overview({
  models,
  sessions,
  onClose,
  initialProvider = '',
}: Props & { models: ModelsApi }) {
  const navigation = useSettingsNavigation();
  const t = useTranslations('WorkspaceUsage');
  const title = useTranslations('Usage')('heading');
  const projects = useTranslations('Projects');
  const [tab, selectTab] = useState<string>(initialProvider ? 'limits' : 'cost');
  const [period, selectPeriod] = useState<UsagePeriod>('7d');
  const [projectId, selectProject] = useState('');
  const [provider, selectProvider] = useState(initialProvider);
  const [version, refresh] = useState(0);
  const limits = tab === 'limits';
  const retry = () => refresh((v) => v + 1);
  const history = useReading(
    limits ? 'limits' : JSON.stringify([period, projectId, provider]),
    String(version),
    () =>
      limits
        ? Promise.resolve(null)
        : models.usageSummary({
            period,
            offset: -new Date().getTimezoneOffset(),
            ...(projectId ? { projectId } : {}),
            ...(provider ? { provider } : {}),
          }),
  );
  const auth = useReading('auth', String(version), async () => {
    const connections = await models.auth();
    return new Map(
      connections
        .filter((c) => c.signedIn && !c.endpointChanged)
        .map((c) => [c.providerId, c.name]),
    );
  });
  const providers = Array.from(
    new Set([
      ...(auth.value?.keys() ?? []),
      ...(history.value?.availableProviders ?? []),
      ...(provider ? [provider] : []),
    ]),
  );
  const failed = limits ? auth.state === 'failed' : history.state === 'failed';
  const loading = limits ? auth.state === 'loading' : history.state === 'loading';
  const connect = (
    <Button
      variant="tertiary"
      size="compact"
      render={<Link {...navigation.link('models', undefined, 'row:models:connections')} />}
      onClick={onClose}
    >
      {t('connections')}
    </Button>
  );
  return (
    <Tabs value={tab} onValueChange={selectTab} className="@container flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2 sm:px-6 sm:pr-12">
        <DialogTitle className="mr-auto flex w-full min-w-0 items-center py-1 sm:w-auto">
          {title}
        </DialogTitle>
        <TabsList className={tabStripList} aria-label={title}>
          {tabs.map((id) => (
            <TabItem className={tabStripItem} key={id} value={id} label={t(id)} />
          ))}
        </TabsList>
        <Tooltip content={t('refresh')}>
          <Button
            size="icon-compact"
            variant="ghost"
            aria-label={t('refresh')}
            onClick={retry}
            disabled={loading}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
          </Button>
        </Tooltip>
      </header>
      <div className="flex max-h-[28dvh] shrink-0 flex-wrap items-center gap-1 overflow-y-auto px-3 py-2 sm:px-5">
        {!limits ? (
          <Select
            variant="chip"
            size="compact"
            label={t('project')}
            placeholder={t('projects')}
            value={projectId}
            onValueChange={selectProject}
            options={[
              { value: '', label: t('projects') },
              ...navigation.projects.map((p) => ({
                value: p.projectId,
                label: p.name || projects('defaultName'),
              })),
            ]}
          />
        ) : null}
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
        {!limits ? (
          <fieldset aria-label={t('period')} className="flex min-w-0 flex-wrap gap-0.5 sm:ml-auto">
            {periods.map((p) => (
              <Button
                key={p}
                size="compact"
                variant="ghost"
                className="px-2 aria-pressed:bg-foreground/[0.08] aria-pressed:text-foreground"
                aria-pressed={p === period}
                onClick={() => selectPeriod(p)}
              >
                {t(p)}
              </Button>
            ))}
          </fieldset>
        ) : null}
      </div>
      {tabs.map((id) => (
        <TabPanel
          key={id}
          value={id}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          aria-busy={loading}
        >
          {id === tab ? (
            <div className="mx-auto grid min-w-0 max-w-5xl gap-6 px-4 pb-8 pt-4 sm:px-8 sm:pt-6">
              {failed ? (
                <div className="grid justify-items-center gap-4 py-16">
                  <p role="alert">{t('failed')}</p>
                  <Button variant="tertiary" onClick={retry}>
                    {t('retry')}
                  </Button>
                </div>
              ) : loading ? (
                <p role="status" className="py-16 text-center text-muted-foreground">
                  {t('loading')}
                </p>
              ) : id === 'limits' ? (
                <UsageLimits
                  models={models}
                  providers={auth.value ?? new Map()}
                  provider={provider}
                  connect={connect}
                />
              ) : history.value?.total.requests ? (
                <UsageReport
                  summary={history.value}
                  metric={id}
                  names={auth.value}
                  sessions={sessions}
                  selectProvider={selectProvider}
                  onClose={onClose}
                />
              ) : (
                <div className="grid justify-items-center gap-4 py-16">
                  <p role="status">{t('noData')}</p>
                  {auth.value?.size === 0 ? connect : null}
                </div>
              )}
              {id !== 'limits' ? (
                <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-caption text-muted-foreground">
                  <p>{t('coverage')}</p>
                  <Button
                    variant="tertiary"
                    size="compact"
                    render={<Link {...navigation.link('models', undefined, 'row:models:usage')} />}
                    onClick={onClose}
                  >
                    {t('requestHistory')}
                  </Button>
                </footer>
              ) : null}
            </div>
          ) : null}
        </TabPanel>
      ))}
    </Tabs>
  );
}

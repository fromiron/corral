import { Button, EmptyView } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { ModelSettingsRefresh, useModelSettings } from '../../workbench/modelSettings.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { SettingsLayout } from '../settings/SettingsPage.tsx';
import { ImageProfileSettings } from './ImageProfileSettings.tsx';
import { LocalAiPanel } from './LocalAiPanel.tsx';
import { MeetingJudgeSettings } from './MeetingJudgeSettings.tsx';
import { ModelConnections } from './ModelConnections.tsx';
import { ModelRoles } from './ModelRoles.tsx';

export { AgentRegisterFace } from './ExternalAgentsSettings.tsx';

/** Sign-in happens on the provider's own page, opened by the person; no token is ever sent here. */
export function ModelSettingsPage() {
  const t = useTranslations('Models');
  const { models, mode, live } = useServices();
  const { profiles, providers, catalog, catalogVersion, config, refresh, error, loading, loaded } =
    useModelSettings(models);
  const target = useSettingsRowTarget();

  return (
    <ModelSettingsRefresh value={refresh}>
      <SettingsLayout active="models">
        <main className="settings-content">
          {error ? (
            <p role="alert" className="text-destructive">
              {t('loadFailed')}{' '}
              <Button onClick={() => void refresh().catch(() => {})}>{t('tryAgain')}</Button>
            </p>
          ) : null}
          {loading ? <p role="status">{t('loading')}</p> : null}
          {mode !== 'server' || !models ? (
            <p className="text-body text-muted-foreground">{t('browserOnly')}</p>
          ) : !live ? (
            <EmptyView title={t('noLive')} />
          ) : (
            <>
              {loaded ? <ModelRoles profiles={profiles} /> : null}
              <div {...target('models:meetingJudge')} className="outline-none">
                {config ? (
                  <MeetingJudgeSettings config={config} catalogVersion={catalogVersion} />
                ) : null}
              </div>
              <div {...target('models:connections')} className="outline-none">
                {/* Drawn once the lists are read, so its first rows are not announced as new. */}
                {loaded ? (
                  <ModelConnections
                    providers={providers}
                    catalog={catalog}
                    profiles={profiles}
                    config={config}
                  />
                ) : null}
              </div>
              <div {...target('models:images')} className="outline-none">
                <ImageProfileSettings
                  modelProfiles={profiles.filter((profile) => !profile.disabled)}
                />
              </div>
              <div {...target('models:localAi')} className="outline-none">
                <LocalAiPanel />
              </div>
            </>
          )}
        </main>
      </SettingsLayout>
    </ModelSettingsRefresh>
  );
}

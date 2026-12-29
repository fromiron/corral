import { Button, EmptyView, fontWeights, Select, Switch } from '@corral/react/components';
import { ExternalLink } from '@corral/react/icons';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { ShortcutTable } from '../../CommandPalette.tsx';
import { DesktopAbout, DesktopWorkspace, desktop } from '../../desktop.tsx';
import { LOCALES, useLocale } from '../../locale.tsx';
import { projectName } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { formatChord, sendKeyLabel } from '../../shortcuts.ts';
import { type SettingsSection, useSettingsNavigation } from '../../workbench/navigation.ts';
import { changePreferences, usePreferences } from '../../workbench/preferences.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsSectionLabel } from '../../workbench/SettingsNavigation.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { AppearanceSettings, type ThemeListFocus } from './AppearanceSettings.tsx';
import { DiagnosticsSettings } from './DiagnosticsSettings.tsx';
import { PermissionDefaults } from './PermissionDefaults.tsx';
import { RecoverySettingsRow } from './RecoverySettingsRow.tsx';
import { RunNotificationSettingsRow } from './RunNotificationSettingsRow.tsx';
import { SettingsFormDialog } from './SettingsRow.tsx';
import { SettingsScroll } from './SettingsScroll.tsx';
import { SharedConfigReview } from './SharedConfigReview.tsx';
import { ThemeEditor, type ThemeEditorTarget } from './ThemeEditor.tsx';
import { WorktreeCleanupRules } from './WorktreeCleanupRules.tsx';

export { SettingsFormDialog, SharedConfigReview };

/**
 * The frame of a settings page: its name, what acts on the whole page, then one scrolling body.
 * Pages never draw their own title.
 */
export function SettingsLayout({
  children,
  active,
  aside,
  scroll = true,
}: {
  children: ReactNode;
  active: SettingsSection;
  aside?: ReactNode;
  /** False for a sub-view that keeps its own head above its own scrolling body. */
  scroll?: boolean;
}) {
  const { projectId, projects } = useSettingsNavigation();
  const n = useTranslations('Navigation');
  const p = useTranslations('Projects');
  const label = useSettingsSectionLabel();
  const project =
    active === 'project' ? projects.find((item) => item.projectId === projectId) : undefined;
  const head = (
    <header
      data-settings-header
      className="mx-auto flex min-h-8 w-full max-w-[47rem] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-6 pt-5 pb-4"
    >
      {/* The narrow bar's own choice names the page there. */}
      <h1
        className="text-title text-foreground max-lg:sr-only"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {project ? projectName(project, p('defaultName')) : label(active)}
      </h1>
      {aside ? <div className="ml-auto flex flex-wrap items-center gap-2">{aside}</div> : null}
    </header>
  );
  const body =
    active === 'project' && !projectId ? (
      <EmptyView title={n('projectRequired')} className="settings-content" />
    ) : (
      children
    );
  return (
    <div className="settings-layout flex h-full min-h-0 flex-col" data-settings-section={active}>
      {scroll ? (
        <SettingsScroll className="min-h-0 flex-1">
          {head}
          {body}
        </SettingsScroll>
      ) : (
        <>
          {head}
          <div className="flex min-h-0 flex-1 flex-col">{body}</div>
        </>
      )}
    </div>
  );
}

const SWITCH_ONLY = '-mr-3 [&>span:last-child]:sr-only';

export function SettingsPage({
  section = 'general',
}: {
  section?: 'general' | 'shortcuts' | 'about';
}) {
  if (section === 'shortcuts')
    return (
      <SettingsLayout active="shortcuts">
        <main className="settings-content">
          <ShortcutTable editable />
        </main>
      </SettingsLayout>
    );
  return section === 'about' ? <About /> : <General />;
}

function About() {
  const t = useTranslations('Desktop');
  const { serverVersion } = useServices();
  const target = useSettingsRowTarget();
  return (
    <SettingsLayout active="about">
      <main className="settings-content">
        <div className="settings-box">
          <DesktopAbout serverVersion={serverVersion} />
          <section {...target('releases')} className="settings-row">
            <div>
              <h2>{t('releases')}</h2>
            </div>
            <Button
              variant="tertiary"
              size="compact"
              render={
                <a
                  aria-label={t('releasesOnGitHub')}
                  href="https://github.com/fromiron/corral/releases"
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              GitHub
              <ExternalLink aria-hidden />
            </Button>
          </section>
        </div>
        <DiagnosticsSettings />
      </main>
    </SettingsLayout>
  );
}

function General() {
  const t = useTranslations('Desktop');
  const tp = useTranslations('Preferences');
  const n = useTranslations('Navigation');
  const alerts = useTranslations('InAppNotifications');
  const { mode, workspaces } = useServices();
  const target = useSettingsRowTarget();
  const prefs = usePreferences();
  const { sendKey, notify, density } = prefs;
  const { locale, setLocale } = useLocale();
  // The personal theme editor opens in place of General, with its own head and scrolling body.
  const [editing, setEditing] = useState<{
    target: ThemeEditorTarget;
    opener: ThemeListFocus;
  } | null>(null);
  const [returnFocus, setReturnFocus] = useState<ThemeListFocus | null>(null);
  if (editing)
    return (
      <SettingsLayout active="general" scroll={false}>
        <ThemeEditor
          target={editing.target}
          onClose={() => {
            setReturnFocus(editing.opener);
            setEditing(null);
          }}
        />
      </SettingsLayout>
    );
  return (
    <SettingsLayout active="general">
      <main className="settings-content">
        <SettingsGroup bare title={n('screen')}>
          <div {...target('theme')}>
            <AppearanceSettings
              onEdit={(target, opener) => setEditing({ target, opener })}
              focus={returnFocus}
              onFocused={() => setReturnFocus(null)}
            />
          </div>
          <div className="settings-box">
            <section {...target('language')} className="settings-row">
              <div>
                <h3>{t('language')}</h3>
              </div>
              <Select
                label={t('language')}
                value={locale}
                onValueChange={setLocale}
                options={LOCALES.map((l) => ({ value: l.id, label: l.name }))}
              />
            </section>
            <section {...target('density')} className="settings-row">
              <div>
                <h3>{tp('density')}</h3>
              </div>
              <Select
                label={tp('density')}
                value={density}
                onValueChange={(density) => changePreferences({ density })}
                options={[
                  { value: 'default', label: tp('densityDefault') },
                  { value: 'compact', label: tp('densityCompact') },
                ]}
              />
            </section>
          </div>
        </SettingsGroup>
        <SettingsGroup title={n('conversation')}>
          <section {...target('send-key')} className="settings-row">
            <div>
              <h3>{t('sendKey')}</h3>
              {/* The one place the other key is named. */}
              <p>
                {t('sendCombination', {
                  send: sendKeyLabel(sendKey),
                  newline:
                    sendKey === 'enter' ? formatChord({ shift: true, key: 'Enter' }) : 'Enter',
                })}
              </p>
            </div>
            <Select
              label={t('sendKey')}
              value={sendKey}
              onValueChange={(sendKey) => changePreferences({ sendKey })}
              options={[
                { value: 'enter', label: t('sendEnter') },
                { value: 'mod-enter', label: t('sendModEnter') },
              ]}
            />
          </section>
          <section {...target('follow-up')} className="settings-row">
            <div>
              <h3>{t('followUp')}</h3>
              <p>{t('followUpHint')}</p>
            </div>
            <Select
              label={t('followUp')}
              value={prefs.followUp}
              onValueChange={(followUp) => changePreferences({ followUp })}
              options={[
                { value: 'join', label: t('followUpJoin') },
                { value: 'queue', label: t('followUpQueue') },
              ]}
            />
          </section>
          {mode === 'server' ? (
            <section {...target('prompt-suggestions')} className="settings-row">
              <div>
                <h3>{t('promptSuggestions')}</h3>
                <p>{t('promptSuggestionsHint')}</p>
              </div>
              <Switch
                label={t('promptSuggestions')}
                checked={prefs.promptSuggestions}
                onToggle={() => changePreferences({ promptSuggestions: !prefs.promptSuggestions })}
                className={SWITCH_ONLY}
              />
            </section>
          ) : null}
          {mode === 'server' ? <RecoverySettingsRow /> : null}
        </SettingsGroup>
        {mode === 'server' ? (
          <div {...target('personal-permissions')}>
            <PermissionDefaults />
          </div>
        ) : null}
        <SettingsGroup title={t('notifyGroup')}>
          {/* Desktop shell only: remote windows never get local desktop controls. */}
          {desktop ? (
            <section {...target('notifications')} className="settings-row">
              <div>
                <h3>{t('notifyOn')}</h3>
              </div>
              <Switch
                label={t('notifyOn')}
                checked={notify}
                onToggle={() => changePreferences({ notify: !notify })}
                className={SWITCH_ONLY}
              />
            </section>
          ) : null}
          {typeof workspaces?.runNotificationSettings === 'function' ? (
            <RunNotificationSettingsRow api={workspaces} />
          ) : null}
          <section {...target('in-app-notifications')} className="settings-row">
            <div>
              <h3>{alerts('title')}</h3>
            </div>
            <Switch
              label={alerts('title')}
              checked={prefs.inAppNotifications}
              onToggle={() => changePreferences({ inAppNotifications: !prefs.inAppNotifications })}
              className={SWITCH_ONLY}
            />
          </section>
        </SettingsGroup>
        {mode === 'server' ? <WorktreeCleanupRules /> : null}
        {desktop ? (
          <div className="settings-box">
            <DesktopWorkspace />
          </div>
        ) : null}
      </main>
    </SettingsLayout>
  );
}

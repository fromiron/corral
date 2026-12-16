import { Button, fontWeights, Select, Switch, TermHint } from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { ShortcutTable } from '../../CommandPalette.tsx';
import { DesktopAbout, DesktopWorkspace, desktop } from '../../desktop.tsx';
import { LOCALES, useLocale } from '../../locale.tsx';
import { useServices } from '../../services.tsx';
import { formatChord, sendKeyLabel, sendKeyLabels } from '../../shortcuts.ts';
import {
  isProjectSection,
  type SettingsSection,
  useSettingsNavigation,
} from '../../workbench/navigation.ts';
import { changePreferences, usePreferences } from '../../workbench/preferences.ts';
import { useSettingsSectionLabel } from '../../workbench/SettingsNavigation.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { WorkFolderSection } from '../FilesViews.tsx';
import { AppearanceSettings, type ThemeListFocus } from './AppearanceSettings.tsx';
import { PermissionDefaults } from './PermissionDefaults.tsx';
import { WorkspaceToolSettings } from './ProjectToolSettings.tsx';
import { RecoverySettingsRow } from './RecoverySettingsRow.tsx';
import { RunNotificationSettingsRow } from './RunNotificationSettingsRow.tsx';
import { SettingsFormDialog } from './SettingsRow.tsx';
import { SettingsScroll } from './SettingsScroll.tsx';
import { SharedConfigReview } from './SharedConfigReview.tsx';
import { SharedConfigSettings } from './SharedConfigSettings.tsx';
import { ThemeEditor, type ThemeEditorTarget } from './ThemeEditor.tsx';
import { WorktreeCleanupRules } from './WorktreeCleanupRules.tsx';
import { WorktreeReclaimSettings } from './WorktreeReclaimSettings.tsx';

export { SettingsFormDialog, SharedConfigReview };

/**
 * The settings dialog's content frame: one heading named after the section, an optional line for
 * a fact the controls cannot show, then the section's own scrolling content. Pages never draw
 * their own title (the kit's settings panel: title, description, scrolling body).
 */
export function SettingsLayout({
  children,
  active,
  description,
  descriptionId,
  scroll = true,
}: {
  children: ReactNode;
  active: SettingsSection;
  /** One line, only where it says something the controls cannot. */
  description?: ReactNode;
  /** A test or link target for the description line. */
  descriptionId?: string;
  /** False for a sub-view that keeps its own head above its own scrolling body. */
  scroll?: boolean;
}) {
  const { projectId } = useSettingsNavigation();
  const n = useTranslations('Navigation');
  const label = useSettingsSectionLabel();
  const needsProject = isProjectSection(active) && !projectId;
  return (
    <div className="settings-layout flex h-full min-h-0 flex-col" data-settings-section={active}>
      {/* Narrow screens name the section in the dialog's own selector above. */}
      <header
        data-settings-header
        className="flex shrink-0 flex-col gap-1 px-6 pt-5 pr-12 pb-4 max-sm:pt-0"
      >
        {/* Below sm the row itself steps aside, so the header keeps its old spacing. */}
        <div className="flex min-w-0 items-center gap-1 max-sm:contents">
          <h2
            className="text-title text-foreground max-sm:sr-only"
            style={{ fontVariationSettings: fontWeights.normal }}
          >
            {label(active)}
          </h2>
          {/* The Harness title explains its term (glossary.md); below sm the title is only
              read, and its icon goes with it. */}
          {active === 'harness' ? (
            <span className="inline-flex max-sm:hidden">
              <TermHint term="harness" />
            </span>
          ) : null}
        </div>
        {needsProject ? (
          <p className="text-body text-muted-foreground">{n('projectRequired')}</p>
        ) : description ? (
          <p data-testid={descriptionId} className="text-body text-muted-foreground">
            {description}
          </p>
        ) : null}
      </header>
      {scroll ? (
        <SettingsScroll className="min-h-0 flex-1">{needsProject ? null : children}</SettingsScroll>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">{needsProject ? null : children}</div>
      )}
    </div>
  );
}

export function SettingsPage({
  section = 'general',
}: {
  section?: 'general' | 'workspace' | 'shortcuts' | 'about';
}) {
  const t = useTranslations('Desktop');
  const tp = useTranslations('Preferences');
  const { serverVersion, mode, workspaces } = useServices();
  const target = useSettingsRowTarget();
  const alerts = useTranslations('InAppNotifications');
  const prefs = usePreferences();
  const { sendKey, notify, density } = prefs;
  const followUpKeys = sendKeyLabels(sendKey, 'Enter');
  const { locale, setLocale } = useLocale();
  const { projectId: project } = useSettingsNavigation();
  // The personal theme editor opens in place of General, with its own head and scrolling body.
  const [editing, setEditing] = useState<{
    target: ThemeEditorTarget;
    opener: ThemeListFocus;
  } | null>(null);
  const [returnFocus, setReturnFocus] = useState<ThemeListFocus | null>(null);
  if (section === 'general' && editing)
    return (
      <SettingsLayout active={section} scroll={false}>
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
    <SettingsLayout active={section}>
      <main className="settings-content">
        {section === 'general' ? (
          <div className="flex flex-col">
            <div {...target('theme')}>
              <AppearanceSettings
                onEdit={(target, opener) => setEditing({ target, opener })}
                focus={returnFocus}
                onFocused={() => setReturnFocus(null)}
              />
            </div>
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
                <p>
                  {t('followUpHint', {
                    join: followUpKeys.join,
                    queue: followUpKeys.queue,
                    interrupt: followUpKeys.interrupt,
                  })}
                </p>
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
                  className="[&>span:last-child]:sr-only"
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
                onToggle={() =>
                  changePreferences({ inAppNotifications: !prefs.inAppNotifications })
                }
                className="[&>span:last-child]:sr-only"
              />
            </section>
            {mode === 'server' ? (
              <>
                <RecoverySettingsRow />
                <div {...target('personal-permissions')}>
                  <PermissionDefaults />
                </div>
                <WorktreeCleanupRules />
              </>
            ) : null}
            <DesktopWorkspace />
          </div>
        ) : section === 'workspace' ? (
          project ? (
            <>
              <div {...target('folder')}>
                <WorkFolderSection key={`folder:${project}`} projectId={project} />
              </div>
              {mode === 'server' ? (
                <div {...target('project-permissions')}>
                  <PermissionDefaults key={`permissions:${project}`} projectId={project} />
                </div>
              ) : null}
              <WorktreeReclaimSettings key={`reclaim:${project}`} projectId={project} />
              <div {...target('shared-config')}>
                <SharedConfigSettings key={`shared:${project}`} projectId={project} />
              </div>
              <WorkspaceToolSettings key={`tools:${project}`} projectId={project} />
            </>
          ) : null
        ) : section === 'shortcuts' ? (
          <section>
            <ShortcutTable editable />
          </section>
        ) : (
          <>
            <DesktopAbout serverVersion={serverVersion} />
            <Button
              {...target('releases')}
              variant="tertiary"
              className="self-start"
              render={
                <a
                  href="https://github.com/fromiron/corral/releases"
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              {t('releases')}
            </Button>
          </>
        )}
      </main>
    </SettingsLayout>
  );
}

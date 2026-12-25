import type { enMessages } from '@corral/react';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@corral/react/components';
import {
  Activity,
  ArrowLeft,
  Bot,
  FolderOpen,
  Inbox,
  Info,
  Keyboard,
  Settings,
} from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useMessages, useTranslations } from 'use-intl';
import { projectName } from '../projects.ts';
import {
  isLibraryView,
  type LibraryView,
  SETTINGS_GROUPS,
  type SettingsSection,
  useSettingsNavigation,
} from './navigation.ts';

const SECTION_ICONS = {
  general: Settings,
  shortcuts: Keyboard,
  about: Info,
  models: Bot,
  usage: Activity,
} satisfies Record<Exclude<SettingsSection, 'project'>, typeof Settings>;

const showActive = (row: HTMLElement | null) => {
  row?.scrollIntoView?.({ block: 'nearest' });
  if (row && document.activeElement?.matches('[data-settings-screen]'))
    row.querySelector<HTMLElement>('[data-sidebar="menu-button"]')?.focus({ preventScroll: true });
};

export function SettingsNavigation({
  inbox,
  onLeave,
  find,
}: {
  inbox: number;
  onLeave: () => void;
  find: ReactNode;
}) {
  const t = useTranslations('Navigation');
  const s = useTranslations('SettingsDialog');
  const w = useTranslations('Workbench');
  const p = useTranslations('Projects');
  const navigation = useSettingsNavigation();
  const label = useSettingsSectionLabel();
  const row = (
    key: string,
    icon: typeof Settings,
    text: string,
    active: boolean,
    link: ReturnType<typeof navigation.link>,
  ) => (
    <SidebarMenuItem key={key} ref={active ? showActive : undefined}>
      <SidebarMenuButton
        icon={icon}
        isActive={active}
        render={
          <Link
            {...link}
            activeOptions={{ exact: true, includeSearch: true, includeHash: true }}
            activeProps={{ 'aria-current': active ? 'page' : undefined }}
            inactiveProps={{ 'aria-current': active ? 'page' : undefined }}
          />
        }
      >
        {text}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
  const projects = navigation.projects.filter(
    (project) => !project.archivedAt || project.projectId === navigation.projectId,
  );
  return (
    <nav
      data-testid="settings-sidebar"
      data-focus-region="sidebar"
      aria-label={s('title')}
      className="flex h-full min-h-0 shrink-0"
    >
      <Sidebar variant="inset" collapsible="none" rail={false} className="h-full min-h-0">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton icon={ArrowLeft} aria-label={s('close')} onClick={onLeave}>
                {s('title')}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          {find}
        </SidebarHeader>
        <SidebarContent>
          {SETTINGS_GROUPS.map((group) => (
            <SidebarGroup key={group.id} aria-label={t(group.id)}>
              <SidebarGroupLabel>{t(group.id)}</SidebarGroupLabel>
              <SidebarMenu focusRing={false}>
                {group.items.map((key) =>
                  row(
                    key,
                    SECTION_ICONS[key],
                    label(key),
                    navigation.section === key,
                    navigation.link(key),
                  ),
                )}
              </SidebarMenu>
            </SidebarGroup>
          ))}
          {projects.length ? (
            <SidebarGroup aria-label={t('project')}>
              <SidebarGroupLabel>{t('project')}</SidebarGroupLabel>
              <SidebarMenu focusRing={false}>
                {projects.map((project) =>
                  row(
                    project.projectId,
                    FolderOpen,
                    projectName(project, p('defaultName')),
                    navigation.section === 'project' && navigation.projectId === project.projectId,
                    navigation.link('project', project.projectId),
                  ),
                )}
              </SidebarMenu>
            </SidebarGroup>
          ) : null}
        </SidebarContent>
        {inbox > 0 ? (
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  icon={Inbox}
                  className="text-warning"
                  render={<Link to="/inbox" />}
                >
                  {w('needsYou', { count: inbox })}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        ) : null}
      </Sidebar>
    </nav>
  );
}

/** A section's name, the same in the navigation, the narrow menu, search and the page. */
export function useSettingsSectionLabel() {
  const messages = useMessages() as typeof enMessages;
  return (key: SettingsSection | LibraryView) => settingsSectionTitle(messages, key);
}

export function settingsSectionTitle(
  m: typeof enMessages,
  key: SettingsSection | LibraryView,
): string {
  if (isLibraryView(key)) return m.Library.view[key];
  if (key === 'project') return m.Navigation.project;
  if (key === 'usage') return m.Usage.heading;
  return m.Desktop[key];
}

import { Button, Spinner } from '@corral/react/components';
import { useMemo, useReducer } from 'react';
import { useTranslations } from 'use-intl';
import { ModelSettingsPage } from '../pages/models/ModelSettingsPage.tsx';
import { SettingsLayout, SettingsPage } from '../pages/settings/SettingsPage.tsx';
import { UsagePage } from '../pages/usage/UsagePage.tsx';
import { type SettingsSection, useSettingsNavigation } from './navigation.ts';
import { useReading } from './reading.ts';
import { focusSettingsRow, SettingsRowFocus } from './settingsRowTarget.ts';

function ProjectSettings() {
  const t = useTranslations('Studio');
  const files = useTranslations('Files');
  const { item } = useSettingsNavigation();
  const focus = useMemo(() => {
    if (!item?.startsWith('row:')) return focusSettingsRow;
    const origin = document.activeElement;
    return (row: HTMLElement | null) => {
      const active = document.activeElement;
      if (
        active === origin ||
        active === document.body ||
        active?.matches('[data-settings-screen], [data-sidebar="menu-button"][data-active="true"]')
      )
        focusSettingsRow(row);
    };
  }, [item]);
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const page = useReading(
    'project-settings',
    String(attempt),
    () => import('../pages/settings/ProjectSettingsPage.tsx'),
  );
  if (page.state === 'ready')
    return (
      <SettingsRowFocus.Provider value={focus}>
        <page.value.ProjectSettingsPage />
      </SettingsRowFocus.Provider>
    );
  return (
    <SettingsLayout active="project">
      <div className="settings-content">
        {page.state === 'failed' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-body text-destructive"
          >
            {t('pageFailed')}
            <Button variant="tertiary" size="compact" onClick={retry}>
              {t('retry')}
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-body text-muted-foreground">
            <Spinner />
            {files('folderLoading')}
          </p>
        )}
      </div>
    </SettingsLayout>
  );
}

export function SettingsContent({ section }: { section: SettingsSection }) {
  switch (section) {
    case 'models':
      return <ModelSettingsPage />;
    case 'usage':
      return <UsagePage />;
    case 'project':
      return <ProjectSettings />;
    default:
      return <SettingsPage section={section} />;
  }
}

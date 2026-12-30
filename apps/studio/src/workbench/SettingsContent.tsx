import { ModelSettingsPage } from '../pages/models/ModelSettingsPage.tsx';
import { ProjectSettingsPage } from '../pages/settings/ProjectSettingsPage.tsx';
import { SettingsPage } from '../pages/settings/SettingsPage.tsx';
import { UsagePage } from '../pages/usage/UsagePage.tsx';
import type { SettingsSection } from './navigation.ts';

export function SettingsContent({ section }: { section: SettingsSection }) {
  switch (section) {
    case 'models':
      return <ModelSettingsPage />;
    case 'usage':
      return <UsagePage />;
    case 'project':
      return <ProjectSettingsPage />;
    default:
      return <SettingsPage section={section} />;
  }
}

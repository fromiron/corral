import { HarnessDefaultsPage } from '../pages/harness/HarnessDefaultsPage.tsx';
import { HarnessSettingsPage } from '../pages/harness/HarnessSettingsPage.tsx';
import { McpSettingsPage } from '../pages/harness/McpSettingsPage.tsx';
import { HookSettingsPage, SkillSettingsPage } from '../pages/harness/ResourceSettingsPage.tsx';
import { ModelSettingsPage } from '../pages/models/ModelSettingsPage.tsx';
import { DiagnosticsSettingsPage } from '../pages/settings/DiagnosticsSettingsPage.tsx';
import { PullRequestBodySettingsPage } from '../pages/settings/PullRequestBodySettingsPage.tsx';
import { ScheduleSettingsPage } from '../pages/settings/ScheduleSettingsPage.tsx';
import { SettingsPage } from '../pages/settings/SettingsPage.tsx';

/** The standalone routes and the workbench dialog use the same forms. */
export function SettingsContent({ section }: { section: string }) {
  switch (section) {
    case 'models':
      return <ModelSettingsPage />;
    case 'harness':
      return <HarnessSettingsPage />;
    case 'defaults':
      return <HarnessDefaultsPage scope="personal" />;
    case 'project-defaults':
      return <HarnessDefaultsPage scope="project" />;
    case 'skills':
      return <SkillSettingsPage />;
    case 'hooks':
      return <HookSettingsPage />;
    case 'mcp':
      return <McpSettingsPage />;
    case 'schedules':
      return <ScheduleSettingsPage />;
    case 'pull-requests':
      return <PullRequestBodySettingsPage />;
    case 'diagnostics':
      return <DiagnosticsSettingsPage />;
    case 'workspace':
    case 'shortcuts':
    case 'about':
      return <SettingsPage section={section} />;
    default:
      return <SettingsPage section="general" />;
  }
}

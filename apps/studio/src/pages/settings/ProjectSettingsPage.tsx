import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { HarnessDefaultRow } from '../../workbench/harness/HarnessDefaultRow.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { WorkFolderSection } from '../FilesViews.tsx';
import { PermissionDefaults } from './PermissionDefaults.tsx';
import { WorkspaceToolSettings } from './ProjectToolSettings.tsx';
import { PullRequestSettings } from './PullRequestSettings.tsx';
import { Schedules } from './ScheduleSettings.tsx';
import { SettingsLayout } from './SettingsPage.tsx';
import { SharedConfigSettings } from './SharedConfigSettings.tsx';
import { WorktreeReclaimSettings } from './WorktreeReclaimSettings.tsx';

export function ProjectSettingsPage() {
  const { projectId } = useSettingsNavigation();
  return (
    <SettingsLayout active="project">
      {projectId ? (
        <main className="settings-content">
          <ProjectGroups projectId={projectId} />
        </main>
      ) : null}
    </SettingsLayout>
  );
}

function ProjectGroups({ projectId }: { projectId: string }) {
  const { mode, harnesses } = useServices();
  const t = useTranslations('Harness');
  const target = useSettingsRowTarget();
  return (
    <>
      <WorkFolderSection projectId={projectId} />
      <WorkspaceToolSettings projectId={projectId} />
      {harnesses ? (
        <SettingsGroup {...target('default:project')} title={t('heading')}>
          <HarnessDefaultRow projectId={projectId} />
        </SettingsGroup>
      ) : null}
      {mode === 'server' ? (
        <div {...target('project-permissions')}>
          <PermissionDefaults projectId={projectId} />
        </div>
      ) : null}
      <div {...target('shared-config')} className="empty:hidden">
        <SharedConfigSettings projectId={projectId} />
      </div>
      <PullRequestSettings projectId={projectId} />
      <Schedules projectId={projectId} />
      <WorktreeReclaimSettings projectId={projectId} />
    </>
  );
}

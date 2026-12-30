import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { HarnessDefaultRow } from '../../workbench/harness/HarnessDefaultRow.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { WorkFolderSection } from '../FilesViews.tsx';
import { PermissionDefaults } from './PermissionDefaults.tsx';
import { ProjectInstructions } from './ProjectInstructions.tsx';
import { WorkspaceToolSettings } from './ProjectToolSettings.tsx';
import { PullRequestSettings } from './PullRequestSettings.tsx';
import { Schedules } from './ScheduleSettings.tsx';
import { SettingsLayout } from './SettingsPage.tsx';
import { SharedConfigSettings } from './SharedConfigSettings.tsx';
import { WorktreeReclaimSettings } from './WorktreeReclaimSettings.tsx';

function keepMatchVisible(content: HTMLElement | null) {
  if (!content || typeof ResizeObserver === 'undefined') return;
  let top: number | undefined;
  const observer = new ResizeObserver(() => {
    const row = content.querySelector<HTMLElement>('[data-settings-match]:focus');
    if (!row || row.offsetTop === top) return;
    top = row.offsetTop;
    row.scrollIntoView?.({ block: 'nearest' });
  });
  observer.observe(content);
  return () => observer.disconnect();
}

export function ProjectSettingsPage() {
  const { projectId, item } = useSettingsNavigation();
  return (
    <SettingsLayout active="project">
      {projectId ? (
        <main
          ref={item?.startsWith('row:') ? keepMatchVisible : undefined}
          className="settings-content"
        >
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
      {mode === 'server' ? (
        <div {...target('project-instructions')} className="empty:hidden">
          <ProjectInstructions key={projectId} projectId={projectId} />
        </div>
      ) : null}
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

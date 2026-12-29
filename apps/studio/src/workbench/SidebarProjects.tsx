import { ApiError } from '@corral/client';
import { DEFAULT_PROJECT_ID, type ProjectSummary } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  MenuItem,
} from '@corral/react/components';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { type DragEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { desktop } from '../desktop.tsx';
import { setCurrentProject } from '../projects.ts';
import { useServices } from '../services.tsx';
import { useFolderRefusal } from './folderRefusal.ts';
import { useProjectLifecycle } from './projectLifecycleData.ts';

export function useSidebarProjects(
  current: string,
  path: string,
  report: (error: string | null) => void,
  onRowAction: (projectId: string) => void,
) {
  const { mode } = useServices();
  const api = useProjectLifecycle();
  const t = useTranslations('Projects');
  const failureText = useFailureText();
  const folderRefusal = useFolderRefusal();
  const router = useRouter();
  const navigate = useNavigate();
  const [removal, setRemoval] = useState<ProjectSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function change(project: ProjectSummary, action: 'pin' | 'unpin' | 'remove') {
    if (busy) return;
    setBusy(true);
    setError(null);
    report(null);
    onRowAction(project.projectId);
    try {
      await api.change(project, action);
      if (action === 'remove') {
        setRemoval(null);
        if (current === project.projectId) setCurrentProject(DEFAULT_PROJECT_ID);
        if (path === '/projects/' + encodeURIComponent(project.projectId))
          await navigate({ to: '/projects' });
      }
      await router.invalidate();
    } catch (failure) {
      if (action === 'remove') setError(failureText(failure));
      else report(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  async function add(files: File[]) {
    if (busy || !desktop?.droppedFolderPath) return;
    setBusy(true);
    report(null);
    try {
      for (const file of files) {
        const folder = desktop.droppedFolderPath(file);
        if (!folder) {
          report(t('folderRefused.unreadable'));
          continue;
        }
        try {
          const projectId = await api.addFolder(file.name, folder);
          await navigate({ to: '/projects/$projectId', params: { projectId } });
        } catch (failure) {
          report(
            failure instanceof ApiError &&
              [
                'TARGET_NOT_FOUND',
                'SCHEMA_INVALID',
                'CAPABILITY_DENIED',
                'REVISION_CONFLICT',
              ].includes(failure.code)
              ? folderRefusal(failure)
              : failureText(failure),
          );
        }
      }
    } catch (failure) {
      report(failureText(failure));
    } finally {
      setBusy(false);
    }
  }
  const drop =
    mode === 'server' && desktop?.droppedFolderPath
      ? {
          'data-takes-files': '',
          onDragOver(event: DragEvent<HTMLElement>) {
            if (busy || !Array.from(event.dataTransfer.types).includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          },
          onDrop(event: DragEvent<HTMLElement>) {
            const folders = Array.from(event.dataTransfer.items).flatMap((item) => {
              if (item.kind !== 'file' || !item.webkitGetAsEntry?.()?.isDirectory) return [];
              const file = item.getAsFile();
              return file ? [file] : [];
            });
            if (!folders.length) return;
            event.preventDefault();
            event.stopPropagation();
            void add(folders);
          },
        }
      : {};
  return {
    drop,
    menu: (project: ProjectSummary | undefined) =>
      mode === 'server' && project ? (
        <>
          <MenuItem
            disabled={busy}
            onClick={() => void change(project, project.pinnedAt ? 'unpin' : 'pin')}
          >
            {t(project.pinnedAt ? 'unpinProject' : 'pinProject')}
          </MenuItem>
          {project.projectId !== DEFAULT_PROJECT_ID ? (
            <MenuItem
              disabled={busy}
              onClick={() => {
                report(null);
                setError(null);
                setRemoval(project);
              }}
            >
              {t('removeProject')}
            </MenuItem>
          ) : null}
        </>
      ) : null,
    confirmation: removal ? (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next && !busy) setRemoval(null);
        }}
      >
        <DialogContent showCloseButton={false} className="flex flex-col gap-4 p-6">
          <DialogTitle>{t('removeNamed', { name: removal.name })}</DialogTitle>
          <DialogDescription>{t('removeKeeps')}</DialogDescription>
          {error ? (
            <p role="alert" className="text-caption text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={() => setRemoval(null)}>
              {t('cancel')}
            </Button>
            <Button
              tone="destructive"
              disabled={busy}
              onClick={() => void change(removal, 'remove')}
            >
              {t('remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ) : null,
  };
}

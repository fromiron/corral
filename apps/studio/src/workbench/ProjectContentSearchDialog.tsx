import type { WorkspaceBindingView } from '@corral/client';
import type { TextRange } from '@corral/contracts';
import { Button, Dialog, DialogContent, DialogPanel, DialogTitle } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../commandRegistry.ts';
import { useServices } from '../services.tsx';
import { shortcutLabel } from '../shortcuts.ts';
import { ContentSearch } from './ContentSearch.tsx';
import { contentSearchTarget, usesSourceFolder } from './contentSearchTarget.ts';
import type { DocumentStore } from './documents/store.ts';
import type { SearchDocumentRequest } from './FilePanel.tsx';
import { readWorkspaceAgain } from './workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

interface Props {
  sessionId: string;
  projectId: string;
  binding: WorkspaceBindingView | null | undefined;
  bindingFailed: boolean;
  owner: DocumentStore | null;
  openDocument(request: SearchDocumentRequest, range?: TextRange): boolean;
  prepare(): void;
}

export function ProjectContentSearchDialog(props: Props) {
  const { workspaces } = useServices();
  const t = useTranslations('Shortcuts');
  const cmd = useTranslations('Commands');
  const opener = useRef<HTMLElement | null>(null);
  const navigated = useRef(false);
  const [open, setOpen] = useState(false);
  useRegisterCommands(
    'project-content-search',
    workspaces && props.owner
      ? [
          {
            id: 'search:project-contents',
            title: t('findProject'),
            group: cmd('groups.go'),
            shortcutId: 'search.contents',
            shortcut: shortcutLabel('search.contents'),
            run: () => {
              navigated.current = false;
              opener.current =
                document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setOpen(true);
            },
          },
        ]
      : [],
  );
  if (!open) return null;
  return (
    <Dialog open onOpenChange={setOpen}>
      <DialogContent
        aria-label={t('findProject')}
        className="max-w-2xl"
        finalFocus={() =>
          navigated.current
            ? false
            : opener.current?.isConnected
              ? opener.current
              : (document.querySelector<HTMLElement>('[data-composer-input]') ?? false)
        }
      >
        <DialogTitle className="sr-only">{t('findProject')}</DialogTitle>
        <DialogPanel>
          <SearchWorkingFolder
            {...props}
            close={() => {
              navigated.current = true;
              setOpen(false);
            }}
          />
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

function SearchWorkingFolder({
  sessionId,
  projectId,
  binding,
  bindingFailed,
  owner,
  openDocument,
  prepare,
  close,
}: Props & { close(): void }) {
  const { workspaces, workspaceId } = useServices();
  const t = useTranslations('ContentSearch');
  const files = useTranslations('Files');
  const place = useTranslations('Composer.workPlace');
  const [attempt, setAttempt] = useState(0);
  const read = useWorkspaceReading(['content-target', sessionId], attempt, () =>
    serverResult(workspaces?.worktree(sessionId)),
  );
  const copy = read.value;
  if (
    read.state === 'loading' ||
    (read.state === 'ready' && !copy && binding === undefined && !bindingFailed)
  )
    return <p role="status">{t('searching')}</p>;
  const sourceFailed =
    read.state === 'ready' &&
    !copy &&
    (bindingFailed || (binding?.missing && usesSourceFolder(sessionId, binding)));
  if (
    read.state === 'failed' ||
    copy?.missing ||
    sourceFailed ||
    !owner ||
    !workspaces ||
    !workspaceId
  )
    return (
      <div className="flex items-center gap-2">
        <p role="alert">{t(sourceFailed ? 'sourceUnreadable' : 'worktreeUnreadable')}</p>
        <Button
          variant="tertiary"
          onClick={() => (sourceFailed ? readWorkspaceAgain() : setAttempt((n) => n + 1))}
        >
          {files('retry')}
        </Button>
      </div>
    );
  const target = contentSearchTarget(workspaceId, projectId, sessionId, copy, binding);
  if (!target)
    return (
      <div className="flex flex-col items-start gap-2">
        <p>{t('needsCopyPreparation')}</p>
        <Button
          variant="tertiary"
          onClick={() => {
            close();
            prepare();
          }}
        >
          {t('prepareCopy')}
        </Button>
      </div>
    );
  return (
    <ContentSearch
      api={workspaces}
      edits={workspaces}
      owner={owner}
      sessionId={sessionId}
      target={target}
      targetLabel={place('kind' in target ? 'direct' : 'worktree')}
      onOpenDocument={(request, range) => {
        const opened = openDocument(request, range);
        if (opened) close();
        return opened;
      }}
    />
  );
}

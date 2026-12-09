import type { TextRange } from '@corral/contracts';
import { Button, Dialog, DialogContent, DialogPanel, DialogTitle } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../commandRegistry.ts';
import { useServices } from '../services.tsx';
import { shortcutLabel } from '../shortcuts.ts';
import { ContentSearch } from './ContentSearch.tsx';
import type { DocumentStore } from './documents/store.ts';
import type { OpenDocumentRequest } from './FilePanel.tsx';
import { useReading } from './reading.ts';
import { serverResult } from './workspaceReading.ts';

interface Props {
  sessionId: string;
  projectId: string;
  owner: DocumentStore | null;
  openDocument(request: OpenDocumentRequest, range?: TextRange): boolean;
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
          <SearchWorktree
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

function SearchWorktree({
  sessionId,
  projectId,
  owner,
  openDocument,
  prepare,
  close,
}: Props & { close(): void }) {
  const { workspaces, workspaceId } = useServices();
  const t = useTranslations('ContentSearch');
  const files = useTranslations('Files');
  const [attempt, setAttempt] = useState(0);
  const read = useReading(`content-target:${sessionId}`, String(attempt), () =>
    serverResult(workspaces?.worktree(sessionId)),
  );
  if (read.state === 'loading') return <p role="status">{t('searching')}</p>;
  if (read.state === 'failed' || read.value?.missing || !owner || !workspaces || !workspaceId)
    return (
      <div className="flex items-center gap-2">
        <p role="alert">{t('worktreeUnreadable')}</p>
        <Button variant="tertiary" onClick={() => setAttempt((n) => n + 1)}>
          {files('retry')}
        </Button>
      </div>
    );
  const copy = read.value;
  if (!copy || copy.removedAt)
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
      target={{
        hostId: workspaceId,
        projectId,
        sessionId,
        bindingId: copy.bindingId,
        copyGeneration: copy.copyGeneration,
      }}
      targetLabel={files('copyHeading')}
      onOpenDocument={(request, range) => {
        const opened = openDocument(request, range);
        if (opened) close();
        return opened;
      }}
    />
  );
}

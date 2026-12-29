import type { WorkSession } from '@corral/core';
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from '@corral/react/components';
import { Ellipsis } from '@corral/react/icons';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands, useRegisteredCommands } from '../../commandRegistry.ts';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { useChatDensityRow } from '../../workbench/ChatView.tsx';
import { OUTLINE_COMMAND } from '../../workbench/ConversationOutline.tsx';
import { RenameSessionDialog } from '../../workbench/RenameSessionDialog.tsx';
import { SessionDeletionDialog } from '../../workbench/SessionDeletionDialog.tsx';
import { useSessionArchive } from '../../workbench/sessionArchive.ts';
import { TopbarActions } from '../../workbench/TopbarSlot.tsx';
import { MeetingGitDialog } from './MeetingGit.tsx';

export function MeetingActions({
  session,
  activeRoundId,
  decisions,
  onDecisions,
  onParticipants,
}: {
  session: WorkSession;
  activeRoundId: string | null;
  decisions: ReactNode;
  onDecisions?: (() => void) | undefined;
  onParticipants(): void;
}) {
  const { repository, sessionDeletion, mode, workspaceId, workspaces } = useServices();
  const router = useRouter();
  const t = useTranslations('Sessions');
  const tm = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  const td = useTranslations('Desktop');
  const chatDensityRow = useChatDensityRow();
  const command = useTranslations('Commands');
  const outline = useRegisteredCommands().find((command) => command.id === OUTLINE_COMMAND);
  const [busy, setBusy] = useState(false);
  const [localError, setError] = useState('');
  const { archiving, setArchived, refusedSessionId } = useSessionArchive(
    (message) => setError(message ?? ''),
    () => JSON.stringify([session.sessionId, activeRoundId, session.archivedAt]),
  );
  const error = localError || (refusedSessionId === session.sessionId ? t('archiveActive') : '');
  const toggleArchive = () => setArchived(session.sessionId, !session.archivedAt);
  const [renaming, setRenaming] = useState<WorkSession | null>(null);
  const [deleting, setDeleting] = useState(false);
  const actions = useRef<HTMLButtonElement>(null);
  const [gitOpen, setGitOpen] = useState(false);
  const canReadGit = mode === 'server' && Boolean(workspaceId && workspaces);
  const openGit = () => setGitOpen(true);
  const togglePin = async () => {
    if (busy) return false;
    setBusy(true);
    setError('');
    try {
      const current = await repository.getSession(session.sessionId);
      if (!current) {
        setError(t('notFound'));
        return false;
      }
      const result = await repository.updateSession(session.sessionId, {
        pinned: !session.pinned,
        expectedRevision: current.revision,
      });
      if (!result.ok) {
        setError(result.message);
        return false;
      }
      projectsChanged();
      await router.invalidate();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const group = command('groups.session');
  useRegisterCommands('session', [
    {
      id: 'session:participants',
      title: tm('participants'),
      group,
      run: onParticipants,
    },
    ...(onDecisions
      ? [{ id: 'session:decisions', title: tb('title'), group, run: onDecisions }]
      : []),
    ...(canReadGit ? [{ id: 'session:git', title: tm('gitHistory'), group, run: openGit }] : []),
    {
      id: 'session:rename',
      title: command('rename'),
      group,
      slash: 'rename',
      disabled: busy,
      run: () => setRenaming(session),
    },
    {
      id: 'session:pin',
      title: command(session.pinned ? 'unpin' : 'pin'),
      group,
      slash: session.pinned ? 'unpin' : 'pin',
      disabled: busy,
      run: async () => {
        await togglePin();
      },
    },
    {
      id: 'session:archive',
      title: command(session.archivedAt ? 'restore' : 'archive'),
      group,
      slash: session.archivedAt ? 'restore' : 'archive',
      disabled: busy || archiving !== null,
      run: toggleArchive,
    },
    ...(sessionDeletion
      ? [
          {
            id: 'session:delete',
            title: command('deleteSession'),
            group,
            slash: 'delete',
            disabled: busy,
            run: () => setDeleting(true),
          },
        ]
      : []),
  ]);
  return (
    <TopbarActions>
      {error ? (
        <p role="alert" className="max-w-64 truncate text-caption text-destructive" title={error}>
          {error}
        </p>
      ) : null}
      {decisions}
      <Menu>
        <MenuTrigger
          render={
            <Button
              ref={actions}
              variant="ghost"
              size="icon-compact"
              aria-label={td('sessionActions', { title: session.title })}
            />
          }
        >
          <Ellipsis />
        </MenuTrigger>
        <MenuPopup align="end" className="min-w-52">
          {chatDensityRow()}
          {outline ? <MenuItem onClick={() => void outline.run()}>{outline.title}</MenuItem> : null}
          {onDecisions ? <MenuItem onClick={onDecisions}>{tb('title')}</MenuItem> : null}
          <MenuItem onClick={onParticipants}>{tm('participants')}</MenuItem>
          {canReadGit ? <MenuItem onClick={openGit}>{tm('gitHistory')}</MenuItem> : null}
          <MenuSeparator />
          <MenuItem disabled={busy} onClick={() => setRenaming(session)}>
            {td('rename')}
          </MenuItem>
          <MenuItem disabled={busy} onClick={() => void togglePin()}>
            {t(session.pinned ? 'unpin' : 'pin')}
          </MenuItem>
          <MenuItem disabled={busy || archiving !== null} onClick={() => void toggleArchive()}>
            {t(session.archivedAt ? 'restore' : 'archive')}
          </MenuItem>
          {sessionDeletion ? (
            <MenuItem disabled={busy} onClick={() => setDeleting(true)}>
              {t('delete')}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {canReadGit ? (
        <MeetingGitDialog
          sessionId={session.sessionId}
          projectId={session.projectId}
          open={gitOpen}
          onOpenChange={setGitOpen}
          finalFocus={actions}
        />
      ) : null}
      <RenameSessionDialog session={renaming} onClose={() => setRenaming(null)} />
      <SessionDeletionDialog
        open={deleting}
        sessionId={session.sessionId}
        projectId={session.projectId}
        onClose={() => setDeleting(false)}
        onDeleted={() => {
          setDeleting(false);
          projectsChanged();
          void router.invalidate();
          void router.navigate({
            to: '/projects/$projectId',
            params: { projectId: session.projectId },
          });
        }}
      />
    </TopbarActions>
  );
}

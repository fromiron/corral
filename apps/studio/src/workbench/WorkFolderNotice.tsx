import type { WorkspaceBindingView } from '@corral/client';
import { Button, cn, focusRing, Tooltip } from '@corral/react/components';
import { Folder, FolderOpen, FolderPen } from '@corral/react/icons';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { readFolderBinding, readWorkingCopy } from './folderReads.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

/** What the composer can say about this session's files. A failed lookup stays unknown. */
export type FolderAccess = 'unknown' | 'unlinked' | 'missing' | 'direct' | 'copy';

export interface FolderState {
  access: FolderAccess;
  bindingId?: string | null;
  setupRevision?: number | null;
  failed?: boolean;
  git: boolean;
  setup: { lastMs: number | null } | null;
}

export const UNKNOWN_FOLDER: FolderState = { access: 'unknown', git: false, setup: null };

export function useFolderAccess(
  sessionId: string,
  projectId: string,
  revision: string,
): FolderState {
  const { workspaces, mode, workspaceId } = useServices();
  const of = `${mode}\n${workspaceId}\n${projectId}\n${sessionId}`;
  const [read, setRead] = useState<{ of: string; state: FolderState } | null>(null);
  useEffect(() => {
    void revision;
    let current = true;
    let request = 0;
    if (mode !== 'server' || !workspaces) return;
    const settle = (access: FolderAccess, binding?: WorkspaceBindingView | null) =>
      setRead({
        of,
        state: {
          access,
          git: binding?.isGit ?? false,
          bindingId: binding?.bindingId ?? null,
          setupRevision: binding?.setupRevision ?? null,
          ...(access === 'unknown' ? { failed: true } : {}),
          setup: binding?.setupCommand ? { lastMs: binding.lastSetupMs ?? null } : null,
        },
      });
    const refresh = async (event?: Event) => {
      const version = ++request;
      try {
        const [binding, copy] = await Promise.all([
          readFolderBinding(workspaces, projectId, event),
          readWorkingCopy(workspaces, sessionId, event),
        ]);
        if (!current || request !== version) return;
        const usable = Boolean(copy && !copy.missing && !copy.removedAt);
        if (usable) settle('copy', binding);
        else if (!binding) settle('unlinked');
        else if (binding.missing) settle('missing', binding);
        else settle('direct', binding);
      } catch {
        if (current && request === version) settle('unknown');
      }
    };
    void refresh();
    window.addEventListener(WORKSPACE_CHANGED, refresh);
    return () => {
      current = false;
      window.removeEventListener(WORKSPACE_CHANGED, refresh);
    };
  }, [workspaces, mode, of, sessionId, projectId, revision]);
  return read?.of === of ? read.state : UNKNOWN_FOLDER;
}

/**
 * One composer mark: whether the agent can read and change files, and the one next step. Every
 * state is one icon of one size in one place (workbench.md); its sentence is the icon's name and
 * tooltip, so the tool line never cuts it.
 */
export function FolderAccessNotice({
  access,
  onAction,
}: {
  access: FolderAccess;
  onAction?: () => void;
}) {
  const t = useTranslations('Sessions');
  const tf = useTranslations('Files');
  const place = useTranslations('Composer.workPlace');
  if (access === 'unknown') return null;
  // A usable folder has no next step: a mark, not a button, still reached by keyboard so its
  // tooltip can be read.
  if (access === 'copy' || access === 'direct') {
    const sentence = t(access === 'copy' ? 'agentCopy' : 'agentDirect');
    const Glyph = access === 'copy' ? FolderPen : Folder;
    return (
      <Tooltip content={sentence}>
        <span
          data-testid="folder-access"
          data-access={access}
          role="img"
          aria-label={sentence}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the tooltip's trigger must be reachable by keyboard.
          tabIndex={0}
          className={cn(
            'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-muted-foreground [&_svg]:size-3.5',
            focusRing,
          )}
        >
          <Glyph aria-hidden="true" />
          <span aria-hidden="true" className="whitespace-nowrap">
            {place(access === 'copy' ? 'worktree' : 'direct')}
          </span>
        </span>
      </Tooltip>
    );
  }
  const fact = access === 'missing' ? 'agentFolderMissing' : 'agentNoFiles';
  const next = access === 'missing' ? t('checkFolder') : tf('makeCopyThere');
  // The fact is a sentence with its own full stop; the next step becomes one.
  const name = `${t(fact)} ${next}.`;
  return (
    <Tooltip content={name}>
      <Button
        data-testid="working-copy-chip"
        variant="ghost"
        size="compact"
        aria-label={name}
        onClick={onAction}
        className="shrink-0"
      >
        <FolderOpen aria-hidden="true" />
        {next}
      </Button>
    </Tooltip>
  );
}

import { ApiError, type WorkspaceBindingView, type WorktreeView } from '@corral/client';

import {
  Button,
  EmptyView,
  type EmptyViewAction,
  fontWeights,
  Input,
  TermHint,
  Textarea,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { EXAMPLE_FOLDER_PATH } from '../demo/examples.ts';
import { desktop } from '../desktop.tsx';
import { useServices } from '../services.tsx';
import { shortHash } from '../workbench/automation.ts';
import { CopyRemovalDialog } from '../workbench/CopyRemovalDialog.tsx';
import { useCheckCandidates } from '../workbench/checkCandidates.ts';
import { useWorktreeCleanupReceipts } from '../workbench/cleanupData.ts';
import { readFolderBinding } from '../workbench/folderReads.ts';
import { useFolderRefusal } from '../workbench/folderRefusal.ts';
import { GitBranchPicker } from '../workbench/GitBranchPicker.tsx';
import {
  createFromBranch,
  INCLUDE_CHANGES,
  unavailableBase,
  worktreeFailure,
} from '../workbench/gitBrowseData.ts';
import { useSettingsNavigation } from '../workbench/navigation.ts';
import { SettingsGroup } from '../workbench/SettingsGroup.tsx';
import { useSettingsForm, useSettingsTask } from '../workbench/SettingsLifecycle.tsx';
import { useSettingsRowTarget } from '../workbench/settingsRowTarget.ts';
import {
  readSharedConfigAgain,
  readWorkspaceAgain,
  WORKSPACE_CHANGED,
} from '../workbench/workspaceEvents.ts';
import { ChecksEditor } from './ChecksEditor.tsx';

// Work folders and working copies in Studio, on the local server or the demo's
// in-memory example folder.

export { WORKSPACE_CHANGED };

/**
 * The project's linked folder: undefined while it is read, null when there is none. An answer
 * counts only for the project it was asked for and only if no later read started, so switching
 * projects never shows the previous project's folder.
 */
export function useBinding(projectId: string | null) {
  const { workspaces } = useServices();
  const [read, setRead] = useState<{
    projectId: string | null;
    binding: WorkspaceBindingView | null | undefined;
    failed: string | null;
  } | null>(null);
  const latest = useRef(0);
  const pending = useRef<Promise<void> | null>(null);
  const reload = useCallback(
    async (event?: Event) => {
      const request = ++latest.current;
      let binding: WorkspaceBindingView | null | undefined = null;
      let failed: string | null = null;
      if (workspaces && projectId) {
        try {
          binding = await readFolderBinding(workspaces, projectId, event);
        } catch (cause) {
          binding = undefined;
          failed = cause instanceof Error ? cause.message : String(cause);
        }
      }
      if (request === latest.current) setRead({ projectId, binding, failed });
    },
    [workspaces, projectId],
  );
  useEffect(() => {
    // Linking, unlinking or trusting elsewhere (settings overlay) changes what this shows.
    const changed = (event?: Event) => {
      pending.current = reload(event);
    };
    changed();
    window.addEventListener(WORKSPACE_CHANGED, changed);
    return () => {
      window.removeEventListener(WORKSPACE_CHANGED, changed);
      latest.current += 1;
    };
  }, [reload]);
  const current = read && read.projectId === projectId ? read : null;
  const refreshWorkspace = async () => {
    readWorkspaceAgain();
    await pending.current;
  };
  return { binding: current?.binding, failed: current?.failed ?? null, refreshWorkspace };
}

/** The project's linked folder and its checks (project page). */
export function WorkFolderSection({ projectId }: { projectId: string }) {
  const t = useTranslations('Files');
  const { workspaces, mode } = useServices();
  const { binding, failed, refreshWorkspace } = useBinding(projectId);
  const [path, setPath] = useState(mode === 'browser' ? 'demo://example-repo' : '');
  const [checks, setChecks] = useState<{ draft: string; binding: WorkspaceBindingView } | null>(
    null,
  );
  const [conflicted, setConflicted] = useState(false);
  const candidates = useCheckCandidates(projectId, binding);
  const [setup, setSetup] = useState<{ draft: string; bindingId: string; revision: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const target = useSettingsRowTarget();
  const runSettingsTask = useSettingsTask(`work-folder:${projectId}`);
  const folderRefusal = useFolderRefusal();
  useSettingsForm({
    dirty: (mode === 'server' && !binding && Boolean(path)) || checks !== null || setup !== null,
    pending,
  });
  if (!workspaces) return null;
  if (failed)
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="m-0 text-body text-destructive">
          {t('folderReadFailed', { message: failed })}
        </p>
        <Button variant="tertiary" onClick={readWorkspaceAgain}>
          {t('retry')}
        </Button>
      </div>
    );
  if (binding === undefined) return null;
  const explained = (failure: unknown) =>
    t('failed', { message: failure instanceof Error ? failure.message : String(failure) });
  const act = async (
    work: () => Promise<unknown>,
    explain: (failure: unknown) => string | null | Promise<null> = explained,
  ) => {
    setPending(true);
    setError(null);
    try {
      await runSettingsTask(work);
      await refreshWorkspace();
    } catch (failure) {
      setError(await explain(failure));
    } finally {
      setPending(false);
    }
  };
  const link = (event: FormEvent) => {
    event.preventDefault();
    void act(() => workspaces.bind(projectId, path.trim()), folderRefusal);
  };
  const choosePath = (value: string) => {
    setPath(value);
    setError(null);
  };

  return (
    <fieldset disabled={pending} className="flex min-w-0 flex-col gap-6">
      {mode === 'browser' ? (
        <p className="text-body text-warning">{t('demoFolder', { folder: EXAMPLE_FOLDER_PATH })}</p>
      ) : null}
      {!binding ? (
        <SettingsGroup {...target('folder')} title={t('folder')}>
          <form onSubmit={link} className="settings-row">
            <div className="min-w-0">
              {path && mode !== 'browser' ? (
                <p className="truncate" title={path}>
                  {path}
                </p>
              ) : null}
              {/* What linking grants, beside the action that grants it. */}
              <p>{t('linkObservesOnly')}</p>
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
              {mode === 'server' && !desktop ? (
                <Input
                  value={path}
                  onChange={(e) => choosePath(e.target.value)}
                  spellCheck={false}
                  aria-label={t('pathLabel')}
                  className="font-mono sm:w-80"
                />
              ) : null}
              <div className="flex gap-2">
                {mode === 'browser' ? (
                  <Button variant="tertiary" type="submit">
                    {t('linkExample')}
                  </Button>
                ) : desktop ? (
                  <>
                    <Button
                      variant="tertiary"
                      type="button"
                      onClick={() => {
                        if (!desktop) return;
                        void desktop.pickFolder().then((folder) => {
                          if (folder) choosePath(folder);
                        });
                      }}
                    >
                      {t('chooseFolder')}
                    </Button>
                    <Button variant="tertiary" type="submit" disabled={!path.trim()}>
                      {t('link')}
                    </Button>
                  </>
                ) : (
                  <Button variant="tertiary" type="submit" disabled={!path.trim()}>
                    {t('link')}
                  </Button>
                )}
              </div>
            </div>
          </form>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup {...target('folder')} title={t('folder')}>
            <div className="settings-row">
              <div className="min-w-0 wrap-anywhere">
                <h3 title={binding.path}>{binding.path}</h3>
                {binding.missing ? (
                  <p role="alert" className="text-destructive">
                    {t('folderMissing', { path: binding.path })}
                  </p>
                ) : null}
                {binding.isGit && binding.status ? (
                  <p>
                    {t('gitStatus', {
                      branch: binding.status.branch ?? '—',
                      head: binding.status.head ?? '—',
                      changed: binding.status.changed,
                    })}
                  </p>
                ) : null}
                {!binding.isGit ? <p className="text-warning">{t('notGit')}</p> : null}
              </div>
              <Button
                variant="tertiary"
                type="button"
                onClick={() => void act(() => workspaces.unbind(projectId))}
              >
                {t('unlink')}
              </Button>
            </div>
          </SettingsGroup>
          <ChecksEditor
            key={checks?.binding.bindingId ?? binding.bindingId}
            checksRevision={binding.checksRevision}
            projectId={projectId}
            bindingId={binding.bindingId}
            candidates={candidates}
            conflict={checks && conflicted ? binding.verifyCommands : null}
            onKeep={() => {
              setChecks((current) => current && { ...current, binding });
              setConflicted(false);
            }}
            onDiscard={() => {
              setChecks(null);
              setConflicted(false);
            }}
            saved={(checks?.binding ?? binding).verifyCommands}
            draft={checks?.draft ?? null}
            pending={pending}
            preparable={mode === 'server'}
            onChange={(draft) =>
              setChecks((current) => ({ draft, binding: current?.binding ?? binding }))
            }
            onSave={(verifyCommands) =>
              void act(
                async () => {
                  if (!checks) return;
                  await workspaces.configure(projectId, {
                    verifyCommands,
                    expectedChecksRevision: checks.binding.checksRevision,
                    expectedBindingId: checks.binding.bindingId,
                  });
                  readSharedConfigAgain();
                  setChecks((current) => (current === checks ? null : current));
                },
                (failure) =>
                  failure instanceof ApiError && failure.code === 'REVISION_CONFLICT'
                    ? refreshWorkspace().then(() => {
                        setConflicted(true);
                        return null;
                      })
                    : explained(failure),
              )
            }
          />
          {mode === 'server' ? (
            <SettingsGroup
              title={t('setupHeading')}
              bare
              aside={
                <Button
                  variant="tertiary"
                  type="button"
                  disabled={setup === null}
                  onClick={() =>
                    void act(async () => {
                      if (!setup) return;
                      await workspaces.configure(projectId, {
                        setupCommand: setup.draft.trim() ? setup.draft : null,
                        setupRevision: setup.revision,
                        expectedBindingId: setup.bindingId,
                      });
                      setSetup((current) => (current === setup ? null : current));
                    })
                  }
                >
                  {t('saveSetup')}
                </Button>
              }
            >
              <Textarea
                rows={3}
                value={setup?.draft ?? binding.setupCommand ?? ''}
                placeholder={
                  'npm ci --prefer-offline\ncp "$CORRAL_SOURCE_DIR/settings.example.json" settings.local.json'
                }
                onChange={(e) =>
                  setSetup((current) => ({
                    draft: e.target.value,
                    bindingId: current?.bindingId ?? binding.bindingId,
                    revision: current?.revision ?? binding.setupRevision,
                  }))
                }
                spellCheck={false}
                aria-label={t('setupHeading')}
                className="font-mono"
              />
              <p className="m-0 text-caption text-muted-foreground">{t('setupCache')}</p>
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    ['pnpm install', 'pnpm install --frozen-lockfile --prefer-offline'],
                    ['uv sync', 'uv sync --frozen'],
                  ] as const
                ).map(([name, command]) => (
                  <Button
                    key={name}
                    type="button"
                    variant="tertiary"
                    disabled={
                      pending ||
                      (setup?.draft ?? binding.setupCommand ?? '').split(/\r?\n/).includes(command)
                    }
                    onClick={() =>
                      setSetup((current) => ({
                        draft: [(current?.draft ?? binding.setupCommand ?? '').trimEnd(), command]
                          .filter(Boolean)
                          .join('\n'),
                        bindingId: current?.bindingId ?? binding.bindingId,
                        revision: current?.revision ?? binding.setupRevision,
                      }))
                    }
                  >
                    {t('addSetupCommand', { command: name })}
                  </Button>
                ))}
              </div>
            </SettingsGroup>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function RemovedWorktreeView({
  projectId,
  sessionId,
  view,
}: {
  projectId: string;
  sessionId: string;
  view: Parameters<typeof EmptyView>[0];
}) {
  const t = useTranslations('WorktreeCleanup');
  const history = useWorktreeCleanupReceipts(projectId, 0, sessionId);
  const receipt = history.value?.[0];
  const title =
    receipt?.projectId === projectId &&
    receipt.sessionId === sessionId &&
    receipt.trigger === 'automatic' &&
    receipt.outcome === 'removed' &&
    receipt.rule &&
    receipt.rule !== 'candidate'
      ? t('automaticRemoval', { rule: t(`rule.${receipt.rule}`) })
      : view.title;
  return <EmptyView {...view} title={title} />;
}

/** The session's working copy: make one, open the review, or remove it (session page). */
export function WorkingCopyPanel({
  sessionId,
  projectId,
  reviewVariant = 'primary',
}: {
  sessionId: string;
  projectId: string;
  reviewVariant?: 'primary' | 'tertiary';
}) {
  const t = useTranslations('Files');
  const tc = useTranslations('Commands');
  const tg = useTranslations('Git');
  const { workspaces, mode } = useServices();
  const folder = useBinding(projectId);
  const { binding } = folder;
  const navigation = useSettingsNavigation();
  const [worktree, setWorktree] = useState<WorktreeView | null | undefined>(undefined);
  const [copyFailed, setCopyFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedBase, setSelectedBase] = useState({ sessionId, ref: '' });
  const baseRef = selectedBase.sessionId === sessionId ? selectedBase.ref : '';
  const [removing, setRemoving] = useState(false);
  const reload = useCallback(async () => {
    if (!workspaces) return setWorktree(null);
    try {
      setWorktree(await workspaces.worktree(sessionId));
      setCopyFailed(null);
    } catch (cause) {
      setWorktree(undefined);
      setCopyFailed(cause instanceof Error ? cause.message : String(cause));
    }
  }, [workspaces, sessionId]);
  useEffect(() => {
    void reload();
    const changed = () => void reload();
    window.addEventListener(WORKSPACE_CHANGED, changed);
    window.addEventListener('focus', changed);
    return () => {
      window.removeEventListener(WORKSPACE_CHANGED, changed);
      window.removeEventListener('focus', changed);
    };
  }, [reload]);
  if (!workspaces) return null;
  const readFailed = copyFailed
    ? t('copyReadFailed', { message: copyFailed })
    : !worktree && folder.failed
      ? t('folderReadFailed', { message: folder.failed })
      : null;
  if (readFailed)
    return (
      <section aria-label={t('copyHeading')} className="flex flex-col items-start gap-2">
        <p role="alert" className="m-0 text-body text-destructive">
          {readFailed}
        </p>
        <Button variant="tertiary" onClick={readWorkspaceAgain}>
          {t('retry')}
        </Button>
      </section>
    );
  if (worktree === undefined || (!worktree && binding === undefined)) return null;
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      // The header and panels showing the copy follow it.
      window.dispatchEvent(new Event(WORKSPACE_CHANGED));
    } catch (failure) {
      const sourceFailure = worktreeFailure(failure);
      setError(
        !worktree && sourceFailure
          ? tg(`sourceFailure.${sourceFailure}`)
          : !worktree && unavailableBase(baseRef, failure)
            ? tg('baseMissing')
            : t('failed', {
                message: failure instanceof Error ? failure.message : String(failure),
              }),
      );
    } finally {
      setBusy(false);
    }
  };
  // Without a copy this is an empty view with its one next step: link the folder or make the
  // copy.
  if (!worktree) {
    const folderSettings = <Link {...navigation.link('project', projectId)} />;
    const left = binding?.status?.changed ?? 0;
    const next: { text?: string; action: EmptyViewAction } = !binding
      ? { text: t('noFolder'), action: { label: t('openFolderSettings'), render: folderSettings } }
      : !binding.isGit
        ? { text: t('notGitCopy'), action: { label: tc('makeCopy'), disabled: true } }
        : {
            ...(baseRef === INCLUDE_CHANGES
              ? { text: t('includeHint') }
              : left > 0
                ? { text: t('createHint', { changed: left }) }
                : {}),
            action: {
              label: baseRef
                ? tc('makeCopy')
                : t('create', { head: binding.status?.head ?? 'HEAD' }),
              before: (
                <GitBranchPicker
                  key={sessionId}
                  scope={{ kind: 'project', id: projectId }}
                  value={baseRef}
                  onChange={(ref) => {
                    setSelectedBase({ sessionId, ref });
                    setError(null);
                  }}
                  original
                  disabled={busy}
                />
              ),
              disabled: busy,
              onClick: () => void act(() => createFromBranch(workspaces, sessionId, baseRef)),
            },
          };
    const view = {
      title: t('noCopyTitle'),
      titleAction: <TermHint term="paddock" firstLine />,
      ...next,
    };
    return (
      <section aria-label={t('copyHeading')} className="flex flex-col gap-2">
        {/* The pane's one place for the Worktree term (glossary.md): after the empty title. */}
        {mode === 'server' ? (
          <RemovedWorktreeView projectId={projectId} sessionId={sessionId} view={view} />
        ) : (
          <EmptyView {...view} />
        )}
        {error ? (
          <p role="alert" className="m-0 text-center text-caption text-destructive">
            {error}
          </p>
        ) : null}
      </section>
    );
  }
  return (
    <section
      aria-labelledby="copy-heading"
      className="flex flex-col gap-2 fill-group p-3 text-body"
    >
      {/* The pane's one place for the Worktree term (glossary.md): after its title. */}
      <div className="flex items-center gap-1">
        <h3
          id="copy-heading"
          className="text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t('copyHeading')}
        </h3>
        <TermHint term="paddock" />
      </div>
      {worktree?.missing ? (
        <p role="alert" className="text-caption text-destructive">
          {t('copyMissing')}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-muted-foreground">
          {t('ready', { commit: shortHash(worktree.baseCommit) })}
        </span>
        <Button
          variant={reviewVariant}
          render={<Link to="/sessions/$sessionId/review" params={{ sessionId }} />}
        >
          {t('review')}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy} onClick={() => setRemoving(true)}>
          {t('remove')}
        </Button>
        <CopyRemovalDialog
          open={removing}
          sessionId={sessionId}
          projectId={projectId}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            void act(async () => {});
          }}
        />
      </div>
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

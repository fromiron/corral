import { ApiError, type CopyRemovalPlan, type SessionDeletionSummary } from '@corral/client';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@corral/react/components';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName } from '../projects.ts';
import { useServices } from '../services.tsx';
import { documentStore } from './documents/store.ts';
import { useSettingsNavigation } from './navigation.ts';
import { hasDraftContent, readComposerDraft, serializeComposerDraft } from './sessionDraft.ts';
import { clearDeletedSessionLocal, sessionHandoffDraftCount } from './sessionLocal.ts';

type Seen = {
  summary: SessionDeletionSummary;
  unsaved: string[];
  recoveries: string[];
  composerDraft: string | null;
  attachments: number;
  handoffDrafts: number;
};

/**
 * Deleting a session lists what would be lost, then removes only that session.
 * Unfinished runs are stopped through the existing cancel command first. A working copy uses the
 * same generation check as removing the copy on its own. A confirmed delete that finds the
 * session already gone is done.
 */
export function SessionDeletionDialog({
  open,
  sessionId,
  projectId,
  onClose,
  onDeleted,
}: {
  open: boolean;
  sessionId: string;
  projectId: string;
  onClose(): void;
  onDeleted(): void;
}) {
  const t = useTranslations('Sessions');
  const files = useTranslations('Files');
  const projects = useTranslations('Projects');
  const project = useSettingsNavigation().projects.find((row) => row.projectId === projectId);
  const { sessionDeletion, workspaces, workspaceId, transport, promptStash } = useServices();
  const [preview, setSeen] = useState<Seen | null>(null);
  const seen = preview?.summary.sessionId === sessionId ? preview : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || !sessionDeletion) return;
    let live = true;
    setSeen(null);
    setError(null);
    void load(sessionDeletion, workspaces, workspaceId, sessionId, projectId)
      .then((next) => {
        if (live) setSeen(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      });
    return () => {
      live = false;
    };
  }, [open, sessionDeletion, workspaces, workspaceId, sessionId, projectId]);
  if (!sessionDeletion) return null;
  const summary = seen?.summary;
  const plan = summary?.workingCopy;
  const held = Boolean(plan?.owners.length);
  const unfinished = summary?.unfinishedRunIds.length ?? 0;
  const finish = async () => {
    try {
      if (workspaces) await documentStore(workspaces).forgetSession(sessionId);
    } catch {
      // The session is already gone. This browser still drops what it can.
    }
    clearDeletedSessionLocal({ sessionId, projectId }, workspaceId, promptStash);
    onDeleted();
  };
  const stop = async () => {
    if (!seen) return;
    setBusy(true);
    setError(null);
    try {
      for (const runId of seen.summary.unfinishedRunIds) {
        await transport.sendCommand({
          schemaVersion: '0.1',
          commandId: `cmd_${crypto.randomUUID()}`,
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'User cancelled the run' },
        });
      }
      setSeen(await load(sessionDeletion, workspaces, workspaceId, sessionId, projectId));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!seen || seen.summary.workingCopy?.lossConfirmation === null) return;
    const current = draftLosses(sessionId);
    if (current.composerDraft !== seen.composerDraft) {
      setSeen({ ...seen, ...current });
      setError(t('deleteDraftChanged'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await sessionDeletion.delete(sessionId, {
        expectedRevision: seen.summary.revision,
        ...(seen.summary.workingCopy
          ? {
              copyGeneration: seen.summary.workingCopy.copyGeneration,
              lossConfirmation: seen.summary.workingCopy.lossConfirmation,
            }
          : {}),
      });
      await finish();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) {
        await finish();
        return;
      }
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="flex flex-col gap-4 p-6">
        <DialogTitle>
          {t('deleteTitle')}
          {summary ? (
            <span className="mt-1 block text-body wrap-anywhere">
              <bdi>{projectName(project ?? { projectId, name: '' }, projects('defaultName'))}</bdi>
              {' · '}
              <bdi>{summary.title || t('new')}</bdi>
            </span>
          ) : null}
        </DialogTitle>
        <DialogDescription>{t('deleteExplain')}</DialogDescription>
        {!seen && !error ? <p role="status">{t('deleteLoading')}</p> : null}
        {seen && summary ? (
          <ul className="flex flex-col gap-1.5 text-body" data-testid="session-deletion">
            <li>{t('deleteRuns', { count: summary.runs })}</li>
            <li>{t('deleteMessages', { count: summary.messages })}</li>
            <li>{t('deleteMedia', { count: summary.generatedMedia })}</li>
            {summary.inputImages ? (
              <li>{t('deleteInputImages', { count: summary.inputImages })}</li>
            ) : null}
            <li>{t('deleteHandoffs', { count: summary.handoffs.length })}</li>
            {summary.checkpoints ? (
              <li>{t('deleteCheckpoints', { count: summary.checkpoints })}</li>
            ) : null}
            {summary.reviewDecisions + summary.reviewComments ? (
              <li>
                {t('deleteReviews', { count: summary.reviewDecisions + summary.reviewComments })}
              </li>
            ) : null}
            {summary.verifications ? (
              <li>{t('deleteChecks', { count: summary.verifications })}</li>
            ) : null}
            {summary.revertibleIntegrations ? (
              <li className="text-warning">
                {t('deleteApplied', { count: summary.revertibleIntegrations })}
              </li>
            ) : null}
            {summary.sourceCheckpoints ? (
              <li className="text-warning">
                {t('deleteSourceCheckpoints', { count: summary.sourceCheckpoints })}
              </li>
            ) : null}
            {unfinished ? (
              <li className="text-destructive">{t('deleteUnfinished', { count: unfinished })}</li>
            ) : null}
            {plan ? <CopyLosses plan={plan} files={files} /> : null}
            {seen.unsaved.length ? (
              <li className="text-warning">
                {files('removalUnsaved', { count: seen.unsaved.length })}
                <span className="block font-mono text-caption">{seen.unsaved.join(', ')}</span>
              </li>
            ) : null}
            {seen.recoveries.length ? (
              <li className="text-warning">
                {files('removalRecovery', { count: seen.recoveries.length })}
                <span className="block font-mono text-caption">{seen.recoveries.join(', ')}</span>
              </li>
            ) : null}
            {seen.composerDraft ? (
              <li className="text-warning">
                {t('deleteDraft')}
                {seen.attachments
                  ? ` · ${t('queueAttachments', { count: seen.attachments })}`
                  : null}
              </li>
            ) : null}
            {seen.handoffDrafts ? (
              <li className="text-warning">
                {t('deleteHandoffDraft', { count: seen.handoffDrafts })}
              </li>
            ) : null}
          </ul>
        ) : null}
        {error ? (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('deleteKeep')}
          </Button>
          {unfinished ? (
            <Button variant="tertiary" disabled={busy} onClick={() => void stop()}>
              {t('deleteStop')}
            </Button>
          ) : null}
          <Button
            variant="primary"
            tone="destructive"
            disabled={busy || !seen || held || unfinished > 0 || plan?.lossConfirmation === null}
            onKeyDown={(event) => {
              if (event.repeat && (event.key === 'Enter' || event.key === ' '))
                event.preventDefault();
            }}
            onClick={() => void remove()}
          >
            {t('deleteConfirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CopyLosses({
  plan,
  files,
}: {
  plan: CopyRemovalPlan;
  files: ReturnType<typeof useTranslations<'Files'>>;
}) {
  const git = plan.git;
  const owner = (entry: CopyRemovalPlan['owners'][number]) =>
    entry.kind === 'run'
      ? files('removalOwner.run')
      : entry.operation === 'task' || entry.operation === 'terminal'
        ? files(`removalOwner.${entry.operation}`)
        : files('removalOwner.other');
  return (
    <>
      {plan.owners.length ? (
        <li className="text-destructive">
          {files('removalHeld', { what: [...new Set(plan.owners.map(owner))].join(', ') })}
        </li>
      ) : null}
      {plan.lossConfirmation === null ? (
        <li className="text-warning">{files('removalUnavailable')}</li>
      ) : git === null ? (
        <li className="text-warning">{files('removalGitUnknown')}</li>
      ) : git.staged + git.unstaged + git.untracked + git.unmerged > 0 ? (
        <li className="text-warning">
          {files('removalGit', {
            staged: git.staged,
            unstaged: git.unstaged,
            untracked: git.untracked,
          })}
          {git.unmerged ? ` · ${files('removalUnmerged', { count: git.unmerged })}` : ''}
        </li>
      ) : null}
      {plan.draftComments ? (
        <li className="text-warning">{files('removalComments', { count: plan.draftComments })}</li>
      ) : null}
      {plan.uncertainWrites ? (
        <li className="text-warning">
          {files('removalUncertain', { count: plan.uncertainWrites })}
        </li>
      ) : null}
    </>
  );
}

function draftLosses(sessionId: string) {
  const draft = readComposerDraft(sessionId);
  return {
    composerDraft: hasDraftContent(draft) ? serializeComposerDraft(draft) : null,
    attachments: (draft.attachments?.length ?? 0) + (draft.images?.length ?? 0),
  };
}

async function load(
  sessionDeletion: NonNullable<ReturnType<typeof useServices>['sessionDeletion']>,
  workspaces: ReturnType<typeof useServices>['workspaces'],
  workspaceId: string | undefined,
  sessionId: string,
  projectId: string,
): Promise<Seen> {
  const summary = await sessionDeletion.preview(sessionId);
  const owner = workspaces ? documentStore(workspaces) : null;
  const unsaved = owner
    ? Object.values(owner.getState().documents)
        .filter(
          (entry) =>
            entry.target.sessionId === sessionId &&
            (entry.dirty || entry.saving || entry.pendingSave),
        )
        .map((entry) => entry.path)
    : [];
  const recoveries =
    owner && workspaceId
      ? (await owner.sessionRecoveries({ hostId: workspaceId, projectId, sessionId })).map(
          (draft) => draft.path,
        )
      : [];
  return {
    summary,
    unsaved,
    recoveries,
    ...draftLosses(sessionId),
    handoffDrafts: sessionHandoffDraftCount(sessionId),
  };
}

import { ApiError, WorktreeCleanupApi } from '@corral/client';
import type {
  WorktreeCandidate,
  WorktreeCleanupReason,
  WorktreeCleanupReceipt,
} from '@corral/contracts';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  EmptyView,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { useWorktreeCandidates, useWorktreeCleanupReceipts } from '../../workbench/cleanupData.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { useWorkspaceReading } from '../../workbench/workspaceReading.ts';

const DIRTY_COUNTS = ['staged', 'unstaged', 'untracked', 'unmerged'] as const;
function Reasons({ reasons }: { reasons: WorktreeCleanupReason[] }) {
  const t = useTranslations('WorktreeReclaim');
  const cleanup = useTranslations('WorktreeCleanup');
  if (!reasons.length) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-caption text-muted-foreground">
      {reasons.map((reason) => {
        let label: string;
        switch (reason.kind) {
          case 'not_due':
          case 'not_settled':
          case 'not_merged':
          case 'new_commits':
          case 'rule_disabled':
          case 'rule_changed':
          case 'remove_failed':
            label = cleanup(`reason.${reason.kind}`);
            break;
          case 'dirty':
            label = [
              t('reason.dirty'),
              ...DIRTY_COUNTS.filter((key) => reason[key] > 0).map((key) =>
                t(`dirtyCount.${key}`, { count: reason[key] }),
              ),
            ].join(' · ');
            break;
          default:
            label = t(`reason.${reason.kind}`, reason);
        }
        return (
          <li
            key={
              'ownerId' in reason
                ? `${reason.kind}/${reason.ownerKind}/${reason.ownerId}`
                : reason.kind
            }
          >
            {label}
          </li>
        );
      })}
    </ul>
  );
}

function History({ projectId, version }: { projectId: string; version: number }) {
  const t = useTranslations('WorktreeCleanup');
  const format = useFormatter();
  const { repository } = useServices();
  const history = useWorktreeCleanupReceipts(projectId, version);
  const names = useWorkspaceReading(
    ['worktree-history-titles', projectId],
    version,
    async () => {
      const sessions = await repository.listSessions(projectId);
      return new Map(sessions.map((s) => [s.sessionId, s.title]));
    },
    () => false,
  );
  if (history.state === 'failed')
    return (
      <p role="alert" className="text-body text-danger">
        {t('readHistoryFailed')}
      </p>
    );
  if (!history.value) return <p role="status">{t('loading')}</p>;
  if (!history.value.length) return <EmptyView title={t('noHistory')} />;
  return (
    <ul className="divide-y divide-border">
      {history.value.map((receipt) => {
        const title = names.value?.get(receipt.sessionId);
        return (
          <li key={receipt.commandId} className="flex min-w-0 flex-col gap-1 py-2">
            <div className="flex flex-wrap items-center gap-2">
              {title ? (
                <Link
                  className="break-words text-body underline"
                  to="/sessions/$sessionId"
                  params={{ sessionId: receipt.sessionId }}
                >
                  {title}
                </Link>
              ) : (
                <span className="break-words text-body">
                  {t('conversation', { id: receipt.sessionId })}
                </span>
              )}
              <Badge
                variant="dot"
                size="compact"
                color={receipt.outcome === 'removed' ? 'gray' : 'amber'}
              >
                {t(receipt.outcome)}
              </Badge>
              <time className="text-caption text-muted-foreground" dateTime={receipt.recordedAt}>
                {format.dateTime(new Date(receipt.recordedAt), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </time>
            </div>
            <span className="text-caption">
              {receipt.rule ? t(`rule.${receipt.rule}`) : t('autoCheck')}
            </span>
            <Reasons reasons={receipt.reasons} />
          </li>
        );
      })}
    </ul>
  );
}

interface Attempt {
  target: WorktreeCandidate;
  commandId: string;
  storageKey: string;
  retry: boolean;
}
function Candidates({
  projectId,
  version,
  refresh,
}: {
  projectId: string;
  version: number;
  refresh(): void;
}) {
  const t = useTranslations('WorktreeCleanup');
  const old = useTranslations('WorktreeReclaim');
  const { workspaceId } = useServices();
  const api = useServerApi(WorktreeCleanupApi);
  const reading = useWorktreeCandidates(projectId, version);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [feedback, setFeedback] = useState<{
    title: string;
    receipt: WorktreeCleanupReceipt;
  } | null>(null);
  const [error, setError] = useState<'stale' | 'removeFailed' | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const pending = useRef(new Map<string, string>());
  const open = (target: WorktreeCandidate) => {
    const storageKey = JSON.stringify([
      'worktree-remove',
      workspaceId,
      projectId,
      target.sessionId,
      target.copyGeneration,
    ]);
    let id = pending.current.get(storageKey);
    try {
      id ??= window.sessionStorage.getItem(storageKey) ?? undefined;
    } catch {}
    setError(null);
    setAttempt({ target, storageKey, commandId: id ?? newCommandId(), retry: Boolean(id) });
  };
  const forget = (operation: Attempt) => {
    pending.current.delete(operation.storageKey);
    try {
      if (window.sessionStorage.getItem(operation.storageKey) === operation.commandId)
        window.sessionStorage.removeItem(operation.storageKey);
    } catch {}
  };
  const remove = async () => {
    if (!attempt || !api || sending.current) return;
    const { target, commandId, storageKey } = attempt;
    sending.current = true;
    setBusy(true);
    setError(null);
    pending.current.set(storageKey, commandId);
    try {
      window.sessionStorage.setItem(storageKey, commandId);
    } catch {}
    try {
      const receipt = await api.remove(projectId, target.sessionId, {
        commandId,
        copyGeneration: target.copyGeneration,
      });
      forget(attempt);
      setFeedback({ title: target.title, receipt });
      setAttempt(null);
      readWorkspaceAgain();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) {
        forget(attempt);
        setAttempt(null);
        setFeedback(null);
        setError(
          cause.code === 'REVISION_CONFLICT' || cause.code === 'TARGET_NOT_FOUND'
            ? 'stale'
            : 'removeFailed',
        );
        refresh();
      } else setAttempt({ ...attempt, retry: true });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const result = feedback?.receipt;
  const keptInList =
    result?.outcome === 'kept' &&
    reading.value?.some(
      (c) => c.sessionId === result.sessionId && c.copyGeneration === result.copyGeneration,
    );
  return (
    <>
      {error ? (
        <p role="alert" className="text-body text-danger">
          {t(error)}
        </p>
      ) : null}
      {feedback && !keptInList ? (
        <div role="status" className="flex flex-col gap-1 py-2 text-body">
          {t('outcomeFor', { outcome: t(feedback.receipt.outcome), conversation: feedback.title })}
          <Reasons reasons={feedback.receipt.reasons} />
        </div>
      ) : null}
      {reading.state === 'failed' ? (
        <p role="alert" className="text-body text-danger">
          {old('failed')}
        </p>
      ) : !reading.value ? (
        <p role="status">{t('loading')}</p>
      ) : !reading.value.length ? (
        <EmptyView title={t('noCandidates')} />
      ) : (
        <ul className="min-w-0 divide-y divide-border">
          {reading.value.map((candidate) => {
            const kept =
              keptInList &&
              candidate.sessionId === result?.sessionId &&
              candidate.copyGeneration === result.copyGeneration
                ? result
                : null;
            return (
              <li
                key={candidate.sessionId}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      className="break-words text-body underline"
                      to="/sessions/$sessionId"
                      params={{ sessionId: candidate.sessionId }}
                    >
                      {candidate.title}
                    </Link>
                    <Badge
                      variant="dot"
                      size="compact"
                      color={kept || candidate.status === 'protected' ? 'amber' : 'green'}
                    >
                      {kept ? t('kept') : old(candidate.status)}
                    </Badge>
                  </div>
                  <p className="break-words text-caption text-muted-foreground">
                    {candidate.branch ?? old('branchUnavailable')} ·{' '}
                    {t('generation', { n: candidate.copyGeneration })}
                  </p>
                  <Reasons reasons={kept?.reasons ?? candidate.reasons} />
                </div>
                {candidate.status === 'reclaimable' ? (
                  <Button
                    variant="tertiary"
                    disabled={busy || reading.state !== 'ready'}
                    onClick={() => open(candidate)}
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <Dialog
        open={Boolean(attempt)}
        onOpenChange={(shown) => {
          if (!shown && !sending.current) setAttempt(null);
        }}
      >
        {attempt ? (
          <DialogContent showCloseButton={false} className="flex flex-col gap-3 p-6">
            <DialogTitle>{t('confirmTitle')}</DialogTitle>
            <DialogDescription>
              {t('confirmLoss', {
                conversation: attempt.target.title,
                branch: attempt.target.branch ?? old('branchUnavailable'),
              })}
            </DialogDescription>
            {attempt.retry ? (
              <p role="alert" className="text-caption text-danger">
                {t('lostResponse')}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setAttempt(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                tone="destructive"
                disabled={busy}
                onClick={() => void remove()}
              >
                {t(attempt.retry ? 'retry' : 'confirm')}
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

function ProjectWorktrees({ projectId }: { projectId: string }) {
  const t = useTranslations('WorktreeCleanup');
  const target = useSettingsRowTarget();
  const { item } = useSettingsNavigation();
  const [tab, setTab] = useState('candidates');
  const [lastItem, setLastItem] = useState<string>();
  if (lastItem !== item) {
    setLastItem(item);
    if (item === 'row:cleanup-history') setTab('history');
    if (item === 'row:reclaim') setTab('candidates');
  }
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);
  return (
    <section aria-labelledby="worktree-reclaim" className="flex min-w-0 flex-col gap-2 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id="worktree-reclaim" className="text-subtitle">
          {t('worktrees')}
        </h3>
        <Button variant="tertiary" onClick={refresh}>
          {t('refresh')}
        </Button>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t('worktrees')} className="self-start">
          <TabItem
            {...target('reclaim')}
            value="candidates"
            label={t('candidates')}
            aria-label={t('candidates')}
          />
          <TabItem
            {...target('cleanup-history')}
            value="history"
            label={t('history')}
            aria-label={t('history')}
          />
        </TabsList>
        <TabPanel value={tab}>
          {tab === 'history' ? (
            <History projectId={projectId} version={version} />
          ) : (
            <Candidates projectId={projectId} version={version} refresh={refresh} />
          )}
        </TabPanel>
      </Tabs>
    </section>
  );
}
export function WorktreeReclaimSettings({ projectId }: { projectId: string }) {
  const { mode, workspaces } = useServices();
  return mode === 'server' && workspaces?.worktreeCandidates ? (
    <ProjectWorktrees key={projectId} projectId={projectId} />
  ) : null;
}

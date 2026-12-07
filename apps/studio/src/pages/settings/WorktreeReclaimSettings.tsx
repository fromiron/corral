import type { WorktreeCandidate } from '@corral/contracts';
import { Badge, Button } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';

const DIRTY_COUNTS = ['staged', 'unstaged', 'untracked', 'unmerged'] as const;

export function WorktreeReclaimSettings({ projectId }: { projectId: string }) {
  const t = useTranslations('WorktreeReclaim');
  const { mode, workspaces } = useServices();
  const [candidates, setCandidates] = useState<WorktreeCandidate[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  if (mode !== 'server' || !workspaces?.worktreeCandidates) return null;
  const read = async () => {
    setLoading(true);
    setFailed(false);
    try {
      setCandidates(await workspaces.worktreeCandidates(projectId));
    } catch {
      setCandidates(null);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <section className="flex min-w-0 flex-col" aria-labelledby="worktree-reclaim">
      <div className="settings-row">
        <div className="min-w-0">
          <h3 id="worktree-reclaim">{t('title')}</h3>
          <p>{t('preservesBranch')}</p>
        </div>
        <Button variant="tertiary" disabled={loading} onClick={() => void read()}>
          {t(loading ? 'loading' : candidates ? 'refresh' : 'inspect')}
        </Button>
      </div>
      {failed ? (
        <p role="status" className="py-2 text-caption text-danger">
          {t('failed')}
        </p>
      ) : null}
      {candidates?.length === 0 ? (
        <p role="status" className="py-2 text-caption text-muted-foreground">
          {t('empty')}
        </p>
      ) : null}
      {candidates?.length ? (
        <ul className="min-w-0 divide-y divide-border">
          {candidates.map((candidate) => (
            <li key={candidate.sessionId} className="flex min-w-0 flex-col gap-1 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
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
                  color={candidate.status === 'protected' ? 'amber' : 'green'}
                >
                  {t(candidate.status)}
                </Badge>
              </div>
              <p className="break-all font-mono text-caption text-muted-foreground">
                {candidate.branch ?? t('branchUnavailable')}
              </p>
              {candidate.reasons.length ? (
                <ul className="flex flex-col gap-0.5 text-caption text-muted-foreground">
                  {candidate.reasons.map((reason) => (
                    <li
                      key={
                        'ownerId' in reason
                          ? `${reason.kind}:${reason.ownerKind}:${reason.ownerId}`
                          : reason.kind
                      }
                    >
                      {reason.kind === 'dirty'
                        ? [
                            t('reason.dirty'),
                            DIRTY_COUNTS.filter((part) => reason[part] > 0)
                              .map((part) => t(`dirtyCount.${part}`, { count: reason[part] }))
                              .join(', '),
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : t(`reason.${reason.kind}`, reason)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

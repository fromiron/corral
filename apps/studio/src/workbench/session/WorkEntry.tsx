import type { PullRequestView } from '@corral/contracts';
import {
  Button,
  chipClass,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  useProvenanceLabels,
} from '@corral/react/components';
import { ExternalLink, GitBranch, History } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { usePullRequestDialog } from '../PullRequestDialog.tsx';
import { PullRequestFacts, PullRequestHeadMark } from '../PullRequestRow.tsx';
import { useReading } from '../reading.ts';
import { readWorkspaceAgain, useWorkspaceVersion } from '../workspaceEvents.ts';

export type WorkView = PullRequestView & { branch: string };

export function useWorkView(sessionId: string, shown: boolean, version: string): WorkView | null {
  const { workspaces } = useServices();
  const changed = useWorkspaceVersion();
  const reader = shown ? workspaces : null;
  const read = useReading(reader ? `work:${sessionId}` : '', `${changed}\n${version}`, () =>
    reader ? reader.pullRequestPassive(sessionId) : Promise.resolve(null),
  );
  const view = 'value' in read ? read.value : null;
  return view?.branch ? (view as WorkView) : null;
}

export function WorkEntry({ sessionId, view }: { sessionId: string; view: WorkView }) {
  const t = useTranslations('PullRequests');
  const labels = useProvenanceLabels();
  const dialog = usePullRequestDialog(sessionId, readWorkspaceAgain);
  const pr = view.kind === 'open' ? view.pr : null;
  const stale = view.kind === 'open' && view.head !== view.pr.headSha;
  const summary = pr ?? (view.kind === 'none' ? view.previous : null);
  const reason =
    view.kind === 'gh_missing'
      ? t('ghMissing')
      : view.kind === 'gh_signed_out'
        ? t('ghSignedOut', { command: 'gh auth login' })
        : view.kind === 'read_failed'
          ? t('readFailed')
          : null;
  const opening =
    view.kind === 'none' && (view.action === 'open' || view.action === 'push_and_open')
      ? { action: view.action, into: { branch: view.branch, base: view.base } }
      : null;
  return (
    <>
      <Popover>
        <PopoverTrigger
          data-work-entry=""
          data-stale={stale ? '' : undefined}
          className={`${chipClass} shrink-0`}
        >
          <GitBranch size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 max-w-40 truncate font-mono @max-lg/composer-surface:sr-only">
            {view.branch}
          </span>
          {pr ? <span className="whitespace-nowrap tabular-nums">#{pr.number}</span> : null}
          {stale ? (
            <>
              <History size={14} aria-hidden className="shrink-0 text-warning" />
              <span className="sr-only">{labels.stale}</span>
            </>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup align="end" side="top" width="md">
          <div className="flex flex-col gap-3 text-caption text-muted-foreground">
            {summary ? (
              <div className="flex flex-col gap-1.5">
                <a
                  href={summary.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-start gap-1.5 text-body text-foreground hover:underline"
                >
                  <span className="min-w-0 break-words">{summary.title}</span>
                  <ExternalLink size={12} aria-hidden className="mt-1 shrink-0" />
                </a>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <PullRequestFacts summary={summary} />
                  {view.kind === 'open' ? <PullRequestHeadMark view={view} /> : null}
                </div>
              </div>
            ) : null}
            {reason ? <p className="m-0">{reason}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="tertiary"
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId }}
                    search={{ panel: 'changes' }}
                  />
                }
              >
                {t('work.openChanges')}
              </Button>
              {opening ? (
                <Button
                  variant="tertiary"
                  onClick={() => dialog.begin(opening.action, opening.into)}
                >
                  {t(opening.action === 'push_and_open' ? 'pushAndOpen' : 'open')}
                </Button>
              ) : null}
              {view.kind === 'none' && view.action === 'sync' ? (
                <Button
                  variant="tertiary"
                  render={
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId }}
                      search={{ panel: 'git' }}
                    />
                  }
                >
                  {t('sync')}
                </Button>
              ) : null}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {dialog.element}
    </>
  );
}

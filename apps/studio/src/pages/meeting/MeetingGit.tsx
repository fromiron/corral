import type { FileBrowseScope } from '@corral/client';
import type { GitCommitPage, GitComparisonFile } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
} from '@corral/react/components';
import { ChevronDown, ChevronRight } from '@corral/react/icons';
import { type RefObject, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { shortHash } from '../../workbench/automation.ts';
import { GitFilePatch, gitHistoryError } from '../../workbench/GitHistoryBrowser.tsx';
import { GitPanel } from '../../workbench/GitPanel.tsx';
import { useGitCommits, useGitComparison } from '../../workbench/gitBrowseData.ts';
import { serverResult, useWorkspaceReading } from '../../workbench/workspaceReading.ts';

type MeetingSource = { sessionId: string; projectId: string };

export function MeetingGitDialog({
  open,
  onOpenChange,
  finalFocus,
  ...source
}: MeetingSource & {
  open: boolean;
  onOpenChange(open: boolean): void;
  finalFocus: RefObject<HTMLButtonElement | null>;
}) {
  const tm = useTranslations('Meetings');
  const t = useTranslations('Git');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="xl"
        finalFocus={finalFocus}
        className="flex h-[80dvh] min-w-0 flex-col gap-3 overflow-hidden p-4"
      >
        <div className="flex flex-col gap-1 pe-8">
          <DialogTitle>{tm('gitHistory')}</DialogTitle>
          <DialogDescription>{t('projectSource')}</DialogDescription>
        </div>
        <MeetingGit {...source} />
      </DialogContent>
    </Dialog>
  );
}

function MeetingGit({ projectId, sessionId }: MeetingSource) {
  const t = useTranslations('Git');
  const tm = useTranslations('Meetings');
  const ts = useTranslations('Sessions');
  const { workspaces } = useServices();
  const [revision, setRevision] = useState(0);
  const read = useWorkspaceReading(['meeting-git', projectId], revision, () =>
    serverResult(workspaces?.binding(projectId)),
  );
  const binding = read.state === 'ready' ? read.value : undefined;
  const error =
    read.state === 'failed'
      ? t('unavailable')
      : binding === null
        ? tm('gitUnlinked')
        : binding?.missing
          ? ts('agentFolderMissing')
          : binding && !binding.isGit
            ? tm('gitNotRepository')
            : null;
  const notice = error ? (
    <p role="alert" className="text-body">
      {error}
    </p>
  ) : (
    <p role="status" className="text-caption text-muted-foreground">
      {t('loading')}
    </p>
  );
  return (
    <Tabs defaultValue="working" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList aria-label={t('history.source')}>
          <TabItem value="working" label={t('history.working')} />
          <TabItem value="commits" label={t('history.commits')} />
        </TabsList>
        <Button variant="tertiary" onClick={() => setRevision((value) => value + 1)}>
          {t('refresh')}
        </Button>
      </div>
      <TabPanel value="working" className="min-h-0 min-w-0 flex-1 overflow-auto">
        {binding && !error ? (
          <GitPanel sessionId={sessionId} projectId={projectId} readOnlyProject={binding} />
        ) : (
          notice
        )}
      </TabPanel>
      <TabPanel value="commits" className="min-h-0 min-w-0 flex-1 overflow-auto">
        {binding && !error ? <Commits scope={{ kind: 'project', id: projectId }} /> : notice}
      </TabPanel>
    </Tabs>
  );
}

function Commits({ scope }: { scope: FileBrowseScope }) {
  const t = useTranslations('Git');
  const format = useFormatter();
  const [commit, setCommit] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{
    head: string;
    offset: number;
    before: GitCommitPage['commits'];
  }>();
  const read = useGitCommits(scope, cursor?.head, cursor?.offset ?? 0, 0);
  const page = read.state === 'ready' ? read.value : null;
  const commits = [...(cursor?.before ?? []), ...(page?.commits ?? [])];
  const nextHead = page?.head;
  const nextOffset = page?.nextOffset;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul>
        {commits.map((row) => {
          const open = commit === row.sha;
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <li key={row.sha}>
              <Button
                variant="ghost"
                size="row"
                className="w-full"
                aria-expanded={open}
                onClick={() => setCommit(open ? null : row.sha)}
              >
                <Chevron aria-hidden="true" className="shrink-0" />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <code className="text-caption text-muted-foreground" title={row.sha}>
                    {shortHash(row.sha)}
                  </code>
                  <span className="min-w-0 flex-1 basis-32 break-words">{row.subject}</span>
                  <time dateTime={row.committedAt} className="text-caption text-muted-foreground">
                    {format.dateTime(new Date(row.committedAt), { dateStyle: 'medium' })}
                  </time>
                </span>
              </Button>
              {open ? <CommitFiles scope={scope} commit={row.sha} /> : null}
            </li>
          );
        })}
      </ul>
      {read.state === 'loading' ? <p role="status">{t('loading')}</p> : null}
      {read.state === 'failed' ? <p role="alert">{t('unavailable')}</p> : null}
      {page && !commits.length ? <p>{t('history.noCommits')}</p> : null}
      {page?.truncated ? <p className="text-caption">{t('history.recentLimit')}</p> : null}
      {nextHead && nextOffset != null ? (
        <Button
          variant="tertiary"
          className="self-start"
          onClick={() => setCursor({ head: nextHead, offset: nextOffset, before: commits })}
        >
          {t('history.more')}
        </Button>
      ) : null}
    </div>
  );
}

function CommitFiles({ scope, commit }: { scope: FileBrowseScope; commit: string }) {
  const t = useTranslations('Git');
  const files = useTranslations('Files');
  const [path, setPath] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [cursor, setCursor] = useState<{
    from: string;
    to: string;
    offset: number;
    before: GitComparisonFile[];
  }>();
  const read = useGitComparison(
    scope,
    cursor ? { commit, from: cursor.from, to: cursor.to, offset: cursor.offset } : { commit },
    revision,
  );
  const page = read.state === 'ready' && read.value.kind === 'files' ? read.value : null;
  const trees = page ?? cursor;
  const changes = [...(cursor?.before ?? []), ...(page?.files ?? [])];
  const nextOffset = page?.nextOffset;
  return (
    <div className="flex min-w-0 flex-col gap-1 border-s border-border ps-2">
      {page && !changes.length ? <p className="text-caption">{files('nothingChanged')}</p> : null}
      {changes.map((file) => (
        <div key={file.path} className="min-w-0">
          <Button
            variant="ghost"
            size="row"
            className="w-full flex-wrap"
            aria-expanded={path === file.path}
            onClick={() => setPath(path === file.path ? null : file.path)}
          >
            <span className="whitespace-pre-wrap break-all font-mono">{file.path}</span>
            <span className="text-caption">{files(`status.${file.status}`)}</span>
            {file.additions !== null && file.deletions !== null ? (
              <span className="text-caption text-muted-foreground">
                +{file.additions} −{file.deletions}
              </span>
            ) : null}
          </Button>
          {trees && path === file.path ? (
            <GitFilePatch
              scope={scope}
              query={{ commit, from: trees.from, to: trees.to, path }}
              revision={revision}
              wrap
              onRefresh={() => setRevision((value) => value + 1)}
            />
          ) : null}
        </div>
      ))}
      {read.state === 'loading' ? <p role="status">{t('loading')}</p> : null}
      {read.state === 'failed' ? <p role="alert">{t(gitHistoryError(read.error))}</p> : null}
      {page && nextOffset != null ? (
        <Button
          variant="tertiary"
          className="self-start"
          onClick={() =>
            setCursor({ from: page.from, to: page.to, offset: nextOffset, before: changes })
          }
        >
          {t('history.more')}
        </Button>
      ) : null}
    </div>
  );
}

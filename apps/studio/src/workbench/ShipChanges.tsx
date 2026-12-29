import type { GitShipProgress, GitStatus, PullRequestView } from '@corral/contracts';
import { Button, Input, linkClass, Switch } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { shortHash } from './automation.ts';
import { GitAuthorField, useGitAuthor } from './GitAuthorField.tsx';
import { GitBranchPicker } from './GitBranchPicker.tsx';
import { PushDefaultDialog } from './PushDefaultDialog.tsx';
import { isDefaultShip, shipPaths, useShipAuthor, useShipChanges } from './shipData.ts';

export function ShipReceipts({
  value,
  skip,
  link,
}: {
  value: GitShipProgress;
  skip: boolean;
  link?: { number: number; url: string } | undefined;
}) {
  const t = useTranslations('Git.ship');
  return (
    <ol className="m-0 flex flex-col gap-1 p-0 text-caption" aria-label={t('progress')}>
      {(['commit', 'push', 'pr'] as const).map((kind) => {
        const step = value[kind];
        const pr =
          kind === 'pr'
            ? step?.url && step.number
              ? { url: step.url, number: step.number }
              : link
            : null;
        const state =
          kind === 'pr' && skip ? 'skipped' : (step?.state ?? (pr ? 'succeeded' : 'pending'));
        return (
          <li key={kind} className="flex flex-wrap items-center gap-2">
            <span>{t(kind)}</span>
            <span>{t(state)}</span>
            {pr ? (
              <a className={linkClass} target="_blank" rel="noopener noreferrer" href={pr.url}>
                #{pr.number}
              </a>
            ) : step?.head ? (
              <code title={step.head}>{shortHash(step.head)}</code>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

type ShipProps = {
  sessionId: string;
  view: PullRequestView;
  children?: (form: ReactNode, status: GitStatus | undefined) => ReactNode;
  openGit?: () => void;
};

export function ShipChanges({ sessionId, view, ...props }: ShipProps) {
  const { workspaceId } = useServices();
  return (
    <ShipForm
      key={JSON.stringify([workspaceId, sessionId, view.branch])}
      sessionId={sessionId}
      view={view}
      {...props}
    />
  );
}

function ShipForm({ sessionId, view, children, openGit }: ShipProps) {
  const t = useTranslations('Git.ship'),
    g = useTranslations('Git'),
    a = useTranslations('Git.author');
  const flow = useShipChanges(sessionId, view),
    status = flow.status.value;
  const projectId = status && shipPaths(status).length ? status.target.projectId : '';
  const known = useShipAuthor(projectId);
  const author = useGitAuthor(
    projectId,
    flow.error === 'author'
      ? { projectId, value: { source: 'none', author: null } }
      : known.value
        ? { projectId, value: known.value }
        : null,
    flow.refresh,
  );
  const [message, setMessage] = useState('');
  const [base, setBase] = useState('');
  const [hooks, setHooks] = useState(true);
  const p = flow.progress.value;
  const group = flow.group;
  const complete =
    p?.push?.state === 'succeeded' && (group?.skip || group?.link || p.pr?.state === 'succeeded');
  const unresolved =
    !!group &&
    !complete &&
    (p?.commit?.state === 'succeeded' ||
      p?.commit?.state === 'running' ||
      p?.commit?.state === 'uncertain' ||
      (group.sent === 'commit' && !p?.commit));
  const pendingRead = Boolean(group && flow.progress.state !== 'ready');
  const paths = status ? shipPaths(status) : [];
  const canStart =
    !!status &&
    (view.kind !== 'hidden' ||
      view.reason === 'default_branch' ||
      view.reason === 'nothing_to_open') &&
    status.target.kind === 'session' &&
    !status.head.detached &&
    !status.truncated &&
    !!status.head.branch &&
    !!status.remotes?.includes('origin');
  const skip =
    status &&
    (isDefaultShip(status, view) || (view.kind === 'open' && view.branch === status.head.branch));
  const unknown =
    flow.error === 'unknown' ||
    p?.pr?.state === 'uncertain' ||
    p?.pr?.state === 'running' ||
    p?.push?.state === 'uncertain' ||
    p?.commit?.state === 'uncertain' ||
    (!p?.pr && group?.sent === 'pr') ||
    (!p?.push && group?.sent === 'push') ||
    (!p?.commit && group?.sent === 'commit');
  const form = (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {flow.status.state === 'failed' || flow.progress.state === 'failed' ? (
        <div role="alert">
          {g('unavailable')}{' '}
          <Button size="compact" variant="tertiary" onClick={flow.refresh}>
            {g('retry')}
          </Button>
        </div>
      ) : null}
      {status && !unresolved && !pendingRead && canStart ? (
        paths.length ? (
          <>
            <Input
              aria-label={g('commitMessage')}
              placeholder={g('commitMessage')}
              value={message}
              onChange={(e) => {
                flow.cancelProposal();
                setMessage(e.target.value);
              }}
            />
            <GitAuthorField model={author} label={a('label')} disabled={flow.busy} />
            <Switch
              className="px-0"
              label={g('runHooks')}
              checked={hooks}
              disabled={flow.busy}
              onToggle={() => setHooks((v) => !v)}
            />
            <div>
              <span className="text-caption">
                {g('staged')} · {paths.length}
              </span>
              <ul className="max-h-40 overflow-auto pl-3 text-caption">
                {paths.map((path) => (
                  <li className="break-all font-mono" key={path}>
                    {path}
                  </li>
                ))}
              </ul>
            </div>
            {!skip && status.head.branch ? (
              <GitBranchPicker
                scope={{ kind: 'session', id: sessionId }}
                value={base}
                onChange={setBase}
                disabled={flow.busy}
                pr={{
                  id: 'ship-pr-base',
                  head: status.head.branch,
                  defaultBranch:
                    view.kind === 'none'
                      ? view.base
                      : (status.pushRemotes?.find((r) => r.remote === 'origin')?.defaultBranch ??
                        null),
                  options: view.kind === 'none' ? (view.baseOptions ?? []) : [],
                }}
              />
            ) : null}
            <Button
              size="compact"
              disabled={flow.busy || author.blocked || (!skip && !base)}
              onClick={() =>
                void flow.begin(status, message, author.provided, hooks, skip ? undefined : base)
              }
            >
              {t(skip ? 'commitPush' : 'commitPushPr')}
            </Button>
          </>
        ) : (!group || complete) && status.entries.length > 0 ? (
          <Button
            size="compact"
            variant="tertiary"
            onClick={openGit}
            render={
              openGit ? undefined : (
                <Link to="/sessions/$sessionId" params={{ sessionId }} search={{ panel: 'git' }} />
              )
            }
          >
            {t('selectFiles')}
          </Button>
        ) : null
      ) : null}
      {group && !group.skip && group.base && unresolved ? (
        <span className="break-all font-mono text-caption">
          {group.base} ← {group.branch}
        </span>
      ) : null}
      {group && p ? <ShipReceipts value={p} skip={group.skip} link={group.link} /> : null}
      {unresolved && !flow.asking && !flow.busy && !pendingRead ? (
        unknown ? (
          <Button size="compact" variant="tertiary" onClick={() => void flow.check()}>
            {t(group?.sent === 'pr' ? 'checkPr' : 'checkStatus')}
          </Button>
        ) : (
          <Button size="compact" variant="tertiary" onClick={() => void flow.resume()}>
            {p?.push?.state === 'succeeded' ? t('retryPr') : g('push')}
          </Button>
        )
      ) : null}
      {flow.error && !(flow.error === 'unknown' && group?.link) ? (
        <p role="alert" className="text-caption text-destructive">
          {t('error.' + flow.error)}
        </p>
      ) : null}
    </div>
  );
  return (
    <>
      {children ? children(form, flow.status.state === 'ready' ? status : undefined) : form}
      <PushDefaultDialog
        scope="attempt"
        value={flow.asking}
        onKeep={flow.dismiss}
        onConfirm={(v) => {
          if (v.head) void flow.confirm(v.head);
        }}
      />
    </>
  );
}

import { ApiError } from '@corral/client';
import {
  canonicalJson,
  type GitAuthor,
  type GitShipProgress,
  type GitShipQuery,
  type GitStatus,
  type GitWriteCommand,
  type OpenPullRequest,
  type PullRequestView,
  type WorkspaceTarget,
} from '@corral/contracts';
import { useRef, useState } from 'react';
import { useServices } from '../services.tsx';
import { useCommitMessageProposal } from './commitMessageData.ts';
import { newId } from './PullRequestDialog.tsx';
import { readWorkspaceAgain } from './workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

const empty: GitShipProgress = { commit: null, push: null, pr: null };
type Link = { number: number; url: string };
interface Shipment {
  ids: Required<GitShipQuery>;
  target: WorkspaceTarget;
  branch: string;
  from: { head: string | null; indexHash: string };
  staged: string[];
  runHooks: boolean;
  base?: string;
  skip: boolean;
  defaultBranch: boolean;
  link?: Link;
  request?: OpenPullRequest;
  sent?: 'commit' | 'push' | 'pr';
}
export const shipPaths = (status: GitStatus) =>
  status.entries
    .filter(
      (e) =>
        e.kind !== 'untracked' &&
        e.kind !== 'unmerged' &&
        e.indexStatus.trim() !== '' &&
        e.indexStatus !== '.',
    )
    .map((e) => e.path);
export function isDefaultShip(status: GitStatus, pr: PullRequestView) {
  const branch = status.head.branch;
  if (!branch) return null;
  if (pr.kind === 'hidden' && pr.reason === 'default_branch' && pr.branch === branch) return true;
  const name =
    status.pushRemotes?.find((x) => x.remote === 'origin')?.defaultBranch ??
    ((pr.kind === 'none' || pr.kind === 'open') && pr.branch === branch ? pr.base : null);
  return name ? name === branch : null;
}
const linkOf = (p: Link): Link => ({ number: p.number, url: p.url });
const uncertain = (step: GitShipProgress['commit']) =>
  step?.state === 'uncertain' || step?.state === 'running';
const changed = () => new ApiError(409, 'REVISION_CONFLICT', 'REVISION_CONFLICT');
function scoped(status: GitStatus, group: Shipment, head: string | null) {
  if (
    status.target.kind !== 'session' ||
    status.head.branch !== group.branch ||
    status.head.oid !== head
  )
    throw changed();
  const { kind: _, ...target } = status.target;
  if (canonicalJson(target) !== canonicalJson(group.target)) throw changed();
  return target;
}
export function useShipAuthor(projectId: string) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['ship-author', projectId], 0, () =>
    projectId ? serverResult(workspaces?.projectGitAuthor(projectId)) : Promise.resolve(null),
  );
}
export function useShipChanges(sessionId: string, view: PullRequestView) {
  const { workspaces: api, workspaceId } = useServices();
  const proposal = useCommitMessageProposal(sessionId);
  const key = 'corral:ship:' + JSON.stringify([workspaceId, sessionId]);
  const [group, setGroup] = useState<Shipment | null>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? 'null') as Shipment | null;
    } catch {
      return null;
    }
  });
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<
    'changed' | 'message' | 'author' | 'failed' | 'unknown' | 'remote' | null
  >(null);
  const [asking, setAsking] = useState<{
    remote: string;
    branch: string;
    count: number | null;
    head: string;
  } | null>(null);
  const active = useRef(false),
    generating = useRef<AbortController | null>(null);
  const readStatus = () => serverResult(api?.gitStatus({ kind: 'session', id: sessionId }));
  const status = useWorkspaceReading(['ship-status', key], revision, readStatus);
  const readProgress = (g: Shipment) => serverResult(api?.gitShipProgress?.(sessionId, g.ids));
  const progress = useWorkspaceReading(
    ['ship-progress', key, group ? canonicalJson(group.ids) : ''],
    revision,
    () => (group ? readProgress(group) : Promise.resolve(empty)),
    (value) => Object.values(value).some((step) => step?.state === 'running'),
  );
  const save = (g: Shipment) => {
    sessionStorage.setItem(key, JSON.stringify(g));
    setGroup({ ...g });
  };
  const bump = () => refresh((r) => r + 1);
  const go = async (action: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      const code = e instanceof ApiError ? e.code : null;
      setError(
        code === 'REVISION_CONFLICT'
          ? 'changed'
          : code === 'MODEL_UNAVAILABLE'
            ? 'message'
            : code === 'GIT_AUTHOR_REQUIRED'
              ? 'author'
              : code === 'PULL_REQUEST_READ_FAILED'
                ? 'remote'
                : code === 'REQUEST_OUTCOME_UNKNOWN' || !code
                  ? 'unknown'
                  : 'failed',
      );
    } finally {
      active.current = false;
      setBusy(false);
      bump();
      readWorkspaceAgain();
    }
  };
  const commitOrPush = async (
    g: Shipment,
    c: Extract<GitWriteCommand, { kind: 'push' | 'commit' }>,
  ) => {
    g.sent = c.kind;
    save(g);
    const receipt = await serverResult(api?.gitChange(sessionId, c));
    if (
      receipt.operationId !== c.operationId ||
      canonicalJson(receipt.target) !== canonicalJson(g.target)
    )
      throw changed();
    if (receipt.state !== 'succeeded' || receipt.result?.kind !== 'applied') {
      const code =
        receipt.result?.kind === 'error' ? receipt.result.code : 'REQUEST_OUTCOME_UNKNOWN';
      throw new ApiError(409, code, code);
    }
    bump();
    return receipt.result.commit ?? receipt.result.head;
  };

  const preparePr = async (g: Shipment, head: string): Promise<OpenPullRequest> => {
    if (!g.request) {
      if (!g.base) throw changed();
      const draft = await serverResult(
        api?.pullRequestDraft(sessionId, {
          operationId: newId('prdraft'),
          base: g.base,
          via: 'one_click',
        }),
      );
      if (
        draft.head.commit !== head ||
        draft.head.branch !== g.branch ||
        draft.base === g.branch ||
        draft.base !== g.base ||
        draft.mergeBase === head
      )
        throw changed();
      g.request = {
        operationId: g.ids.prId,
        head: draft.head,
        base: draft.base,
        mergeBase: draft.mergeBase,
        repository: draft.repository,
        title: draft.title,
        body: draft.body,
        ...(draft.blockDigest ? { blockDigest: draft.blockDigest } : {}),
      };
    }
    save(g);
    return g.request;
  };

  const next = async (g: Shipment, confirmedHead?: string) => {
    const p = await readProgress(g);
    if (uncertain(p.commit) || uncertain(p.push) || uncertain(p.pr)) {
      setError('unknown');
      return;
    }
    const head = p.commit?.head;
    if (p.commit?.state !== 'succeeded' || !head) {
      setError('unknown');
      return;
    }
    if (p.pr?.state === 'succeeded' || (g.link && p.push?.state === 'succeeded')) return;
    const current = await readStatus();
    scoped(current, g, head);
    if (p.push?.state !== 'succeeded') {
      const live = await serverResult(api?.pullRequest(sessionId, true));
      const def = isDefaultShip(current, live);
      if (def === null) {
        setError('remote');
        return;
      }
      if (def) {
        g.defaultBranch = true;
        g.skip = true;
        save(g);
      }
      if (live.kind === 'open' && live.branch === g.branch) {
        g.skip = true;
        g.link = linkOf(live.pr);
        save(g);
      }
      if (def && confirmedHead !== head) {
        setAsking({
          remote: 'origin',
          branch: g.branch,
          head,
          count:
            current.head.upstream?.ahead ??
            current.pushRemotes?.find((r) => r.remote === 'origin')?.firstPushCommitCount ??
            null,
        });
        return;
      }
      if (!g.skip) {
        const draft = await preparePr(g, head);
        await serverResult(
          api?.checkPullRequestPush(sessionId, {
            head: draft.head,
            base: draft.base,
            repository: draft.repository,
            mergeBase: draft.mergeBase,
          }),
        );
      }
      if (p.push?.state === 'failed' || p.push?.state === 'cancelled') {
        g.ids = { ...g.ids, pushId: newId('git') };
        save(g);
      }
      await commitOrPush(g, {
        kind: 'push',
        operationId: g.ids.pushId,
        target: g.target,
        expect: { head, indexHash: current.indexHash },
        remote: 'origin',
        branch: g.branch,
        runHooks: g.runHooks,
      });
    }
    if (g.skip) return;
    const observed = await serverResult(api?.pullRequest(sessionId, true));
    if (observed.branch !== g.branch) throw changed();
    if (observed.kind === 'open') {
      g.skip = true;
      g.link = linkOf(observed.pr);
      save(g);
      return;
    }
    if (observed.kind !== 'none')
      throw new ApiError(502, 'PULL_REQUEST_READ_FAILED', 'PULL_REQUEST_READ_FAILED');
    const request = await preparePr(g, head);
    g.sent = 'pr';
    save(g);
    const opened = await serverResult(api?.openPullRequest(sessionId, request));
    g.link = linkOf(opened.pr);
    save(g);
  };

  const begin = (
    seen: GitStatus,
    message: string,
    author: GitAuthor | undefined,
    runHooks: boolean,
    base?: string,
  ) =>
    go(async () => {
      if (seen.target.kind !== 'session' || !seen.head.branch || seen.truncated) throw changed();
      const { kind: _, ...target } = seen.target;
      const staged = shipPaths(seen);
      if (!staged.length) throw changed();
      const live =
        view.branch === seen.head.branch &&
        (view.kind === 'open' ||
          view.kind === 'none' ||
          (view.kind === 'hidden' && view.reason === 'default_branch'))
          ? view
          : await serverResult(api?.pullRequest(sessionId, true));
      const def = isDefaultShip(seen, live);
      if (
        def === null ||
        live.kind === 'gh_missing' ||
        live.kind === 'gh_signed_out' ||
        live.kind === 'read_failed'
      ) {
        setError('remote');
        return;
      }
      const open =
        live.kind === 'open' && live.branch === seen.head.branch ? linkOf(live.pr) : null;
      if (!def && !open && (!base || base === seen.head.branch)) throw changed();
      const g: Shipment = {
        ids:
          group &&
          !group.sent &&
          canonicalJson(group.target) === canonicalJson(target) &&
          group.from.head === seen.head.oid &&
          group.from.indexHash === seen.indexHash
            ? group.ids
            : { commitId: newId('git'), pushId: newId('git'), prId: newId('pr') },
        target,
        branch: seen.head.branch,
        from: { head: seen.head.oid, indexHash: seen.indexHash },
        staged,
        runHooks,
        ...(base ? { base } : {}),
        skip: def || !!open,
        defaultBranch: def,
        ...(open ? { link: open } : {}),
      };
      save(g);
      let text = message.trim();
      if (!text) {
        const controller = new AbortController();
        generating.current = controller;
        try {
          const proposed = await proposal(
            { operationId: g.ids.commitId + '_message', target, expect: g.from },
            controller.signal,
          );
          controller.signal.throwIfAborted();
          if (
            canonicalJson(proposed.target) !== canonicalJson(target) ||
            canonicalJson(proposed.expect) !== canonicalJson(g.from)
          )
            throw changed();
          text = proposed.message;
        } catch (e) {
          if (
            controller.signal.aborted ||
            (e instanceof ApiError && e.code === 'REVISION_CONFLICT')
          )
            throw e;
          setError('message');
          return;
        } finally {
          if (generating.current === controller) generating.current = null;
        }
      }
      await commitOrPush(g, {
        kind: 'commit',
        target,
        operationId: g.ids.commitId,
        expect: g.from,
        staged,
        message: text,
        ...(author ? { author } : {}),
        runHooks,
      });
      await next(g);
    });
  const resume = (confirmedHead?: string) =>
    go(async () => {
      if (group) await next({ ...group }, confirmedHead);
    });
  const check = () =>
    go(async () => {
      if (!group) return;
      const p = await readProgress(group);
      const sent = group.sent ? p[group.sent] : null;
      if (sent && !uncertain(sent)) return;
      if (group.sent === 'pr' && group.request) {
        const observed = await serverResult(api?.pullRequest(sessionId, true));
        const pr =
          observed.kind === 'open'
            ? observed.pr
            : observed.kind === 'none'
              ? observed.previous
              : null;
        const wanted = group.request;
        if (
          pr &&
          pr.url.toLowerCase() ===
            ('https://github.com/' + wanted.repository + '/pull/' + pr.number).toLowerCase() &&
          pr.headSha === wanted.head.commit &&
          pr.headRefName === wanted.head.branch &&
          pr.baseRefName === wanted.base
        ) {
          save({ ...group, link: linkOf(pr) });
          return;
        }
      }
      setError('unknown');
    });
  return {
    status,
    progress,
    group,
    busy,
    error,
    asking,
    begin,
    resume,
    check,
    refresh: bump,
    cancelProposal: () => generating.current?.abort(),
    dismiss: () => setAsking(null),
    confirm: (head: string) => {
      setAsking(null);
      return resume(head);
    },
  };
}

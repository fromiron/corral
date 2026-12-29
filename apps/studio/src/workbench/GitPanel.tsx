import { ApiError, type FileBrowseScope } from '@corral/client';
import {
  canonicalJson,
  type GitAdvancedCommand,
  type GitAdvancedOperation,
  type GitAuthor,
  type GitDiff,
  type GitDiffRequest,
  type GitOperation,
  type GitRefTip,
  type GitSequenceState,
  type GitStatus,
  type GitStatusEntry,
  type GitWriteCommand,
  type GitWriteFailure,
  type GitWriteResult,
  type RewrittenPush,
  type WorkspaceTarget,
} from '@corral/contracts';
import { keepInput, keptInput } from '@corral/react';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  focusRing,
  fontWeights,
  Input,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Check, GitBranch, Minus, Plus } from '@corral/react/icons';
import { type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { FileDiff } from '../pages/changes/ReviewPage.tsx';
import { useServices } from '../services.tsx';
import { shortHash } from './automation.ts';
import { useStagedCommitMessage } from './commitMessageData.ts';
import { documentStore } from './documents/store.ts';
import { GitAuthorField, type GitAuthorRead, useGitAuthor } from './GitAuthorField.tsx';
import { GitConflicts } from './GitConflicts.tsx';
import { GitHunks } from './GitHunks.tsx';
import { GitSequence } from './GitSequence.tsx';
import { branchLabel } from './gitBrowseData.ts';
import { type PushAsk, PushDefaultDialog } from './PushDefaultDialog.tsx';
import { useProjectGitAuthor } from './useProjectGitAuthor.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

type Side = GitDiffRequest['side'];
const sides: Side[] = ['staged', 'unstaged', 'untracked'];
const changed = (value: string) => value !== '.' && value.trim() !== '';
const belongs = (entry: GitStatusEntry, side: Side) =>
  side === 'untracked'
    ? entry.kind === 'untracked'
    : entry.kind !== 'untracked' &&
      entry.kind !== 'unmerged' &&
      changed(side === 'staged' ? entry.indexStatus : entry.worktreeStatus);

function changePaths(entries: GitStatusEntry[], side: Side) {
  const paths = entries.map((entry) => entry.path);
  if (side !== 'staged') return paths;
  const renamed = entries.flatMap((entry) =>
    entry.indexStatus === 'R' && entry.originalPath ? [entry.originalPath] : [],
  );
  return paths.length + renamed.length > 2000 ? paths : [...new Set([...paths, ...renamed])];
}

type WithoutId<T> = T extends unknown ? Omit<T, 'operationId'> : never;
type GitInput = WithoutId<GitWriteCommand>;
type AdvancedInput = WithoutId<GitAdvancedCommand>;
type Area = 'action' | 'sequence' | 'remote' | 'branch' | 'changes';
type CommitDraft = { text: string; submittedAs?: string };
type Pending = {
  operationId: string;
  kind: GitWriteCommand['kind'] | GitAdvancedCommand['kind'];
  advanced?: true;
  target?: WorkspaceTarget;
  area?: Area;
  subject?: {
    remote?: string;
    branch?: string;
    from?: string | null;
    active?: 'merge' | 'rebase';
  };
};
type RebaseOffer = { target: WorkspaceTarget; tip: GitRefTip };
type Said = { area: Area } & (
  | { failed: string; detail?: string; rebase?: RebaseOffer }
  | { done: string; values?: Record<string, string>; place?: { key: string; ref: string } }
);
type Outcome = 'author_required' | undefined;
const AREAS: Partial<Record<Pending['kind'], Area>> = {
  commit: 'action',
  push: 'action',
  continue: 'action',
  abort: 'action',
  merge: 'sequence',
  rebase: 'sequence',
  fetch: 'remote',
  pull: 'remote',
  branch: 'branch',
  switch: 'branch',
};
const areaOf = (pending: Pending) => pending.area ?? AREAS[pending.kind] ?? 'changes';
const FOLDED = new Set<Area>(['sequence', 'remote', 'branch']);
const MOVES_HEAD = new Set<Pending['kind']>(['commit', 'branch', 'switch', 'pull', 'push']);
const pendingKey = (sessionId: string) => `corral:git-operation:v1:${sessionId}`;
function readPending(sessionId: string): Pending | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey(sessionId)) ?? 'null');
    return value && typeof value.operationId === 'string' ? value : null;
  } catch {
    return null;
  }
}
function writePending(sessionId: string, value: Pending | null) {
  try {
    if (value) sessionStorage.setItem(pendingKey(sessionId), JSON.stringify(value));
    else sessionStorage.removeItem(pendingKey(sessionId));
  } catch {
    /* The receipt is still on the host; only the reopen shortcut is lost. */
  }
}
const FAILURE_KEYS: Record<Exclude<GitWriteFailure, 'author_missing'>, string> = {
  locked: 'writeLocked',
  hook_failed: 'hookFailed',
  signing_unavailable: 'signingUnavailable',
  branch_in_use: 'branchInUse',
  dirty_tree: 'dirtyTree',
  non_fast_forward: 'nonFastForward',
  remote_unavailable: 'remoteUnavailable',
  remote_ahead_unincorporated: 'remoteAheadUnincorporated',
};
const PUSH_FAILURE_KEYS: Partial<Record<GitWriteFailure, string>> = {
  hook_failed: 'hookFailedPush',
  non_fast_forward: 'pushRejected',
};
const pushedKey = (sessionId: string) => `git-pushed:${sessionId}`;
const defaultPushKey = (sessionId: string) => `git-push-default:${sessionId}`;

function finished(pending: Pending, head: string | null | undefined): Said | null {
  const { remote = '', branch = '', from, active } = pending.subject ?? {};
  const area = areaOf(pending);
  const sequence = active === 'rebase' ? 'Rebase' : 'Merge';
  switch (pending.kind) {
    case 'commit':
      return { area, done: 'done.commit' };
    case 'push':
      return { area, done: 'done.push', place: { key: 'to', ref: `${remote}/${branch}` } };
    case 'fetch':
      return { area, done: 'done.fetch', place: { key: 'remote', ref: remote } };
    case 'pull':
      return { area, done: 'done.pull', place: { key: 'remote', ref: remote } };
    case 'merge':
      return {
        area,
        done: head && head === from ? 'done.mergeNoop' : 'done.merge',
        values: { branch },
      };
    case 'rebase':
      return { area, done: 'done.rebase', values: { branch } };
    case 'continue':
      return { area, done: `done.continue${sequence}` };
    case 'abort':
      return { area, done: `done.abort${sequence}` };
    default:
      return null;
  }
}

const typingElsewhere = () => {
  const active = document.activeElement;
  return (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
};

/**
 * User Git observations are separate from Corral's internal snapshot comparisons. In a session
 * copy the same view stages, unstages and commits with a receipt.
 */
export function GitPanel({
  sessionId,
  projectId,
  readOnlyProject,
  shown = true,
  mergeBranch,
  revealBranch = 0,
  onRefresh,
  paddockFailureSaid = false,
  parentLink,
}: {
  sessionId: string;
  projectId: string;
  readOnlyProject?: { bindingId: string };
  shown?: boolean;
  mergeBranch?: string;
  revealBranch?: number;
  onRefresh?: () => void;
  paddockFailureSaid?: boolean;
  parentLink?: ReactElement;
}) {
  const t = useTranslations('Git');
  const { workspaces, workspaceId, mode } = useServices();
  const {
    state: proposalState,
    cancel: cancelProposal,
    observe: observeProposal,
    generate,
  } = useStagedCommitMessage(sessionId);
  const trackProposal = useCallback(
    (node: HTMLElement | null) => {
      if (!node) cancelProposal();
    },
    [cancelProposal],
  );
  // The source the person chose; until then a conversation with a copy starts on its Paddock and
  // one without starts on the original (workbench.md), so nothing reads over an empty view.
  const [chosen, setSource] = useState<'session' | 'project' | null>(null);
  const [revision, setRevision] = useState(0);
  const [copied, setCopied] = useState<{
    sessionId: string;
    present: boolean;
    base?: string;
  } | null>(null);
  const hasCopy = copied?.sessionId === sessionId ? copied.present : null;
  const originalOnly = readOnlyProject !== undefined;
  const source = originalOnly ? 'project' : (chosen ?? (hasCopy === false ? 'project' : 'session'));
  const [linked, setLinked] = useState(false);
  const [unlinked, setUnlinked] = useState(false);
  const [busy, setBusy] = useState<Pending | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<Pending | null>(null);
  const [remoteReview, setRemoteReview] = useState<RebaseOffer | null>(null);
  const [told, setTold] = useState<{ sessionId: string; value: Said } | null>(null);
  const said = told?.sessionId === sessionId ? told.value : null;
  const say = useCallback(
    (value: Said | null) => setTold(value ? { sessionId, value } : null),
    [sessionId],
  );
  // The commit message is kept for this conversation after the screen goes, until a reload or a
  // commit (features/session-panel.md 닫기와 패널 여닫기); a branch name is not.
  const messageKey = `git-commit:${sessionId}`;
  const [typed, setTyped] = useState<{ key: string; text: string }>(() => ({
    key: messageKey,
    text: keptInput<CommitDraft>(messageKey)?.text ?? '',
  }));
  const message =
    typed.key === messageKey ? typed.text : (keptInput<CommitDraft>(messageKey)?.text ?? '');
  const setMessage = useCallback(
    (text: string) => {
      keepInput(messageKey, text === '' ? null : { text });
      setTyped({ key: messageKey, text });
    },
    [messageKey],
  );
  const [runHooks, setRunHooks] = useState(true);
  const authorApi = useProjectGitAuthor(projectId);
  const [authorRead, setAuthorRead] = useState<GitAuthorRead | null>(null);
  const author = useGitAuthor(projectId, authorRead, setAuthorRead);
  const context = useRef({ workspaces, sessionId, workspaceId, author });
  context.current = { workspaces, sessionId, workspaceId, author };
  useEffect(() => {
    const changed = () => setRevision((value) => value + 1);
    window.addEventListener(WORKSPACE_CHANGED, changed);
    return () => window.removeEventListener(WORKSPACE_CHANGED, changed);
  }, []);
  useEffect(() => {
    void revision;
    let live = true;
    if (originalOnly || !workspaces?.binding) return;
    void workspaces.binding(projectId).then(
      (binding) => {
        if (!live) return;
        setLinked(binding !== null);
        setUnlinked(binding === null);
        if (binding)
          void authorApi.read().then(
            (value) => live && setAuthorRead({ projectId, value }),
            () => {},
          );
      },
      () => {
        if (!live) return;
        setLinked(false);
        setUnlinked(false);
      },
    );
    return () => {
      live = false;
    };
  }, [workspaces, projectId, revision, authorApi, originalOnly]);
  useEffect(() => {
    void revision;
    if (originalOnly) return;
    let live = true;
    if (!workspaces || mode !== 'server' || !workspaceId) {
      setCopied({ sessionId, present: true });
      return;
    }
    void workspaces.worktree(sessionId).then(
      (view) =>
        live &&
        setCopied({
          sessionId,
          present: Boolean(view && !view.missing),
          ...(view ? { base: view.baseCommit } : {}),
        }),
      () => live && setCopied({ sessionId, present: true }),
    );
    return () => {
      live = false;
    };
  }, [workspaces, workspaceId, mode, sessionId, revision, originalOnly]);
  const settle = useCallback(
    (
      receipt: GitOperation | GitAdvancedOperation,
      pending: Pending,
      sent?: GitAuthor,
      submitted = false,
    ): Outcome => {
      if (context.current.workspaces !== workspaces || context.current.sessionId !== sessionId)
        return;
      const area = areaOf(pending);
      if (
        receipt.operationId !== pending.operationId ||
        receipt.target.sessionId !== sessionId ||
        receipt.target.hostId !== context.current.workspaceId ||
        (pending.target && canonicalJson(receipt.target) !== canonicalJson(pending.target))
      ) {
        setUnconfirmed(pending);
        say({ area, failed: 'stateChanged' });
        return;
      }
      if (receipt.state === 'running' || receipt.state === 'uncertain') {
        setUnconfirmed(pending);
        return;
      }
      writePending(sessionId, null);
      setUnconfirmed(null);
      if (pending.advanced) {
        const result = (receipt as GitAdvancedOperation).result;
        if (result.kind === 'error' && result.error?.code === 'GIT_AUTHOR_REQUIRED') {
          context.current.author.require();
          say(null);
          return 'author_required';
        }
        const landed = result.kind === 'applied' || result.kind === 'conflicted';
        if (landed && ['merge', 'rebase', 'continue'].includes(pending.kind))
          context.current.author.settled(sent);
        say(
          result.kind === 'error'
            ? {
                area,
                failed: result.error?.code === 'REVISION_CONFLICT' ? 'stateChanged' : 'writeFailed',
                detail: result.error?.message,
              }
            : receipt.state === 'cancelled'
              ? { area, failed: 'writeCancelled' }
              : result.kind === 'applied'
                ? finished(pending, result.head)
                : null,
        );
        if (workspaces && landed) {
          const owner = documentStore(workspaces);
          void Promise.allSettled(
            Object.values(owner.getState().documents)
              .filter(
                (entry) =>
                  canonicalJson(entry.target) === canonicalJson(receipt.target) &&
                  !entry.dirty &&
                  !entry.saving &&
                  !entry.pendingSave &&
                  !entry.conflict,
              )
              .map((entry) => owner.refresh(entry.key)),
          );
          window.dispatchEvent(new Event(WORKSPACE_CHANGED));
        }
        setRevision((value) => value + 1);
        return;
      }
      const result = receipt.result as GitWriteResult | null;
      if (receipt.state === 'succeeded') {
        const applied = result?.kind === 'applied' ? result : null;
        if (pending.kind === 'commit') {
          if (keptInput<CommitDraft>(messageKey)?.submittedAs === pending.operationId)
            setMessage('');
          context.current.author.settled(sent);
        }
        if (pending.kind === 'branch') setBranchName('');
        if (pending.kind === 'push' && area === 'action' && pending.subject?.branch)
          keepInput(pushedKey(sessionId), {
            branch: pending.subject.branch,
            head: pending.subject.from ?? null,
          });
        if (MOVES_HEAD.has(pending.kind)) window.dispatchEvent(new Event(WORKSPACE_CHANGED));
        say(finished(pending, applied?.head));
      } else if (result?.kind === 'error') {
        if (
          receipt.state !== 'cancelled' &&
          (result.code === 'GIT_AUTHOR_REQUIRED' || result.reason === 'author_missing')
        ) {
          context.current.author.require();
          say(null);
          return 'author_required';
        }
        const reason = result.reason === 'author_missing' ? undefined : result.reason;
        const rebase =
          pending.kind === 'pull' &&
          receipt.state === 'failed' &&
          reason === 'non_fast_forward' &&
          result.rebaseTarget
            ? { target: receipt.target, tip: result.rebaseTarget }
            : undefined;
        if (submitted && rebase) setRemoteReview(rebase);
        say(
          receipt.state === 'cancelled'
            ? { area, failed: 'writeCancelled' }
            : reason
              ? {
                  area,
                  failed:
                    (pending.kind === 'push' && PUSH_FAILURE_KEYS[reason]) || FAILURE_KEYS[reason],
                  detail: result.message,
                  ...(rebase ? { rebase } : {}),
                }
              : result.code === 'REVISION_CONFLICT'
                ? { area, failed: 'stateChanged' }
                : { area, failed: 'writeFailed', detail: result.message },
        );
      }
      setRevision((value) => value + 1);
    },
    [sessionId, workspaces, messageKey, setMessage, say],
  );
  const check = useCallback(
    async (pending: Pending) => {
      if (!workspaces?.gitOperation) return;
      try {
        settle(
          await (pending.advanced
            ? workspaces.gitAdvancedOperation(sessionId, pending.operationId)
            : workspaces.gitOperation(sessionId, pending.operationId)),
          pending,
        );
      } catch {
        if (context.current.workspaces === workspaces && context.current.sessionId === sessionId)
          setUnconfirmed(pending);
      }
    },
    [workspaces, sessionId, settle],
  );
  const recoverAdvanced = async (pending: Pending, action: 'reconcile' | 'cancel') => {
    if (!pending.advanced || !pending.target || !workspaces || busy) return;
    setBusy(pending);
    try {
      const value =
        action === 'cancel'
          ? await workspaces.cancelGitAdvanced(sessionId, pending.operationId)
          : await workspaces.reconcileGitAdvanced(sessionId, {
              target: pending.target,
              operationId: pending.operationId,
            });
      settle(value, pending);
    } catch (error) {
      if (context.current.workspaces === workspaces && context.current.sessionId === sessionId) {
        setUnconfirmed(pending);
        say({
          area: areaOf(pending),
          failed: 'writeFailed',
          detail: error instanceof Error ? error.message : undefined,
        });
      }
    } finally {
      if (context.current.workspaces === workspaces && context.current.sessionId === sessionId)
        setBusy(null);
    }
  };
  // A change whose answer never arrived is read back by its own ID, never sent again.
  useEffect(() => {
    const pending = originalOnly ? null : readPending(sessionId);
    setUnconfirmed(null);
    if (pending) void check(pending);
  }, [sessionId, check, originalOnly]);
  const query = useMemo(
    () => ({
      client: workspaces,
      hostId: workspaceId,
      projectId,
      bindingId: readOnlyProject?.bindingId,
      revision,
      mode,
      scope: { kind: source, id: source === 'session' ? sessionId : projectId } as FileBrowseScope,
    }),
    [
      workspaces,
      workspaceId,
      projectId,
      readOnlyProject?.bindingId,
      revision,
      mode,
      source,
      sessionId,
    ],
  );
  const [loaded, setLoaded] = useState<{
    query: typeof query;
    data: GitStatus | null;
    error: boolean;
    /** The session has no working copy: nothing to read, which is not an error. */
    noCopy?: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<{
    query: typeof query;
    side: Side;
    path: string;
  } | null>(null);
  const result = loaded?.query === query ? loaded : null;
  const status = result?.data ?? null;
  const currentStatus = useRef(status);
  currentStatus.current = status;
  const selected = selection?.query === query ? selection : null;
  const [sequenceResult, setSequenceResult] = useState<{
    status: GitStatus;
    value: GitSequenceState;
  } | null>(null);
  const sequence = sequenceResult?.status === status ? sequenceResult.value : null;
  useEffect(() => {
    let live = true;
    if (status?.target.kind !== 'session' || typeof workspaces?.gitSequence !== 'function') return;
    const { kind: _kind, ...target } = status.target;
    void workspaces.gitSequence(sessionId).then(
      (value) => {
        if (
          live &&
          canonicalJson(value.target) === canonicalJson(target) &&
          value.head === status.head.oid &&
          value.indexHash === status.indexHash
        )
          setSequenceResult({ status, value });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [status, workspaces, sessionId]);
  const id = useId();
  // Until the copy is known, the source is not: nothing is read yet.
  const sourceKnown = originalOnly || chosen !== null || hasCopy !== null;
  useEffect(() => {
    let live = true;
    const client = query.client;
    if (!sourceKnown) return;
    if (!client || query.mode !== 'server' || !query.hostId) {
      setLoaded({ query, data: null, error: true });
      return;
    }
    const readStatus = () =>
      void client.gitStatus(query.scope).then(
        (data) => {
          if (!live) return;
          const target = data.target;
          const matches =
            target.kind === query.scope.kind &&
            target.hostId === query.hostId &&
            target.projectId === query.projectId &&
            (query.bindingId === undefined || target.bindingId === query.bindingId) &&
            (target.kind === 'project'
              ? target.projectId === query.scope.id
              : target.sessionId === query.scope.id);
          if (!observeProposal(data)) say({ area: 'action', failed: 'stateChanged' });
          setLoaded({ query, data: matches ? data : null, error: !matches });
        },
        () => {
          if (live) setLoaded({ query, data: null, error: true });
        },
      );
    const copy =
      query.scope.kind === 'session'
        ? client.worktree(query.scope.id).then(
            (view) => Boolean(view && !view.missing),
            () => true,
          )
        : Promise.resolve(true);
    void copy.then((present) => {
      if (!live) return;
      if (!present) {
        setLoaded({ query, data: null, error: false, noCopy: true });
        return;
      }
      readStatus();
    });
    return () => {
      live = false;
    };
  }, [query, sourceKnown, observeProposal, say]);
  const loadKey =
    status && selected
      ? canonicalJson([
          status.target,
          selected.side,
          selected.path,
          status.head.oid,
          status.indexHash,
          revision,
        ])
      : '';
  const loadDiff = async () => {
    if (!status || !selected || !query.client) throw new Error(t('unavailable'));
    const request: GitDiffRequest = {
      target: status.target,
      side: selected.side,
      path: selected.path,
      head: status.head.oid,
      indexHash: status.indexHash,
    };
    let response: GitDiff;
    try {
      response = await query.client.gitDiff(query.scope, request);
    } catch (error) {
      throw new Error(
        t(error instanceof ApiError && error.status === 409 ? 'stateChanged' : 'unavailable'),
      );
    }
    if (
      canonicalJson(response.target) !== canonicalJson(request.target) ||
      response.side !== request.side ||
      response.path !== request.path ||
      response.head !== request.head ||
      response.indexHash !== request.indexHash
    )
      throw new Error(t('stateChanged'));
    if (response.kind === 'unsupported') throw new Error(t('unsupported'));
    return { before: response.before, after: response.after };
  };
  const conflicts = status?.entries.filter((entry) => entry.kind === 'unmerged') ?? [];
  const writable =
    linked &&
    source === 'session' &&
    status?.target.kind === 'session' &&
    Boolean(workspaces?.gitChange);
  const staged = status?.entries.filter((entry) => belongs(entry, 'staged')) ?? [];
  const [branchName, setBranchName] = useState('');
  const [rewriting, setRewriting] = useState<Rewriting | null>(null);
  const [asking, setAsking] = useState<PushAsk | null>(null);
  // The pane re-reads Git after each change; the section stays as the person left it.
  const [branchOpen, setBranchOpen] = useState(Boolean(mergeBranch));
  const [mergeSeen, setMergeSeen] = useState(mergeBranch);
  const [arrival, setArrival] = useState<{ branch: string; under: GitStatus | null } | null>(
    mergeBranch ? { branch: mergeBranch, under: null } : null,
  );
  if (mergeBranch !== mergeSeen) {
    setMergeSeen(mergeBranch);
    setArrival(mergeBranch ? { branch: mergeBranch, under: null } : null);
    if (mergeBranch) setBranchOpen(true);
  }
  if (arrival && !arrival.under && status && sequence) setArrival({ ...arrival, under: status });
  const [revealSeen, setRevealSeen] = useState(0);
  const [summaryFocus, setSummaryFocus] = useState(0);
  if (revealBranch !== revealSeen) {
    setRevealSeen(revealBranch);
    if (revealBranch) {
      setBranchOpen(true);
      setSummaryFocus((previous) => previous + 1);
    }
  }
  const remote =
    status?.head.upstream?.name.split('/')[0] ??
    (status?.remotes?.includes('origin') ? 'origin' : status?.remotes?.[0]);
  const eligible = Boolean(status?.rewrittenPush?.eligible && remote === 'origin');
  const summaryFocused = useRef(0);
  const focusSummary = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !summaryFocus || summaryFocused.current === summaryFocus) return;
      summaryFocused.current = summaryFocus;
      if (!typingElsewhere()) node.focus();
    },
    [summaryFocus],
  );
  const upstream = status?.head.upstream ?? null;
  const upstreamBranch = upstream?.name.split('/').slice(1).join('/');
  const others = status?.branches?.filter((branch) => branch !== status.head.branch) ?? [];
  /** Unsaved documents of this copy stay unsaved; switching would read the other branch. */
  const unsaved = () =>
    workspaces
      ? Object.values(documentStore(workspaces).getState().documents).some(
          (entry) => entry.target.sessionId === sessionId && entry.dirty,
        )
      : false;
  const execute = async (input: GitInput | AdvancedInput, advanced = false): Promise<Outcome> => {
    if (
      !status ||
      currentStatus.current !== status ||
      status.target.kind !== 'session' ||
      !workspaces ||
      !writable ||
      busy ||
      unconfirmed
    )
      return;
    const { kind: _kind, ...target } = status.target;
    const area: Area = AREAS[input.kind] ?? 'changes';
    if (
      canonicalJson(input.target) !== canonicalJson(target) ||
      input.expect.head !== status.head.oid ||
      input.expect.indexHash !== status.indexHash
    ) {
      say({ area, failed: 'stateChanged' });
      return;
    }
    if (
      advanced &&
      !['stage_hunks', 'unstage_hunks'].includes(input.kind) &&
      Object.values(documentStore(workspaces).getState().documents).some(
        (entry) =>
          canonicalJson(entry.target) === canonicalJson(target) &&
          (entry.dirty || entry.saving || entry.pendingSave || entry.conflict),
      )
    ) {
      say({ area, failed: 'unsavedDocuments' });
      return;
    }
    const active = sequence?.sequence?.kind;
    const pending: Pending = {
      operationId: `git_${crypto.randomUUID().replaceAll('-', '')}`,
      kind: input.kind,
      ...(advanced ? { advanced: true, target } : {}),
      area,
      subject: {
        ...('remote' in input ? { remote: input.remote } : {}),
        ...('branch' in input ? { branch: input.branch } : {}),
        from: status.head.oid,
        ...(active === 'merge' || active === 'rebase' ? { active } : {}),
      },
    };
    const command = { ...input, operationId: pending.operationId };
    if (input.kind === 'commit' && keptInput<CommitDraft>(messageKey)?.text === input.message)
      keepInput(messageKey, { text: input.message, submittedAs: pending.operationId });
    writePending(sessionId, pending);
    setBusy(pending);
    say(null);
    try {
      const receipt = advanced
        ? await (command.kind === 'stage_hunks' || command.kind === 'unstage_hunks'
            ? workspaces.changeGitHunks(
                sessionId,
                command as Extract<GitAdvancedCommand, { kind: 'stage_hunks' | 'unstage_hunks' }>,
              )
            : workspaces.changeGitSequence(
                sessionId,
                command as Exclude<GitAdvancedCommand, { kind: 'stage_hunks' | 'unstage_hunks' }>,
              ))
        : await workspaces.gitChange(sessionId, command as GitWriteCommand);
      return settle(receipt, pending, 'author' in command ? command.author : undefined, true);
    } catch (error) {
      if (context.current.workspaces !== workspaces || context.current.sessionId !== sessionId)
        return;
      if (error instanceof ApiError && error.status < 500 && error.status !== 0) {
        writePending(sessionId, null);
        say(
          error.status === 409
            ? { area, failed: 'stateChanged' }
            : { area, failed: 'writeFailed', detail: error.message },
        );
        setRevision((value) => value + 1);
      } else setUnconfirmed(pending);
    } finally {
      if (context.current.workspaces === workspaces && context.current.sessionId === sessionId)
        setBusy(null);
    }
  };
  const change = async (
    body:
      | { kind: 'stage' | 'unstage'; paths: string[] }
      | { kind: 'branch'; name: string }
      | { kind: 'switch'; branch: string }
      | { kind: 'fetch'; remote: string }
      | { kind: 'pull'; remote: string; branch: string }
      | {
          kind: 'push';
          remote: string;
          branch: string;
          runHooks: boolean;
          lease?: Pick<RewrittenPush, 'expectedRemoteOid' | 'submittedHead'>;
        },
  ) => {
    if (body.kind === 'switch' && unsaved()) {
      say({ area: 'branch', failed: 'unsavedDocuments' });
      return;
    }
    if (status?.target.kind !== 'session' || !workspaces?.gitChange || busy || unconfirmed) return;
    const { kind: _kind, ...target } = status.target;
    const hashes =
      body.kind === 'stage'
        ? new Map(
            status.entries
              .filter((entry) => entry.worktreeStatus !== '.')
              .map((entry) => [entry.path, entry.workingHash]),
          )
        : null;
    const command = {
      ...body,
      ...(body.kind === 'stage' &&
      hashes &&
      body.paths.every((path) => hashes.get(path) !== undefined)
        ? { workingHashes: body.paths.map((path) => hashes.get(path) ?? null) }
        : {}),
      target,
      expect: { head: status.head.oid, indexHash: status.indexHash },
    } as GitInput;
    await execute(command);
  };
  const stopped = Boolean(busy || unconfirmed);
  const latestExecute = useRef(execute);
  latestExecute.current = execute;
  const commit = async () => {
    if (
      !shown ||
      stopped ||
      author.blocked ||
      !staged.length ||
      status?.truncated ||
      status?.target.kind !== 'session'
    )
      return;
    const { kind: _kind, ...target } = status.target;
    const expect = { head: status.head.oid, indexHash: status.indexHash };
    const input = {
      kind: 'commit' as const,
      target,
      expect,
      staged: staged.map((entry) => entry.path),
      runHooks,
      ...(author.provided ? { author: author.provided } : {}),
    };
    if (message.trim()) {
      cancelProposal();
      await execute({ ...input, message });
      return;
    }
    if (!status.commitMessageModelReady) return;
    say(null);
    let proposed: string | undefined;
    try {
      proposed = await generate({
        operationId: `message_${crypto.randomUUID().replaceAll('-', '')}`,
        target,
        expect,
      });
    } catch {
      say({ area: 'action', failed: 'stateChanged' });
      setRevision((value) => value + 1);
      return;
    }
    if (!proposed) return;
    if (!currentStatus.current) {
      say({ area: 'action', failed: 'stateChanged' });
      return;
    }
    await latestExecute.current({ ...input, message: proposed });
  };
  const notice = (area: Area) => {
    if (!said) return null;
    const place = FOLDED.has(said.area) && !branchOpen ? 'changes' : said.area;
    if (place !== area) return null;
    if ('done' in said) {
      const elsewhere =
        said.place && ![upstream?.name, upstream?.name.split('/')[0]].includes(said.place.ref)
          ? said.place
          : null;
      return (
        <p role="status" className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption">
          <Check aria-hidden="true" className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0 break-words">
            {elsewhere
              ? t(`${said.done}${elsewhere.key === 'to' ? 'To' : 'From'}`, {
                  [elsewhere.key]: elsewhere.ref,
                })
              : t(said.done, said.values)}
          </span>
        </p>
      );
    }
    const cancelled = said.failed === 'writeCancelled';
    return (
      <div
        role={cancelled ? 'status' : 'alert'}
        className={`flex min-w-0 flex-col gap-1 text-caption ${cancelled ? 'text-muted-foreground' : 'text-destructive'}`}
      >
        <span>{t(said.failed)}</span>
        {said.rebase &&
        status?.target.kind === 'session' &&
        status.target.copyGeneration === said.rebase.target.copyGeneration ? (
          <Button
            variant="tertiary"
            className="self-start"
            onClick={() => setRemoteReview(said.rebase ?? null)}
          >
            {t('rebaseOnto', { branch: branchLabel(said.rebase.tip.ref) })}
          </Button>
        ) : null}
        {said.detail && said.failed !== 'stateChanged' ? (
          <details className="text-muted-foreground">
            <summary className="cursor-pointer">{t('gitOutput')}</summary>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling output is reached by keyboard
              tabIndex={0}
              className={cn(
                'm-0 mt-1 max-h-40 select-text overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 font-mono text-foreground',
                focusRing,
              )}
            >
              {said.detail}
            </pre>
          </details>
        ) : null}
      </div>
    );
  };
  const sequenceControls =
    writable && workspaces && sequence && status ? (
      <GitSequence
        sessionId={sessionId}
        status={status}
        state={sequence}
        owner={documentStore(workspaces)}
        disabled={stopped}
        runHooks={runHooks}
        onRunHooksChange={setRunHooks}
        author={author}
        onCommand={(command) => execute(command, true)}
        said={notice('sequence')}
        {...(remoteReview && canonicalJson(remoteReview.target) === canonicalJson(sequence.target)
          ? { remoteTip: remoteReview.tip }
          : {})}
        onRemoteClose={() => setRemoteReview(null)}
        onRemoteRefresh={(tip) => {
          setRemoteReview({ target: sequence.target, tip });
          setRevision((value) => value + 1);
        }}
        {...(mergeBranch ? { preferredBranch: mergeBranch } : {})}
        openReview={Boolean(arrival && arrival.branch === mergeBranch && arrival.under === status)}
      />
    ) : null;
  const head = status?.head;
  const pushed = keptInput<{ branch: string; head: string | null }>(pushedKey(sessionId));
  const pushRemote = status?.pushRemotes?.find((row) => row.remote === remote);
  const diverged = Boolean(upstream?.ahead && upstream.behind);
  const sendable =
    writable && remote && head?.branch && !head.detached && !head.unborn && !sequence?.sequence
      ? { remote, branch: head.branch }
      : null;
  const unmoved =
    (pushed?.branch === head?.branch && pushed?.head === head?.oid) ||
    (copied?.sessionId === sessionId && copied.base === head?.oid);
  const firstCount = upstream ? null : (pushRemote?.firstPushCommitCount ?? null);
  const push =
    !sendable || eligible
      ? null
      : upstream && upstreamBranch === sendable.branch
        ? upstream.ahead === 0
          ? null
          : { ...sendable, count: upstream.ahead, behind: upstream.behind ?? 0 }
        : firstCount === 0 || (firstCount === null && unmoved)
          ? null
          : { ...sendable, count: firstCount, behind: 0, publish: true };
  const rewrite = sendable && eligible && status?.rewrittenPush ? status.rewrittenPush : null;
  const pushing = busy?.kind === 'push';
  const sendPush = (value: { remote: string; branch: string }) =>
    void change({ kind: 'push', remote: value.remote, branch: value.branch, runHooks });
  const reasonId = `${id}-held`;
  const heldBy = push?.behind || unconfirmed || (busy && !pushing) ? reasonId : undefined;
  const cancelPush =
    pushing && busy ? (
      <Button
        type="button"
        variant="tertiary"
        onClick={() => void workspaces?.cancelGitOperation?.(sessionId, busy.operationId)}
      >
        {t('cancel')}
      </Button>
    ) : null;
  const pushControl = (variant: 'primary' | 'tertiary') =>
    rewrite && sendable ? (
      <>
        <Button
          type="button"
          variant={variant}
          tone="warning"
          disabled={stopped}
          aria-describedby={heldBy}
          onClick={() => setRewriting({ ...rewrite, ...sendable })}
        >
          {pushing ? t('pushing') : t('pushRewritten')}
        </Button>
        {cancelPush}
      </>
    ) : push ? (
      <>
        <Button
          type="button"
          variant={variant}
          disabled={stopped || push.behind > 0}
          aria-describedby={heldBy}
          onClick={() => {
            if (pushRemote?.defaultBranch === push.branch && !keptInput(defaultPushKey(sessionId)))
              setAsking({ ...push, head: head?.oid ?? null });
            else sendPush(push);
          }}
        >
          {pushing
            ? t('pushing')
            : push.count !== null
              ? t('pushCount', { count: push.count })
              : 'publish' in push
                ? t('publish', { remote: push.remote })
                : t('push')}
        </Button>
        {cancelPush}
      </>
    ) : null;
  const toParent = source === 'session' ? parentLink : undefined;
  const mergeControl = (variant: 'primary' | 'tertiary') =>
    toParent ? (
      <Button variant={variant} render={toParent}>
        {t('mergeIntoParent')}
      </Button>
    ) : null;
  const hooksSwitch = (
    <Switch
      className="px-0"
      label={t('runHooks')}
      checked={runHooks}
      onToggle={() => setRunHooks(!runHooks)}
    />
  );
  return (
    <section
      key={JSON.stringify([workspaceId, projectId, sessionId])}
      ref={shown && source === 'session' ? trackProposal : null}
      aria-label={t('title')}
      className="flex min-w-0 flex-col gap-3"
    >
      {!originalOnly ? (
        <div className="flex flex-wrap items-end gap-2">
          <Select
            label={t('source')}
            value={source}
            onValueChange={(value) => setSource(value as 'session' | 'project')}
            options={[
              { value: 'session', label: t('sessionSource') },
              { value: 'project', label: t('projectSource') },
            ]}
          />
          <Button
            variant="tertiary"
            disabled={!result}
            onClick={() => {
              setRevision((value) => value + 1);
              onRefresh?.();
            }}
          >
            {t('refresh')}
          </Button>
        </div>
      ) : null}
      {!result ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t('loading')}
        </p>
      ) : result.error &&
        !(paddockFailureSaid && source === 'session') &&
        !(unlinked && source === 'project') ? (
        <p role="alert" className="text-caption text-muted-foreground">
          {t('unavailable')}
        </p>
      ) : null}
      {status ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption">
            {status.head.branch ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="sr-only">{t('branch')}: </span>
                <span className="break-all font-mono">{status.head.branch}</span>
              </span>
            ) : null}
            {upstream ? (
              <span className="break-all font-mono text-muted-foreground" title={upstream.name}>
                <span className="sr-only">
                  {t('upstream')}: {upstream.name}
                </span>
                <span aria-hidden="true">
                  {`→ ${upstreamBranch === status.head.branch ? upstream.name.split('/')[0] : upstream.name}`}
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground">{t('noUpstream')}</span>
            )}
            {upstream?.ahead && push?.count == null ? (
              <span>{t('ahead', { count: upstream.ahead })}</span>
            ) : null}
            {upstream?.behind && !push?.behind ? (
              <span>{t('behind', { count: upstream.behind })}</span>
            ) : null}
            {status.head.detached ? <span>{t('detached')}</span> : null}
            {status.head.unborn ? <span>{t('unborn')}</span> : null}
            {status.head.shallow ? <span>{t('shallow')}</span> : null}
            {status.head.oid ? (
              <span className="text-muted-foreground" title={status.head.oid}>
                <span className="sr-only">{t('head')}: </span>
                <code>{shortHash(status.head.oid)}</code>
              </span>
            ) : null}
          </div>
          {writable || toParent ? (
            <div className="flex min-w-0 flex-col gap-2 empty:hidden">
              {!writable ? (
                <div className="flex">{mergeControl('primary')}</div>
              ) : sequence?.sequence ? (
                sequenceControls
              ) : staged.length ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void commit();
                  }}
                >
                  <Textarea
                    id="git-commit-message"
                    aria-label={t('commitMessage')}
                    placeholder={t(
                      status.commitMessageModelReady ? 'proposal.placeholder' : 'commitMessage',
                    )}
                    rows={2}
                    value={message}
                    onChange={(event) => {
                      cancelProposal();
                      setMessage(event.target.value);
                    }}
                  />
                  {proposalState === 'failed' ? (
                    <p role="alert" className="text-caption text-destructive">
                      {t('proposal.failed')}
                    </p>
                  ) : null}
                  <GitAuthorField model={author} label={t('author.label')} disabled={stopped} />
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Button
                      type="submit"
                      disabled={
                        status.truncated ||
                        (!message.trim() && !status.commitMessageModelReady) ||
                        proposalState === 'writing' ||
                        author.blocked ||
                        stopped
                      }
                    >
                      {proposalState === 'writing'
                        ? t('proposal.writing')
                        : busy?.kind === 'commit'
                          ? t('committing')
                          : t('commit', { count: staged.length })}
                    </Button>
                    {proposalState === 'writing' ? (
                      <Button type="button" variant="tertiary" onClick={cancelProposal}>
                        {t('cancel')}
                      </Button>
                    ) : busy?.kind === 'commit' ? (
                      <Button
                        type="button"
                        variant="tertiary"
                        onClick={() =>
                          void workspaces?.cancelGitOperation?.(sessionId, busy.operationId)
                        }
                      >
                        {t('cancel')}
                      </Button>
                    ) : null}
                    {mergeControl('tertiary') ?? pushControl('tertiary')}
                    {hooksSwitch}
                  </div>
                </form>
              ) : toParent || push || rewrite ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  {mergeControl('primary')}
                  {pushControl(toParent ? 'tertiary' : 'primary')}
                  {!runHooks || (said && 'failed' in said && said.failed === 'hookFailedPush')
                    ? hooksSwitch
                    : null}
                </div>
              ) : null}
              {push && push.behind > 0 ? (
                <p id={reasonId} className="text-caption text-muted-foreground">
                  {t('pushDiverged', { count: push.behind })}
                </p>
              ) : heldBy && !unconfirmed ? (
                <span id={reasonId} className="sr-only">
                  {t('changing')}
                </span>
              ) : null}
              {writable ? notice('action') : null}
            </div>
          ) : null}
          {writable ? (
            <details
              className="text-caption"
              open={branchOpen}
              onToggle={(event) => setBranchOpen(event.currentTarget.open)}
            >
              <summary
                ref={focusSummary}
                className="cursor-pointer select-none py-1"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('branchActions')}
              </summary>
              <div className="flex flex-col gap-2 pt-1">
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (branchName.trim()) void change({ kind: 'branch', name: branchName.trim() });
                  }}
                >
                  <Input
                    aria-label={t('newBranch')}
                    placeholder={t('newBranch')}
                    value={branchName}
                    onChange={(event) => setBranchName(event.target.value)}
                    className="w-48"
                  />
                  <Button type="submit" variant="tertiary" disabled={!branchName.trim() || stopped}>
                    {t('createBranch')}
                  </Button>
                </form>
                {others.length ? (
                  <ul className="flex flex-wrap gap-1">
                    {others.slice(0, 20).map((branch) => (
                      <li key={branch}>
                        <Button
                          variant="ghost"
                          aria-label={t('switchTo', { branch })}
                          title={t('switchTo', { branch })}
                          disabled={stopped}
                          onClick={() => void change({ kind: 'switch', branch })}
                        >
                          <span className="font-mono">{branch}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {notice('branch')}
                {remote ? (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      variant="tertiary"
                      disabled={stopped}
                      onClick={() => void change({ kind: 'fetch', remote })}
                    >
                      {t('fetch')}
                    </Button>
                    {diverged ? null : (
                      <Button
                        variant="tertiary"
                        disabled={!status.head.branch || stopped}
                        onClick={() =>
                          void change({
                            kind: 'pull',
                            remote,
                            branch: upstreamBranch || (status.head.branch ?? ''),
                          })
                        }
                      >
                        {t('pull')}
                      </Button>
                    )}
                  </div>
                ) : null}
                {notice('remote')}
                {!sequence?.sequence ? sequenceControls : null}
              </div>
            </details>
          ) : null}
          {status.filtersDisabled ? (
            <p className="text-caption text-muted-foreground">{t('rawContent')}</p>
          ) : null}
          {status.truncated ? (
            <p role="status" className="text-caption text-warning">
              {t('truncated')}
            </p>
          ) : null}
          {unconfirmed ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 text-caption text-warning"
            >
              <span id={push?.behind ? undefined : reasonId}>{t('unconfirmed')}</span>
              <Button
                variant="tertiary"
                disabled={Boolean(busy)}
                onClick={() => void check(unconfirmed)}
              >
                {t('checkAgain')}
              </Button>
              {unconfirmed.advanced ? (
                <>
                  <Button
                    variant="tertiary"
                    disabled={Boolean(busy)}
                    onClick={() => void recoverAdvanced(unconfirmed, 'reconcile')}
                  >
                    {t('reconcile')}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={Boolean(busy)}
                    onClick={() => void recoverAdvanced(unconfirmed, 'cancel')}
                  >
                    {t('cancel')}
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
          {busy?.advanced && !unconfirmed ? (
            <div role="status" className="flex flex-wrap items-center gap-2 text-caption">
              <span>{t('advancedRunning')}</span>
              <Button
                variant="tertiary"
                onClick={() =>
                  void workspaces
                    ?.cancelGitAdvanced(sessionId, busy.operationId)
                    .then((value) => settle(value, busy))
                    .catch(() => setUnconfirmed(busy))
                }
              >
                {t('cancel')}
              </Button>
            </div>
          ) : null}
          {notice('changes')}
          {!status.entries.length ? (
            <p className="text-caption text-muted-foreground">{t('noChanges')}</p>
          ) : null}
          {sides.map((side) => {
            const entries = status.entries.filter((entry) => belongs(entry, side));
            return (
              <section key={side} aria-labelledby={`${id}-${side}`} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <h3
                    id={`${id}-${side}`}
                    className="text-caption"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {t(side)} · {entries.length}
                  </h3>
                  {writable && entries.length > 1 ? (
                    <Button
                      variant="ghost"
                      disabled={Boolean(busy || unconfirmed)}
                      onClick={() =>
                        void change({
                          kind: side === 'staged' ? 'unstage' : 'stage',
                          paths: changePaths(entries, side),
                        })
                      }
                    >
                      {t(side === 'staged' ? 'unstageAll' : 'stageAll')}
                    </Button>
                  ) : null}
                </div>
                <ul className="flex flex-col gap-0.5">
                  {entries.map((entry) => (
                    <li key={entry.path} className="flex items-start gap-1">
                      <Button
                        size="row"
                        variant="ghost"
                        data-git-side={side}
                        data-path={entry.path}
                        aria-pressed={selected?.side === side && selected.path === entry.path}
                        onClick={() => setSelection({ query, side, path: entry.path })}
                        className="flex-1 flex-wrap gap-x-2"
                      >
                        <span className="whitespace-pre-wrap break-all font-mono">
                          {entry.originalPath ? `${entry.originalPath} → ` : ''}
                          {entry.path}
                        </span>
                        <span className="text-muted-foreground">
                          {side === 'staged' ? entry.indexStatus : entry.worktreeStatus}
                          {entry.submodule ? ` · ${t('submodule')}` : ''}
                        </span>
                      </Button>
                      {writable ? (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={t(side === 'staged' ? 'unstage' : 'stage', {
                            path: entry.path,
                          })}
                          title={t(side === 'staged' ? 'unstage' : 'stage', { path: entry.path })}
                          disabled={Boolean(busy || unconfirmed)}
                          onClick={() =>
                            void change({
                              kind: side === 'staged' ? 'unstage' : 'stage',
                              paths: changePaths([entry], side),
                            })
                          }
                        >
                          {side === 'staged' ? <Minus /> : <Plus />}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {conflicts.length ? (
            <section aria-labelledby={`${id}-conflicts`} className="flex flex-col gap-1">
              <h3
                id={`${id}-conflicts`}
                className="text-caption"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('conflicts')} · {conflicts.length}
              </h3>
              {sequence && typeof workspaces?.gitConflict === 'function' ? (
                <GitConflicts
                  api={workspaces}
                  owner={documentStore(workspaces)}
                  state={sequence}
                  writable={Boolean(writable)}
                  disabled={Boolean(busy || unconfirmed)}
                  onStage={async (command) => {
                    await execute(command);
                  }}
                />
              ) : (
                <>
                  <p className="text-caption text-warning">{t('conflictUnavailable')}</p>
                  <ul>
                    {conflicts.map((entry) => (
                      <li
                        key={entry.path}
                        className="whitespace-pre-wrap break-all font-mono text-caption"
                      >
                        {entry.path}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ) : null}
          {selected ? (
            <section
              aria-label={t(`comparison.${selected.side}`)}
              className="flex min-w-0 flex-col gap-2"
            >
              <h3 className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
                {t(`comparison.${selected.side}`)}
              </h3>
              {writable &&
              status.target.kind === 'session' &&
              selected.side !== 'untracked' &&
              typeof workspaces?.gitHunks === 'function' ? (
                <GitHunks
                  key={loadKey}
                  sessionId={sessionId}
                  request={{
                    target: status.target,
                    side: selected.side,
                    path: selected.path,
                    head: status.head.oid,
                    indexHash: status.indexHash,
                  }}
                  disabled={Boolean(busy || unconfirmed)}
                  onCommand={async (command) => {
                    await execute(command, true);
                  }}
                />
              ) : null}
              <FileDiff key={loadKey} path={selected.path} loadKey={loadKey} load={loadDiff} />
            </section>
          ) : null}
        </>
      ) : null}
      <PushDefaultDialog
        scope="conversation"
        value={asking}
        onKeep={() => setAsking(null)}
        onConfirm={(value) => {
          setAsking(null);
          keepInput(defaultPushKey(sessionId), true);
          sendPush(value);
        }}
      />
      <RewrittenPushDialog
        value={rewriting}
        onKeep={() => setRewriting(null)}
        onConfirm={(value) => {
          setRewriting(null);
          void change({
            kind: 'push',
            remote: value.remote,
            branch: value.branch,
            runHooks,
            lease: {
              expectedRemoteOid: value.expectedRemoteOid,
              submittedHead: value.submittedHead,
            },
          });
        }}
      />
    </section>
  );
}

type Rewriting = RewrittenPush & { remote: string; branch: string };

function RewrittenPushDialog({
  value,
  onKeep,
  onConfirm,
}: {
  value: Rewriting | null;
  onKeep(): void;
  onConfirm(value: Rewriting): void;
}) {
  const t = useTranslations('Git');
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onKeep()}>
      <DialogContent
        initialFocus={keep}
        showCloseButton={false}
        className="flex flex-col gap-4 p-6"
      >
        <DialogTitle>{t('rewritten.title')}</DialogTitle>
        {value ? (
          <div className="flex flex-col gap-2">
            <code
              className="block rounded-lg bg-muted px-3 py-2 font-mono text-caption break-all"
              title={`${value.expectedRemoteOid} → ${value.submittedHead}`}
            >
              {`${value.remote}/${value.branch} `}
              <span className="inline-block whitespace-nowrap">
                {`${shortHash(value.expectedRemoteOid)} → ${shortHash(value.submittedHead)}`}
              </span>
            </code>
            <p className="text-body">{t('rewritten.count', { count: value.remoteCommitCount })}</p>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={keep} variant="secondary" onClick={onKeep}>
            {t('rewritten.keep')}
          </Button>
          <Button tone="warning" onClick={() => value && onConfirm(value)}>
            {t('rewritten.confirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

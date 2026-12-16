import { ApiError } from '@corral/client';
import {
  canonicalJson,
  type DeletedPullRequestBranch,
  type MergedPullRequest,
  PullRequestMergeTarget,
} from '@corral/contracts';
import { useRef, useState } from 'react';
import { useServices } from '../services.tsx';
import { newId } from './PullRequestDialog.tsx';
import { serverResult } from './workspaceReading.ts';

export type PrAction = 'merge' | 'delete';
interface Journal {
  target: PullRequestMergeTarget;
  merged?: MergedPullRequest;
  deleted?: DeletedPullRequestBranch;
  pending?: { action: PrAction; id: string };
}
const reasons = {
  pr_changed: 'changed',
  branch_moved: 'changed',
  operation_changed: 'changed',
  remote_refused: 'changed',
  not_mergeable: 'notMergeable',
  checks_not_passed: 'checks',
  branch_is_base: 'child',
  branch_in_use: 'child',
  branch_not_deletable: 'keep',
  gh_missing: 'ghMissing',
  gh_signed_out: 'signedOut',
  read_failed: 'readFailed',
} as const;

export function pullRepository(url: string, number: number) {
  const match = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/pull\/(\d+)$/i.exec(url);
  return match?.[2] === String(number) ? (match[1]?.toLowerCase() ?? null) : null;
}
export function usePullRequestSettlement(
  sessionId: string,
  number: number,
  onChanged: () => void,
  repository: string | null,
  generation: number | undefined,
) {
  const { workspaces, workspaceId } = useServices();
  const key = 'corral:pr-settlement:' + JSON.stringify([workspaceId, sessionId, number]);
  const [record, setRecord] = useState<Journal | null>(() => {
    try {
      const journal = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Journal | null;
      const parsed = PullRequestMergeTarget.safeParse(journal?.target);
      if (
        !journal ||
        !parsed.success ||
        parsed.data.repository.toLowerCase() !== repository ||
        parsed.data.copyGeneration !== generation ||
        parsed.data.number !== number
      )
        return null;
      if (
        journal.merged &&
        (journal.merged.number !== number ||
          pullRepository(journal.merged.url, number) !== repository)
      )
        return null;
      if (
        journal.deleted &&
        (journal.deleted.number !== number || journal.deleted.branch !== parsed.data.head.branch)
      )
        return null;
      return journal;
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const active = useRef(false);
  const save = (j: Journal) => {
    sessionStorage.setItem(key, JSON.stringify(j));
    setRecord({ ...j });
  };
  const run = async (action: PrAction, target: PullRequestMergeTarget) => {
    if (
      active.current ||
      number !== target.number ||
      target.repository.toLowerCase() !== repository ||
      target.copyGeneration !== generation
    )
      return;
    const same = record && canonicalJson(record.target) === canonicalJson(target);
    if (record?.pending && (!same || action !== record.pending.action)) return;
    if (action === 'delete' && same && record?.deleted) return;
    const journal: Journal = same && record ? { ...record } : { target };
    const operationId = record?.pending?.id ?? newId('pr');
    active.current = true;
    setBusy(true);
    setFailure(null);
    try {
      journal.pending = { action, id: operationId };
      save(journal);
      const command = { operationId, target };
      if (action === 'merge') {
        const merged = await serverResult(workspaces?.mergePullRequest?.(sessionId, command));
        if (merged.number !== number || pullRepository(merged.url, number) !== repository)
          throw new ApiError(409, 'REQUEST_OUTCOME_UNKNOWN', 'REQUEST_OUTCOME_UNKNOWN');
        journal.merged = merged;
      } else {
        const deleted = await serverResult(
          workspaces?.deletePullRequestBranch?.(sessionId, command),
        );
        if (deleted.number !== number || deleted.branch !== target.head.branch)
          throw new ApiError(409, 'REQUEST_OUTCOME_UNKNOWN', 'REQUEST_OUTCOME_UNKNOWN');
        journal.deleted = deleted;
      }
      delete journal.pending;
      save(journal);
      onChanged();
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status > 0 &&
        e.code !== 'UNKNOWN' &&
        e.code !== 'REQUEST_OUTCOME_UNKNOWN'
      ) {
        delete journal.pending;
        save(journal);
        const fallback =
          e.code === 'REVISION_CONFLICT'
            ? 'changed'
            : e.code === 'PULL_REQUEST_READ_FAILED'
              ? 'readFailed'
              : 'failed';
        setFailure(reasons[e.reason as keyof typeof reasons] ?? fallback);
      } else setFailure('unknown');
      onChanged();
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return { record, busy, failure, run };
}

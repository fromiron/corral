import type { JoinWorktreeChoice, JoinWorktrees } from '@corral/contracts';
import type { ApprovalView } from '@corral/core';
import { type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AgentStatusIcon, Badge, Button, fontWeights, SizeScope } from './index.ts';
import { requestCard } from './RequestCard.tsx';

export type JoinBranch = { armIndex: number; branch: string };
export type MergeInGit = (approval: ApprovalView, armIndex?: number) => Promise<JoinBranch[]>;

const byArm = (items: readonly JoinBranch[]) =>
  [...new Map(items.map((item) => [item.armIndex, item])).values()].sort(
    (a, b) => a.armIndex - b.armIndex,
  );

export function JoinWorktreesCard({
  approval,
  join,
  head,
  compact,
  readOnly,
  busy,
  onDecide,
  onMergeInGit,
  knownBranches,
}: {
  approval: ApprovalView;
  join: JoinWorktrees;
  head: ReactNode;
  compact: boolean;
  readOnly: boolean;
  busy: boolean;
  onDecide: (routeId: JoinWorktreeChoice) => void;
  onMergeInGit?: MergeInGit | undefined;
  knownBranches?: readonly JoinBranch[] | undefined;
}) {
  const t = useTranslations('Approvals.join');
  const reason = useId();
  const [merging, setMerging] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<JoinBranch[]>([]);
  const branches = byArm([...(knownBranches ?? []), ...created]);
  const conflicts = new Set(join.conflictFiles);
  const ready = join.canApply && join.mergeStatus === 'clean';
  const blocked =
    join.mergeStatus === 'conflict'
      ? t('conflict', { count: join.conflictFiles.length })
      : join.mergeStatus === 'indeterminate'
        ? t('indeterminate')
        : join.canApply
          ? null
          : t('blocked');
  const mergeInGit = async (armIndex?: number) => {
    if (!onMergeInGit) return;
    setMerging(true);
    setFailure(null);
    try {
      const made = await onMergeInGit(approval, armIndex);
      setCreated((previous) => byArm([...previous, ...made]));
    } catch (cause) {
      setFailure(
        t('materializeFailed', {
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      );
    } finally {
      setMerging(false);
    }
  };
  const arms = [...join.arms].sort((a, b) => a.armIndex - b.armIndex);
  const mergeFirst = Boolean(blocked && onMergeInGit && !branches.length);
  const merger = !readOnly && onMergeInGit;
  const decisions = readOnly ? null : (
    <SizeScope size="compact">
      {onMergeInGit ? (
        <span className={compact ? 'flex basis-full' : 'mr-auto flex'}>
          <Button
            variant={mergeFirst ? 'primary' : 'tertiary'}
            data-approval-action={mergeFirst ? 'primary' : undefined}
            disabled={busy || merging}
            onClick={() => void mergeInGit()}
          >
            {t('mergeInGit')}
          </Button>
        </span>
      ) : null}
      <span className="flex flex-wrap justify-end gap-2">
        <Button
          variant={blocked && !mergeFirst ? 'primary' : 'secondary'}
          disabled={busy}
          data-approval-action={blocked && !mergeFirst ? 'primary' : 'route'}
          onClick={() => onDecide('continue_without_apply')}
        >
          {t('continue')}
        </Button>
        <Button
          variant={!blocked ? 'primary' : mergeFirst ? 'tertiary' : 'secondary'}
          data-approval-action={!blocked ? 'primary' : 'route'}
          disabled={busy || !ready}
          {...(blocked ? { 'aria-describedby': reason } : {})}
          onClick={() => onDecide('apply_and_continue')}
        >
          {t('apply')}
        </Button>
      </span>
    </SizeScope>
  );
  return (
    <>
      {compact ? (
        <div className="flex items-center gap-2.5 px-3 py-2">
          <AgentStatusIcon status="waiting" size={14} />
          <p
            className="min-w-0 text-body text-foreground [overflow-wrap:anywhere]"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {t('title')}
          </p>
        </div>
      ) : (
        head
      )}
      <div className={compact ? 'flex min-w-0 flex-col gap-2 px-3 pb-2' : requestCard.body}>
        {compact ? null : <p className="text-muted-foreground">{t('explain')}</p>}
        <ul className="flex min-w-0 flex-col">
          {arms.map((arm) => {
            const clashing = arm.changedFiles.filter((path) => conflicts.has(path));
            const branch = branches.find((item) => item.armIndex === arm.armIndex)?.branch;
            return (
              <li key={arm.armIndex} data-join-arm={arm.armIndex}>
                <details>
                  <summary className="-mx-1.5 min-h-7 w-auto items-center px-1.5 py-1 hover:bg-hover">
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                      <span className="min-w-0 truncate text-foreground">{arm.firstStepLabel}</span>
                      {branch ? (
                        <span className="min-w-0 truncate font-mono text-caption text-muted-foreground">
                          {branch}
                        </span>
                      ) : null}
                    </span>
                    {clashing.length ? (
                      <Badge variant="dot" size="compact" color="red" className="shrink-0">
                        {t('conflicts', { count: clashing.length })}
                      </Badge>
                    ) : null}
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {arm.changedFiles.length
                        ? t('files', { count: arm.changedFiles.length })
                        : t('noChanges')}
                    </span>
                  </summary>
                  {arm.changedFiles.length ? (
                    <div className="-m-1 max-h-40 overflow-auto p-1">
                      <ul className="flex flex-col gap-0.5 py-1 pl-2 font-mono text-caption">
                        {arm.changedFiles.map((path) => (
                          <li
                            key={path}
                            className={
                              conflicts.has(path) ? 'text-destructive' : 'text-muted-foreground'
                            }
                          >
                            <span className="break-all">{path}</span>
                            {conflicts.has(path) ? (
                              <span className="font-sans">{` · ${t('conflictMark')}`}</span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {merger && arm.changedFiles.length ? (
                    <SizeScope size="compact">
                      <div className="flex pb-1 pl-2">
                        <Button
                          variant="tertiary"
                          disabled={busy || merging}
                          onClick={() => void mergeInGit(arm.armIndex)}
                        >
                          {t('mergeArm')}
                        </Button>
                      </div>
                    </SizeScope>
                  ) : null}
                </details>
              </li>
            );
          })}
        </ul>
        {blocked ? (
          <p id={reason} role="status" className="text-warning">
            {blocked}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-destructive">
            {failure}
          </p>
        ) : null}
        {compact && decisions ? (
          <div className="flex flex-wrap items-center justify-end gap-2">{decisions}</div>
        ) : null}
      </div>
      {compact || !decisions ? null : (
        <div data-request-foot className={requestCard.foot}>
          {decisions}
        </div>
      )}
    </>
  );
}

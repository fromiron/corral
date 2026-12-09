import {
  canonicalJson,
  type GitRefTip,
  type GitSequenceCommand,
  type GitSequenceState,
  type GitStatus,
} from '@corral/contracts';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTitle,
  fontWeights,
  Select,
  Switch,
} from '@corral/react/components';
import { type ReactNode, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import { shortHash } from './automation.ts';
import type { DocumentStore } from './documents/store.ts';
import { GitAuthorField, type GitAuthorModel } from './GitAuthorField.tsx';
import { branchLabel } from './gitBrowseData.ts';

type WithoutOperation<T> = T extends unknown ? Omit<T, 'operationId'> : never;
export type GitSequenceInput = WithoutOperation<GitSequenceCommand>;
interface Props {
  sessionId: string;
  status: GitStatus;
  state: GitSequenceState | null;
  owner: DocumentStore;
  disabled: boolean;
  runHooks: boolean;
  author: GitAuthorModel;
  onRunHooksChange(value: boolean): void;
  onCommand(command: GitSequenceInput): Promise<'author_required' | undefined>;
  preferredBranch?: string;
  remoteTip?: GitRefTip;
  onRemoteClose?(): void;
  onRemoteRefresh?(tip: GitRefTip): void;
  openReview?: boolean;
  said?: ReactNode;
}
type Review = {
  snapshot: string;
  base: Pick<GitSequenceInput, 'target' | 'expect' | 'sequenceIdentity' | 'workingTreeHash'>;
  paths: string[];
  originalHead: string | null;
  branch: string | null;
  active: 'merge' | 'rebase';
} & (
  | { kind: 'merge' | 'rebase'; pick: { name: string; oid: string; trackingRef?: string } }
  | { kind: 'continue' | 'abort' }
);

export function GitSequence(props: Props) {
  return (
    <SequenceControls key={canonicalJson([props.sessionId, props.status.target])} {...props} />
  );
}

function SequenceControls({
  sessionId,
  status,
  state,
  owner,
  disabled,
  runHooks,
  author,
  onRunHooksChange,
  onCommand,
  preferredBranch,
  remoteTip,
  onRemoteClose,
  onRemoteRefresh,
  openReview = false,
  said,
}: Props) {
  const t = useTranslations('GitSequence');
  const ta = useTranslations('Git.author');
  const tg = useTranslations('Git');
  const { documents } = useSyncExternalStore(owner.subscribe, owner.getState, owner.getState);
  const [selected, setSelected] = useState(preferredBranch ?? '');
  const [preferredSeen, setPreferredSeen] = useState(preferredBranch);
  if (preferredBranch !== preferredSeen) {
    setPreferredSeen(preferredBranch);
    if (preferredBranch) setSelected(preferredBranch);
  }
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const { kind: _kind, ...statusTarget } = status.target;
  const matches =
    state &&
    status.target.kind === 'session' &&
    status.target.sessionId === sessionId &&
    canonicalJson(state.target) === canonicalJson(statusTarget) &&
    state.head === status.head.oid &&
    state.indexHash === status.indexHash;
  const snapshot = matches
    ? canonicalJson([state, status.head.branch, status.entries, status.truncated])
    : null;
  const hasDrafts = () =>
    state &&
    Object.values(owner.getState().documents).some(
      (entry) =>
        canonicalJson(entry.target) === canonicalJson(state.target) &&
        (entry.dirty || entry.saving || entry.pendingSave || entry.conflict),
    );
  const drafts =
    state &&
    Object.values(documents).some(
      (entry) =>
        canonicalJson(entry.target) === canonicalJson(state.target) &&
        (entry.dirty || entry.saving || entry.pendingSave || entry.conflict),
    );
  const sequence = state?.sequence;
  const unsupported =
    sequence && (sequence.kind === 'unsupported' || sequence.reason || !state.ownerOperationId);
  const branches =
    state?.localBranches.filter((branch) => branch.name !== status.head.branch) ?? [];
  const branch =
    branches.find((branch) => branch.name === selected) ??
    (preferredBranch && selected === preferredBranch ? undefined : branches[0]);
  const clean =
    !status.entries.length && !status.head.detached && !status.head.unborn && !status.truncated;
  const blocked = disabled || sending || !!drafts || !matches || !!unsupported || status.truncated;
  const prepare = (kind: GitSequenceInput['kind'], remote?: GitRefTip) => {
    if (blocked || !state || !snapshot || hasDrafts()) return;
    const base = {
      target: { ...state.target },
      expect: { head: state.head, indexHash: state.indexHash },
      sequenceIdentity: sequence?.identity ?? null,
      workingTreeHash: state.workingTreeHash,
    };
    const shared = {
      snapshot,
      base,
      paths: status.entries
        .filter((entry) => entry.kind !== 'untracked')
        .map((entry) => entry.path),
      originalHead: sequence?.originalHead ?? null,
      branch: status.head.branch ?? sequence?.headName?.replace(/^refs\/heads\//, '') ?? null,
    };
    if (kind === 'merge' || kind === 'rebase') {
      const pick = remote
        ? { name: branchLabel(remote.ref), oid: remote.commit, trackingRef: remote.ref }
        : branch;
      if (sequence || !clean || !pick) return;
      setReview({ ...shared, kind, active: kind, pick });
    } else {
      if (!sequence || (kind === 'continue' && state.conflicts.length)) return;
      setReview({ ...shared, kind, active: sequence.kind === 'rebase' ? 'rebase' : 'merge' });
    }
    setError('');
    setConfirmed(false);
  };
  const [arrived, setArrived] = useState<string | undefined>(undefined);
  if (openReview && preferredBranch !== arrived && selected === preferredBranch && matches) {
    setArrived(preferredBranch);
    if (branch?.name === preferredBranch) prepare('merge');
  }
  const [openedRemote, setOpenedRemote] = useState<GitRefTip | undefined>(undefined);
  if (!remoteTip && openedRemote) setOpenedRemote(undefined);
  if (remoteTip && remoteTip !== openedRemote && matches && !blocked && clean && !sequence) {
    setOpenedRemote(remoteTip);
    prepare('rebase', remoteTip);
  }
  const closeReview = () => {
    setReview(null);
    if (remoteTip) onRemoteClose?.();
  };
  const tracking = review && 'pick' in review ? review.pick.trackingRef : undefined;
  const currentTip = tracking && state?.upstream?.ref === tracking ? state.upstream : null;
  const stale =
    review &&
    (review.snapshot !== snapshot ||
      ('pick' in review && currentTip && review.pick.oid !== currentTip.commit));
  const held = blocked || !!stale || (review?.kind === 'abort' ? !confirmed : author.blocked);
  const execute = async () => {
    if (!review || held || hasDrafts()) return;
    const policy = { runHooks, ...(author.provided ? { author: author.provided } : {}) };
    const command: GitSequenceInput =
      'pick' in review
        ? {
            ...review.base,
            ...policy,
            kind: review.kind,
            branch: review.pick.trackingRef ?? review.pick.name,
            ...(review.kind === 'rebase' && review.pick.trackingRef
              ? { branchSource: 'remote_tracking' as const }
              : {}),
            branchCommit: review.pick.oid,
          }
        : review.kind === 'abort'
          ? { ...review.base, kind: 'abort', confirmed: true }
          : { ...review.base, ...policy, kind: 'continue' };
    setSending(true);
    setError('');
    try {
      if ((await onCommand(command)) !== 'author_required') closeReview();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('failed'));
    } finally {
      setSending(false);
    }
  };
  const head = review?.base.expect.head ?? null;
  const here = `${review?.branch ?? '—'} ${shortHash(head)}`;
  const movement = !review
    ? null
    : review.kind === 'merge'
      ? {
          ends: [here, `← ${review.pick.name} ${shortHash(review.pick.oid)}`],
          whole: `${head} ← ${review.pick.oid}`,
        }
      : review.kind === 'rebase'
        ? {
            ends: [here, `→ ${review.pick.name} ${shortHash(review.pick.oid)}`],
            whole: `${head} → ${review.pick.oid}`,
          }
        : review.kind === 'abort' && review.originalHead
          ? {
              ends: [here, `→ ${shortHash(review.originalHead)}`],
              whole: `${head} → ${review.originalHead}`,
            }
          : { ends: [here], whole: head ?? '' };
  const title = !review
    ? ''
    : review.kind === 'merge' || review.kind === 'rebase'
      ? t(`review.${review.kind}`)
      : t(
          `review.${review.kind}${review.active === 'rebase' ? 'Rebase' : 'Merge'}` as
            | 'review.continueMerge'
            | 'review.continueRebase'
            | 'review.abortMerge'
            | 'review.abortRebase',
        );
  if (!state)
    return (
      <p role="status" className="text-caption text-muted-foreground">
        {t('loading')}
      </p>
    );
  if (!matches)
    return (
      <p role="alert" className="text-caption text-warning">
        {t('changed')}
      </p>
    );
  if (unsupported)
    return (
      <section aria-label={t('title')} className="flex flex-col gap-1 text-caption">
        <p style={{ fontVariationSettings: fontWeights.semibold }}>{t('title')}</p>
        <p role="status" className="text-muted-foreground">
          {sequence?.reason || t(state.ownerOperationId ? 'unsupported' : 'external')}
        </p>
      </section>
    );
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2 text-caption">
      <h3 style={{ fontVariationSettings: fontWeights.semibold }}>{t('title')}</h3>
      {sequence ? (
        <>
          <p role="status">{t(`active.${sequence.kind}`)}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="tertiary"
              disabled={blocked || !!state.conflicts.length}
              onClick={() => prepare('continue')}
            >
              {t('reviewContinue')}
            </Button>
            <Button variant="tertiary" disabled={blocked} onClick={() => prepare('abort')}>
              {t('reviewAbort')}
            </Button>
          </div>
          {state.conflicts.length ? (
            <p className="text-muted-foreground">{t('resolveFirst')}</p>
          ) : null}
        </>
      ) : (
        <>
          <Select
            label={t('branch')}
            value={branch?.name ?? ''}
            onValueChange={setSelected}
            disabled={blocked || !branches.length}
            options={branches.map((value) => ({ value: value.name, label: value.name }))}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="tertiary"
              disabled={blocked || !clean || !branch}
              onClick={() => prepare('merge')}
            >
              {t('reviewMerge')}
            </Button>
            <Button
              variant="tertiary"
              disabled={blocked || !clean || !branch}
              onClick={() => prepare('rebase')}
            >
              {t('reviewRebase')}
            </Button>
          </div>
          {!clean ? (
            <p className="text-muted-foreground">{t('cleanFirst')}</p>
          ) : !branches.length ? (
            <p className="text-muted-foreground">{t('noBranches')}</p>
          ) : null}
        </>
      )}
      {said}
      {drafts ? (
        <p role="alert" className="text-warning">
          {t('drafts')}
        </p>
      ) : null}
      {status.truncated ? (
        <p role="alert" className="text-warning">
          {t('incomplete')}
        </p>
      ) : null}
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open && !sending) closeReview();
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="flex max-w-xl flex-col gap-3 overflow-auto p-5"
        >
          <DialogTitle>{title}</DialogTitle>
          {review && movement ? (
            <>
              <code
                className="flex flex-wrap gap-x-[1ch] rounded-lg bg-muted px-3 py-2 font-mono text-caption"
                title={movement.whole}
              >
                {movement.ends.map((end, index) => (
                  <span key={end} className="min-w-0 wrap-anywhere">
                    {index ? ` ${end}` : end}
                  </span>
                ))}
              </code>
              {review.kind === 'rebase' ? (
                <p className="text-body">{t('rebaseHistory', { branch: review.pick.name })}</p>
              ) : null}
              {review.kind === 'abort' ? (
                <>
                  <p className="text-body text-warning">{t('abortLoss')}</p>
                  <ul
                    aria-label={t('affected')}
                    className="max-h-40 overflow-auto font-mono text-caption"
                  >
                    {review.paths.map((path) => (
                      <li key={path} className="break-all">
                        {path}
                      </li>
                    ))}
                  </ul>
                  <Checkbox
                    label={t('abortConfirm')}
                    checked={confirmed}
                    disabled={sending}
                    onToggle={() => setConfirmed(!confirmed)}
                  />
                </>
              ) : (
                <>
                  <GitAuthorField
                    model={author}
                    label={ta(review.active === 'rebase' ? 'committer' : 'label')}
                    disabled={sending}
                  />
                  <Switch
                    className="self-start px-0"
                    label={t('runHooks')}
                    checked={runHooks}
                    disabled={sending}
                    onToggle={() => onRunHooksChange(!runHooks)}
                  />
                </>
              )}
              {stale ? (
                <p role="alert" className="text-body text-warning">
                  {t('changed')}
                  {currentTip ? (
                    <Button
                      size="compact"
                      variant="tertiary"
                      onClick={() => onRemoteRefresh?.(currentTip)}
                    >
                      {tg('refresh')}
                    </Button>
                  ) : null}
                </p>
              ) : null}
              {drafts ? (
                <p role="alert" className="text-body text-warning">
                  {t('drafts')}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-body text-danger">
                  {error}
                </p>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" disabled={sending} onClick={closeReview}>
                  {t('cancel')}
                </Button>
                <Button
                  tone={review.kind === 'abort' ? 'warning' : undefined}
                  disabled={held}
                  onClick={() => void execute()}
                >
                  {sending ? t('sending') : t(`run.${review.kind}`)}
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

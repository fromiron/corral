import type { ChangeSetView, ReviewCommentView } from '@corral/client';
import type { RunSummary, WorkSession } from '@corral/core';
import { keepInput, keptInput } from '@corral/react';
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger, Tooltip } from '@corral/react/components';
import { ChevronDown, CircleCheck, History } from '@corral/react/icons';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  type ApplyVariant,
  LatestRunApply,
  type RunNumber,
  WorktreeApply,
} from '../../workbench/RunApply.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { CommentsPanel, reviewRequestPending } from './CommentsPanel.tsx';
import { useReviewDecision } from './DecisionPanel.tsx';

const press = 'pointer-coarse:min-h-11';

export interface ReviewBarProps {
  session: WorkSession;
  runs: RunSummary[];
  runsReady: boolean;
  sourceRunId?: string | undefined;
  comments: ReviewCommentView[];
  changes: ChangeSetView;
  changed: number;
  comparisonReady: boolean;
  decidable: boolean;
  judged: boolean;
  linked: boolean;
  folderFailed: string | null;
  active: boolean;
  runId?: string | undefined;
  runNumber: RunNumber;
  staleEvidence?: string | null | undefined;
  composing: boolean;
  commentSlot(node: HTMLElement | null): void;
  onConflict(): void;
  onCommentsChange(): Promise<void>;
  onOpenGit?: (() => void) | undefined;
  onOpenWhole?: (() => void) | undefined;
  renderPart?: ((close: () => void) => ReactNode) | undefined;
}

export function ReviewBar({
  session,
  changes,
  decidable,
  judged,
  linked,
  folderFailed,
  active,
  runId,
  runNumber,
  changed,
  comparisonReady,
  staleEvidence,
  composing,
  comments,
  commentSlot,
  onConflict,
  onOpenGit,
  onOpenWhole,
  renderPart,
  ...request
}: ReviewBarProps) {
  const t = useTranslations('ReviewBar');
  const tr = useTranslations('Review');
  const tf = useTranslations('Files');
  const th = useTranslations('Hunks');
  const { sessionId } = session;
  const review = Boolean(session.reviewPrOrigin);
  const decision = useReviewDecision({
    sessionId,
    from: changes.from ?? '',
    to: changes.to ?? '',
    expectedCopyGeneration: changes.reviewComparison?.copyGeneration,
    expectedComparison: changes.reviewComparison?.origin,
    onConflict,
    changed,
    folderFailed,
  });
  const { latest, earlier, settled, answered, busy, error, readFailed, focusState } = decision;
  const noteKey = `review-request:${sessionId}`;
  const [note, setNote] = useState(() => keptInput<string>(noteKey) ?? '');
  const write = (next: string) => {
    setNote(next);
    keepInput(noteKey, next || null);
  };
  const [area, setArea] = useState<'request' | 'part' | null>(() =>
    reviewRequestPending(sessionId) ? 'request' : null,
  );
  const [sent, setSent] = useState(false);
  const [applySlot, setApplySlot] = useState<HTMLElement | null>(null);
  const [applyVariant, setApplyVariant] = useState<ApplyVariant | null>(null);
  const returning = useRef(false);
  const focusAsk = (node: HTMLElement | null) => {
    if (!node || !returning.current) return;
    returning.current = false;
    node.focus();
  };
  const closeRequest = () => {
    returning.current = true;
    setArea(null);
  };
  const drafts = comments.filter((comment) => comment.state === 'draft').length;
  const recorded = async () => {
    const said = note.trim();
    closeRequest();
    write('');
    if (judged) await decision.decide('changes_requested', said);
  };
  const askable = judged || drafts > 0;
  const asking = area === 'request';
  const pressing = drafts > 0 && !composing;
  const apply = {
    sessionId,
    held: active,
    changed,
    review: { tree: changes.to, revision: changed, ready: comparisonReady, refresh: onConflict },
    runNumber,
    quiet: pressing || composing,
    silent: !judged,
    actionSlot: asking ? null : applySlot,
    onActionVariant: setApplyVariant,
    listed: changes.files.map((file) => file.path),
  };
  const approvable = judged && answered && !settled;
  const approve = () => void decision.decide('approved');
  const more = changes.files.length > 0 && Boolean(renderPart || onOpenGit);
  return (
    <section
      aria-label={t('area')}
      data-testid="review-decision"
      className="hidden min-h-0 min-w-0 flex-col has-[button]:flex"
    >
      <div className="min-w-0 max-h-[min(26rem,50dvh)] scroll-py-2 overflow-auto px-3 [&>*:not([data-apply])]:mt-2.5">
        {staleEvidence ? (
          <p
            data-testid="brief-stale-warning"
            className="m-0 flex min-w-0 items-start gap-1 text-caption text-warning"
          >
            <History aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0">{staleEvidence}</span>
          </p>
        ) : null}
        {review && judged ? (
          <p className="m-0 text-caption text-muted-foreground">{tr('decisionCorralOnly')}</p>
        ) : null}
        {decidable && linked && !review ? (
          <div data-apply className="[&>*>section:not(:empty)]:pt-2.5">
            {runId ? <LatestRunApply runId={runId} {...apply} /> : <WorktreeApply {...apply} />}
          </div>
        ) : decidable && folderFailed && !review && runId && !readFailed ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="m-0 text-caption text-destructive">
              {tf('folderReadFailed', { message: folderFailed })}
            </p>
            <Button
              variant="tertiary"
              size="compact"
              className={press}
              onClick={readWorkspaceAgain}
            >
              {tf('retry')}
            </Button>
          </div>
        ) : null}
        <div ref={commentSlot} className="empty:hidden" />
        {area === 'part' && renderPart ? renderPart(() => setArea(null)) : null}
        {asking ? (
          <CommentsPanel
            key={`request:${sessionId}`}
            {...request}
            session={session}
            comments={comments}
            current={changes}
            request={{
              note,
              onNote: write,
              onCancel: closeRequest,
              onSent: async () => {
                setSent(true);
                await recorded();
              },
              onRecordOnly: judged ? () => void recorded() : undefined,
            }}
            onChange={request.onCommentsChange}
          />
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-caption text-destructive">
            {error}
          </p>
        ) : null}
        {decidable ? readFailed : null}
      </div>
      {asking ? (
        <div className="h-2.5 shrink-0" />
      ) : (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {sent ? (
              <span
                ref={askable ? undefined : focusAsk}
                role="status"
                tabIndex={-1}
                className={judged ? 'sr-only' : 'text-caption text-muted-foreground'}
              >
                {t('sent')}
              </span>
            ) : null}
            {judged && latest ? (
              <p
                key={latest.decisionId}
                ref={focusState}
                tabIndex={-1}
                data-testid="decision"
                className="m-0 flex items-center gap-1 text-caption text-muted-foreground"
              >
                {settled ? <CircleCheck aria-hidden className="size-3.5 text-success" /> : null}
                {t(latest.decision === 'approved' ? 'approved' : 'changesRequested')}
                {earlier ? <span className="text-warning"> · {tr('staleDecision')}</span> : null}
              </p>
            ) : null}
            {askable ? (
              <Button
                ref={focusAsk}
                data-review-request=""
                variant={pressing ? 'primary' : 'tertiary'}
                disabled={busy}
                aria-expanded={false}
                onClick={() => {
                  setSent(false);
                  setArea('request');
                }}
                className={press}
              >
                {drafts ? t('requestCount', { count: drafts }) : t('requestChanges')}
              </Button>
            ) : null}
            {approvable && !applyVariant ? (
              <Button
                variant={pressing || composing ? 'tertiary' : 'primary'}
                disabled={busy}
                onClick={approve}
                className={press}
              >
                {t('approve')}
              </Button>
            ) : null}
            {onOpenWhole ? (
              <Button variant="secondary" onClick={onOpenWhole} className={press}>
                {t('openWhole')}
              </Button>
            ) : null}
            <div className="flex min-w-0 items-center gap-px">
              <div
                ref={setApplySlot}
                className={more ? 'peer contents [&>button]:rounded-r-none' : 'peer contents'}
              />
              {more ? (
                <Menu>
                  <Tooltip content={t('more')}>
                    <MenuTrigger
                      render={
                        <Button
                          variant={applyVariant ?? 'secondary'}
                          size="icon"
                          aria-label={t('more')}
                          className="peer-not-empty:rounded-l-none pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                        />
                      }
                    >
                      <ChevronDown aria-hidden />
                    </MenuTrigger>
                  </Tooltip>
                  <MenuPopup align="start" side="top" className="min-w-52">
                    {approvable && applyVariant ? (
                      <MenuItem onClick={approve}>{t('approveOnly')}</MenuItem>
                    ) : null}
                    {renderPart ? (
                      <MenuItem onClick={() => setArea('part')}>{th('heading')}</MenuItem>
                    ) : null}
                    {onOpenGit ? <MenuItem onClick={onOpenGit}>{t('git')}</MenuItem> : null}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

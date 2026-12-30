import type { ChangeSetView, ReviewCommentView } from '@corral/client';
import { ASSISTANT_PROJECT_ID, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { createTextAttachment, type RunSummary, type WorkSession } from '@corral/core';
import {
  Button,
  Checkbox,
  cn,
  focusRing,
  fontWeights,
  Textarea,
  Tooltip,
  useSize,
} from '@corral/react/components';
import { Trash2 } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  conversationRequest,
  newCommandId,
  steerCommand,
  steerReceiver,
} from '../../sessionActions.ts';
import {
  choiceUnread,
  modelReadProblem,
  useImplicitChoice,
} from '../../workbench/implicitChoice.ts';
import { ModelReadNotice } from '../../workbench/ModelReadNotice.tsx';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
  sessionRunMode,
} from '../../workbench/modelChoice.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { openNewMeeting } from '../../workbench/newMeetingRequest.ts';
import { CommentBody } from '../../workbench/ReviewCommentForm.tsx';
import { useReading } from '../../workbench/reading.ts';
import { rangeChanged, sideText } from '../../workbench/reviewComments.ts';
import { reveal } from '../../workbench/reviewNavigation.ts';
import { pendingWork } from '../../workbench/session/WorkResponse.tsx';
import { useModelProfiles } from '../../workbench/useModels.ts';
import {
  ENTRY_CONFLICT,
  pendingReviewSend,
  type ReviewSend,
  SESSION_FULL,
  sendReview,
} from './reviewSend.ts';

const coarse = 'pointer-coarse:min-h-11 pointer-coarse:min-w-11';
const semibold = { fontVariationSettings: fontWeights.semibold };

const neighbour = (ids: string[], id: string) => {
  const at = ids.indexOf(id);
  return ids[at + 1] ?? ids[at - 1];
};
const commentRow = (list: HTMLElement | null, id: string) =>
  [...(list?.querySelectorAll<HTMLElement>('[data-comment]') ?? [])].find(
    (row) => row.dataset.comment === id,
  );

const keepInView = (within: HTMLElement | null) => {
  const focused = document.activeElement;
  if (within?.contains(focused)) reveal(focused);
};

const MOVED_RANGE_FILES = 20;
type SideTexts = { before: string | null; after: string | null };

/**
 * Sent comments whose pinned quote no longer matches the same lines in the current comparison.
 * A comment sent on this exact comparison quotes these trees, so only earlier ones are read.
 */
function useMovedRanges(
  sessionId: string,
  current: ChangeSetView | null,
  comments: ReviewCommentView[],
) {
  const { workspaces } = useServices();
  const from = current?.from ?? null;
  const to = current?.to ?? null;
  const sent = comments.filter((c) => from && to && (c.from !== from || c.to !== to));
  const paths = [...new Set(sent.map((c) => c.path))].sort().slice(0, MOVED_RANGE_FILES);
  const key = from && to && paths.length ? JSON.stringify([sessionId, from, to, paths]) : '';
  const [read, setRead] = useState<{ key: string; sides: Map<string, SideTexts> }>({
    key: '',
    sides: new Map(),
  });
  useEffect(() => {
    if (!key || !workspaces) return;
    let live = true;
    const [id, base, head, files] = JSON.parse(key) as [string, string, string, string[]];
    void Promise.all(
      files.map((path) =>
        workspaces.fileVersions(id, base, head, path).then(
          (versions) =>
            [path, { before: sideText(versions.before), after: sideText(versions.after) }] as const,
          () => null,
        ),
      ),
    ).then((entries) => {
      if (live) setRead({ key, sides: new Map(entries.filter((entry) => entry !== null)) });
    });
    return () => {
      live = false;
    };
  }, [key, workspaces]);
  const sides = read.key === key ? read.sides : null;
  return new Set(
    sent.flatMap((c) => {
      const text = sides?.get(c.path);
      return text && rangeChanged(c, text) === true ? [c.commentId] : [];
    }),
  );
}

const placeOf = ({ path, startLine, endLine }: ReviewCommentView) =>
  `${path}:${startLine}${endLine > startLine ? `–${endLine}` : ''}`;

function CommentPlace({ comment }: { comment: ReviewCommentView }) {
  return <span className="font-mono text-muted-foreground">{placeOf(comment)}</span>;
}

export interface ReviewRequest {
  note: string;
  onNote(note: string): void;
  onSent(): Promise<void>;
  onCancel(): void;
  onRecordOnly?: (() => void) | undefined;
}

export const reviewRequestPending = (sessionId: string) => pendingReviewSend(sessionId) !== null;

export function CommentsPanel({
  session,
  runs,
  runsReady = true,
  sourceRunId,
  comments,
  current,
  composer,
  request,
  className,
  onChange,
}: {
  request?: ReviewRequest | undefined;
  session: WorkSession;
  runs: RunSummary[];
  runsReady?: boolean;
  sourceRunId?: string | undefined;
  comments: ReviewCommentView[];
  current: ChangeSetView | null;
  composer?: ReactNode;
  className?: string;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('Review');
  const ts = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const tb = useTranslations('ReviewBar');
  const td = useTranslations('Docking');
  const widgets = useTranslations('Widgets');
  const navigation = useSettingsNavigation();
  const services = useServices();
  const { workspaces } = services;
  const profileRead = useModelProfiles(true);
  const profiles = profileRead === 'failed' ? null : profileRead;
  const implicit = useImplicitChoice(session.projectId === ASSISTANT_PROJECT_ID);
  const [pending, setPending] = useState(() => pendingReviewSend(session.sessionId));
  const active = runs.find((r) => !r.aside && !TERMINAL_RUN_STATUSES.has(r.status)) ?? null;
  const activeRunId = active?.runId;
  const [target, setTarget] = useState<{
    runId: string;
    id: string;
    interruptible: boolean;
  } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTarget(null);
    if (!activeRunId) return;
    let live = true;
    let revision = 0;
    const reload = () => {
      const read = ++revision;
      void steerReceiver(services, activeRunId).then(
        (main) =>
          live && read === revision && setTarget(main ? { ...main, runId: activeRunId } : null),
        () => live && read === revision && setTarget(null),
      );
    };
    reload();
    const timer = setInterval(reload, 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [services, activeRunId]);
  const drafts = comments.filter((c) => c.state === 'draft');
  const movedDrafts = useMovedRanges(session.sessionId, current, drafts);
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const chosen = drafts.filter((c) => !left.has(c.commentId));
  const choose = (commentId: string) =>
    setLeft((held) => {
      const next = new Set(held);
      if (!next.delete(commentId)) next.add(commentId);
      return next;
    });
  const words = request?.note.trim() ?? '';
  const something = chosen.length > 0 || words !== '';
  const steering = Boolean(active) && !pending;
  const steerTo = target?.runId === activeRunId ? target : null;
  const [attempt, retryRead] = useState(0);
  const waiting = !steering && !pending && runs.some(pendingWork);
  const throughRunId = runs.find((run) => TERMINAL_RUN_STATUSES.has(run.status))?.runId;
  const source = session.entries.find(
    (entry) => entry.intent !== 'steer' && entry.runId === (sourceRunId ?? throughRunId),
  )?.start;
  const reviewed = runs.find((run) => run.runId === (sourceRunId ?? throughRunId));
  const lookup =
    !steering &&
    !pending &&
    !waiting &&
    runsReady &&
    (drafts.length || request) &&
    reviewed &&
    (reviewed.work || reviewed.round > 1)
      ? reviewed.requestId
      : undefined;
  const detail = useReading(lookup ?? '', String(attempt), () =>
    lookup ? services.transport.getWorkRequest(lookup) : Promise.resolve(null),
  );
  const absent = !!lookup && (detail.state !== 'ready' || !detail.value);
  const original =
    (pending?.intent === 'next' ? pending.request : undefined) ?? detail.value?.options ?? source;
  const explicit = original?.choice ?? session.choice;
  const choice = modelChoiceFor(explicit ?? implicit.choice, profiles);
  const modelName =
    choice.externalAgent?.agentId ??
    profiles?.find((profile) => profile.profileId === choice.modelProfile)?.label ??
    choice.modelProfile;
  const mode = sessionRunMode(services.mode, services.live);
  const fresh = !pending && !active;
  const reads = { live: mode === 'live', explicit, implicit, profileRead };
  const unread = fresh && choiceUnread(reads);
  const readProblem = fresh ? modelReadProblem(reads) : null;
  const modelBlocked = fresh && modelNotReady(choice, profiles, mode);
  const reasoningBlocked = fresh && !modelBlocked && reasoningUnsupported(choice, profiles, mode);
  const startBlocked =
    waiting || absent || unread || modelBlocked || reasoningBlocked || (!pending && !runsReady);

  const panel = useRef<HTMLElement>(null);
  const focusRequest = () =>
    (panel.current?.querySelector<HTMLElement>('[data-review-request]') ?? panel.current)?.focus();
  const panelFocused = () =>
    document.activeElement === document.body || panel.current?.contains(document.activeElement);
  const freeze = async (): Promise<ReviewSend | null> => {
    if (!workspaces) return null;
    const commentIds = chosen.map((c) => c.commentId);
    const text = [
      commentIds.length ? await workspaces.feedbackText(session.sessionId, commentIds) : '',
      words,
    ]
      .filter(Boolean)
      .join('\n\n');
    const commandId = newCommandId();
    if (active) {
      if (!steerTo) {
        setNote(tc('targetNone'));
        return null;
      }
      return {
        intent: 'steer',
        commandId,
        commentIds,
        text,
        command: steerCommand({
          commandId,
          runId: active.runId,
          executionId: steerTo.id,
          text,
          interruptible: steerTo.interruptible,
        }),
      };
    }
    const request = conversationRequest(services, session, {
      commandId,
      brief: text,
      choice,
      ...(throughRunId ? { throughRunId } : {}),
    });
    const ready = await services.transport.prepareRun(request);
    if (!ready.ready) {
      setNote(ready.problems[0]?.message ?? t('notReady'));
      return null;
    }
    return { intent: 'next', commandId, commentIds, text, request };
  };
  const send = async () => {
    if (!workspaces || busy || startBlocked || (!pending && !something)) return;
    setBusy(true);
    setNote(null);
    setRefusal(null);
    try {
      const frozen = pending ?? (await freeze());
      if (!frozen) return;
      const { sent, detail, unrecorded } = await sendReview(
        services,
        session.sessionId,
        frozen,
        setPending,
      );
      if (unrecorded)
        setRefusal(
          unrecorded === SESSION_FULL
            ? t('recordFull')
            : t('recordRefused', {
                message: unrecorded === ENTRY_CONFLICT ? t('recordConflict') : unrecorded,
              }),
        );
      else setNote(sent ? t('sent') : detail);
      await onChange();
      if (!sent) return;
      if (!unrecorded) await request?.onSent();
      flushSync(() => setBusy(false));
      if (panelFocused()) focusRequest();
    } catch (failure) {
      if (!pendingReviewSend(session.sessionId))
        setNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  const rows = useRef<HTMLUListElement>(null);
  const [removal, setRemoval] = useState<{ id: string; failed: boolean } | null>(null);
  const remove = async (commentId: string) => {
    if (!workspaces || (removal && !removal.failed)) return;
    setRemoval({ id: commentId, failed: false });
    try {
      await workspaces.setCommentState(session.sessionId, commentId, 'deleted');
    } catch {
      setRemoval({ id: commentId, failed: true });
      return;
    }
    const next = neighbour(
      drafts.map((c) => c.commentId),
      commentId,
    );
    if (panelFocused()) {
      const row = next && commentRow(rows.current, next);
      if (row) row.focus();
      else focusRequest();
    }
    setRemoval(null);
    await onChange();
    keepInView(panel.current);
  };

  const discuss = async () => {
    if (!workspaces || busy || !chosen.length) return;
    setBusy(true);
    setNote(null);
    setRefusal(null);
    try {
      const text = await workspaces.feedbackText(
        session.sessionId,
        chosen.map((c) => c.commentId),
        { withChange: true },
      );
      openNewMeeting(session.projectId, {
        title: session.title,
        draft: {
          text: t('discussQuestion'),
          attachments: [createTextAttachment('review-comments.txt', 'text/plain', text)],
        },
      });
    } catch (failure) {
      setNote(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const sendButton = (
    <Button
      variant="primary"
      type="button"
      disabled={busy || startBlocked || (!pending && (!something || (Boolean(active) && !steerTo)))}
      onClick={() => void send()}
      className={cn(coarse, !request && 'self-start')}
    >
      {pending
        ? t(pending.outcome ? 'finishRecord' : 'retrySend')
        : request
          ? tb('send')
          : t('sendReview')}
    </Button>
  );
  const discussButton =
    pending || !drafts.length ? null : (
      <Button
        variant="tertiary"
        type="button"
        disabled={busy || !chosen.length}
        onClick={() => void discuss()}
        className={cn(coarse, !request && 'self-start')}
      >
        {t('discuss')}
      </Button>
    );
  const draftList = drafts.length ? (
    <ul ref={rows} className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption">
      {drafts.map((c) => (
        <li
          key={c.commentId}
          data-comment={c.commentId}
          tabIndex={-1}
          className={cn('flex items-start gap-1 fill-group py-1.5 pr-1 pl-2.5', focusRing)}
        >
          {(drafts.length > 1 || request) && !pending ? (
            <Checkbox
              iconOnly
              label={placeOf(c)}
              checked={!left.has(c.commentId)}
              disabled={busy}
              onToggle={() => choose(c.commentId)}
            />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5 wrap-anywhere">
            <span>
              <CommentPlace comment={c} />
              {movedDrafts.has(c.commentId) ? (
                <span className="text-warning"> · {t('rangeChanged')}</span>
              ) : null}
            </span>
            <CommentBody body={c.body} />
            {removal?.failed && removal.id === c.commentId ? (
              <span role="alert" className="text-destructive">
                {t('deleteFailed')}
              </span>
            ) : null}
          </span>
          <Tooltip content={t('deleteDraft')}>
            <Button
              variant="ghost"
              size="icon"
              className={coarse}
              aria-label={t('deleteDraft')}
              aria-busy={(removal?.id === c.commentId && !removal.failed) || undefined}
              disabled={busy || Boolean(pending)}
              onClick={() => void remove(c.commentId)}
            >
              <Trash2 aria-hidden />
            </Button>
          </Tooltip>
        </li>
      ))}
    </ul>
  ) : null;
  const asking = drafts.length > 0 || Boolean(pending) || Boolean(request);
  const destination = !asking ? null : waiting ? (
    <p role="status" className="m-0 text-caption text-muted-foreground">
      {t('waitForResult')}
    </p>
  ) : absent ? (
    <div role="status" className="text-caption text-muted-foreground">
      {detail.state === 'loading' ? (
        widgets('runLoading')
      ) : (
        <>
          {t('originalUnavailable')}{' '}
          <Button
            variant="tertiary"
            className={coarse}
            onClick={() => retryRead((value) => value + 1)}
          >
            {ts('retry')}
          </Button>
        </>
      )}
    </div>
  ) : pending?.intent !== 'steer' && !steering && runsReady ? (
    <div className="text-caption text-muted-foreground wrap-anywhere">
      {[t('sendNext'), unread ? null : modelName].filter(Boolean).join(' · ')}
    </div>
  ) : pending?.intent === 'steer' || (steering && request) ? (
    <div className="text-caption text-muted-foreground">{tb('steer')}</div>
  ) : null;
  const blocked = !asking ? null : (
    <>
      {!runsReady && !pending ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {widgets('runLoading')}
        </p>
      ) : null}
      {readProblem ? (
        <ModelReadNotice problem={readProblem} implicit={implicit} onRead={focusRequest} />
      ) : modelBlocked || reasoningBlocked ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-caption">
          <span>
            {modelBlocked
              ? profiles === null
                ? t('modelsUnavailable')
                : ts('modelNotReady', {
                    model:
                      profiles.find((profile) => profile.profileId === choice.modelProfile)
                        ?.label ?? choice.modelProfile,
                  })
              : tc('reasoningUnsupportedHint')}
          </span>
          <Button
            variant="tertiary"
            className={coarse}
            render={
              modelBlocked ? (
                <Link {...navigation.link('models')} />
              ) : (
                <Link to="/sessions/$sessionId" params={{ sessionId: session.sessionId }} />
              )
            }
          >
            {modelBlocked ? tc('models.connect') : td('chat')}
          </Button>
        </div>
      ) : null}
    </>
  );
  const saying =
    note ??
    (busy || !pending
      ? null
      : pending.outcome
        ? t('recordUnfinished')
        : pending.unconfirmed
          ? t('sendUnconfirmed')
          : null);
  const said = refusal ? (
    <p role="alert" className="m-0 text-caption text-destructive wrap-anywhere">
      {refusal}
    </p>
  ) : saying ? (
    <p role="status" className="m-0 text-caption">
      {saying}
    </p>
  ) : null;

  if (request)
    return (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={tb('requestChanges')}
        data-testid="review-request"
        className={cn('flex flex-col gap-2 outline-none', className)}
      >
        {draftList}
        {pending ? null : (
          <Textarea
            ref={focusOnce}
            data-review-request=""
            aria-label={tb('noteLabel')}
            placeholder={tb('notePlaceholder')}
            value={request.note}
            onChange={(event) => request.onNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') request.onCancel();
            }}
            rows={3}
            className="w-full"
          />
        )}
        {blocked}
        {said}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
          <div className="min-w-[min(8rem,100%)] flex-1">{destination}</div>
          <div className="ml-auto flex min-w-0 max-w-full flex-wrap justify-end gap-2 @max-[18rem]/review:[&>button]:h-auto @max-[18rem]/review:[&>button]:min-h-9 @max-[18rem]/review:[&>button]:max-w-full @max-[18rem]/review:[&>button]:whitespace-normal @max-[18rem]/review:[&>button]:wrap-anywhere">
            {discussButton}
            {request.onRecordOnly && !pending ? (
              <Button
                variant="tertiary"
                type="button"
                className={coarse}
                disabled={busy}
                onClick={request.onRecordOnly}
              >
                {tb('recordOnly')}
              </Button>
            ) : null}
            <Button
              variant="tertiary"
              type="button"
              className={coarse}
              disabled={busy}
              onClick={request.onCancel}
            >
              {tb('cancel')}
            </Button>
            {sendButton}
          </div>
        </div>
      </section>
    );

  const sent = comments.some((c) => c.state !== 'draft');
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={t('commentsHeading')}
      data-testid="review-comments"
      className={cn('flex flex-col gap-2 outline-none', className)}
    >
      {asking || sent ? (
        <h3 className="m-0 flex items-center gap-2 text-body" style={semibold}>
          {t('commentsHeading')}
          {drafts.length > 0 ? (
            <span className="text-muted-foreground tabular-nums">{drafts.length}</span>
          ) : null}
        </h3>
      ) : null}
      {composer}
      {draftList}
      {discussButton}
      {destination}
      {asking ? sendButton : null}
      {blocked}
      {said}
      <SentComments
        sessionId={session.sessionId}
        comments={comments}
        current={current}
        onChange={onChange}
      />
    </section>
  );
}

const focusOnce = (node: HTMLTextAreaElement | null) => node?.focus({ preventScroll: true });

export function SentComments({
  sessionId,
  comments,
  current,
  bare = false,
  onChange,
}: {
  bare?: boolean;
  sessionId: string;
  comments: ReviewCommentView[];
  current: ChangeSetView | null;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('Review');
  const { workspaces } = useServices();
  const rows = useRef<HTMLUListElement>(null);
  const [change, setChange] = useState<{ id: string; failed: boolean } | null>(null);
  const stateInset = useSize().variant === 'compact' ? '-ml-1.5' : '-ml-2.5';
  const sentComments = comments.filter((c) => c.state !== 'draft');
  const earlier = sentComments.filter(
    (c) => !current || c.from !== current.from || c.to !== current.to,
  );
  const submitted = sentComments.filter((c) => c.state === 'submitted');
  const movedRanges = useMovedRanges(sessionId, current, submitted);
  const resolve = async (commentId: string, state: 'addressed' | 'obsolete') => {
    if (!workspaces || (change && !change.failed)) return;
    setChange({ id: commentId, failed: false });
    try {
      await workspaces.setCommentState(sessionId, commentId, state);
    } catch {
      setChange({ id: commentId, failed: true });
      return;
    }
    const row = commentRow(rows.current, commentId);
    if (document.activeElement === document.body || row?.contains(document.activeElement)) {
      const next = neighbour(
        submitted.map((c) => c.commentId),
        commentId,
      );
      const request = row
        ?.closest('[data-review-root]')
        ?.querySelector<HTMLElement>('[data-review-request]');
      ((next && commentRow(rows.current, next)) || request || row)?.focus();
    }
    setChange(null);
    await onChange();
    keepInView(rows.current);
  };
  if (!sentComments.length) return null;
  const list = (
    <ul ref={rows} className="m-0 flex list-none flex-col gap-1.5 p-0">
      {sentComments.map((c) => (
        <li
          key={c.commentId}
          data-comment={c.commentId}
          tabIndex={-1}
          className={cn('flex flex-col gap-1 fill-group px-2.5 py-2', focusRing)}
        >
          <span className="wrap-anywhere">
            <CommentPlace comment={c} /> · {t(`commentState.${c.state}`)}
            {movedRanges.has(c.commentId) ? (
              <span className="text-warning"> · {t('rangeChanged')}</span>
            ) : null}
          </span>
          <blockquote className="m-0 border-l-2 border-border pl-2 font-mono text-muted-foreground wrap-anywhere">
            {c.quote}
          </blockquote>
          <p className="m-0 wrap-anywhere">
            <CommentBody body={c.body} />
          </p>
          {c.state === 'submitted' ? (
            <div className={`${stateInset} flex gap-1`}>
              {(['addressed', 'obsolete'] as const).map((state) => (
                <Button
                  key={state}
                  variant="ghost"
                  className={coarse}
                  aria-busy={(change?.id === c.commentId && !change.failed) || undefined}
                  onClick={() => void resolve(c.commentId, state)}
                >
                  {state === 'addressed' ? t('markAddressed') : t('markObsolete')}
                </Button>
              ))}
            </div>
          ) : null}
          {change?.failed && change.id === c.commentId ? (
            <span role="alert" className="text-destructive">
              {t('stateFailed')}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
  return bare ? (
    <div className="text-caption">{list}</div>
  ) : (
    <details open={earlier.length > 0} className="text-caption">
      <summary className="mb-1.5 cursor-pointer text-muted-foreground">{t('earlier')}</summary>
      {list}
    </details>
  );
}

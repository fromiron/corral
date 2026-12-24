import type { ChangeSetView, ReviewCommentView } from '@corral/client';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  createTextAttachment,
  type RunSummary,
  type SessionEntryStart,
  type WorkSession,
} from '@corral/core';
import {
  Button,
  Checkbox,
  cn,
  fontWeights,
  Textarea,
  Tooltip,
  useSize,
} from '@corral/react/components';
import { Trash2 } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { createPendingSessionCommands } from '../../pendingCommands.ts';
import { useServices } from '../../services.tsx';
import { conversationRequest, newCommandId, steer, steerReceiver } from '../../sessionActions.ts';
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
import { entryStart } from '../../workbench/session/composer/send.ts';
import { pendingWork } from '../../workbench/session/WorkResponse.tsx';
import { useModelProfiles } from '../../workbench/useModels.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

const pendingReviewCommands = createPendingSessionCommands();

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
  const sent = comments.filter(
    (c) => c.state === 'submitted' && from && to && (c.from !== from || c.to !== to),
  );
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

function CommentPlace({ comment }: { comment: ReviewCommentView }) {
  return (
    <span className="font-mono text-muted-foreground">
      {comment.path}:{comment.startLine}
      {comment.endLine > comment.startLine ? `–${comment.endLine}` : ''}
    </span>
  );
}

export interface ReviewRequest {
  note: string;
  onNote(note: string): void;
  onSent(): Promise<void>;
  onCancel(): void;
  onRecordOnly?: (() => void) | undefined;
}

export const reviewRequestPending = (sessionId: string) =>
  pendingReviewCommands.get(sessionId) !== undefined;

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
  const profiles = useModelProfiles();
  const [pending, setPending] = useState(
    () => pendingReviewCommands.get(session.sessionId) ?? null,
  );
  const active = runs.find((r) => !r.aside && !TERMINAL_RUN_STATUSES.has(r.status)) ?? null;
  const activeRunId = active?.runId;
  const [target, setTarget] = useState<{
    runId: string;
    id: string;
    interruptible: boolean;
  } | null>(null);
  const [note, setNote] = useState<string | null>(null);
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
  const original = pending?.request ?? detail.value?.options ?? source;
  const choice = original?.choice ?? modelChoiceFor(session.choice, profiles);
  const modelName =
    choice.externalAgent?.agentId ??
    profiles?.find((profile) => profile.profileId === choice.modelProfile)?.label ??
    choice.modelProfile;
  const mode = sessionRunMode(services.mode, services.live);
  const modelBlocked = !pending && !active && modelNotReady(choice, profiles, mode);
  const reasoningBlocked = !pending && !active && reasoningUnsupported(choice, profiles, mode);
  const startBlocked =
    waiting || absent || modelBlocked || reasoningBlocked || (!pending && !runsReady);

  const send = async () => {
    if (!workspaces || busy || startBlocked || (!pending && !something)) return;
    setBusy(true);
    setNote(null);
    try {
      const ids = pending
        ? pending.key.split('\0').filter(Boolean)
        : chosen.map((c) => c.commentId);
      const text =
        pending?.request?.brief ??
        [ids.length ? await workspaces.feedbackText(session.sessionId, ids) : '', words]
          .filter(Boolean)
          .join('\n\n');
      let runId: string | null = null;
      let executionId: string | null = null;
      let sent = false;
      let detail: string | null = null;
      let commandId: string | null = null;
      let start: SessionEntryStart | null = null;
      const next = Boolean(pending) || !active;
      if (next) {
        const command: NonNullable<typeof pending> = pending ?? {
          key: ids.join('\0'),
          commandId: newCommandId(),
        };
        if (!command.request) {
          const proposal = {
            ...conversationRequest(services, session, {
              commandId: command.commandId,
              brief: text,
              choice,
              ...(throughRunId ? { throughRunId } : {}),
            }),
          };
          const ready = await services.transport.prepareRun(proposal);
          if (!ready.ready) {
            setNote(ready.problems[0]?.message ?? t('notReady'));
            return;
          }
          command.request = proposal;
        }
        pendingReviewCommands.set(session.sessionId, command);
        setPending(command);
        commandId = command.commandId;
        start = entryStart(command.request);
        const result = await services.transport.startRun(command.request);
        runId = result.runId;
        detail = result.receipt.error?.message ?? null;
        sent = runId !== null;
      } else if (active && steerTo) {
        ({ sent, detail, commandId } = await steer(
          services,
          active.runId,
          steerTo.id,
          text,
          steerTo.interruptible,
        ));
        runId = active.runId;
        executionId = steerTo.id;
      } else {
        setNote(tc('targetNone'));
        return;
      }
      if (ids.length)
        await workspaces.recordFeedback(session.sessionId, {
          commentIds: ids,
          intent: next ? 'next' : 'steer',
          runId,
          executionId,
          text,
          sent,
          detail,
        });
      const recorded = await services.repository.addSessionEntry(session.sessionId, {
        intent: next ? 'next' : 'steer',
        text,
        state: sent ? (next ? 'started' : 'sent') : 'refused',
        runId,
        executionId,
        detail,
        commandId,
        ...(start ? { start } : {}),
      });
      if (!recorded.ok) throw new Error(recorded.message);
      if (pendingReviewCommands.get(session.sessionId)?.commandId === commandId) {
        pendingReviewCommands.delete(session.sessionId);
        setPending(null);
      }
      setNote(sent ? t('sent') : detail);
      await onChange();
      if (sent) await request?.onSent();
    } catch (failure) {
      setNote(
        pendingReviewCommands.get(session.sessionId)
          ? t('sendUnconfirmed')
          : failure instanceof Error
            ? failure.message
            : String(failure),
      );
    } finally {
      setBusy(false);
    }
  };

  const discuss = async () => {
    if (!workspaces || busy || !chosen.length) return;
    setBusy(true);
    setNote(null);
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
      className={request ? undefined : 'self-start'}
    >
      {pending ? t('retrySend') : request ? tb('send') : t('sendReview')}
    </Button>
  );
  const discussButton =
    pending || !drafts.length ? null : (
      <Button
        variant="tertiary"
        type="button"
        disabled={busy || !chosen.length}
        onClick={() => void discuss()}
        className={request ? undefined : 'self-start'}
      >
        {t('discuss')}
      </Button>
    );
  const draftList = drafts.length ? (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption">
      {drafts.map((c) => (
        <li key={c.commentId} className="flex items-start gap-1 fill-group py-1.5 pr-1 pl-2.5">
          {(drafts.length > 1 || request) && !pending ? (
            <Checkbox
              iconOnly
              label={`${c.path}:${c.startLine}`}
              checked={!left.has(c.commentId)}
              disabled={busy}
              onToggle={() => choose(c.commentId)}
            />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5 wrap-anywhere">
            <CommentPlace comment={c} />
            <CommentBody body={c.body} />
          </span>
          <Tooltip content={t('deleteDraft')}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('deleteDraft')}
              disabled={busy || Boolean(pending)}
              onClick={() =>
                void workspaces
                  ?.setCommentState(session.sessionId, c.commentId, 'deleted')
                  .then(onChange)
              }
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
          <Button variant="tertiary" onClick={() => retryRead((value) => value + 1)}>
            {ts('retry')}
          </Button>
        </>
      )}
    </div>
  ) : !steering && runsReady ? (
    <div className="text-caption text-muted-foreground wrap-anywhere">
      {t('sendNext')} · {modelName}
    </div>
  ) : steering && request ? (
    <div className="text-caption text-muted-foreground">{tb('steer')}</div>
  ) : null;
  const blocked = !asking ? null : (
    <>
      {!runsReady && !pending ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {widgets('runLoading')}
        </p>
      ) : null}
      {modelBlocked || reasoningBlocked ? (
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
  const said = note ? (
    <p role="status" className="m-0 text-caption">
      {note}
    </p>
  ) : null;

  if (request)
    return (
      <section
        aria-label={tb('requestChanges')}
        data-testid="review-request"
        className={cn('flex flex-col gap-2', className)}
      >
        {draftList}
        {pending ? null : (
          <Textarea
            ref={focusOnce}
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
          <div className="min-w-32 flex-1">{destination}</div>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {discussButton}
            {request.onRecordOnly && !pending ? (
              <Button
                variant="tertiary"
                type="button"
                disabled={busy}
                onClick={request.onRecordOnly}
              >
                {tb('recordOnly')}
              </Button>
            ) : null}
            <Button variant="tertiary" type="button" disabled={busy} onClick={request.onCancel}>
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
      aria-label={t('commentsHeading')}
      data-testid="review-comments"
      className={cn('flex flex-col gap-2', className)}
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
  const stateInset = useSize().variant === 'compact' ? '-ml-1.5' : '-ml-2.5';
  const sentComments = comments.filter((c) => c.state !== 'draft');
  const earlier = sentComments.filter(
    (c) => !current || c.from !== current.from || c.to !== current.to,
  );
  const movedRanges = useMovedRanges(sessionId, current, comments);
  if (!sentComments.length) return null;
  const list = (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
      {sentComments.map((c) => (
        <li key={c.commentId} className="flex flex-col gap-1 fill-group px-2.5 py-2">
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
                  onClick={() =>
                    void workspaces?.setCommentState(sessionId, c.commentId, state).then(onChange)
                  }
                >
                  {state === 'addressed' ? t('markAddressed') : t('markObsolete')}
                </Button>
              ))}
            </div>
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

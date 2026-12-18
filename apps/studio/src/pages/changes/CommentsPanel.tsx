import type { ChangeSetView, ReviewCommentView } from '@corral/client';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunSummary, SessionEntryStart, WorkSession } from '@corral/core';
import { Button, cn, fontWeights, Select, Tooltip, useSize } from '@corral/react/components';
import { Trash2 } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { createPendingSessionCommands } from '../../pendingCommands.ts';
import { useServices } from '../../services.tsx';
import { conversationRequest, newCommandId, steer, steerTargets } from '../../sessionActions.ts';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
  sessionRunMode,
} from '../../workbench/modelChoice.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { PlaybookConditions } from '../../workbench/PlaybookConditions.tsx';
import { selectedBook, usePlaybookText } from '../../workbench/playbook.ts';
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

export function CommentsPanel({
  session,
  runs,
  runsReady = true,
  sourceRunId,
  comments,
  current,
  composer,
  stepBack = false,
  sendSlot,
  className,
  onChange,
}: {
  session: WorkSession;
  runs: RunSummary[];
  runsReady?: boolean;
  sourceRunId?: string | undefined;
  comments: ReviewCommentView[];
  current: ChangeSetView | null;
  composer?: ReactNode;
  stepBack?: boolean;
  sendSlot?: HTMLElement | null | undefined;
  className?: string;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('Review');
  const ts = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const td = useTranslations('Docking');
  const widgets = useTranslations('Widgets');
  const stateInset = useSize().variant === 'compact' ? '-ml-1.5' : '-ml-2.5';
  const navigation = useSettingsNavigation();
  const services = useServices();
  const { workspaces } = services;
  const profiles = useModelProfiles();
  const [pending, setPending] = useState(
    () => pendingReviewCommands.get(session.sessionId) ?? null,
  );
  const active = runs.find((r) => !TERMINAL_RUN_STATUSES.has(r.status)) ?? null;
  const activeRunId = active?.runId;
  const [targets, setTargets] = useState<{ id: string; label: string }[]>([]);
  const [target, setTarget] = useState('next');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTargets([]);
    if (!activeRunId) return;
    let live = true;
    let revision = 0;
    const reload = () => {
      const read = ++revision;
      void steerTargets(services, activeRunId).then(
        (targets) => live && read === revision && setTargets(targets),
        () => live && read === revision && setTargets([]),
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
  const sentComments = comments.filter((c) => c.state !== 'draft');
  const earlier = sentComments.filter(
    (c) => !current || c.from !== current.from || c.to !== current.to,
  );
  const movedRanges = useMovedRanges(session.sessionId, current, comments);
  const steering = Boolean(active) && !pending;
  const destinations = [
    ...(steering ? [] : [{ value: 'next', label: t('sendNext') }]),
    ...targets.map((x) => ({ value: x.id, label: t('sendSteer', { label: x.label }) })),
  ];
  const destination = !steering
    ? 'next'
    : destinations.length === 1
      ? (destinations[0]?.value ?? target)
      : target;
  const steerTo = targets.find((x) => x.id === destination);
  const books = usePlaybookText();
  const tb = useTranslations('Playbooks');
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
    drafts.length &&
    reviewed &&
    (reviewed.work || reviewed.round > 1 || reviewed.playbook)
      ? reviewed.requestId
      : undefined;
  const detail = useReading(lookup ?? '', String(attempt), () =>
    lookup ? services.transport.getWorkRequest(lookup) : Promise.resolve(null),
  );
  const absent = !!lookup && (detail.state !== 'ready' || !detail.value);
  const original = pending?.request ?? detail.value?.options ?? source;
  const playbook = original ? original.playbook : session.playbook;
  const book = detail.value?.playbook ?? (playbook && selectedBook(playbook));
  const reviewer = original?.reviewer ?? (!original ? session.playbook?.reviewer : undefined);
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
    if (!workspaces || busy || startBlocked || (!pending && drafts.length === 0)) return;
    setBusy(true);
    setNote(null);
    try {
      const ids = pending ? pending.key.split('\0') : drafts.map((c) => c.commentId);
      const text =
        pending?.request?.brief ?? (await workspaces.feedbackText(session.sessionId, ids));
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
              ...(playbook ? { playbook } : {}),
              ...(throughRunId ? { throughRunId } : {}),
            }),
            ...(original?.reviewer ? { reviewer: original.reviewer } : {}),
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
        ({ sent, detail, commandId } = await steer(services, active.runId, steerTo.id, text));
        runId = active.runId;
        executionId = steerTo.id;
      } else {
        detail = 'choose an execution';
      }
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

  const sendButton = (
    <Button
      variant={stepBack ? 'tertiary' : 'primary'}
      type="button"
      disabled={busy || startBlocked || (!pending && Boolean(active) && !steerTo)}
      onClick={() => void send()}
      className={sendSlot === undefined ? 'self-start' : undefined}
    >
      {t(pending ? 'retrySend' : 'sendReview')}
    </Button>
  );

  const headed = drafts.length > 0 || sentComments.length > 0 || Boolean(pending);
  return (
    <section
      aria-label={t('commentsHeading')}
      data-testid="review-comments"
      className={cn('flex flex-col gap-2', className)}
    >
      {headed ? (
        <h3 className="m-0 flex items-center gap-2 text-body" style={semibold}>
          {t('commentsHeading')}
          {drafts.length > 0 ? (
            <span className="text-muted-foreground tabular-nums">{drafts.length}</span>
          ) : null}
        </h3>
      ) : null}
      {composer}
      {drafts.length > 0 || pending ? (
        <>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-caption">
            {drafts.map((c) => (
              <li
                key={c.commentId}
                className="flex items-start gap-1 fill-group py-1.5 pr-1 pl-2.5"
              >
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
          {waiting ? (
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
                    {tb('retry')}
                  </Button>
                </>
              )}
            </div>
          ) : !steering && runsReady ? (
            <div className="text-caption text-muted-foreground wrap-anywhere">
              {t('sendNext')} · {modelName} ·{' '}
              {book ? books.title(book) : playbook ? books.label(playbook) : books.title(null)}
              {book ? (
                <PlaybookConditions book={book} reviewer={reviewer} profiles={profiles} />
              ) : null}
            </div>
          ) : null}
          {destinations.length > 1 ? (
            <Select
              label={t('sendTo')}
              value={destination}
              disabled={busy || Boolean(pending) || !runsReady}
              onValueChange={setTarget}
              options={destinations}
            />
          ) : null}
          {sendSlot === undefined
            ? sendButton
            : sendSlot
              ? createPortal(sendButton, sendSlot)
              : null}
        </>
      ) : null}
      {!runsReady && !pending && drafts.length > 0 ? (
        <p role="status" className="m-0 text-caption text-muted-foreground">
          {widgets('runLoading')}
        </p>
      ) : null}
      {(modelBlocked || reasoningBlocked) && drafts.length > 0 ? (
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
      {note ? (
        <p role="status" className="m-0 text-caption">
          {note}
        </p>
      ) : null}
      {sentComments.length > 0 ? (
        <details open={earlier.length > 0} className="text-caption">
          <summary className="cursor-pointer text-muted-foreground">{t('earlier')}</summary>
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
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
                          void workspaces
                            ?.setCommentState(session.sessionId, c.commentId, state)
                            .then(onChange)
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
        </details>
      ) : null}
    </section>
  );
}

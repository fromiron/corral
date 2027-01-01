import { ASSISTANT_PROJECT_ID, type ModelChoice, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  type DirectiveView,
  type RunSummary,
  readAnswerRequest,
  requestMode,
  type SessionEntry,
  type SessionEntryDismissal,
} from '@corral/core';
import { runPresence, useModelDisplayName } from '@corral/react';
import {
  Badge,
  Button,
  ChatMessage,
  CopyTextButton,
  MessageBody,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SizeScope,
  Skeleton,
  Tooltip,
} from '@corral/react/components';
import { Pencil, Settings, Users } from '@corral/react/icons';
import { memo, type ReactNode, type RefObject } from 'react';
import { useFormatter, useNow, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useExternalAgents } from '../automation.ts';
import type { BriefTarget } from '../briefAnchor.ts';
import { chatEdit, type EditChecks, editChecks } from '../briefChat.ts';
import { isPageNote, noteScreenshotHash } from '../browser/noteChips.ts';
import { SentNotes } from '../browser/SentNotes.tsx';
import { ImageAttachmentList } from '../ImageAttachments.tsx';
import { MessageBranch } from '../MessageBranch.tsx';
import { sessionRunMode } from '../modelChoice.ts';
import { openNewMeeting } from '../newMeetingRequest.ts';
import type { SessionPanel } from '../panels/registry.ts';
import type { SessionSearch } from '../panels/routes.ts';
import { editRequest, RESEND_REQUEST } from '../RefusalHelp.tsx';
import { SentQuotes } from '../ReplySelection.tsx';
import { type RunInstruction, RunMessage } from '../RunMessage.tsx';
import { countsChangedFiles, RunResult, useRunResult } from '../RunResult.tsx';
import { RunHead, RunRow, RunTail } from '../RunRow.tsx';
import { RuntimeRecovery } from '../RuntimeRecovery.tsx';
import type { ReviewOpening } from '../runReview.ts';
import { isQuote, quoteOpening, TextAttachmentList } from '../TextAttachments.tsx';
import { useModelProfiles } from '../useModels.ts';
import { DecisionBrief } from './DecisionBrief.tsx';
import { EntryStatus, FailedStarts } from './EntryStatus.tsx';
import { type SteerRecord, steerMeta } from './entryMeta.ts';
import { useAnswerReview } from './ReviewOnceAction.tsx';
import { useRecordRead } from './runRecords.ts';
import {
  pendingWork,
  type ResultActions,
  useCurrentWork,
  useWorkOutcome,
} from './WorkResponse.tsx';

// The conversation rows: each request, the run it started, and what became of an instruction.

function ChosenModel({ choice }: { choice: ModelChoice }) {
  const services = useServices();
  const tq = useTranslations('Reasoning');
  const profiles = useModelProfiles();
  const agents = useExternalAgents().value?.agents;
  const simulationName = useModelDisplayName();
  const { externalAgent, modelProfile, reasoning } = choice;
  const mode = sessionRunMode(services.mode, services.live);
  const profile =
    mode === 'live' ? profiles?.find((item) => item.profileId === modelProfile) : undefined;
  const name = externalAgent
    ? (agents?.find((item) => item.agentId === externalAgent.agentId)?.name ??
      externalAgent.agentId)
    : (profile?.label ?? simulationName(modelProfile, mode));
  const effort =
    reasoning &&
    tq(reasoning.mode === 'fixed' ? (`level.${reasoning.level}` as const) : reasoning.mode);
  return (
    <p data-testid="entry-model" className="text-caption text-muted-foreground">
      {[name, effort].filter(Boolean).join(' · ')}
    </p>
  );
}

export const EntryCard = memo(function EntryCard({
  projectId,
  sessionId,
  entry,
  alreadyShown = false,
  runs,
  artifactMetadataVersion,
  resultRef,
  onPanel,
  record,
  carried,
  carriedHere = false,
  runOnly = false,
  heldAs,
  sourceShown = false,
  resendDropped,
  runsListed = true,
  arriving = false,
  superseded = false,
  failedStarts,
  readWithin,
}: {
  projectId: string;
  sessionId: string;
  alreadyShown?: boolean;
  entry: SessionEntry;
  runs: RunSummary[];
  artifactMetadataVersion: string;
  resultRef?: RefObject<ResultActions | null> | undefined;
  onPanel: (
    panel: SessionPanel,
    run?: Partial<SessionSearch>,
    opening?: ReviewOpening | BriefTarget,
  ) => void;
  /** An instruction's directive in its run's record: undefined while unread, null if absent. */
  record?: SteerRecord | null | undefined;
  /** The request an instruction was carried over to, in whatever state the session has it. */
  carried?: SessionEntry | undefined;
  /** That request is right under this message: this message takes its actions. */
  carriedHere?: boolean;
  /** A carried request right under its source message: its run row alone. */
  runOnly?: boolean;
  /** What the instruction was before this view saw it expire, until the session is read. */
  heldAs?: DirectiveView['status'] | undefined;
  /** A carried request's source message is in the conversation, and says it was carried. */
  sourceShown?: boolean;
  resendDropped?: SessionEntryDismissal | undefined;
  /** Whether the run list has been read: a run missing from it before then may be going. */
  runsListed?: boolean;
  /** The request's run is on its way to the run list: the row's place is kept for it. */
  arriving?: boolean;
  superseded?: boolean;
  failedStarts?: readonly SessionEntry[] | undefined;
  readWithin?: readonly RunInstruction[] | undefined;
}) {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const mode = entry.intent === 'steer' ? null : requestMode(entry.text);
  const text = mode
    ? entry.text
        .trimStart()
        .slice(mode.length + 1)
        .trimStart()
    : entry.text;
  const { workspaces } = useServices();
  const tm = useTranslations('MessageBody');
  const format = useFormatter();
  const now = useNow();
  const runIndex = (id: string | null) => (id ? runs.findIndex((run) => run.runId === id) : -1);
  const entryRunId = entry.runId;
  const index = runIndex(entryRunId);
  const run = runs[index];
  const sentFromQueue = entry.intent === 'queue' && entry.state === 'sent' && entry.steering;
  const speaker =
    entry.intent === 'next' ||
    sentFromQueue ||
    (entry.intent === 'queue' && entry.state === 'started')
      ? t('you')
      : t('youAsked', { intent: t(`intent.${entry.intent}`) });
  const resend = () =>
    window.dispatchEvent(
      new CustomEvent(RESEND_REQUEST, { detail: { sessionId, entryId: entry.entryId } }),
    );
  const canResend = !runs.some(
    (item) => !TERMINAL_RUN_STATUSES.has(item.status) || pendingWork(item),
  );
  // Drawn, an instruction to an ended run has its run's record read (once while the app runs).
  useRecordRead(entry.intent === 'steer' ? entry.runId : null, runs, runsListed);
  const steer =
    entry.intent !== 'steer'
      ? null
      : record === null
        ? ({ kind: 'unknown' } as const)
        : steerMeta(record ?? null, carried, heldAs);
  // A started carried request right under the instruction it came from belongs to it: that
  // message edits and branches it (features/composer-flow.md).
  const request = steer?.kind === 'carriedStarted' && carried && carriedHere ? carried : entry;
  const reply = readAnswerRequest(entry.text, entry.answerLayout);
  const requestRun = request.runId ? runs.find((r) => r.runId === request.runId) : undefined;
  // The time alone on the day it was sent; the date joins it afterwards and in the tooltip.
  const created = new Date(entry.createdAt);
  const day = (date: Date) => format.dateTime(date, { dateStyle: 'short' });
  const full = format.dateTime(created, { timeStyle: 'short', dateStyle: 'short' });
  const when = day(created) === day(now) ? format.dateTime(created, { timeStyle: 'short' }) : full;
  const choice = entry.start?.choice;
  const unfinished =
    run &&
    !superseded &&
    ['cancelled', 'interrupted', 'failed'].includes(run.status) &&
    entry.intent !== 'steer';
  // An instruction's attachments live in its directive; a request keeps its own.
  const attachments = entry.intent === 'steer' ? record?.directive.attachments : entry.attachments;
  // A page note shows what it carried, with its screenshot; the rest are listed as before.
  const otherAttachments = (attachments ?? []).filter(
    (item) => !isQuote(item) && !isPageNote(item),
  );
  const noteShots = new Set(
    (attachments ?? []).filter(isPageNote).flatMap((item) => noteScreenshotHash(item) ?? []),
  );
  const otherImages = (entry.images ?? []).filter((image) => !noteShots.has(image.sha256));
  const runRow =
    run && entry.intent !== 'steer' ? (
      <RunCard
        resultRef={resultRef}
        run={run}
        entry={entry}
        nested
        readWithin={readWithin}
        runs={runs}
        artifactMetadataVersion={artifactMetadataVersion}
        onPanel={onPanel}
        endActions={
          unfinished
            ? (continuable) => (
                // What to do next sits with the turn's one notice that it did not finish.
                <>
                  {!canResend ? (
                    <span className="text-caption text-muted-foreground">{t('retryWhenIdle')}</span>
                  ) : null}
                  <Button
                    variant={continuable ? 'ghost' : 'secondary'}
                    size="compact"
                    disabled={!canResend}
                    aria-description={canResend ? undefined : t('retryWhenIdle')}
                    onClick={resend}
                  >
                    {t('retryRequest')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="compact"
                    onClick={() => editRequest(entry.text, entry)}
                  >
                    {t('restoreRequest')}
                  </Button>
                </>
              )
            : undefined
        }
      />
    ) : entry.runId && arriving && entry.intent !== 'steer' ? (
      <RunPlace runId={entry.runId} />
    ) : null;
  if (runOnly)
    return runRow ? (
      <article data-testid={`entry-${entry.entryId}`} className="chat-turn flex flex-col">
        {runRow}
      </article>
    ) : null;
  return (
    <article
      data-testid={`entry-${entry.entryId}`}
      data-continued={carriedHere || undefined}
      className="chat-turn flex flex-col"
    >
      <div className="flex flex-col items-end">
        {failedStarts ? <FailedStarts entries={failedStarts} /> : null}
        {/* The timeline owns positions. A message shown while sending has already animated in. */}
        <ChatMessage
          from="user"
          {...(alreadyShown ? { initial: false } : {})}
          layout={false}
          // The line may take the column's width, not only the message's 80%: a reason fits
          // whole at a desktop width. It stays right-aligned and runs out to the left.
          metaProps={{ 'data-chat-part': 'meta', className: 'w-max min-h-7 max-w-[125%]' }}
          time={
            <time dateTime={entry.createdAt} title={full} className="whitespace-nowrap">
              {when}
            </time>
          }
          actions={
            <SizeScope size="compact">
              <CopyTextButton text={entry.text} />
              {!reply &&
              !entry.meetingHandoff &&
              projectId !== ASSISTANT_PROJECT_ID &&
              text.trim() ? (
                <Tooltip content={tc('discussSelection')}>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={tc('discussSelection')}
                    onClick={() =>
                      openNewMeeting(projectId, {
                        title: quoteOpening(text).opening.trim(),
                        draft: { text, attachments: attachments ?? [] },
                      })
                    }
                  >
                    <Users />
                  </Button>
                </Tooltip>
              ) : null}
              {request.intent !== 'steer' && request.runId && request.state === 'started' ? (
                requestRun && TERMINAL_RUN_STATUSES.has(requestRun.status) ? (
                  <MessageBranch
                    sessionId={sessionId}
                    anchor={{ kind: 'request', runId: request.runId }}
                  />
                ) : null
              ) : request.intent !== 'steer' && !request.steering ? (
                <Tooltip content={tm('editAsNew')}>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={tm('editAsNew')}
                    onClick={() => editRequest(request.text, request)}
                  >
                    <Pencil />
                  </Button>
                </Tooltip>
              ) : null}
              {request.runId &&
              requestRun &&
              (request.intent === 'next' || request.intent === 'explain' || request.carriedFrom) ? (
                <MessageBranch
                  runId={request.runId}
                  request={request.text}
                  disabled={!TERMINAL_RUN_STATUSES.has(requestRun.status)}
                />
              ) : null}
              {choice ? (
                <Popover>
                  <PopoverTrigger
                    title={t('runSettings')}
                    render={<Button size="icon" variant="ghost" aria-label={t('runSettings')} />}
                  >
                    <Settings />
                  </PopoverTrigger>
                  <PopoverPopup align="end" width="md" aria-label={t('runSettings')}>
                    <ChosenModel choice={choice} />
                  </PopoverPopup>
                </Popover>
              ) : null}
            </SizeScope>
          }
          status={
            <EntryStatus
              sessionId={sessionId}
              entry={entry}
              steer={steer}
              sourceShown={sourceShown}
              resendDropped={resendDropped}
              canResend={canResend}
              onResend={resend}
              onViewRun={
                entryRunId
                  ? () =>
                      onPanel('run', {
                        run: entryRunId,
                        view: 'run',
                        ...(entry.executionId ? { execution: entry.executionId } : {}),
                      })
                  : undefined
              }
            />
          }
        >
          {mode ? <Badge>{tc(`modes.${mode}`)}</Badge> : null}
          {reply ? (
            reply.map(({ question, answer, end }) => (
              <div key={end} data-testid="recovered-answer" className="flex min-w-0 flex-col gap-2">
                <blockquote className="text-muted-foreground">
                  <p className="text-caption">{tm('agentAsked')}</p>
                  <p className="whitespace-pre-wrap wrap-anywhere text-body">{question}</p>
                </blockquote>
                <div>
                  <p className="text-caption text-muted-foreground">{tm('myAnswer')}</p>
                  <MessageBody text={answer} copy={false} />
                </div>
              </div>
            ))
          ) : entry.meetingHandoff ? (
            <DecisionBrief text={entry.text} />
          ) : (
            <MessageBody text={text} copy={false} />
          )}
          {attachments?.length ? (
            <SentQuotes attachments={attachments} owner={entry.entryId} />
          ) : null}
          {attachments?.length ? (
            <SentNotes
              attachments={attachments}
              images={entry.images ?? []}
              imageUrl={(imageId) => workspaces?.imageUrl(sessionId, imageId) ?? null}
            />
          ) : null}
          {otherAttachments.length ? <TextAttachmentList attachments={otherAttachments} /> : null}
          {otherImages.length ? (
            <ImageAttachmentList sessionId={sessionId} images={otherImages} />
          ) : null}
          <span className="sr-only">
            {sentFromQueue ? speaker : `${speaker} · ${t(`state.${entry.state}`)}`}
          </span>
        </ChatMessage>
      </div>
      {runRow}
    </article>
  );
});

/**
 * The row of a run a request started, before the run list lists it: the three lines the run's
 * row draws before its record is read, so the row comes in the same place with the same size. The
 * place of the run's state is its own already (features/presence.md).
 */
function RunPlace({ runId }: { runId: string }) {
  return (
    <section aria-busy="true" className="flex min-w-0 flex-col gap-3">
      <RunRow
        head={
          <RunHead>
            <Skeleton data-presence-label={`run:${runId}`} className="h-3 w-40 max-w-full" />
          </RunHead>
        }
        tail={<RunTail />}
      >
        <Skeleton className="my-1 h-3.5 w-2/3" />
      </RunRow>
    </section>
  );
}

export const RunCard = memo(function RunCard({
  run,
  entry,
  artifactMetadataVersion,
  resultRef,
  nested = false,
  runs = [],
  onPanel,
  endActions,
  readWithin,
}: {
  run: RunSummary;
  entry?: SessionEntry;
  artifactMetadataVersion: string;
  resultRef?: RefObject<ResultActions | null> | undefined;
  nested?: boolean;
  runs?: readonly RunSummary[];
  onPanel: (
    panel: SessionPanel,
    run?: Partial<SessionSearch>,
    opening?: ReviewOpening | BriefTarget,
  ) => void;
  /** Retry and restore, for a request whose run did not finish. */
  endActions?: (continuable: boolean) => ReactNode;
  readWithin?: readonly RunInstruction[] | undefined;
}) {
  const { harnesses, transport, live, workspaces } = useServices();
  const t = useTranslations('Sessions');
  const ended = TERMINAL_RUN_STATUSES.has(run.status);
  const revised = runs.some((item) => item.requestId === run.requestId && item.round > run.round);
  const sessionId = run.sessionId ?? null;
  const review = useAnswerReview({
    run,
    enabled: !!(
      resultRef &&
      run.status === 'succeeded' &&
      !pendingWork(run) &&
      !revised &&
      live &&
      !run.aside &&
      transport?.reviewOnce &&
      transport.reviewHistory
    ),
    onRevise: (work, feedback) => resultRef?.current?.revise(work, feedback),
  });
  const current = useCurrentWork(ended && run.work ? run : undefined);
  const result = useRunResult(ended ? (run.sessionId ?? null) : null, run.runId, run.status);
  const outcome = useWorkOutcome({
    run,
    current,
    bundle: result.bundle,
    onRun: (id) => onPanel('run', { run: id, view: 'run' }),
    onChecks: () => onPanel('checks'),
    onRevise: resultRef ? (work, feedback) => resultRef.current?.revise(work, feedback) : undefined,
  });
  const recoverable =
    sessionId &&
    live &&
    ended &&
    !revised &&
    ['failed', 'cancelled', 'interrupted'].includes(run.status);
  const { bundle } = result;
  const candidate =
    revised || review.answer || readWithin?.length
      ? null
      : chatEdit(entry, run, current.work, bundle);
  const edit = candidate === 'checking' ? null : candidate;
  const hasResultRow = !!(outcome || (bundle && workspaces?.runResultBundle));
  const fallback =
    candidate === 'checking'
      ? 'keep'
      : run.work?.phase === 'checking' || (bundle && (!run.work || current.work))
        ? 'full'
        : null;
  const resultRow = (checks: EditChecks | null = null, answerActions?: ReactNode) =>
    ended && sessionId ? (
      <RunResult
        edit={edit}
        answerActions={answerActions}
        editChecks={checks}
        outcome={outcome}
        workRound={run.work || revised ? run.round : undefined}
        result={result}
        checksAbove={!!current.work?.checks?.length}
        sessionId={sessionId}
        runId={run.runId}
        latest={
          runs.findLast((item) => !item.aside && TERMINAL_RUN_STATUSES.has(item.status))?.runId ===
          run.runId
        }
        held={runs.some((item) => !TERMINAL_RUN_STATUSES.has(item.status))}
        runNumber={(runId) => runs.findIndex((item) => item.runId === runId) + 1 || undefined}
        onOpenBrief={(criterion) => {
          if (criterion) onPanel('changes', { brief: true }, criterion);
          else onPanel('changes', { brief: true });
        }}
        onOpenPanel={(panel) => onPanel(panel)}
        onOpenChanges={(review, opening) => {
          onPanel('changes', { review: true, ...review }, opening);
        }}
        onInspect={() => onPanel('run', { run: run.runId, trace: true })}
      />
    ) : null;
  return (
    <section
      aria-label={t('replyLabel')}
      data-testid={`run-card-${run.runId}`}
      className={`flex min-w-0 flex-col gap-3 ${nested ? '' : 'mb-4'}`}
    >
      {/* In a conversation the turn speaks through its process line, notice and answer: its head
          line says the run's state, read aloud there. A run no request names (started
          elsewhere) is a turn like any other. */}
      <RunMessage
        runId={run.runId}
        sessionId={run.sessionId ?? null}
        live={!ended}
        listedPresence={runPresence(run, [], [])}
        changesBelow={countsChangedFiles(result)}
        resultRow={
          hasResultRow
            ? (selection) => {
                const checks =
                  edit && bundle ? editChecks(bundle, entry, current.work, selection) : null;
                return {
                  fold:
                    checks?.state === 'pass' || checks?.state === 'unconfigured'
                      ? 'allow'
                      : fallback,
                  render: (actions) => resultRow(checks, actions),
                };
              }
            : undefined
        }
        artifactMetadataVersion={artifactMetadataVersion}
        onOpenArtifact={(result) => onPanel('run', { run: run.runId, view: 'results', result })}
        onPanel={onPanel}
        {...(harnesses
          ? {
              readSkillBody: (key) =>
                harnesses.readEntry({ ...key, kind: 'skill' }).then((entry) => entry.content),
            }
          : {})}
        endActions={
          recoverable ? (
            <RuntimeRecovery
              runId={run.runId}
              sessionId={sessionId}
              onReviewEffects={() => onPanel('run', { run: run.runId, view: 'run' })}
              {...(endActions ? { actions: endActions } : {})}
            />
          ) : (
            endActions?.(false)
          )
        }
        midway={readWithin}
        reviewAction={review.reviewAction}
        answer={review.answer}
      />
      {review.reviewPanel}
      {hasResultRow ? null : resultRow()}
    </section>
  );
});

import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  canReadArtifactBody,
  editPreview,
  pendingInteractions,
  type RunProjection,
  type RunSnapshot,
} from '@corral/core';
import {
  buildTurnProcess,
  executionViewPresence,
  type Presence,
  type PresenceKind,
  projectionPresence,
  type ReadSkillBody,
  type ResultItem,
  requestOpen,
  runResults,
  useAgentName,
  useSimulatedText,
} from '@corral/react';
import {
  ApprovalPanel,
  Button,
  CommandReceipts,
  CopyTextButton,
  DisclosureChevron,
  ExecutionTranscript,
  FailureNotice,
  fontWeights,
  GeneratedImage,
  MessageBody,
  PresenceBadge,
  presenceTextClass,
  ReasoningSummary,
  RunReason,
  SafeMarkdown,
  Skeleton,
  Spinner,
  TextAction,
  ThinkingIndicator,
  ThinkingStep,
  ThinkingStepDetails,
  ThinkingSteps,
  ThinkingStepsContent,
  ThinkingStepsHeader,
  Tooltip,
  useOpenReceipts,
  useSize,
  WorkPlanPanel,
} from '@corral/react/components';
import { ChevronRight, FileText, Pause } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { markRunReviewed } from '../pages/GettingStarted.tsx';
import { useRemembered } from '../pages/Workbench.tsx';
import { useServices } from '../services.tsx';
import { agentSummary } from './agentSummary.ts';
import { BranchDraftAction } from './BranchDraftAction.tsx';
import { holdPointer } from './ChatView.tsx';
import { touchTarget } from './CheckPreparation.tsx';
import { callChanges } from './callChanges.ts';
import { executionPlace } from './composerIntent.ts';
import { DelegationLines } from './DelegationLines.tsx';
import { LiveSteps, liveSteps } from './LiveSteps.tsx';
import { ProposalCard, proposalCalls } from './ProposalCard.tsx';
import type { SessionPanel } from './panels/registry.ts';
import type { SessionSearch } from './panels/routes.ts';
import { type ChatDensity, preferences } from './preferences.ts';
import {
  chooseProcess,
  keepRowHeight,
  processChoice,
  rememberFoldable,
  rowHeight,
  wasFoldable,
} from './processChoices.ts';
import { ReplyBody } from './ReplySelection.tsx';
import { RecoveryOrigin, ScheduledOrigin } from './RunRecoveryRecord.tsx';
import { RunHead, RunRow, RunTail, TurnEnd } from './RunRow.tsx';
import { useRunEvidence } from './runEvidence.ts';
import { TurnProcess, useNowDoing } from './TurnProcess.tsx';
import { failedCommands, toolActions, toolTargets } from './toolFacts.ts';
import { useCorralRun } from './useCorralChat.ts';
import { lastStatusRef, WorkStatusCard } from './WorkStatusCard.tsx';
import { fileChangeCount, toolRows } from './widgets/selectors.ts';

/** An execution that ended without its work: failed or cancelled. */
const ENDED_SHORT = new Set<PresenceKind>(['failed', 'cancelled']);

/**
 * A height-capped reply keeps its own end in view until the person scrolls up inside it.
 * Layout moving the offset is not that person.
 */
function StreamingReply({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const followed = useRef(0);
  const touchY = useRef<number | null>(null);
  const scrollbarPointer = useRef(false);
  const pin = () => {
    const el = box.current;
    if (!el || !follow.current) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    // Already at the end: assigning scrollTop again would re-enter the scroll handler.
    if (el.scrollTop >= max - 1) {
      followed.current = el.scrollTop;
      return;
    }
    el.scrollTop = max;
    followed.current = el.scrollTop;
  };
  useLayoutEffect(() => {
    pin();
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: browsers focus a scroller for keyboard scrolling; this only observes those keys
    <div
      ref={box}
      className="live-text max-h-40 overflow-auto text-muted-foreground wrap-anywhere"
      onWheel={(event) => {
        if (event.deltaY < 0) follow.current = false;
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) holdPointer(scrollbarPointer);
      }}
      onKeyDown={(event) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) follow.current = false;
      }}
      onTouchStart={(event) => {
        touchY.current = event.touches[0]?.clientY ?? null;
      }}
      onTouchMove={(event) => {
        const y = event.touches[0]?.clientY;
        const start = touchY.current;
        if (y === undefined || start === null || y <= start) return;
        follow.current = false;
      }}
      onScroll={() => {
        const el = box.current;
        if (!el) return;
        const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (!follow.current) {
          if (gap < 1) follow.current = true;
          return;
        }
        if (el.scrollTop >= followed.current - 1) followed.current = el.scrollTop;
        else if (scrollbarPointer.current) follow.current = false;
        else pin();
      }}
    >
      {children}
    </div>
  );
}

export interface RunInstruction {
  entryId: string;
  modelCallId: string | null;
  content: ReactNode;
}

function instructionsBeforeReplies(
  messages: readonly RunInstruction[] | undefined,
  calls: RunProjection['modelCalls'],
  stopped: readonly [string, unknown][],
) {
  if (!messages?.length) return [];
  const slots = new Map<string, number>();
  if (stopped.length) {
    let next = 0;
    for (const id of Object.keys(calls)) {
      slots.set(id, next);
      if (stopped[next]?.[0] === id) next++;
    }
  }
  const groups = Array.from({ length: stopped.length + 1 }, (): RunInstruction[] => []);
  for (const message of messages) {
    const slot = message.modelCallId ? slots.get(message.modelCallId) : undefined;
    groups[slot ?? stopped.length]?.push(message);
  }
  return groups.map((group) =>
    group.length ? (
      <div key={group[0]?.entryId} className="flex flex-col [&>.chat-turn]:mb-0!">
        {group.map((message) => message.content)}
      </div>
    ) : null,
  );
}

/** Expandable work log and response surface, projected from Corral executions. */
export function RunMessage({
  runId,
  sessionId,
  live,
  onOpenArtifact,
  artifactMetadataVersion,
  endActions,
  midway,
  reviewAction,
  answer,
  listedPresence,
  readSkillBody,
  changesBelow = false,
  resultRow,
  onPanel,
}: {
  runId: string;
  sessionId: string | null;
  live: boolean;
  onOpenArtifact(id: string): void;
  onPanel?: (panel: SessionPanel, search?: Partial<SessionSearch>) => void;
  artifactMetadataVersion?: string;
  answer?: { text: string; attribution: string } | undefined;
  /** What the person can do next when the turn did not finish: retry, restore. */
  endActions?: ReactNode;
  midway?: readonly RunInstruction[] | undefined;
  reviewAction?: ReactNode;
  /**
   * The run's state as the run list has it: said to assistive tech in the state's place while
   * the record is read, as the head line says it once it is.
   */
  listedPresence?: Presence;
  readSkillBody?: ReadSkillBody;
  changesBelow?: boolean;
  resultRow?:
    | ((selection: RunSnapshot['checks']) => {
        fold: 'allow' | 'keep' | 'full' | null;
        render: (actions?: ReactNode) => ReactNode;
      })
    | undefined;
}) {
  const t = useTranslations('Desktop');
  const trun = useTranslations('Run');
  const tt = useTranslations('Transcript');
  const tw = useTranslations('Widgets');
  const tm = useTranslations('MessageBody');
  const tp = useTranslations('Presence');
  const tturn = useTranslations('Turn');
  const chatDensity = useStore(preferences, (state) => state.chatDensity);
  const [disclosure, setDisclosure] = useState<{
    runId: string;
    density: ChatDensity;
    open: boolean;
  } | null>(null);
  // What the person chose for this run's process holds while the density stays the same. In a
  // conversation it outlives the row, which the timeline may unmount off screen.
  const local =
    disclosure?.runId === runId && disclosure.density === chatDensity ? disclosure.open : null;
  const chosen = sessionId ? (processChoice(runId, chatDensity) ?? local) : local;
  const choose = (open: boolean) => {
    if (sessionId) chooseProcess(runId, chatDensity, open);
    setDisclosure({ runId, density: chatDensity, open });
  };
  // Whether the run's steps are read: a live turn in a conversation reads them while it works,
  // closed or open, so its head counts them.
  const expanded = chosen ?? (chatDensity === 'detailed' || (sessionId !== null && live));
  const [openExecutions, setOpenExecutions] = useState<Record<string, boolean>>({});
  // The log's steps load when it first opens and stay for its closing animation.
  const [logShown, setLogShown] = useState(false);
  if (expanded && !logShown) setLogShown(true);
  // Whether this view saw the turn working: only a turn finishing here hands its reply over.
  const [watched, setWatched] = useState(false);
  // The body read that failed: which answers, read from which store. It counts only while the row
  // still asks for those answers from that store, so the render that stops asking (the turn's
  // record brought the answer, say) never says a failure the next read has not made.
  const [failedRead, setFailedRead] = useState<{ ids: string; store: unknown } | null>(null);
  const [retry, setRetry] = useState(0);
  const [toolBodies, setToolBodies] = useState<Record<string, 'loading' | 'gone'>>({});
  const groupLabel = useId();
  const {
    store,
    state,
    conversationTurn,
    bodyMetadataCurrent = true,
    bodyCheckFailed = false,
    settled = true,
  } = useCorralRun(runId, live, expanded, artifactMetadataVersion);
  const evidenceRead = useRunEvidence(
    store,
    onPanel && ((sessionId && live) || (chosen ?? chatDensity === 'detailed')) ? runId : null,
  );
  const evidence =
    evidenceRead?.state === 'ready' && evidenceRead.evidence.runId === runId
      ? evidenceRead.evidence
      : null;
  const calls = state.projection?.toolCalls;
  const targets = useMemo(() => toolTargets(evidence, calls ?? {}), [evidence, calls]);
  const exitCodes = useMemo(() => failedCommands(evidence, calls ?? {}), [evidence, calls]);
  const previewed = useMemo(() => toolActions(evidence), [evidence]);
  // The last words a finishing conversation turn showed, kept while its answer is still on the way.
  const heldWords = useRef<[string, (typeof state.streams)[string]] | null>(null);
  // The answers' texts this row has read, by result version: what it drew does not go while it
  // waits for the conversation turn's record, live or reading it.
  const answersRead = useRef(new Map<string, string>());
  const waitingForTurn = Boolean(sessionId) && (live || !settled);
  // A conversation row the timeline mounts again keeps the height it left with until its record
  // and bodies are read again; what the read then changes is a real change.
  const [returning] = useState(() => Boolean(sessionId) && rowHeight(runId) !== null);
  const [hold, setHold] = useState(() => (sessionId ? rowHeight(runId) : null));
  const observer = useRef<ResizeObserver | null>(null);
  const rowRef = useCallback(
    (element: HTMLDivElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      if (!element || typeof ResizeObserver === 'undefined') return;
      const measure = () => {
        const height = element.getBoundingClientRect().height;
        if (height > 0) keepRowHeight(runId, height);
      };
      measure();
      observer.current = new ResizeObserver(measure);
      observer.current.observe(element);
    },
    [runId],
  );
  const label = useAgentName(state.snapshot);
  const results = useMemo(
    () => (state.projection ? runResults(state.projection) : null),
    [state.projection],
  );
  const visible = results?.final.length
    ? results.final
    : results?.kind === 'partial'
      ? results.intermediate.map((g) => g.latest)
      : [];
  const preservedTurn =
    sessionId &&
    conversationTurn?.runId === runId &&
    state.projection &&
    TERMINAL_RUN_STATUSES.has(state.projection.status) &&
    conversationTurn.answer !== null
      ? conversationTurn
      : null;
  const ids = visible
    .filter(
      (item) =>
        !item.media &&
        item.artifactVersionId !== preservedTurn?.artifactVersionId &&
        state.projection &&
        bodyMetadataCurrent &&
        canReadArtifactBody(state.projection, item.artifactVersionId),
    )
    .map((x) => x.artifactVersionId)
    .join(',');
  useEffect(() => {
    void retry;
    let current = true;
    setFailedRead(null);
    void Promise.all(
      ids
        .split(',')
        .filter(Boolean)
        .map(async (id) => {
          await store.getState().loadArtifact(id);
          if (!(id in store.getState().artifactTexts)) throw new Error('unavailable');
        }),
    ).catch(() => {
      if (current) setFailedRead({ ids, store });
    });
    return () => {
      current = false;
    };
  }, [ids, store, retry]);
  // In a conversation the turn's record keeps the answer before any body of it is released, so a
  // body read that fails (a later run's success released it first, say) waits for that record:
  // only a record read without the answer leaves the failure to say.
  const resultError = failedRead?.ids === ids && failedRead.store === store && !waitingForTurn;
  const bodiesPending =
    !resultError &&
    ids
      .split(',')
      .filter(Boolean)
      .some((id) => !(id in state.artifactTexts));
  if (hold !== null && settled && !bodiesPending) setHold(null);
  const held = hold !== null ? { ref: rowRef, minHeight: hold } : { ref: rowRef };
  const projection = state.projection;
  const row = resultRow?.(state.snapshot?.checks);
  const withResult = (tail: ReactNode, actions?: ReactNode, compact = false) => {
    if (!row) return tail;
    const answerActions = actions ? (
      <div data-chat-part={!tail && !compact ? 'tail' : undefined} className="min-w-0">
        {actions}
      </div>
    ) : null;
    return (
      <>
        {tail}
        <div data-chat-part={!tail && compact ? 'tail' : undefined}>
          {row.render(answerActions)}
        </div>
      </>
    );
  };
  const say = useSimulatedText(projection?.mode);
  const nowDoing = useNowDoing(projection?.mode === 'mock');
  // The turn's observed work steps; the conversation's process lists them.
  const process = useMemo(
    () => buildTurnProcess(state.events, projection, {}, label),
    [state.events, projection, label],
  );
  // What waits on the person is answered in the conversation's needed-now tray, and the
  // composer's notice names a waiting question, so the turn does not repeat either.
  const interactions = sessionId ? pendingInteractions(state.events, projection) : [];
  if (!projection && sessionId)
    // The row's three lines before its record is read; the words come into the same places. The
    // place of the run's state is its own already, so the activity bar does not say the state for
    // a row on screen while its words load.
    return (
      <RunRow
        {...held}
        head={
          <RunHead>
            <Skeleton data-presence-label={`run:${runId}`} className="h-3 w-40 max-w-full">
              {listedPresence && tp.has(listedPresence.labelKey) ? (
                <span className="sr-only">{tp(listedPresence.labelKey)}</span>
              ) : null}
            </Skeleton>
          </RunHead>
        }
        tail={withResult(<RunTail />)}
      >
        {state.streamError ? (
          <p role="alert" className="text-body text-destructive">
            {state.streamError}
          </p>
        ) : (
          <Skeleton className="my-1 h-3.5 w-2/3" />
        )}
        {/* Recovery stays reachable even when the run's record cannot be read. */}
        {endActions ? <TurnEnd actions={endActions} /> : null}
      </RunRow>
    );
  if (!projection)
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {state.streamError ? (
          <p role="alert" className="text-body text-destructive">
            {state.streamError}
          </p>
        ) : (
          <Skeleton className="h-4 w-24" />
        )}
        {/* Recovery stays reachable even when the run's record cannot be read. */}
        {endActions ? <div className="flex flex-wrap gap-2">{endActions}</div> : null}
      </div>
    );
  const working = !TERMINAL_RUN_STATUSES.has(projection.status);
  if (working && !watched) setWatched(true);
  // The run's state, as every screen says it (docs/specs/features/presence.md): every open
  // request once, by the order the record holds them.
  const presence = projectionPresence(projection, state.events);
  // In a conversation the process opens only by the detailed density or by the person; the
  // run starting or ending neither opens nor folds it.
  const processOpen = chosen ?? chatDensity === 'detailed';
  const roles = projection.executionOrder.filter(
    (id) => projection.executions[id]?.purpose !== 'advisor',
  );
  const executions = roles.flatMap((id) => projection.executions[id] ?? []);
  // Current session activity lives by the composer and in the agent widget.
  // Historical failures stay visible here, while standalone consumers keep their activity row.
  const busy =
    working && !sessionId && chatDensity !== 'results'
      ? executions.filter((execution) => !TERMINAL_EXECUTION_STATUSES.has(execution.status))
      : [];
  const summary = agentSummary(busy.map((execution) => execution.status));
  // Failures and cancellations stay in view. An ordinary success folds them.
  const exposed = executions.filter((execution) =>
    ENDED_SHORT.has(executionViewPresence(execution, projection).kind),
  );
  const name = (executionId: string) => {
    const execution = projection.executions[executionId];
    return execution
      ? `${label(execution.purpose, execution.name)} · ${executionPlace(
          projection,
          executionId,
          executions
            .filter((other) => other.purpose === execution.purpose && other.name === execution.name)
            .map((other) => other.executionId),
        )}`
      : executionId;
  };
  const toolCalls = Object.values(projection.toolCalls);
  const attention = toolRows(
    toolCalls.map((call) => ({
      toolCallId: call.toolCallId,
      name: call.name,
      phase: call.phase ?? call.status,
      effect: call.effectId ? projection.effects[call.effectId]?.outcome : null,
    })),
  ).filter(
    (row) =>
      row.tone !== 'ok' &&
      row.tone !== 'running' &&
      !(row.tone === 'blocked' && projection.toolCalls[row.id]?.reason === 'approval_declined'),
  );
  const textOf = (result: ResultItem) => {
    const text =
      result.artifactVersionId === preservedTurn?.artifactVersionId
        ? (preservedTurn.answer ?? undefined)
        : bodyMetadataCurrent && canReadArtifactBody(projection, result.artifactVersionId)
          ? state.artifactTexts[result.artifactVersionId]
          : undefined;
    if (text !== undefined) answersRead.current.set(result.artifactVersionId, text);
    // A later run's success can release a body this row read while the row still waits for its
    // turn's record, which keeps the answer: the text read stays until that record is read.
    const shown =
      text ?? (waitingForTurn ? answersRead.current.get(result.artifactVersionId) : undefined);
    return shown && say(shown);
  };
  // What a model is writing right now, shown in the conversation; never a fact.
  // A turn finishing here hands its last reply (if any) over to the result once the result's
  // text is read, so the answer never flashes "Loading…" in between. A failed read ends it.
  // A conversation turn's answer may come only with the turn's record, read once the row is no
  // longer live: until that read has settled, its last words keep their place.
  const handoff =
    watched &&
    !working &&
    !resultError &&
    (sessionId
      ? !bodyCheckFailed &&
        (live || !settled || bodiesPending) &&
        visible.some((result) => !result.media && textOf(result) === undefined)
      : visible.some(
          (result) =>
            !result.media &&
            result.artifactVersionId !== preservedTurn?.artifactVersionId &&
            bodyMetadataCurrent &&
            canReadArtifactBody(projection, result.artifactVersionId) &&
            state.artifactTexts[result.artifactVersionId] === undefined,
        ));
  // In a conversation only the lead's reply can become the answer; delegates speak in rows.
  const lead = projection.executionOrder.find(
    (id) => projection.executions[id]?.purpose === 'main',
  );
  const callsInOrder = sessionId && lead ? projection.executions[lead]?.modelCallIds : null;
  const replies = callsInOrder?.length
    ? callsInOrder.flatMap((id) => {
        const stream = state.streams[id];
        return stream ? [[id, stream] as [string, typeof stream]] : [];
      })
    : Object.entries(state.streams);
  // Responses an interrupt cut, in call order: interrupted output, never the answer. In a
  // conversation they stay where they stood, through later replies and the run's end; what the
  // run writes after them comes below.
  const stopped =
    sessionId && chatDensity !== 'results'
      ? replies.filter(([id, stream]) => {
          const call = projection.modelCalls[id];
          return (
            call?.interrupted === true &&
            (!call.executionId || call.executionId === lead) &&
            Boolean(stream.text)
          );
        })
      : [];
  const lastCut = stopped.length ? replies.findLastIndex(([id]) => id === stopped.at(-1)?.[0]) : -1;
  const streams =
    working || handoff || !projection.output
      ? replies.filter(([id, stream], index) => {
          const owner = projection.modelCalls[id]?.executionId;
          return (
            index > lastCut &&
            /\S/.test(stream.text) &&
            (!sessionId || !owner || owner === lead) &&
            (working ||
              handoff ||
              // A conversation turn that ended with no result keeps the last words it showed
              // in their place; elsewhere only an unfinished response stays.
              sessionId !== null ||
              !projection.modelCalls[id]?.responseRef)
          );
        })
      : [];
  const current = working
    ? streams.findLast(
        ([id, stream]) =>
          !stream.completed && !stream.broken && !projection.modelCalls[id]?.finished,
      )
    : undefined;
  // Between model calls the last reply keeps its place until the run ends, so the block
  // does not vanish and return with every call.
  const writing = current ?? streams.at(-1);
  const writer = writing ? projection.modelCalls[writing[0]]?.executionId : undefined;
  // The head is the same in every density: it opens the log whenever the log holds something.
  const processShown = Boolean(sessionId);
  // Observed only: the run is starting or working, nothing waits on the person, and no words or
  // result have shown yet. The log's steps do not count: it is closed. A paused or waiting run
  // does not animate.
  const replyPending =
    Boolean(sessionId) &&
    (presence.kind === 'starting' || presence.kind === 'working') &&
    interactions.length === 0 &&
    !writing &&
    stopped.length === 0 &&
    visible.length === 0;
  // The wait says what goes on as the record has it; the head already says the state.
  const pendingStep = nowDoing(process.rows.filter((row) => row.active).at(-1));
  const recent = liveSteps(process.rows, writing?.[1].text ? writing[0] : undefined);
  const stepsShown =
    Boolean(sessionId) && working && !processOpen && chatDensity !== 'results' && !handoff;
  const thinking = replyPending
    ? !(stepsShown && recent.steps.some((row) => row.active))
    : stepsShown && interactions.length === 0 && recent.thinking;
  const pendingWord = tw(presence.kind === 'working' ? 'activityWorking' : 'activityStarting');

  const unfinished = Boolean(sessionId) && !working && presence.kind !== 'succeeded';
  const soleFailure = unfinished && executions.length <= 1 ? exposed[0] : undefined;
  const listed = soleFailure ? [] : exposed;
  const endFailure =
    soleFailure ??
    (unfinished && sessionId
      ? exposed.find((execution) => execution.executionId === lead)
      : undefined);
  const agentRow = (execution: (typeof executions)[number]) => (
    <li
      key={execution.executionId}
      data-chat-part={sessionId ? `role:${execution.executionId}` : undefined}
      className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption"
    >
      <Link
        to={sessionId ? '/sessions/$sessionId' : '/runs/$runId'}
        params={sessionId ? { sessionId } : { runId }}
        search={{
          ...(sessionId ? { panel: 'run' as const, run: runId } : {}),
          view: 'run',
          execution: execution.executionId,
        }}
        title={execution.executionId}
        className="text-foreground hover:underline"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {name(execution.executionId)}
      </Link>
      <PresenceBadge
        presence={executionViewPresence(execution, projection)}
        target={sessionId ? `execution:${execution.executionId}` : undefined}
      />
      {execution.modelCallIds.at(-1) ? (
        <ReasoningSummary
          call={projection.modelCalls[execution.modelCallIds.at(-1)!]!}
          open={requestOpen(projection, execution.modelCallIds.at(-1)!)}
        />
      ) : null}
      {execution.waitingOn ? (
        <span className="text-muted-foreground">
          {trun(`waiting.${execution.waitingOn.kind}`, {
            count: execution.waitingOn.targetIds.length,
          })}
        </span>
      ) : null}
      {execution.error ? (
        <FailureNotice
          message={execution.error}
          cancelled={executionViewPresence(execution, projection).kind === 'cancelled'}
        />
      ) : null}
    </li>
  );
  const inLog = new Set(
    sessionId
      ? process.rows.flatMap((row) =>
          row.kind === 'tool'
            ? [row.id]
            : row.kind === 'agent'
              ? row.tools.map((tool) => tool.toolCallId)
              : [],
        )
      : [],
  );
  const unlisted = attention.filter((row) => !inLog.has(row.id));
  const toolAttention = unlisted.length ? (
    <ul
      className="flex flex-col gap-1 text-caption"
      aria-label={t('toolActivity', { count: unlisted.length })}
    >
      {!sessionId &&
      presence.kind === 'succeeded' &&
      attention.some((row) => row.tone === 'failed') ? (
        <li>{tw('actionCompletedWithFailures')}</li>
      ) : null}
      {unlisted.map((row) => {
        const call = projection.toolCalls[row.id];
        return (
          <li key={row.id} className="flex flex-wrap gap-x-2">
            <code>{row.name}</code>
            <span className="text-destructive">{t(`toolPhase.${row.tone}`)}</span>
            {call?.reason ? (
              <FailureNotice
                message={call.reason}
                code={call.errorCode}
                cancelled={row.tone === 'cancelled'}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  ) : null;
  // An ended turn's reason closes its body; what waits on the person says itself in the tray.
  const reasonLine =
    projection.statusReason &&
    !unfinished &&
    !(sessionId && interactions.length) &&
    presence.kind !== 'working' &&
    presence.kind !== 'succeeded' ? (
      <p data-testid="run-reason" className="text-caption text-muted-foreground">
        {trun('reasonPrefix')} <RunReason code={projection.statusReason} nodeLabel={label} />
      </p>
    ) : null;
  // Outside a conversation the run's cards stand in its turn. In one, what waits on the person is
  // answered in the conversation's needed-now tray at the end of the timeline, not in the row.
  const approval = sessionId ? null : (
    <ApprovalPanel session={store} onOpenArtifact={onOpenArtifact} />
  );
  const partial = results?.kind === 'partial';
  const shownResults = handoff ? [] : visible;
  if (sessionId) {
    const primaryRows = listed.filter(
      (execution) => execution.executionId === lead && execution !== endFailure,
    );
    const log =
      toolAttention || reasonLine || primaryRows.length ? (
        <>
          {toolAttention}
          {reasonLine}
          {primaryRows.length ? (
            <section aria-label={t('agentActivity')} data-testid="agent-activity">
              <ul className="flex flex-col gap-1">{primaryRows.map(agentRow)}</ul>
            </section>
          ) : null}
        </>
      ) : null;
    const cancelledRun = projection.status === 'cancelled';
    const failed =
      attention.filter(
        (row) => row.tone === 'failed' || (!cancelledRun && row.tone === 'cancelled'),
      ).length +
      exposed.filter(
        (execution) =>
          execution.executionId !== lead &&
          executionViewPresence(execution, projection).kind === 'failed',
      ).length;
    const leadExecution = lead ? projection.executions[lead] : undefined;
    // The state's name alone is the run's label; its detail (a loop that ran out of rounds
    // before the run completed) stands beside it, so the row tells it without its log open.
    const status = (
      <>
        <span
          data-presence-label={`run:${runId}`}
          data-presence={presence.kind}
          className={
            // A working run's word shimmers as the kit's work does; reduced motion stills it.
            // Otherwise a state that needs a look takes its tone's colour.
            presence.tone === 'active'
              ? 'shimmer-text'
              : presence.tone === 'danger' || presence.tone === 'warning'
                ? presenceTextClass(presence.tone)
                : undefined
          }
        >
          {tp(presence.labelKey)}
        </span>
        {presence.detailKey ? (
          <span data-presence-detail>{` · ${tp(presence.detailKey)}`}</span>
        ) : null}
      </>
    );
    const liveWords = writing && chatDensity !== 'results' ? writing : undefined;
    // The store may let a finished reply's words go before its answer is read: the words it
    // showed stay until the answer takes their place.
    if (liveWords) heldWords.current = liveWords;
    else if (!handoff) heldWords.current = null;
    const shownText = answer
      ? undefined
      : (liveWords ?? (handoff ? (heldWords.current ?? undefined) : undefined));
    // The words an ended turn kept; only a response that never completed is marked as cut off.
    const kept = shownText && !working && !handoff ? shownText[1].text : null;
    const cutOff =
      kept !== null && shownText !== undefined && !projection.modelCalls[shownText[0]]?.responseRef;
    // The answer the conversation shows as it is: the body itself, not a result to count.
    const inline = (result: ResultItem) => !partial && !result.media;
    // The one such answer hands its icon actions to the tail.
    const sole = shownResults.length === 1 ? shownResults[0] : undefined;
    const tailResult = sole && inline(sole) ? sole : undefined;
    const changes = fileChangeCount(toolCalls);
    const proposals = working ? [] : proposalCalls(projection);
    const statusRef = working || proposals.length ? null : lastStatusRef(projection);
    // Images and partial results have their own folded blocks.
    const blocks = visible.filter((result) => !inline(result)).length;
    const shownBlocks = shownResults.filter((result) => !inline(result));
    const tailText = tailResult ? textOf(tailResult) : undefined;
    const version =
      row?.fold &&
      tailResult &&
      projection.runId === runId &&
      projection.status === 'succeeded' &&
      projection.output?.artifactVersionIds.length === 1 &&
      (!conversationTurn ||
        (preservedTurn?.status === 'succeeded' &&
          preservedTurn.artifactVersionId === tailResult.artifactVersionId)) &&
      !live &&
      settled &&
      !bodyCheckFailed &&
      !state.streamError &&
      !interactions.length &&
      !attention.length &&
      !exposed.length &&
      !stopped.length &&
      !proposals.length &&
      !statusRef &&
      !projection.outputApprovalId &&
      !projection.meetingHandoff &&
      state.snapshot?.input.taskScope !== 'review_only' &&
      tailText
        ? tailResult.artifactVersionId
        : null;
    const previous = version ? wasFoldable(runId, version) : undefined;
    const summary =
      version &&
      tailText &&
      previous !== false &&
      (row?.fold === 'allow' || (row?.fold === 'keep' && previous))
        ? editPreview(tailText)
        : null;
    const resultBlock = (result: ResultItem, index: number) => {
      const text = result === tailResult ? tailText : textOf(result);
      const call = projection.artifacts[result.artifactVersionId]?.modelCallId;
      if (inline(result) && text !== undefined && (call || version)) {
        return (
          <ReplyText
            key={result === tailResult && !shownText ? 'reply' : result.artifactVersionId}
            data-testid="chat-result"
            runId={runId}
            modelCallId={call ?? null}
            text={text}
            preview={result === tailResult ? summary : null}
            foldVersion={version}
            answer
          >
            {result === tailResult ? null : (
              <ResultActions
                projection={projection}
                result={result}
                text={text}
                sessionId={sessionId}
              />
            )}
          </ReplyText>
        );
      }
      return (
        <ChatResult
          key={result.artifactVersionId}
          result={result}
          text={text}
          projection={projection}
          bodyMetadataCurrent={bodyMetadataCurrent}
          readEnded={bodyCheckFailed || resultError}
          label={label}
          sessionId={sessionId}
          partial={partial}
          first={index === 0}
          kindShown={false}
          actionsInTail={result === tailResult}
        />
      );
    };
    // The blocks say their kind once, over them (features/presence.md), from the first block on:
    // a later one changes only the name's number, so nothing above or in the first block moves.
    // A list named by its kind, so each block is read as one of those results. Every block of a
    // row is of one kind: all are final results, or all are partial ones (runResults).
    const resultGroup = (
      <div key="result-group" className="flex min-w-0 flex-col gap-1.5">
        <p id={groupLabel} className="text-caption text-muted-foreground">
          {tturn(partial ? 'partialKind' : 'resultKind', { count: shownBlocks.length })}
        </p>
        <ul aria-labelledby={groupLabel} className="flex min-w-0 flex-col gap-3">
          {shownBlocks.map((result) => (
            <li key={result.artifactVersionId} className="min-w-0">
              {resultBlock(result, shownResults.indexOf(result))}
            </li>
          ))}
        </ul>
      </div>
    );
    // The answers in their places; the blocks where the first of them stands.
    const resultParts = shownResults.flatMap((result, index) =>
      inline(result)
        ? [resultBlock(result, index)]
        : result === shownBlocks[0]
          ? [resultGroup]
          : [],
    );
    const receipt =
      sessionId && !working && projection.questionReplyCount
        ? {
            full: tm('answerReceipt', { count: projection.questionReplyCount }),
            compact: tm('answerReceiptCompact', { count: projection.questionReplyCount }),
          }
        : null;
    const tailValues = [
      changes && !changesBelow
        ? { key: 'changes', node: tturn('changes', { count: changes }) }
        : null,
      blocks ? { key: 'results', node: tturn('results', { count: blocks }) } : null,
    ].filter((value) => value !== null);
    const actions = answer ? (
      <TurnActions joined={!!row}>
        {reviewAction}
        <CopyTextButton text={answer.text} />
      </TurnActions>
    ) : tailResult && tailText !== undefined ? (
      <ResultActions
        projection={projection}
        result={tailResult}
        reviewAction={reviewAction}
        text={tailText}
        sessionId={sessionId}
        joined={!!row}
      />
    ) : kept !== null || reviewAction ? (
      <TurnActions joined={!!row}>
        {reviewAction}
        {kept !== null ? <CopyTextButton text={kept} /> : null}
        {kept !== null && preservedTurn?.artifactVersionId && preservedTurn.answer === kept ? (
          <BranchDraftAction
            sessionId={sessionId}
            anchor={{
              kind: 'answer',
              runId,
              artifactVersionId: preservedTurn.artifactVersionId,
            }}
          />
        ) : null}
      </TurnActions>
    ) : null;
    const tail =
      row && actions && !receipt && !tailValues.length ? null : (
        <RunTail values={tailValues}>
          {receipt ? (
            <span
              role="note"
              data-testid="question-receipt"
              title={receipt.full}
              className="@container/receipt min-w-0 grow basis-48 truncate"
            >
              <span className="@max-[30rem]/receipt:sr-only">{receipt.full}</span>
              <span aria-hidden="true" className="@min-[30rem]/receipt:hidden">
                {receipt.compact}
              </span>
            </span>
          ) : null}
          {row ? null : actions}
        </RunTail>
      );
    // The head names the answering role and the run's state: a reason saying only that this
    // role failed, or that the run was cancelled, would say it again.
    const code = projection.statusReason;
    const at = code ? code.indexOf(': ') : -1;
    const reasonHead = code && at >= 0 ? code.slice(0, at) : code;
    const reasonRest = code && at >= 0 ? code.slice(at + 2) : '';
    const repeatsHead =
      reasonHead === 'cancel_confirmed' ||
      (reasonHead === 'adapter_worker_lost' &&
        (endFailure?.error === 'acp_worker_lost' || endFailure?.error === 'acp_prompt_timeout')) ||
      (reasonHead === 'execution_failed' && reasonRest.split(' ')[0] === leadExecution?.purpose);
    const instructions = instructionsBeforeReplies(midway, projection.modelCalls, stopped);
    const toolBody = {
      of: (ref: string) => {
        const text = state.artifactTexts[ref];
        return text === undefined ? (toolBodies[ref] ?? ('kept' as const)) : { text };
      },
      load: (ref: string) => {
        setToolBodies((current) => ({ ...current, [ref]: 'loading' }));
        void store
          .getState()
          .loadArtifact(ref)
          .catch(() => undefined)
          .then(() =>
            setToolBodies(({ [ref]: _asked, ...rest }) =>
              ref in store.getState().artifactTexts ? rest : { ...rest, [ref]: 'gone' },
            ),
          );
      },
    };
    return (
      <RunRow
        {...held}
        head={
          <TurnProcess
            events={state.events}
            projection={projection}
            snapshot={state.snapshot}
            readSkillBody={readSkillBody}
            onOpenArtifact={onOpenArtifact}
            toolBody={toolBody}
            toolTargets={targets}
            exitCodes={exitCodes}
            actions={previewed}
            {...(onPanel
              ? {
                  onTrace: () => onPanel('run', { run: runId, trace: true }),
                  onTimePoint: (atSeq: number) =>
                    onPanel('run', { run: runId, view: 'run', atSeq }),
                  onOpenCall: (toolCallId: string) =>
                    onPanel('changes', { review: true, scope: 'call', runId, toolCallId }),
                  callChanges: (toolCallId: string) =>
                    callChanges(projection.toolCalls[toolCallId], evidence),
                }
              : {})}
            process={process}
            streams={state.streams}
            label={label}
            open={processOpen}
            onOpenChange={choose}
            trailing={
              projection.recoveryOf || projection.scheduledOccurrence ? (
                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                  {projection.recoveryOf ? (
                    <RecoveryOrigin
                      sourceRunId={projection.recoveryOf.sourceRunId}
                      sessionId={sessionId}
                    />
                  ) : projection.scheduledOccurrence ? (
                    <ScheduledOrigin scheduleId={projection.scheduledOccurrence.scheduleId} />
                  ) : null}
                </span>
              ) : null
            }
            role={leadExecution ? label(leadExecution.purpose, leadExecution.name) : null}
            status={status}
            failed={failed}
            toggle={processShown}
            returning={returning}
            delegations={
              <DelegationLines
                projection={projection}
                runId={runId}
                sessionId={sessionId}
                label={label}
              />
            }
          >
            {log}
          </TurnProcess>
        }
        tail={
          // What waits on the person comes right under the last step; no line is held between them.
          working && interactions.length ? null : withResult(tail, actions, !!summary)
        }
      >
        {[
          ...stopped.flatMap(([id, stream], index) => [
            instructions[index],
            // Drawn as the reply being written is, so a cut takes nothing from its height; it
            // reads as interrupted once something follows it or the run has ended.
            <ReplyText
              key={id}
              data-testid="stopped-text"
              runId={runId}
              modelCallId={id}
              text={say(stream.text)}
            >
              {index < stopped.length - 1 || shownText || shownResults.length || !working ? (
                <CutNote truncated={stream.truncated} />
              ) : null}
            </ReplyText>,
          ]),
          instructions[stopped.length],
          shownText ? (
            <ReplyText
              key="reply"
              data-testid="live-text"
              aria-live="off"
              runId={runId}
              modelCallId={shownText[0]}
              text={say(shownText[1].text)}
            >
              {cutOff ? <CutNote truncated={shownText[1].truncated} /> : null}
            </ReplyText>
          ) : null,
          resultError ? (
            <p
              key="result-error"
              role="alert"
              className="flex items-center gap-2 text-caption text-destructive"
            >
              {t('resultUnavailable')}
              <Button variant="tertiary" onClick={() => setRetry((value) => value + 1)}>
                {t('retryResult')}
              </Button>
            </p>
          ) : null,
          ...(answer
            ? [
                <div
                  key="answer"
                  data-testid="chat-result"
                  className="flex min-w-0 flex-col gap-1 wrap-anywhere"
                >
                  <span className="text-caption text-muted-foreground">{answer.attribution}</span>
                  <MessageBody text={answer.text} markdown size="chat" copy={false} />
                </div>,
              ]
            : resultParts),
        ]}
        {proposals.map((callId) => (
          <ProposalCard key={callId} runId={runId} callId={callId} />
        ))}
        {statusRef ? <WorkStatusCard runId={runId} resultRef={statusRef} /> : null}
        {stepsShown && recent.steps.length ? (
          <LiveSteps
            runId={runId}
            steps={recent.steps}
            events={state.events}
            toolTargets={targets}
            exitCodeOf={(toolCallId) => exitCodes.get(toolCallId)}
            actions={previewed}
            simulated={projection.mode === 'mock'}
          />
        ) : null}
        {thinking ? (
          // Where the next words will appear, at the height of their first line.
          <ThinkingIndicator
            data-testid={replyPending ? 'reply-pending' : 'live-thinking'}
            aria-live="off"
            className="h-(--lh-title) p-0"
            labels={{ status: pendingStep ?? pendingWord, words: [pendingStep ?? ''] }}
          />
        ) : null}
        {state.streamError ? (
          <p role="alert" className="text-caption text-destructive">
            {state.streamError}
          </p>
        ) : null}
        {/* A turn that did not finish ends its body with why, and what to do next. The session
            may know the turn ended before this view has read it: recovery stays in that place. */}
        {unfinished || endActions ? (
          <TurnEnd
            reason={
              unfinished && code && !repeatsHead ? (
                <RunReason code={code} nodeLabel={label} />
              ) : null
            }
            failure={
              endFailure?.error ? (
                <FailureNotice
                  message={endFailure.error}
                  cancelled={executionViewPresence(endFailure).kind === 'cancelled'}
                />
              ) : null
            }
            actions={endActions}
          />
        ) : null}
        <ConversationReceipts key={runId} store={store} runId={runId} />
      </RunRow>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {approval}
      {toolAttention}
      {reasonLine}
      {busy.length || listed.length ? (
        <section
          aria-label={t('agentActivity')}
          data-testid="agent-activity"
          className="text-caption"
        >
          {listed.length ? (
            <ul className={`flex flex-col gap-1 ${busy.length ? 'mb-1' : ''}`}>
              {listed.map(agentRow)}
            </ul>
          ) : null}
          {busy.length ? (
            <details className="group/agents">
              <summary className="flex cursor-pointer list-none items-center gap-2 py-0.5 text-muted-foreground hover:text-foreground">
                {summary.working > 0 && presence.kind === 'working' ? (
                  <Spinner />
                ) : (
                  <Pause size={13} />
                )}
                <span data-testid="agent-summary">
                  {[
                    t('agents.working', { count: summary.working }),
                    ...summary.groups.map(([group, count]) => t(`agents.${group}`, { count })),
                  ].join(' · ')}
                </span>
                <ChevronRight
                  size={12}
                  className="transition-transform group-open/agents:rotate-90 motion-reduce:transition-none"
                />
              </summary>
              <ul className="mt-1.5 flex flex-col gap-1 border-l border-border pl-3">
                {busy.map(agentRow)}
              </ul>
            </details>
          ) : null}
        </section>
      ) : null}
      {/* The work log leads the turn, above its reply and result, from the turn's start. */}
      <ThinkingSteps
        id={`work-log-${runId}`}
        className="work-log w-full"
        open={expanded}
        onOpenChange={(open) => setDisclosure({ runId, density: chatDensity, open })}
      >
        <ThinkingStepsHeader>
          {t('activity')} <span className="tabular-nums">{roles.length}</span>
        </ThinkingStepsHeader>
        <ThinkingStepsContent>
          {expanded || logShown ? (
            <>
              <WorkPlanPanel session={store} />
              {roles.map((id, index) => {
                const execution = projection.executions[id];
                if (!execution) return null;
                const key = `${runId}:${id}`;
                const call = execution.modelCallIds.at(-1);
                return (
                  <ThinkingStep
                    key={id}
                    label={name(id)}
                    status={
                      // Working on its own, not waiting on others (no detail).
                      executionViewPresence(execution, projection).kind === 'working' &&
                      !executionViewPresence(execution, projection).detail
                        ? 'active'
                        : 'complete'
                    }
                    icon={
                      executionViewPresence(execution, projection).kind === 'succeeded'
                        ? 'check'
                        : ENDED_SHORT.has(executionViewPresence(execution, projection).kind)
                          ? 'x'
                          : 'dot'
                    }
                    isLast={index === roles.length - 1}
                  >
                    <span className="flex flex-wrap items-center gap-2 text-caption">
                      <PresenceBadge presence={executionViewPresence(execution, projection)} />
                      {call ? (
                        <ReasoningSummary
                          call={projection.modelCalls[call]!}
                          open={requestOpen(projection, call)}
                        />
                      ) : null}
                    </span>
                    <ThinkingStepDetails
                      summary={tt('label')}
                      open={Boolean(openExecutions[key])}
                      onOpenChange={(open) =>
                        setOpenExecutions((current) => ({ ...current, [key]: open }))
                      }
                    >
                      {/* Loaded on first open and kept for the closing animation. */}
                      {key in openExecutions ? (
                        <ExecutionTranscript
                          session={store}
                          executionId={id}
                          compact
                          {...(readSkillBody ? { readSkillBody } : {})}
                          {...(onPanel
                            ? {
                                onTimePoint: (atSeq: number) =>
                                  onPanel('run', { run: runId, view: 'run', atSeq }),
                              }
                            : {})}
                        />
                      ) : null}
                    </ThinkingStepDetails>
                  </ThinkingStep>
                );
              })}
            </>
          ) : null}
        </ThinkingStepsContent>
      </ThinkingSteps>
      {writing && chatDensity !== 'results' ? (
        <div data-testid="live-text" aria-live="off" className="min-w-0">
          <p className="mb-1 text-micro text-muted-foreground">
            {current
              ? t('writing', { name: writer ? name(writer) : '' })
              : writer
                ? name(writer)
                : null}
          </p>
          <StreamingReply>
            {!working && !handoff ? <p role="note">{tm('interrupted')}</p> : null}
            <SafeMarkdown text={say(writing[1].text)} />
            {current ? (
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-4 w-1.5 pulse-soft bg-muted align-text-bottom"
              />
            ) : null}
          </StreamingReply>
        </div>
      ) : null}
      {resultError ? (
        <p role="alert" className="flex items-center gap-2 text-caption text-destructive">
          {t('resultUnavailable')}
          <Button variant="tertiary" onClick={() => setRetry((value) => value + 1)}>
            {t('retryResult')}
          </Button>
        </p>
      ) : null}
      {shownResults.map((result, index) => (
        <ChatResult
          key={result.artifactVersionId}
          result={result}
          text={textOf(result)}
          projection={projection}
          bodyMetadataCurrent={bodyMetadataCurrent}
          readEnded={bodyCheckFailed || resultError}
          label={label}
          sessionId={sessionId}
          partial={partial}
          first={index === 0}
        />
      ))}
      {state.streamError ? (
        <p role="alert" className="text-caption text-destructive">
          {state.streamError}
        </p>
      ) : null}
      {endActions ? <div className="flex flex-wrap gap-2">{endActions}</div> : null}
    </div>
  );
}

/**
 * The icon row under a message: quiet until its message is hovered or holds focus, always
 * shown under the latest answer and on touch screens (index.css). Its buttons keep their
 * place in the tab order either way.
 */
export function TurnActions({
  children,
  joined = false,
}: {
  children: ReactNode;
  joined?: boolean;
}) {
  const compact = useSize().variant === 'compact';
  return (
    <div
      data-testid="turn-actions"
      className={
        joined
          ? 'flex min-w-0 flex-wrap items-center gap-0.5 text-muted-foreground pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11'
          : `turn-actions ${compact ? '-ml-1.5 min-h-7' : '-ml-2.5 min-h-9'} flex shrink-0 flex-wrap items-center gap-0.5 text-muted-foreground transition-opacity duration-(--duration-moderate) ease-(--ease-out-soft) motion-reduce:transition-none`
      }
    >
      {children}
    </div>
  );
}

/** Keeps its block from its first words to its answer, so a passage chosen in it stays chosen. */
function ReplyText({
  runId,
  modelCallId,
  text,
  preview,
  foldVersion,
  answer = false,
  children,
  ...props
}: {
  'data-testid': string;
  'aria-live'?: 'off';
  runId: string;
  modelCallId: string | null;
  text: string;
  preview?: ReturnType<typeof editPreview>;
  foldVersion?: string | null;
  answer?: boolean;
  children?: ReactNode;
}) {
  useReviewed(answer);
  const foldable = !!preview;
  const remember = useCallback(
    (node: HTMLDivElement | null) => {
      if (node && foldVersion && wasFoldable(runId, foldVersion) !== foldable)
        rememberFoldable(runId, foldVersion, foldable);
    },
    [runId, foldVersion, foldable],
  );
  const excerpt = preview && preview.text !== text.trim() ? preview : null;
  const t = useTranslations('BriefChat');
  const id = useId();
  const [expanded, setExpanded] = useRemembered(
    excerpt ? `corral:chat-answer:v1:${runId}:${modelCallId ?? 'final'}` : null,
    false,
  );
  const hidden = !expanded && excerpt?.hiddenSentences;
  const body = <SafeMarkdown text={excerpt && !expanded ? excerpt.text : text} size="chat" />;
  return (
    <div {...props} ref={remember} className="flex min-w-0 flex-col gap-1 wrap-anywhere">
      <div id={id}>
        {modelCallId ? (
          <ReplyBody runId={runId} modelCallId={modelCallId}>
            {body}
          </ReplyBody>
        ) : (
          body
        )}
      </div>
      {excerpt ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
          <TextAction
            data-expand-answer=""
            aria-expanded={expanded}
            aria-controls={id}
            aria-describedby={hidden ? `${id}-more` : undefined}
            className={touchTarget}
            onClick={() => setExpanded(!expanded)}
          >
            {t('original')}
            <DisclosureChevron open={expanded} size={12} />
          </TextAction>
          {hidden ? <span id={`${id}-more`}>{t('more', { count: hidden })}</span> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function CutNote({ truncated }: { truncated?: boolean | undefined }) {
  const t = useTranslations('MessageBody');
  return (
    <p className="text-caption text-muted-foreground" role="note">
      {t('interrupted')}
      {truncated ? ` · ${t('truncated')}` : ''}
    </p>
  );
}

/** Reading a result in the conversation is the checklist's last step. */
function useReviewed(shown: boolean) {
  useEffect(() => {
    if (shown) markRunReviewed();
  }, [shown]);
}

/** Where a result opens: the run's results, beside the conversation when there is one. */
function resultLink(projection: RunProjection, sessionId: string | null) {
  return {
    location: {
      to: sessionId ? ('/sessions/$sessionId' as const) : ('/runs/$runId' as const),
      params: sessionId ? { sessionId } : { runId: projection.runId },
    },
    search: (id: string) => ({
      ...(sessionId ? { panel: 'run' as const, run: projection.runId } : {}),
      view: 'results' as const,
      result: id,
    }),
  };
}

function ResultActions({
  joined = false,
  reviewAction,
  projection,
  result,
  text,
  openable = false,
  sessionId,
}: {
  projection: RunProjection;
  joined?: boolean;
  reviewAction?: ReactNode;
  result: ResultItem;
  text: string | undefined;
  openable?: boolean;
  sessionId: string | null;
}) {
  const tr = useTranslations('Results');
  if (text === undefined && !openable) return null;
  const { location, search } = resultLink(projection, sessionId);
  return (
    <TurnActions joined={joined}>
      {reviewAction}
      {text !== undefined ? <CopyTextButton text={text} /> : null}
      {sessionId &&
      TERMINAL_RUN_STATUSES.has(projection.status) &&
      projection.output?.artifactVersionIds.includes(result.artifactVersionId) ? (
        <BranchDraftAction
          sessionId={sessionId}
          anchor={{
            kind: 'answer',
            runId: projection.runId,
            artifactVersionId: result.artifactVersionId,
          }}
        />
      ) : null}
      {openable ? (
        <Tooltip content={tr('openResults')}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={tr('openResults')}
            render={<Link {...location} search={search(result.artifactVersionId)} />}
          >
            <FileText />
          </Button>
        </Tooltip>
      ) : null}
    </TurnActions>
  );
}

function ChatResult({
  result,
  text,
  projection,
  label,
  sessionId,
  partial,
  first,
  bodyMetadataCurrent,
  readEnded = false,
  kindShown = true,
  actionsInTail = false,
}: {
  result: ResultItem;
  text: string | undefined;
  projection: RunProjection;
  label: (purpose: string, recorded?: string) => string;
  sessionId: string | null;
  partial: boolean;
  first: boolean;
  bodyMetadataCurrent: boolean;
  /** Reading ended without this body: the row's error says why, so it does not say loading. */
  readEnded?: boolean;
  /** Whether its line names its kind; a group of blocks names it once, over them. */
  kindShown?: boolean;
  /** The run row's tail holds this answer's icon actions. */
  actionsInTail?: boolean;
}) {
  const t = useTranslations('Desktop');
  const tr = useTranslations('Results');
  const ta = useTranslations('Artifact');
  const [open, setOpen] = useRemembered(
    `corral:chat-result:v1:${projection.runId}:${result.artifactVersionId}`,
    first,
  );
  const inline = Boolean(sessionId && !partial && !result.media);
  useReviewed((open === true || inline) && (text !== undefined || Boolean(result.media)));
  const author = projection.executions[result.authorExecutionId];
  const readable = bodyMetadataCurrent && canReadArtifactBody(projection, result.artifactVersionId);
  // No body is on its way: what is unconfirmed or readable but unread waits for nothing.
  const unread = readEnded && (!bodyMetadataCurrent || (readable && !result.media));
  const actions = actionsInTail ? null : (
    <ResultActions
      projection={projection}
      result={result}
      text={text}
      openable={readable && !inline}
      sessionId={sessionId}
    />
  );
  // The model call that wrote the answer: a quote of it counts in its drawn text.
  const replyCall = projection.artifacts[result.artifactVersionId]?.modelCallId;
  // in a conversation the answer is always visible, without a version header.
  if (sessionId && !partial && !result.media)
    return (
      <div className="flex min-w-0 flex-col gap-1 wrap-anywhere" data-testid="chat-result">
        {text !== undefined ? (
          replyCall ? (
            <ReplyBody runId={projection.runId} modelCallId={replyCall}>
              <MessageBody text={text} markdown size="chat" copy={false} />
            </ReplyBody>
          ) : (
            <MessageBody text={text} markdown size="chat" copy={false} />
          )
        ) : unread ? null : (
          <p className="text-caption text-muted-foreground">
            {ta(!bodyMetadataCurrent || readable ? 'loading' : 'retired')}
          </p>
        )}
        {actions}
      </div>
    );
  return (
    <details
      open={open === true}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="turn-actions-scope flex min-w-0 flex-col gap-2 wrap-anywhere"
      data-testid="chat-result"
    >
      <summary className="flex w-fit cursor-pointer list-none flex-wrap items-center gap-1.5 text-caption text-muted-foreground hover:text-foreground">
        <FileText size={13} />
        {kindShown ? `${partial ? tr('partial') : t('result')} · ` : null}
        {result.name} v{result.version}
        {author ? (
          <span>
            · {label(author.purpose, author.name)} #
            {projection.executionOrder.indexOf(author.executionId) + 1}
          </span>
        ) : null}
        <ChevronRight
          size={12}
          className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </summary>
      {open === true ? (
        <div className="mt-2 flex min-w-0 flex-col gap-1">
          {unread ? null : !bodyMetadataCurrent ? (
            <p className="text-caption text-muted-foreground">{ta('loading')}</p>
          ) : !readable ? (
            <p className="text-caption text-muted-foreground">{ta('retired')}</p>
          ) : result.media ? (
            <GeneratedImage
              runId={projection.runId}
              versionId={result.artifactVersionId}
              name={result.name}
              media={result.media}
            />
          ) : text === undefined ? (
            <p className="text-caption text-muted-foreground">{ta('loading')}</p>
          ) : (
            <SafeMarkdown text={text} size={sessionId ? 'chat' : 'compact'} />
          )}
          {actions}
        </div>
      ) : null}
    </details>
  );
}

function ConversationReceipts({
  store,
  runId,
}: {
  store: ReturnType<typeof useCorralRun>['store'];
  runId: string;
}) {
  const target = `run:${runId}`;
  const { hasUnconfirmedRunCommands, runFor, liveRun } = useServices();
  const [commands] = useState(
    () => liveRun?.(runId) ?? (hasUnconfirmedRunCommands?.(runId) ? runFor(runId) : store),
  );
  return useOpenReceipts(commands, target) ? (
    <CommandReceipts session={commands} target={target} openOnly lines actionSize="compact" />
  ) : null;
}

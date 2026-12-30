import type { FileChangeView } from '@corral/client';
import {
  type ExecutionStatus,
  TERMINAL_EXECUTION_STATUSES,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  canReadArtifactBody,
  pendingInteractions,
  type RunProjection,
  type SessionEntry,
} from '@corral/core';
import {
  type ExecutionAwaits,
  estimateRunCost,
  executionAwaits,
  type Presence,
  projectionPresence,
  type RunCostEstimate,
  type RunSessionStore,
  runResults,
  useAgentName,
  useWorkPlanSnapshot,
} from '@corral/react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useModelPrices } from '../../prices.ts';
import { useServices } from '../../services.tsx';
import { type CompactReason, compactRefusal, compactTarget } from '../compactTarget.ts';
import { useQuestionNotice } from '../questionNotice.ts';
import { readRunView } from '../readRunView.ts';
import { isAbsent } from '../runResult.ts';
import { type AttachedReference, attachedReferences } from './attachedReferences.ts';
import { contextCalls, lastTurnTools } from './contextCalls.ts';
import {
  type actionRequired,
  activityLine,
  agentActivity,
  type ContextPresentation,
  changesPresentation,
  conversationAction,
  currentAgentExecutions,
  failedToolExecutionId,
  fileChangeSignals,
  presentContext,
  presentsLastRun,
  runToolRows,
  type UsageSummary,
  usageSummary,
  visibleWidgets,
  widgetReadState,
} from './selectors.ts';

export interface ChatWidgetModel {
  runIds?: readonly string[];
  sessionId: string;
  runId: string | null;
  /** The presented run's shown state: the one its row's head shows (presence.md). */
  presence?: Presence | null;
  live: boolean;
  /** The presented run is the session's last run, ended (chat-widgets-contract.md 3.1). */
  lastRun: boolean;
  simulated: boolean;
  readState: 'empty' | 'loading' | 'ready' | 'error';
  retryRead: () => void;
  context: ContextPresentation;
  providerHandoff?: import('@corral/contracts').ProviderHandoffMetadata;
  attached?: AttachedReference[];
  reserveTokens: number | null;
  chips: ReturnType<typeof visibleWidgets>;
  changesLabel: 'provisional' | 'fixed' | 'unavailable' | 'error' | null;
  changeFiles: number | null;
  changeRows?: readonly FileChangeView[];
  changeAdditions: number | null;
  changeDeletions: number | null;
  agents: { total: number; working: number; waiting: number; failed: number } | null;
  /** Current attempts only; the execution view retains retry history. */
  agentRows: { id: string; name: string; status: ExecutionStatus; awaits?: ExecutionAwaits }[];
  tools: { id: string; name: string; tone: string }[];
  results: { id: string; label: string; name: string; madeBy: string | null }[];
  environment: 'simulated' | 'restricted' | null;
  /** Output tokens, calls and their limits for the Usage widget. */
  usage: UsageSummary | null;
  /** The list-price estimate, or why there is none; null before the run is read. */
  cost: RunCostEstimate | null;
  action: ReturnType<typeof actionRequired>;
  /** The waiting questions' notice (first title, count from two), once the first is read. */
  questionNotice: string | null;
  failedExecutionId: string | null;
  /** Manual compaction for the execution this context is showing. */
  compaction?: {
    reason: CompactReason | null;
    pending: boolean;
    phase: 'queued' | 'started' | 'completed' | 'failed' | 'cancelled' | 'skipped' | null;
    request: () => Promise<string | null>;
  };
  activity: ReturnType<typeof activityLine> & { runId: string | null };
  plan: {
    status: ReturnType<typeof useWorkPlanSnapshot>['status'];
    ownerStatus: ExecutionStatus | null;
    runStatus: string | null;
    retry: () => void;
  };
  notice: string;
}

const ChatWidgetContext = createContext<ChatWidgetModel | null>(null);
const LastTurnTools = createContext<
  | (NonNullable<ReturnType<typeof lastTurnTools>> & {
      sessionId: string;
      runId: string;
    })
  | null
>(null);
const NO_TEXTS: Readonly<Record<string, string>> = {};

export function useLastTurnTools() {
  return useContext(LastTurnTools);
}

export function useChatWidget() {
  return useContext(ChatWidgetContext);
}

export function ChatWidgetProvider({
  sessionId,
  presentationRunId,
  live,
  runIds,
  entries = NO_ENTRIES,
  children,
}: {
  sessionId: string;
  presentationRunId: string | null;
  live: boolean;
  /** The session's runs, oldest first. */
  runIds: readonly string[];
  entries?: readonly SessionEntry[];
  children: ReactNode;
}) {
  const { model, estimate } = useChatWidgetState(
    sessionId,
    presentationRunId,
    live,
    runIds,
    entries,
  );
  return (
    <ChatWidgetContext.Provider value={model}>
      <LastTurnTools value={estimate}>{children}</LastTurnTools>
    </ChatWidgetContext.Provider>
  );
}

const NO_ENTRIES: readonly SessionEntry[] = [];

function useChatWidgetState(
  sessionId: string,
  presentationRunId: string | null,
  live: boolean,
  runIds: readonly string[],
  entries: readonly SessionEntry[],
) {
  const { runFor, sessionFor, retainRun, transport, readHistory, workspaces, mode } = useServices();
  const prices = useModelPrices();
  const session = presentationRunId ? runFor(presentationRunId) : sessionFor(sessionId);
  useEffect(() => {
    if (!presentationRunId || !live) return;
    const release = retainRun(presentationRunId);
    void session.getState().open(presentationRunId);
    return release;
  }, [session, presentationRunId, live, retainRun]);
  // Token deltas update streams only. They must not rescan all committed events or plan bodies.
  const shared = useStore(
    session,
    useShallow((state) => ({
      runId: state.runId,
      loading: state.initialLoadSeq !== undefined,
      projection: state.projection,
      snapshot: state.snapshot,
      events: state.events,
      artifactTexts: state.artifactTexts,
      streamError: state.streamError,
      missingRunId: state.missingRunId,
    })),
  );
  const usingLive = Boolean(
    presentationRunId &&
      shared.runId === presentationRunId &&
      shared.projection?.runId === presentationRunId,
  );
  const target = useMemo(
    () => ({ sessionId, runId: presentationRunId, transport, readHistory }),
    [sessionId, presentationRunId, transport, readHistory],
  );
  const [snapshot, setSnapshot] = useState<{
    target: typeof target;
    view: Awaited<ReturnType<typeof readRunView>> | null;
    failed: boolean;
  } | null>(null);
  const [retryRead, setRetryRead] = useState(0);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    void retryRead;
    if (!presentationRunId || live || usingLive) return;
    let current = true;
    void readRunView(transport, readHistory, presentationRunId, true).then(
      (view) => {
        if (current && view.runId === presentationRunId)
          setSnapshot({ target, view, failed: false });
      },
      () => {
        if (current) setSnapshot({ target, view: null, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [target, presentationRunId, live, usingLive, transport, readHistory, retryRead]);
  const view = usingLive ? shared : snapshot?.target === target ? snapshot.view : null;
  const projection = view?.runId === presentationRunId ? view.projection : null;
  const [changeRead, setChangeRead] = useState<{
    target: typeof target;
    source: typeof workspaces;
    value: ReturnType<typeof changesPresentation> | null;
    files: readonly FileChangeView[];
  } | null>(null);
  const currentChanges =
    changeRead?.target === target && changeRead.source === workspaces ? changeRead : null;
  const changes = currentChanges?.value ?? null;
  const liveProjection = live ? projection : null;
  const { revision: fileRevision, poll: pollChanges } = useMemo(
    () =>
      fileChangeSignals(
        Object.values(liveProjection?.toolCalls ?? {}),
        liveProjection?.status,
        live,
      ),
    [liveProjection?.toolCalls, liveProjection?.status, live],
  );
  useEffect(() => {
    void fileRevision;
    void liveProjection?.status;
    if (!presentationRunId || !workspaces) return;
    let current = true;
    let pending = false;
    const setChanges = (
      value: ReturnType<typeof changesPresentation> | null,
      files: readonly FileChangeView[] = [],
    ) => setChangeRead({ target, source: workspaces, value, files });
    const read = () => {
      if (pending) return;
      pending = true;
      void workspaces
        .changes(sessionId, { kind: 'run', runId: presentationRunId })
        .then((value) => {
          if (!current) return;
          if (value.unavailable === 'no_workspace') {
            setChanges(null);
            return;
          }
          const uncounted = value.files.filter(
            (file) => file.additions == null || file.deletions == null,
          ).length;
          const additions = value.files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
          const deletions = value.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
          setChanges(
            changesPresentation({
              baselineApplied: true,
              provisional: live,
              state: value.unavailable ? 'unavailable' : 'ready',
              files: value.files.length,
              additions: uncounted ? null : additions,
              deletions: uncounted ? null : deletions,
              uncounted,
            }),
            value.files,
          );
        })
        .catch((cause: unknown) => {
          if (current) setChanges(isAbsent(cause) ? null : { kind: 'error' });
        })
        .finally(() => {
          pending = false;
        });
    };
    read();
    // A service may write later without another tool event. Keep the live run's diff fresh,
    // with at most one read in flight; paused, terminal and historical runs do not poll.
    const timer = pollChanges ? setInterval(read, 2000) : null;
    return () => {
      current = false;
      if (timer !== null) clearInterval(timer);
    };
  }, [
    target,
    workspaces,
    sessionId,
    presentationRunId,
    live,
    liveProjection?.status,
    fileRevision,
    pollChanges,
  ]);

  const runOpen = !!projection && !TERMINAL_RUN_STATUSES.has(projection.status);
  const currentExecutions = currentAgentExecutions(projection);
  const main = currentExecutions.find((execution) => execution.purpose === 'main');
  const ref =
    live && runOpen && main && !TERMINAL_EXECUTION_STATUSES.has(main.status)
      ? (projection?.workPlans?.[main.executionId] ?? null)
      : null;
  const agentName = useAgentName(view?.snapshot);
  const executions = useMemo(
    () => executionFacts(projection?.executions, projection?.executionOrder, agentName),
    [projection?.executions, projection?.executionOrder, agentName],
  );
  const text = ref && view ? view.artifactTexts[ref.bodyRef] : undefined;
  const loadPlan = useCallback(
    async (bodyRef: string, options?: { reload?: boolean }) => {
      if (!presentationRunId) return null;
      if (usingLive) {
        if (session.getState().runId !== presentationRunId) return null;
        await session.getState().loadArtifact(bodyRef, options);
        return session.getState().runId === presentationRunId
          ? (session.getState().artifactTexts[bodyRef] ?? null)
          : null;
      }
      return transport.getArtifactText(presentationRunId, bodyRef);
    },
    [presentationRunId, usingLive, session, transport],
  );
  const { status: planStatus, retry: retryPlan } = useWorkPlanSnapshot({
    runId: presentationRunId,
    ref,
    currentCriteriaVersionId: projection?.currentCriteriaVersionId ?? null,
    currentAttemptNo: ref ? projection?.executions[ref.executionId]?.attemptNo : null,
    runStatus: projection?.status,
    load: loadPlan,
    cacheScope: usingLive ? session : transport,
    text,
  });
  const calls = useMemo(
    () =>
      contextCalls(
        view?.events ?? [],
        projection?.modelCalls,
        projection?.modelProfiles,
        executions,
      ),
    [view?.events, projection?.modelCalls, projection?.modelProfiles, executions],
  );
  const compactions = useMemo(
    () =>
      (view?.events ?? []).flatMap((event) =>
        event.type === 'context.compaction_changed'
          ? [
              {
                executionId: event.executionId ?? event.payload.executionId,
                phase: event.payload.phase,
                automatic: event.payload.trigger === 'automatic',
                recordedAt: event.recordedAt,
              },
            ]
          : [],
      ),
    [view?.events],
  );
  const attached = useMemo(
    () => attachedReferences(presentationRunId, entries, view?.events ?? []),
    [presentationRunId, entries, view?.events],
  );
  const executionIds = executions.map((execution) => execution.executionId);
  const context = presentContext({
    calls,
    compactions,
    executionIds,
    selectedExecutionId:
      main?.executionId ?? (executionIds.length === 1 ? (executionIds[0] ?? null) : null),
  });
  const readState = widgetReadState({
    presentationRunId,
    projectionRunId: projection?.runId ?? null,
    sharedRunId: shared.runId,
    sharedStreamError: live || usingLive ? shared.streamError : null,
    sharedMissingRunId: live || usingLive ? shared.missingRunId : null,
    archiveFailed: Boolean(snapshot?.target === target && snapshot.failed),
  });
  const loaded = readState === 'ready' && (!usingLive || !shared.loading);
  const estimate = useMemo(() => {
    if (!loaded || !presentationRunId || !main || projection?.mode !== 'live') return null;
    const tools = lastTurnTools(calls, main.executionId);
    return tools && { sessionId, runId: presentationRunId, ...tools };
  }, [loaded, presentationRunId, main, projection?.mode, calls, sessionId]);
  const retryCurrentRead = () => {
    if ((live || usingLive) && presentationRunId) {
      const current = session.getState();
      // WorkTab owns this stream. Retry only its failed target, never retarget another run.
      if (
        current.runId === presentationRunId &&
        (current.streamError || current.missingRunId === presentationRunId)
      )
        void current.open(presentationRunId);
      return;
    }
    setRetryRead((value) => value + 1);
  };
  const interactions =
    runOpen && projection ? pendingInteractions(view?.events ?? [], projection) : [];
  const questionNotice = useQuestionNotice(
    interactions.flatMap((item) => (item.kind === 'approval' ? [] : [item])),
    view?.artifactTexts ?? NO_TEXTS,
    loadPlan,
  );
  const action = conversationAction({
    projection,
    approvals: interactions.filter((item) => item.kind === 'approval').length,
    questions: interactions.filter((item) => item.kind !== 'approval').length,
  });
  const activeItem =
    planStatus.state === 'ready' && live
      ? planStatus.plan.items.find((item) => item.status === 'in_progress')
      : undefined;
  const tools = runToolRows(projection);
  const currentTool = tools.find((row) => row.tone === 'running') ?? null;
  const resultText = useTranslations('Results');
  const compactText = useTranslations('RunStatus');
  const turnText = useTranslations('Turn');
  const listed = projection ? runResults(projection) : null;
  const resultItems = (
    listed?.final.length ? listed.final : (listed?.intermediate.map((group) => group.latest) ?? [])
  )
    .filter((item) => canReadArtifactBody(projection, item.artifactVersionId))
    .map((item) => {
      const author = executions.find((e) => e.executionId === item.authorExecutionId)?.name;
      const name = `${item.name} v${item.version}`;
      const madeBy = [
        author,
        item.authorExecutionNumber
          ? resultText('authorExecution', { number: item.authorExecutionNumber })
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      return {
        id: item.artifactVersionId,
        label: [name, madeBy].filter(Boolean).join(' · '),
        name,
        madeBy: madeBy || null,
      };
    });
  useEffect(() => {
    if (!presentationRunId || !live || projection?.endedAt) return;
    const timer = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(timer);
  }, [live, projection?.endedAt, presentationRunId]);
  const activity = {
    ...activityLine({
      runStatus: projection?.status ?? (live ? 'created' : 'succeeded'),
      startedAt: projection?.startedAt ?? null,
      endedAt: projection?.endedAt ?? null,
      now,
      planTitle: activeItem?.title ?? null,
      planVisible: Boolean(activeItem),
      // The tool is named as the work log names it (Wait, not await_tasks).
      toolName: currentTool
        ? turnText.has(`tool.${currentTool.name}`)
          ? turnText(`tool.${currentTool.name}`)
          : currentTool.name
        : null,
      failed: action.hasFailure,
      needsUser: action.needsUser,
    }),
    runId: presentationRunId,
  };
  const currentIds = new Set(currentExecutions.map((execution) => execution.executionId));
  const awaitingApproval = new Set(
    Object.values(projection?.approvals ?? {}).flatMap((approval) =>
      approval.status === 'pending' && approval.tool ? [approval.tool.executionId] : [],
    ),
  );
  const currentAgents = executions
    .filter((execution) => currentIds.has(execution.executionId))
    .map((execution) =>
      execution.status === 'active' && awaitingApproval.has(execution.executionId)
        ? { ...execution, status: 'waiting_approval' as const }
        : execution,
    );
  const agents = agentActivity(currentAgents);
  const simulated =
    projection?.mode === 'mock' || (mode === 'browser' && projection?.mode !== 'live');
  const restricted =
    view?.snapshot?.input.taskScope === 'review_only' ||
    Object.values(projection?.modelProfiles ?? {}).some((profile) => profile.workerIsolation);
  const chips = visibleWidgets({
    hasContext: Boolean(presentationRunId),
    agents: {
      total: agents?.total ?? currentAgents.length,
      working: agents?.working ?? 0,
      waiting: agents?.waiting ?? 0,
      failed: agents?.failed ?? 0,
      delegated: currentAgents.length > 1,
    },
    toolCount: tools.length,
    resultCount: resultItems.length,
    changes,
    environment:
      simulated || restricted
        ? { simulated: Boolean(simulated), restricted: Boolean(restricted) }
        : null,
  });
  const notice = [
    planStatus.state === 'ready' ? `${planStatus.completed}/${planStatus.total}` : '',
    action.visible ? action.summary : '',
  ]
    .filter(Boolean)
    .join(' ');
  const model: ChatWidgetModel = {
    sessionId,
    runIds,
    runId: presentationRunId,
    presence: projection ? projectionPresence(projection, view?.events ?? []) : null,
    live,
    lastRun: presentsLastRun({ runIds, presentationRunId, live }),
    simulated: Boolean(simulated),
    readState,
    retryRead: retryCurrentRead,
    providerHandoff: projection?.providerHandoff,
    context:
      readState === 'error'
        ? { ...context, completeness: 'error' }
        : presentationRunId
          ? context
          : { ...context, kind: 'empty' },
    reserveTokens: context.reserveTokens,
    attached,
    chips,
    changesLabel:
      changes?.kind === 'count'
        ? changes.provisional
          ? 'provisional'
          : 'fixed'
        : changes?.kind === 'unavailable'
          ? 'unavailable'
          : changes?.kind === 'error'
            ? 'error'
            : null,
    changeFiles: changes?.kind === 'count' ? changes.files : null,
    changeRows: currentChanges?.value?.kind === 'count' ? currentChanges.files : [],
    changeAdditions: changes?.kind === 'count' ? changes.additions : null,
    changeDeletions: changes?.kind === 'count' ? changes.deletions : null,
    agents,
    agentRows: currentAgents.map((execution) => {
      const known = projection?.executions[execution.executionId];
      const awaits = projection && known ? executionAwaits(projection, known) : undefined;
      return {
        id: execution.executionId,
        name: execution.name,
        status: execution.status,
        ...(awaits ? { awaits } : {}),
      };
    }),
    tools,
    results: resultItems,
    environment: simulated ? 'simulated' : restricted ? 'restricted' : null,
    usage: usageSummary(projection),
    cost: projection && prices ? estimateRunCost(projection, prices) : null,
    action,
    questionNotice,
    failedExecutionId: failedToolExecutionId(projection, tools),
    compaction: compactionControl(
      session,
      presentationRunId,
      projection,
      context.executionId,
      compactions,
      compactText,
    ),
    activity,
    plan: {
      status: planStatus,
      ownerStatus: main?.status ?? null,
      runStatus: projection?.status ?? null,
      retry: () => {
        retryPlan();
        if (snapshot?.target === target && snapshot.failed) setRetryRead((value) => value + 1);
      },
    },
    notice,
  };
  return { model, estimate };
}

function compactionControl(
  session: RunSessionStore,
  presentationRunId: string | null,
  projection: RunProjection | null,
  executionId: string | null,
  compactions: {
    executionId?: string;
    phase: NonNullable<ChatWidgetModel['compaction']>['phase'];
    automatic?: boolean;
  }[],
  translate: (key: ReturnType<typeof compactRefusal>) => string,
): NonNullable<ChatWidgetModel['compaction']> {
  const decision = compactTarget(projection, executionId);
  const targetId = decision.ok ? decision.executionId : executionId;
  const phase =
    [...compactions].reverse().find((item) => !item.automatic && item.executionId === targetId)
      ?.phase ?? null;
  return {
    reason: decision.ok ? (presentationRunId ? null : 'compactNoExecution') : decision.reason,
    pending: decision.ok && decision.pending,
    phase,
    request: async () => {
      const current = session.getState();
      if (!presentationRunId || current.runId !== presentationRunId || !current.projection)
        return null;
      const next = compactTarget(current.projection, executionId);
      if (!next.ok || next.pending) return null;
      try {
        const receipt = await current.sendCommand({
          type: 'compact_context',
          expectedControlRevision: next.expectedControlRevision,
          payload: { executionId: next.executionId, attemptNo: next.attemptNo },
        });
        return receipt.error ? translate(compactRefusal(receipt.error.reason)) : null;
      } catch {
        return translate(compactRefusal());
      }
    },
  };
}

function executionFacts(
  executionViews: RunProjection['executions'] | undefined,
  executionOrder: RunProjection['executionOrder'] | undefined,
  agentName: ReturnType<typeof useAgentName>,
) {
  if (!executionViews) return [];
  return (executionOrder ?? []).flatMap((id) => {
    const execution = executionViews[id];
    if (!execution) return [];
    return [
      {
        executionId: id,
        name: agentName(execution.purpose, execution.name),
        status: execution.status,
        attemptNo: execution.attemptNo,
        ended: TERMINAL_EXECUTION_STATUSES.has(execution.status),
      },
    ];
  });
}

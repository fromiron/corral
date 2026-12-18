import { TERMINAL_EXECUTION_STATUSES, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import type { RunSnapshot } from '@corral/core';
import {
  canReadArtifactBody,
  isTierBBody,
  pendingInteractions,
  type RunProjection,
} from '@corral/core';
import {
  executionViewPresence,
  projectionPresence,
  RunDisplayProvider,
  type RunSessionStore,
  type RunTrace,
  runTrace,
  type TraceCall,
  takesInstruction,
  useAgentName,
  usePlaybookName,
  useRunDisplay,
  useRunPast,
  useSteerTarget,
} from '@corral/react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  ArtifactViewer,
  answeredExtensionNotices,
  Button,
  cn,
  EmptyView,
  ExecutionTranscript,
  ExecutionTree,
  FailureNotice,
  fontWeights,
  formatClock,
  MetaDot,
  ObservationLine,
  type ObservationSection,
  ObservedCommands,
  ObservedReads,
  PresenceBadge,
  primaryWorkPlan,
  QuestionsPanel,
  ReinsPanel,
  RunActions,
  RunCanvas,
  RunPermission,
  RunReason,
  RunResults,
  SettingsPatchPanel,
  sharedObservation,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  TaskBoard,
  Timeline,
  ToolStack,
  UsageInspector,
  useNow,
  useOpenReceipts,
  useRunWorkPlan,
  WorkPlanPanel,
} from '@corral/react/components';
import { Check, Copy, Info, Play, X } from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { newConversationTarget } from '../../compareEntry.ts';
import { useModelPrices } from '../../prices.ts';
import { currentProject, projectOfRun, setCurrentProject } from '../../projects.ts';
import { runRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { callChanges, commandCall } from '../../workbench/callChanges.ts';
import { ExecutionEvidence } from '../../workbench/ExecutionEvidence.tsx';
import { ExportReplayButton } from '../../workbench/ExportReplayButton.tsx';
import { InspectionReturn } from '../../workbench/InspectionReturn.tsx';
import { MessageBranch } from '../../workbench/MessageBranch.tsx';
import { ProviderHandoff } from '../../workbench/ProviderHandoff.tsx';
import { useRunHeadCarriesControls } from '../../workbench/panel/runHeadControls.ts';
import { panelKey } from '../../workbench/panels/registry.ts';
import type { RunDetailSearch } from '../../workbench/panels/routes.ts';
import { reviewSessionSearch } from '../../workbench/panels/routes.ts';
import { RunPlanStrip } from '../../workbench/RunActivity.tsx';
import { RunCounts } from '../../workbench/RunCounts.tsx';
import { RunCriteria } from '../../workbench/RunCriteria.tsx';
import { useRecoveryRecord } from '../../workbench/RunRecoveryRecord.tsx';
import { RunResponseArea } from '../../workbench/RunResponseArea.tsx';
import { RunResultVersions } from '../../workbench/RunResultVersions.tsx';
import { ExecutionContext, RunStatusCards } from '../../workbench/RunStatusCards.tsx';
import { RunSummary, SnapshotRunPresence } from '../../workbench/RunSummary.tsx';
import { RunTimeChart } from '../../workbench/RunTimeChart.tsx';
import { RuntimeRecovery } from '../../workbench/RuntimeRecovery.tsx';
import { RunViews } from '../../workbench/RunViews.tsx';
import { useRunEvidence } from '../../workbench/runEvidence.ts';
import { useRunResultBundle } from '../../workbench/runResultData.ts';
import { useRespondInConversation } from '../../workbench/session/PendingTray.tsx';
import { TraceCallFiles } from '../../workbench/TraceCallFiles.tsx';
import {
  TraceCallInspector,
  traceOutputRef,
  traceProgressRef,
} from '../../workbench/TraceCallInspector.tsx';
import { TraceCompare } from '../../workbench/TraceCompare.tsx';
import { toolMarks } from '../../workbench/toolMarks.ts';
import { useTraceCallName } from '../../workbench/trace-call-text.ts';
import {
  inspectionLinkState,
  inspectionTarget,
  rememberInspection,
  restoreInspection,
} from '../../workbench/traceInspection.ts';
import { selectedTraceCall, type TraceCallKey } from '../../workbench/traceSelection.ts';
import { useContainerAtLeast } from '../../workbench/useContainerAtLeast.ts';
import { failedExecutionId } from '../../workbench/widgets/selectors.ts';
import { markRunReviewed } from '../GettingStarted.tsx';
import { ExecutionControls } from './ExecutionControls.tsx';
import { RunForkOrigin } from './RunForkOrigin.tsx';
import { RunTimePoint } from './RunTimePoint.tsx';

export type { RunDetailSearch } from '../../workbench/panels/routes.ts';

export function NoRunsPage() {
  const t = useTranslations('SessionPanel');
  const shell = useTranslations('Shell');
  return (
    <EmptyView
      title={t('noRuns')}
      action={{
        label: shell('newConversation'),
        render: <Link {...newConversationTarget(currentProject())} />,
      }}
      className="m-4"
      data-testid="no-runs"
    />
  );
}

/** One run: observed work flow, execution details and Reins. */
export function RunPage() {
  const services = useServices();
  const { runId } = runRoute.useParams();
  const search = runRoute.useSearch();
  const navigate = useNavigate({ from: '/runs/$runId' });
  return (
    <RunDetail
      key={panelKey(services, { kind: 'run', runId })}
      runId={runId}
      search={search}
      setSearch={(patch, options) =>
        void navigate({ search: (s) => ({ ...s, ...patch }), replace: options?.replace })
      }
    />
  );
}

/**
 * A run's detail, on its own page or inside a session's workbench.
 * The caller keeps the search state; `embedded` drops the page landmarks.
 */
export function RunDetail({
  runId,
  search,
  setSearch,
  embedded = false,
  sessionId = null,
  request = null,
  lead = null,
  conversationOperable,
  tabSelected = true,
  trace = false,
  onOpenTrace,
}: {
  sessionId?: string | null;
  /** The request that started the run, when the caller knows it: the run's title. */
  request?: string | null;
  /** A line the caller puts above the header's own (a session's run going elsewhere). */
  lead?: ReactNode;
  runId: string;
  search: RunDetailSearch;
  setSearch: (patch: RunDetailSearch, options?: { replace?: boolean }) => void;
  embedded?: boolean;
  /**
   * A session's run tab: whether its conversation can be operated (the panel beside it, closed or
   * withdrawn) or is covered (maximized, a drawer). Left out on the run's own page.
   */
  conversationOperable?: boolean;
  tabSelected?: boolean;
  trace?: boolean;
  onOpenTrace?: (() => void) | undefined;
}) {
  const t = useTranslations('RunPage');
  const shell = useTranslations('Shell');
  const { runFor, retainRun, transport, mode } = useServices();
  const session = runFor(runId);
  const activeRunId = useStore(session, (s) => s.runId);
  const missing = useStore(session, (s) => s.missingRunId === runId);
  const error = useStore(session, (s) => s.streamError ?? s.snapshotError);
  const snapshot = useStore(session, (s) => s.snapshot);
  // Beside an operable conversation a run tab's head has no controls: the composer has them.
  const carriesControls = useRunHeadCarriesControls();
  const [recordSession, setRecordSession] = useState<{
    runId: string;
    sessionId: string | null;
  } | null>(null);
  // On its own page, a run whose session could not be looked up says so instead of guessing one.
  const [lookupFailed, setLookupFailed] = useState<string | null>(null);

  // A direct link or a reload: follow the run from the runtime's record.
  useEffect(() => {
    const release = retainRun(runId);
    void session.getState().open(runId);
    return release;
  }, [session, runId, retainRun]);

  // the header shows the project this run started in.
  useEffect(() => {
    let live = true;
    transport.listRuns().then(
      (runs) => {
        const run = runs.find((r) => r.runId === runId);
        if (live && run) {
          setCurrentProject(projectOfRun(run));
          setRecordSession({ runId: run.runId, sessionId: run.sessionId });
        }
      },
      () => {
        if (live) setLookupFailed(runId);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, runId]);

  if (activeRunId !== runId || !snapshot) {
    return (
      <main className="flex flex-col items-start gap-3 p-6">
        <h2 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('heading', { runId })}
        </h2>
        <p role="status" className="text-body text-muted-foreground">
          {error ?? (missing ? t(mode === 'server' ? 'missingServer' : 'missing') : t('loading'))}
        </p>
        {activeRunId === runId ? (
          <RunActions session={session} receiptsOnly={!carriesControls} />
        ) : null}
        {error ? (
          <Button variant="tertiary" onClick={() => void session.getState().open(runId)}>
            {t('retry')}
          </Button>
        ) : null}
        <Link to="/projects" className="text-body underline">
          {shell('allProjects')}
        </Link>
      </main>
    );
  }
  return (
    <RunWorkspace
      runId={runId}
      key={runId}
      session={session}
      snapshot={snapshot}
      sessionId={sessionId ?? (recordSession?.runId === runId ? recordSession.sessionId : null)}
      request={request}
      lead={lead}
      search={search}
      setSearch={setSearch}
      embedded={embedded}
      tabSelected={tabSelected}
      trace={trace}
      onOpenTrace={onOpenTrace}
      conversation={
        conversationOperable === undefined ? null : conversationOperable ? 'operable' : 'covered'
      }
      notice={
        !embedded && lookupFailed === runId ? (
          <p role="alert" className="shrink-0 border-b border-border px-4 py-2 text-caption">
            {t('sessionLookupFailed')}
          </p>
        ) : null
      }
    />
  );
}

function RunWorkspace({
  runId,
  session,
  sessionId,
  snapshot,
  search,
  setSearch,
  embedded,
  tabSelected,
  trace,
  onOpenTrace,
  request,
  lead,
  notice,
  conversation,
}: {
  runId: string;
  request: string | null;
  lead: ReactNode;
  /** A session's run tab beside its conversation; null on the run's own page. */
  conversation: 'operable' | 'covered' | null;
  session: RunSessionStore;
  sessionId: string | null;
  snapshot: RunSnapshot;
  search: RunDetailSearch;
  setSearch: (patch: RunDetailSearch, options?: { replace?: boolean }) => void;
  embedded: boolean;
  tabSelected: boolean;
  trace: boolean;
  onOpenTrace: (() => void) | undefined;
  notice?: ReactNode;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const summary = useTranslations('RunSummary');
  const nameCall = useTraceCallName();
  const recovery = useTranslations('RuntimeRecovery');
  const tp = useTranslations('Presence');
  const harness = useTranslations('Harness');
  const nameOf = useAgentName(snapshot);
  const { execution, artifact, result } = search;
  const resultOpen = search.view === 'results' || result !== undefined;
  const documentOpen = resultOpen || artifact !== undefined;
  const Main = embedded ? 'div' : 'main';
  // Beside its session's conversation, the run record only shows what waits: the conversation's
  // needed-now tray is the one place it is answered, and Respond goes there (workbench.md).
  const conversationResponds = useRespondInConversation();
  const respondElsewhere = embedded && (sessionId || conversation) ? conversationResponds : null;
  const { previewUrl, workspaces, harnesses } = useServices();
  const projection = useStore(session, (s) => s.projection);
  const streamError = useStore(session, (s) => s.streamError);
  const events = useStore(session, (s) => s.events);
  const past = useRunPast(session, search.atSeq);
  const evidenceRead = useRunEvidence(session, runId);
  const evidence = evidenceRead?.state === 'ready' ? evidenceRead.evidence : null;
  const verdictRead = useRunResultBundle(
    tabSelected &&
      search.atSeq === undefined &&
      projection &&
      TERMINAL_RUN_STATUSES.has(projection.status)
      ? sessionId
      : null,
    runId,
    projection?.status,
  );
  const resultBundle = search.atSeq === undefined ? verdictRead.value : null;
  const sharedState = evidence ? sharedObservation(evidence) : null;
  const releasedAt =
    evidence?.retention.tierB === 'released' ? evidence.retention.releasedAt : null;
  const shown = past ? past.snapshot.projection : projection;
  const shownEvents = past ? past.snapshot.events : events;
  const replayRecord = past?.snapshot.events.at(-1);
  // Why the selected execution failed, as recorded; the detail leads its failure with it.
  const selectedExecution = execution ? shown?.executions[execution] : undefined;
  const failedError =
    selectedExecution && executionViewPresence(selectedExecution).kind === 'failed'
      ? selectedExecution.error
      : null;
  const failedTools = execution
    ? Object.values(shown?.toolCalls ?? {}).filter(
        (call) =>
          call.executionId === execution &&
          call.phase === 'failed' &&
          (!call.effectId || shown?.effects[call.effectId]?.outcome !== 'cancelled'),
      )
    : [];
  const [view, setView] = useState<string | undefined>(undefined);
  const [viewsBeside, setViewsBeside] = useState(false);
  if (trace && viewsBeside) setViewsBeside(false);
  const [addressedEvent, setAddressedEvent] = useState<string | undefined>(undefined);
  const prices = useModelPrices();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [listedNodeId, setListedNodeId] = useState<string | null>(null);
  // The graph view's display, kept with the other view state across view switches. Until the
  // person picks one, a stage too narrow for the map's names to read starts as the list.
  const [graphChoice, setGraphChoice] = useState<'map' | 'list' | null>(null);
  const [fittedDisplay, setFittedDisplay] = useState<'map' | 'list'>('map');
  const graphDisplay = graphChoice ?? fittedDisplay;
  const fitZoomed = useCallback(
    (zoom: number) => setFittedDisplay(zoom < READABLE_MAP_ZOOM ? 'list' : 'map'),
    [],
  );
  const [panel, setPanel] = useState<'closed' | 'selection' | 'approval' | 'run' | 'call'>(
    execution ? 'selection' : 'closed',
  );
  const [pickedCall, setCall] = useState<TraceCallKey | null>(null);
  const readTrace = useMemo(() => {
    let data: RunTrace | null | undefined;
    return () => {
      if (data === undefined) data = shown ? runTrace(shown, shownEvents) : null;
      return data;
    };
  }, [shown, shownEvents]);
  const call = panel === 'call' && pickedCall ? selectedTraceCall(readTrace(), pickedCall) : null;
  const owner = call ? projection?.executions[call.executionId] : undefined;
  const canSteerCall =
    search.atSeq === undefined &&
    projection &&
    !TERMINAL_RUN_STATUSES.has(projection.status) &&
    takesInstruction(owner) &&
    !TERMINAL_EXECUTION_STATUSES.has(owner.status);
  const outputRef = traceOutputRef(shown, call);
  const progressRef = traceProgressRef(shown, call);
  const readableOutput = (id: string) =>
    !(releasedAt && isTierBBody(id)) && canReadArtifactBody(projection, id, events);
  const outputLoad =
    outputRef && readableOutput(outputRef) && !shown?.artifacts[outputRef]?.media
      ? outputRef
      : null;
  const progressLoad =
    progressRef && readableOutput(progressRef) && !shown?.artifacts[progressRef]?.media
      ? progressRef
      : null;
  useEffect(() => {
    for (const ref of [outputLoad, progressLoad]) {
      if (ref && session.getState().artifactTexts[ref] === undefined)
        void session
          .getState()
          .loadArtifact(ref)
          .catch(() => undefined);
    }
  }, [session, outputLoad, progressLoad]);
  const outputText = useStore(session, (state) =>
    outputRef ? state.artifactTexts[outputRef] : undefined,
  );
  const progressText = useStore(session, (state) =>
    progressRef && readableOutput(progressRef) ? state.artifactTexts[progressRef] : undefined,
  );
  const [steeringId, setSteeringId] = useState<string | null>(null);
  const [steeringOpen, setSteeringOpen] = useState(false);
  if (search.event !== addressedEvent) {
    setAddressedEvent(search.event);
    if (search.event) {
      setView('events');
      setPanel('closed');
      setSteeringOpen(false);
    }
  }
  const eventSeq = search.event
    ? events.find((event) => event.eventId === search.event)?.runSeq
    : undefined;
  const viewAt = (atSeq: number) => {
    setView(trace ? 'summary' : 'flow');
    setSearch({ atSeq, event: undefined }, past ? { replace: true } : undefined);
  };
  const navigate = useNavigate();
  const reviewChanges = sessionId
    ? () =>
        void navigate({
          to: '/sessions/$sessionId',
          params: { sessionId },
          search: reviewSessionSearch({
            scope: 'run',
            runId,
            ...('compare' in search ? { compare: search.compare } : {}),
          }),
        })
    : undefined;
  const openCall = sessionId
    ? (toolCallId: string, trigger?: HTMLButtonElement) => {
        const target = inspectionTarget('call', sessionId, runId, toolCallId);
        if (trigger) rememberInspection(target, target, trigger);
        void navigate({
          to: '/sessions/$sessionId',
          params: { sessionId },
          search: reviewSessionSearch({
            scope: 'call',
            runId,
            toolCallId,
            compare: search.compare,
          }),
          ...(trigger ? { state: inspectionLinkState } : {}),
        });
      }
    : undefined;
  const inspectedTool = call?.kind === 'tool' ? shown?.toolCalls[call.callId] : undefined;
  const changeCount =
    inspectedTool &&
    inspectedTool.executionId === call?.executionId &&
    openCall &&
    search.atSeq === undefined
      ? callChanges(inspectedTool, evidence)
      : 0;
  const openRecord = (eventId: string) =>
    setSearch({
      event: eventId,
      execution: undefined,
      artifact: undefined,
      result: undefined,
      view: undefined,
    });
  const [steeringTargets, setSteeringTargets] = useState<Set<string>>(() => new Set());
  const documentTrigger = useRef<HTMLElement | null>(null);
  const steeringTrigger = useRef<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const wide = useContainerAtLeast(body, 640 + 360);
  const [detail, setDetail] = useState('overview');
  const [infoOpen, setInfoOpen] = useState<string[]>([]);
  const observation = useTranslations('Observation');
  const review = useTranslations('ReviewScope');
  const trigger = useRef<HTMLElement | null>(null);
  const replayFocus = useRef<'entering' | 'inside' | 'returning' | null>(null);
  const replayOrigin = useRef<{
    runId: string;
    search: RunDetailSearch;
    panel: typeof panel;
  } | null>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const response = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLElement>(null);
  const documentPane = useRef<HTMLElement>(null);
  const steeringPane = useRef<HTMLElement>(null);
  const hasOutput = useStore(session, (s) => s.outputText !== null);
  const workPlan = useRunWorkPlan(session, primaryWorkPlan(projection?.workPlans));
  const plan = 'plan' in workPlan.status ? workPlan.status.plan : null;
  const interactions = projection ? pendingInteractions(events, projection) : [];
  const pending = interactions.length;
  const waitingKey = interactions
    .map((item) =>
      item.kind === 'approval' ? item.approval.approvalId : item.event.payload.requestId,
    )
    .join('|');
  // An extension can answer back after its prompt: what it says shows in the response area
  // under the prompt that was answered, so the area stays while the live run may still reply,
  // and holds the extension's notices while their text is kept (it is released with the run's
  // other working bodies when the run ends; api-contract.md, 산출물 본문 수명).
  const extensionSaid = useStore(session, (s) =>
    s.events.some(
      (event) =>
        event.type === 'extension.ui_notified' &&
        canReadArtifactBody(s.projection, event.payload.bodyRef),
    ),
  );
  const extensionReplying = useStore(
    session,
    (s) =>
      Boolean(s.projection && !TERMINAL_RUN_STATUSES.has(s.projection.status)) &&
      s.events.findLast(
        (event) =>
          event.type === 'extension.ui_requested' || event.type === 'extension.ui_answered',
      )?.type === 'extension.ui_answered',
  );
  // In a session's run tab a new notice left after an answered extension request counts as a new
  // item for the response area, as a question or an approval does (the conversation says it; over
  // the conversation the area shows it once). The run's own page keeps opening only for what waits.
  const noticeKey = useStore(session, (s) =>
    answeredExtensionNotices(s.events, s.projection)
      .map((event) => event.eventId)
      .join('|'),
  );
  const announcedKey = conversation
    ? [waitingKey, noticeKey].filter(Boolean).join('|')
    : waitingKey;
  const responding = pending > 0 || extensionSaid || extensionReplying;
  // Beside an operable conversation the response area never shows: the conversation's needed-now
  // tray answers there (features/execution-monitor.md).
  const operable = conversation === 'operable';
  const showSummary =
    !trace && operable && !viewsBeside && search.atSeq === undefined && !search.event;
  const showView = (id: string) => {
    setView(id);
    if (operable && !trace) setViewsBeside(true);
  };
  const sideShown =
    !documentOpen &&
    !steeringOpen &&
    panel !== 'closed' &&
    (panel !== 'call' || call !== null) &&
    (panel !== 'approval' || (responding && !operable));
  // The response area beside the run is on screen: it is the one way to respond there, so the
  // header's state names the wait without a second Respond.
  const responseShown = tabSelected && sideShown && panel === 'approval' && responding;
  useEffect(() => {
    if (hasOutput) markRunReviewed();
  }, [hasOutput]);
  const executionNodeId = execution ? (shown?.executions[execution]?.taskId ?? null) : null;
  const [routedExecution, setRoutedExecution] = useState(execution);
  if (routedExecution !== execution) {
    setRoutedExecution(execution);
    if (execution) {
      setPanel('selection');
      setSelectedNodeId(executionNodeId);
    } else if (listedNodeId) {
      setSelectedNodeId(listedNodeId);
    } else {
      setPanel((current) => (current === 'selection' ? 'closed' : current));
    }
  }
  useEffect(() => {
    if (panel === 'approval' && !responding) setPanel('closed');
  }, [panel, responding]);
  // The response area (or the head's Respond) leaves with the last answer; focus that was in it
  // goes to this record's title, or to its chosen view when the head has none, instead of falling
  // to the page. Other run tabs' records are mounted too: only this one is looked in.
  const root = useRef<HTMLDivElement>(null);
  const wasResponding = useRef(responding);
  useEffect(() => {
    const left = wasResponding.current && !responding;
    wasResponding.current = responding;
    if (!left) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const record = root.current;
      (
        record?.querySelector<HTMLElement>('[data-run-title]') ??
        record?.querySelector<HTMLElement>(
          '[data-run-view-row]:not([hidden]) [role="tab"][aria-selected="true"]',
        ) ??
        detailsButton.current
      )?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [responding]);
  // A new question or approval opens the response area once, only into free space: on the run's
  // own page when it is wide, in a run tab over the conversation at any width (narrow, the detail
  // area takes the view row's place), and never beside an operable conversation. An item counts as
  // announced only once the area has actually shown it, so one first seen behind a document, an
  // inspector, a narrow page or an operable conversation still opens it when the space frees up.
  const announced = useRef(new Set<string>());
  useEffect(() => {
    const waitingIds = announcedKey.split('|').filter(Boolean);
    if (operable) return;
    if (panel === 'approval' && sideShown) {
      for (const id of waitingIds) announced.current.add(id);
      return;
    }
    if (
      waitingIds.some((id) => !announced.current.has(id)) &&
      (wide || conversation === 'covered') &&
      panel === 'closed' &&
      !documentOpen &&
      !steeringOpen
    )
      setPanel('approval');
  }, [announcedKey, wide, panel, sideShown, documentOpen, steeringOpen, operable, conversation]);
  // The conversation becoming operable closes the response area. That close is not the person's:
  // what it showed opens it again once the conversation is covered.
  useEffect(() => {
    if (!operable || panel !== 'approval') return;
    for (const id of announcedKey.split('|')) announced.current.delete(id);
    setPanel('closed');
  }, [operable, panel, announcedKey]);
  // An explicit request to respond opens the response area whatever the width and moves focus
  // there. It waits until the history says whether anything waits, and is consumed once.
  const historyRead = useStore(session, (s) => s.initialLoadSeq === undefined);
  const focusResponse = useRef(false);
  const [respondRequests, setRespondRequests] = useState(0);
  const respondHandled = useRef(false);
  useEffect(() => {
    if (!search.respond) {
      respondHandled.current = false;
      return;
    }
    if (respondHandled.current || (pending === 0 && !historyRead)) return;
    // Remembering the view can render the parent before the router commits this patch.
    respondHandled.current = true;
    if (pending > 0) {
      trigger.current = null;
      focusResponse.current = true;
      setRespondRequests((count) => count + 1);
      setSteeringOpen(false);
      setPanel('approval');
    }
    setSearch(
      {
        respond: undefined,
        ...(documentOpen ? { artifact: undefined, result: undefined, view: undefined } : {}),
      },
      { replace: true },
    );
  }, [search.respond, pending, historyRead, documentOpen, setSearch]);
  useEffect(() => {
    void respondRequests;
    if (!focusResponse.current || panel !== 'approval' || !sideShown) return;
    focusResponse.current = false;
    let frame = 0;
    let tries = 0;
    // The run view may still be coming into view in its dock; focus once it can be seen.
    const attempt = () => {
      const target = response.current;
      if (!target) return;
      if (typeof target.checkVisibility === 'function' && !target.checkVisibility() && tries < 10) {
        tries++;
        frame = requestAnimationFrame(attempt);
        return;
      }
      target.focus({ preventScroll: true });
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [panel, sideShown, respondRequests]);
  const activeElement = () =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const rememberTrigger = (origin = activeElement()) => {
    trigger.current = origin;
  };
  const chooseExecution = (id: string, origin = activeElement()) => {
    rememberTrigger(origin);
    setCall(null);
    const nodeId = shown?.executions[id]?.taskId ?? null;
    setSelectedNodeId(nodeId);
    setListedNodeId((current) => (current === nodeId ? current : null));
    setPanel('selection');
    setDetail('overview');
    setSearch({ execution: id, artifact: undefined, result: undefined, view: undefined });
    requestAnimationFrame(() => detailPane.current?.focus({ preventScroll: true }));
  };
  const openArtifact = (id: string, origin = activeElement()) => {
    documentTrigger.current = origin;
    setSearch({ artifact: id, view: undefined, result: undefined });
    requestAnimationFrame(() => documentPane.current?.focus({ preventScroll: true }));
  };
  const openResult = (id: string, origin = activeElement()) => {
    documentTrigger.current = origin;
    setSearch({ result: id, view: undefined, artifact: undefined });
    requestAnimationFrame(() => documentPane.current?.focus({ preventScroll: true }));
  };
  const chooseCall = (chosen: TraceCall, origin = activeElement()) => {
    rememberTrigger(origin);
    setSteeringOpen(false);
    setCall({ executionId: chosen.executionId, kind: chosen.kind, callId: chosen.callId });
    setListedNodeId(null);
    setSelectedNodeId(null);
    if (execution || artifact || result || search.view)
      setSearch({ execution: undefined, artifact: undefined, result: undefined, view: undefined });
    setPanel('call');
    requestAnimationFrame(() => detailPane.current?.focus({ preventScroll: true }));
  };
  const closeDocument = () => {
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    requestAnimationFrame(() => {
      if (documentTrigger.current?.isConnected) documentTrigger.current.focus();
      else detailsButton.current?.focus();
    });
  };
  const openSteering = (id: string, origin = activeElement()) => {
    if (!projection?.executions[id]) return;
    steeringTrigger.current = origin;
    setSteeringId(id);
    setSteeringTargets((previous) => new Set(previous).add(id));
    setSteeringOpen(true);
    // Opening it is asking to type: the instruction box takes focus, or the pane when the
    // execution takes no instruction any more.
    requestAnimationFrame(() =>
      (
        steeringPane.current?.querySelector<HTMLElement>(
          '[data-steering-target]:not([hidden]) textarea:not([disabled])',
        ) ?? steeringPane.current
      )?.focus({ preventScroll: true }),
    );
  };
  const closeSteering = () => {
    setSteeringOpen(false);
    requestAnimationFrame(() =>
      (steeringTrigger.current?.isConnected
        ? steeringTrigger.current
        : panel === 'call' && call
          ? detailPane.current
          : detailsButton.current
      )?.focus(),
    );
  };
  const closeDetail = () => {
    setListedNodeId(null);
    setCall(null);
    setPanel('closed');
    setSearch({ execution: undefined, artifact: undefined });
    requestAnimationFrame(() => {
      const origin = trigger.current;
      const workspace = detailsButton.current?.closest('[data-testid="run-column"]');
      const restored =
        origin?.dataset.snapshotKey && workspace
          ? [...workspace.querySelectorAll<HTMLElement>('[data-snapshot-key]')].find(
              (button) => button.dataset.snapshotKey === origin.dataset.snapshotKey,
            )
          : null;
      const target = origin?.isConnected && !origin.closest('[hidden]') ? origin : restored;
      target?.closest('details')?.setAttribute('open', '');
      (target ?? detailsButton.current)?.focus();
    });
  };
  const highlightedNode = selectedNodeId ?? executionNodeId;
  const listedLabel = listedNodeId && shown ? taskLabel(shown, listedNodeId, nameOf) : null;
  // The execution read in the side; it offers Give instruction only when a person may instruct it.
  const selected = selectedExecution
    ? {
        executionId: selectedExecution.executionId,
        nodeLabel: nameOf(selectedExecution.purpose, selectedExecution.name),
        finished: TERMINAL_EXECUTION_STATUSES.has(selectedExecution.status),
      }
    : null;
  const closeDetails = (
    <Button
      variant="ghost"
      size="icon-compact"
      aria-label={m('closeDetails')}
      onClick={closeDetail}
    >
      <X />
    </Button>
  );
  const runInfo = (
    <Button
      ref={detailsButton}
      variant={panel === 'run' && sideShown ? 'secondary' : 'ghost'}
      size="compact"
      className="@max-[36rem]/run-views:w-7 @max-[36rem]/run-views:px-0"
      aria-pressed={panel === 'run' && sideShown}
      onClick={() => {
        rememberTrigger();
        setSteeringOpen(false);
        setSearch({ artifact: undefined, result: undefined, view: undefined });
        setDetail('overview');
        setPanel(panel === 'run' && sideShown ? 'closed' : 'run');
      }}
    >
      <Info aria-hidden="true" className="hidden @max-[36rem]/run-views:inline" />
      <span className="@max-[36rem]/run-views:sr-only">{m('runInfo')}</span>
    </Button>
  );
  const openInfo = (section: ObservationSection) => {
    rememberTrigger();
    setSteeringOpen(false);
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    setPanel('run');
    setDetail(section === 'usage' ? 'usage' : 'overview');
    if (section !== 'usage')
      setInfoOpen((open) => (open.includes(section) ? open : [...open, section]));
    requestAnimationFrame(() => {
      const target =
        section === 'usage'
          ? detailPane.current?.querySelector<HTMLElement>('[data-run-usage]')
          : detailPane.current?.querySelector<HTMLElement>(`[data-run-info="${section}"] button`);
      target?.scrollIntoView({ block: 'nearest' });
      (target ?? detailPane.current)?.focus({ preventScroll: true });
    });
  };
  const respond = () => {
    if (respondElsewhere) {
      respondElsewhere();
      return;
    }
    rememberTrigger();
    setSteeringOpen(false);
    setSearch({ artifact: undefined, result: undefined, view: undefined });
    setPanel('approval');
    requestAnimationFrame(() => response.current?.focus({ preventScroll: true }));
  };
  const recoveryRecord = useRecoveryRecord(
    tabSelected
      ? search.atSeq === undefined
        ? projection
        : (past?.snapshot.projection ?? null)
      : null,
    search.atSeq !== undefined,
    embedded ? sessionId : null,
  );
  const replay =
    !showSummary &&
    projection &&
    !past &&
    (trace || TERMINAL_RUN_STATUSES.has(projection.status)) ? (
      <Button
        variant="tertiary"
        size="compact"
        leadingIcon={Play}
        ref={(button) => {
          if (!button || replayFocus.current === 'entering') return;
          if (replayFocus.current === 'returning') button.focus();
          replayFocus.current = null;
        }}
        onClick={() => {
          replayFocus.current = 'entering';
          replayOrigin.current = { runId, search, panel };
          setPanel('closed');
          setSteeringOpen(false);
          setSearch({
            atSeq: 0,
            event: undefined,
            execution: undefined,
            artifact: undefined,
            result: undefined,
            view: undefined,
          });
        }}
      >
        {m('timePoint.replay')}
      </Button>
    ) : null;
  return (
    <div ref={root} className="@container flex h-full min-h-0 flex-col" data-testid="run-monitor">
      {notice}
      {trace && tabSelected && sessionId ? (
        <div className="empty:hidden px-3 pt-1">
          <InspectionReturn
            target={inspectionTarget('trace', sessionId, runId)}
            to="comparison"
            compare={search.compare}
          />
        </div>
      ) : null}
      <RunHeader
        recoveryLine={recoveryRecord.line}
        session={session}
        snapshot={snapshot}
        request={request}
        lead={lead}
        operable={operable}
        waiting={responseShown ? 0 : pending}
        onRespond={respond}
        onOpenExecution={(id) => {
          setSteeringOpen(false);
          chooseExecution(id);
        }}
      />
      {projection && !TERMINAL_RUN_STATUSES.has(projection.status) && streamError ? (
        <div role="status" className="flex flex-wrap items-center gap-2 px-4 py-1 text-caption">
          <p>{recovery('reconnectHint')}</p>
          <Button variant="tertiary" onClick={() => void session.getState().open(runId)}>
            {recovery('reconnect')}
          </Button>
        </div>
      ) : null}
      {projection?.branchedFrom?.artifactVersionId === null ? (
        <RunForkOrigin
          sessionId={sessionId}
          runId={projection.runId}
          originRunId={projection.branchedFrom.runId}
          filesFromThen={projection.branchedFrom.kind === 'checkpoint'}
        />
      ) : null}
      {past && search.atSeq !== undefined ? (
        <RunTimePoint
          session={session}
          atSeq={search.atSeq}
          history={past.history}
          active={tabSelected}
          onMove={(atSeq) => setSearch({ atSeq }, { replace: true })}
          playRef={(button) => {
            if (button && replayFocus.current === 'entering') {
              replayFocus.current = 'inside';
              button.focus();
            }
          }}
          onLive={() => {
            replayFocus.current = replayFocus.current === 'inside' ? 'returning' : null;
            const origin = replayOrigin.current;
            replayOrigin.current = null;
            if (origin?.runId === runId) {
              setPanel(origin.panel);
              setSearch({ ...origin.search, atSeq: undefined });
            } else setSearch({ atSeq: undefined });
          }}
        />
      ) : null}
      <div ref={body} className="flex min-h-0 flex-1">
        <div
          data-testid="run-column"
          hidden={!wide && sideShown}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <Main
            data-testid="run-column-scroll"
            hidden={steeringOpen && !documentOpen}
            className="min-h-0 flex-1"
          >
            {projection?.status === 'interrupted' &&
            !recoveryRecord.continued &&
            projection.mode === 'live' &&
            workspaces &&
            !past ? (
              <div className="px-4 py-2 text-caption">
                <RuntimeRecovery
                  runId={runId}
                  sessionId={sessionId}
                  onReviewEffects={() => {
                    showView('events');
                    setSearch({
                      view: undefined,
                      execution: undefined,
                      artifact: undefined,
                      result: undefined,
                    });
                  }}
                  uncertainEffects={Object.values(projection.effects).some(
                    (effect) =>
                      effect.outcome === 'unknown' ||
                      (effect.dispatched && effect.status !== 'settled'),
                  )}
                />
              </div>
            ) : null}
            <RunDisplayProvider snapshot={past?.snapshot ?? null}>
              <RunViews
                {...(past ? {} : { runId })}
                groups={[
                  {
                    id: 'summary',
                    label: m('overview'),
                    views: ['summary'],
                  },
                  {
                    id: 'timeline',
                    label: m('time'),
                    views: ['waterfall', 'time', 'time-tasks'],
                  },
                  {
                    id: 'structure',
                    label: m('structureView'),
                    views: ['flow', 'graph'],
                  },
                ]}
                view={view ?? (trace ? 'summary' : 'flow')}
                onViewChange={(id) => {
                  showView(id);
                  if (search.event && id !== 'events')
                    setSearch({ event: undefined }, { replace: true });
                }}
                visible={!showSummary && !documentOpen && !steeringOpen && (wide || !sideShown)}
                cover={
                  showSummary
                    ? {
                        row: (
                          <>
                            {projection ? (
                              <>
                                <SnapshotRunPresence
                                  runId={runId}
                                  presence={projectionPresence(projection, events)}
                                />
                                <span className="text-caption text-muted-foreground">
                                  <RunElapsed
                                    startedAt={projection.startedAt}
                                    endedAt={projection.endedAt}
                                    live={!TERMINAL_RUN_STATUSES.has(projection.status)}
                                  />
                                </span>
                              </>
                            ) : null}
                            <div className="ml-auto">{runInfo}</div>
                          </>
                        ),
                        body: (
                          <RunSummary
                            bundle={resultBundle}
                            onReviewChanges={reviewChanges}
                            compact
                            selectedCall={sideShown ? call : null}
                            modelObservation={evidence?.levels.modelRequests.level}
                            handoff={
                              projection?.providerHandoff ? (
                                <ProviderHandoff
                                  compact
                                  runId={runId}
                                  record={projection.providerHandoff}
                                />
                              ) : null
                            }
                            singleTask={(id) => {
                              const task = projection?.executions[id];
                              if (
                                !task ||
                                !projection ||
                                (panel === 'selection' && sideShown && execution === id)
                              )
                                return null;
                              return (
                                <>
                                  {!TERMINAL_EXECUTION_STATUSES.has(task.status) ? (
                                    <ExecutionControls
                                      session={session}
                                      executionId={id}
                                      name={[
                                        nameOf(task.purpose, task.name),
                                        projection.tasks[task.taskId]?.label,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                      steer={takesInstruction(task)}
                                      cancel={takesInstruction(task)}
                                      onSteer={() => openSteering(id)}
                                    />
                                  ) : null}
                                  {sessionId ? (
                                    <ExecutionEvidence
                                      key={projection.endedAt ?? id}
                                      session={session}
                                      sessionId={sessionId}
                                      executionId={id}
                                    />
                                  ) : null}
                                </>
                              );
                            }}
                            trace={readTrace()}
                            projection={projection}
                            events={events}
                            snapshot={snapshot}
                            prices={prices}
                            selectedExecution={
                              panel === 'selection' && sideShown ? execution : undefined
                            }
                            onSelectExecution={chooseExecution}
                            onSelectCall={chooseCall}
                            onOpenUsage={() => openInfo('usage')}
                          >
                            <RunResultVersions
                              bare
                              session={session}
                              onOpenResult={openResult}
                              onOpenArtifact={openArtifact}
                            />
                          </RunSummary>
                        ),
                      }
                    : undefined
                }
                trailing={
                  past ? (
                    runInfo
                  ) : (
                    <span className="flex items-center gap-2">
                      <RunCounts
                        session={session}
                        runId={runId}
                        onOpen={openInfo}
                        failedOnly={panel === 'run' && sideShown}
                      />
                      {wide || !sideShown ? replay : null}
                      {runInfo}
                    </span>
                  )
                }
                // A result or a step result is read under the view row, Results shown as chosen;
                // choosing a view, Results included, closes it and shows that view. Without room
                // for both, the side the reading covered closes too, so the chosen view shows.
                reading={{
                  view: documentOpen ? 'results' : null,
                  onLeave: () => {
                    const sideCovered = !wide && panel !== 'closed';
                    if (sideCovered) {
                      setListedNodeId(null);
                      setPanel('closed');
                    }
                    setSearch({
                      artifact: undefined,
                      result: undefined,
                      view: undefined,
                      ...(sideCovered ? { execution: undefined } : {}),
                    });
                  },
                  pane: (
                    <section
                      ref={documentPane}
                      tabIndex={-1}
                      data-testid="run-document"
                      hidden={!documentOpen}
                      className="min-h-0 flex-1 overflow-auto p-6 outline-none"
                      aria-label={m('results')}
                    >
                      {showSummary && documentOpen && !artifact ? (
                        <Button variant="ghost" className="mb-3 -ml-2" onClick={closeDocument}>
                          {m('backToWork')}
                        </Button>
                      ) : null}
                      {documentOpen ? (
                        artifact ? (
                          <ArtifactViewer
                            review={resultBundle?.criteria.review}
                            session={session}
                            versionId={artifact}
                            onOpen={openArtifact}
                            onClose={closeDocument}
                          />
                        ) : (
                          <RunResults
                            review={resultBundle?.criteria.review}
                            session={session}
                            headed={false}
                            embedded
                            selectedId={result ?? null}
                            onSelect={(id) => setSearch({ result: id })}
                            {...(previewUrl ? { previewUrl } : {})}
                          />
                        )
                      ) : null}
                    </section>
                  ),
                }}
                views={[
                  {
                    id: 'summary',
                    label: m('overview'),
                    testId: 'run-summary-tab',
                    render: () => (
                      <RunSummary
                        bundle={resultBundle}
                        handoff={
                          shown?.providerHandoff ? (
                            <ProviderHandoff runId={runId} record={shown.providerHandoff} />
                          ) : null
                        }
                        onReviewChanges={reviewChanges}
                        trace={readTrace()}
                        projection={shown}
                        events={shownEvents}
                        snapshot={snapshot}
                        prices={prices}
                        {...(replayRecord ? { replayAt: Date.parse(replayRecord.recordedAt) } : {})}
                        selectedExecution={
                          panel === 'selection' && sideShown ? execution : undefined
                        }
                        selectedCall={sideShown ? call : null}
                        onSelectExecution={chooseExecution}
                        onSelectCall={chooseCall}
                        onOpenUsage={() => openInfo('usage')}
                        actions={
                          trace && sessionId && !past ? (
                            <TraceCompare sessionId={sessionId} runId={runId} />
                          ) : null
                        }
                      />
                    ),
                  },
                  {
                    id: 'waterfall',
                    label: m('waterfall'),
                    render: () => (
                      <RunSummary
                        waterfall
                        trace={readTrace()}
                        projection={shown}
                        events={shownEvents}
                        snapshot={snapshot}
                        replayAt={replayRecord ? Date.parse(replayRecord.recordedAt) : undefined}
                        selectedExecution={
                          panel === 'selection' && sideShown ? execution : undefined
                        }
                        selectedCall={sideShown ? call : null}
                        onSelectExecution={chooseExecution}
                        onSelectCall={chooseCall}
                        onOpenUsage={() => openInfo('usage')}
                      />
                    ),
                  },
                  {
                    id: 'flow',
                    label: m('flow'),
                    testId: 'run-flow-tab',
                    render: () => (
                      <div
                        data-testid="run-work-flow"
                        className="mx-auto grid w-full max-w-[1040px] gap-4 px-6 py-5"
                      >
                        {projection && !past ? (
                          <RunPlanStrip
                            projection={projection}
                            plan={plan}
                            planCount={Object.keys(projection.workPlans ?? {}).length}
                            allPlans={<WorkPlanPanel session={session} />}
                          />
                        ) : null}
                        <ExecutionTree
                          session={session}
                          onSteer={chooseExecution}
                          selectedExecutionId={execution ?? null}
                          compact
                          wideCards
                          titled={false}
                        />
                      </div>
                    ),
                  },
                  {
                    id: 'graph',
                    label: m('graph'),
                    render: () => (
                      <RunCanvas
                        session={session}
                        display={graphDisplay}
                        onDisplayChange={setGraphChoice}
                        onFitWidthZoom={fitZoomed}
                        selectedNodeId={highlightedNode}
                        onSelectNode={(id) => setSelectedNodeId(id)}
                        renderNodePreview={(nodeId, { close, trigger: origin }) =>
                          shown ? (
                            <NodeExecutions
                              projection={shown}
                              snapshot={snapshot}
                              nodeId={nodeId}
                              selectedExecutionId={execution ?? null}
                              preview
                              onChoose={(id) => {
                                close();
                                chooseExecution(id, origin);
                              }}
                              onOpenArtifact={(id) => {
                                close();
                                openArtifact(id, origin);
                              }}
                              onSteer={(id) => {
                                close();
                                openSteering(id, origin);
                              }}
                              onShowAll={() => {
                                close();
                                rememberTrigger(origin);
                                setListedNodeId(nodeId);
                                setSelectedNodeId(nodeId);
                                setPanel('selection');
                                setDetail('overview');
                                setSearch({
                                  execution: undefined,
                                  artifact: undefined,
                                  result: undefined,
                                  view: undefined,
                                });
                                requestAnimationFrame(() =>
                                  detailPane.current?.focus({ preventScroll: true }),
                                );
                              }}
                            />
                          ) : null
                        }
                      />
                    ),
                  },
                  ...(['agents', 'tasks'] as const).map((group) => ({
                    id: group === 'tasks' ? 'time-tasks' : 'time',
                    label: group === 'agents' ? m('byAgent') : m('byTask'),
                    render: () => (
                      <RunTimeChart
                        events={shownEvents}
                        projection={shown}
                        snapshot={snapshot}
                        group={group}
                        {...(replayRecord ? { replayAt: Date.parse(replayRecord.recordedAt) } : {})}
                        selected={execution}
                        onSelect={chooseExecution}
                      />
                    ),
                  })),
                  {
                    id: 'events',
                    label: `${m('events')} ${events.length}`,
                    render: () => (
                      <RunDisplayProvider>
                        <Timeline
                          session={session}
                          fill
                          headed={false}
                          cursorSeq={past ? search.atSeq : undefined}
                          selectedSeq={eventSeq}
                          onSelectSeq={(seq) => {
                            if (search.event && seq !== eventSeq)
                              setSearch({ event: undefined }, { replace: true });
                          }}
                          onViewAt={viewAt}
                          onOpenExecution={(id) => chooseExecution(id)}
                        />
                      </RunDisplayProvider>
                    ),
                  },
                  {
                    id: 'results',
                    label: m('results'),
                    render: () => (
                      <RunResultVersions
                        session={session}
                        onOpenResult={openResult}
                        onOpenArtifact={openArtifact}
                      />
                    ),
                  },
                ]}
              />
            </RunDisplayProvider>
          </Main>
          <section
            ref={steeringPane}
            tabIndex={-1}
            hidden={!steeringOpen || documentOpen}
            className="min-h-0 flex-1 overflow-auto p-6 outline-none"
            data-testid="run-instructions"
          >
            <div className="mx-auto grid w-full max-w-[760px] gap-4">
              <Button variant="ghost" className="justify-self-start" onClick={closeSteering}>
                {m('backToWork')}
              </Button>
              {[...steeringTargets].map((id) => (
                <div key={id} data-steering-target={id} hidden={id !== steeringId}>
                  <RunInstructions session={session} executionId={id} />
                </div>
              ))}
            </div>
          </section>
        </div>
        <aside
          ref={detailPane}
          data-testid="run-side"
          hidden={!sideShown}
          tabIndex={-1}
          aria-label={m('details')}
          className={
            'min-h-0 overflow-auto p-4 outline-none ' +
            (wide ? 'w-[360px] shrink-0 border-l border-border' : 'min-w-0 flex-1')
          }
        >
          {/* One column the panel's width: an open part wraps or scrolls in it, never widens it. */}
          <div className="grid grid-cols-1 gap-4">
            {panel === 'approval' ? (
              // The response area's state is the header's status: its heading stays unseen, and
              // the close sits on the area's first row instead of a row of its own.
              <h2 className="sr-only">
                {pending > 0 ? tp('state.awaiting_user') : harness('extensionNotice')}
              </h2>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2
                    className="truncate text-subtitle"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {panel === 'run'
                      ? m('runInfo')
                      : panel === 'call' && call
                        ? nameCall(call)
                        : (selected?.nodeLabel ?? listedLabel ?? m('details'))}
                  </h2>
                  {panel === 'selection' && execution && shown?.executions[execution] ? (
                    <div className="text-caption text-muted-foreground">
                      <ExecutionIdentity projection={shown} executionId={execution} />
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {showSummary && onOpenTrace && (panel === 'call' || panel === 'selection') ? (
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        setView(panel === 'call' ? 'waterfall' : 'summary');
                        onOpenTrace();
                      }}
                    >
                      {summary('openTrace')}
                    </Button>
                  ) : null}
                  {!wide && sideShown ? replay : null}
                  {closeDetails}
                </div>
              </div>
            )}
            <div hidden={panel !== 'approval'}>
              {responding ? (
                <RunResponseArea
                  session={session}
                  focusRef={response}
                  secretsShown={responseShown}
                  onOpenArtifact={openArtifact}
                  {...(panel === 'approval' ? { action: closeDetails } : {})}
                  {...(respondElsewhere ? { onRespond: respondElsewhere } : {})}
                />
              ) : null}
            </div>
            <div hidden={panel === 'approval'}>
              <RunDisplayProvider snapshot={past?.snapshot ?? null}>
                {execution && shown && !shown.executions[execution] ? (
                  past && projection?.executions[execution] ? (
                    <p role="status">{t('executionLater')}</p>
                  ) : (
                    <p role="alert">{t('executionMissing', { executionId: execution })}</p>
                  )
                ) : null}
                {listedNodeId && !execution && shown && panel === 'selection' ? (
                  <NodeExecutions
                    projection={shown}
                    snapshot={snapshot}
                    nodeId={listedNodeId}
                    selectedExecutionId={execution ?? null}
                    onChoose={(id) => chooseExecution(id, trigger.current)}
                  />
                ) : null}
                {selected && !past && panel === 'selection' ? (
                  <ExecutionControls
                    session={session}
                    executionId={selected.executionId}
                    name={[
                      selected.nodeLabel,
                      selectedExecution && shown?.tasks[selectedExecution.taskId]?.label,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    steer={!selected.finished && takesInstruction(selectedExecution)}
                    cancel={takesInstruction(selectedExecution)}
                    onSteer={() => openSteering(selected.executionId)}
                  />
                ) : null}
                {panel === 'run' ? (
                  <Tabs value={detail} onValueChange={setDetail} className="mt-3">
                    <div className="overflow-x-auto">
                      <TabsList aria-label={m('details')}>
                        {['overview', 'usage'].map((value) => (
                          <TabItem key={value} value={value} label={m(value)} />
                        ))}
                      </TabsList>
                    </div>
                    <TabPanel value="overview" keepMounted className="space-y-3 pt-3">
                      <RunFacts
                        session={session}
                        snapshot={snapshot}
                        request={request}
                        beside={operable}
                        canRerun={Boolean(
                          sessionId && !past && !snapshot.aside && !snapshot.meeting,
                        )}
                        modelRequestsUnobserved={
                          evidence?.levels.modelRequests.level === 'unobserved'
                        }
                      />
                      {past || !sharedState ? null : (
                        <ObservationLine observation={sharedState} data-run-info="reads" />
                      )}
                      {/* Run info's parts open independently, as one kind of row. */}
                      <Accordion
                        type="multiple"
                        className="w-full"
                        value={infoOpen}
                        onValueChange={setInfoOpen}
                      >
                        <RunCriteria
                          earlierReviews={resultBundle?.criteria.earlierReviews}
                          review={resultBundle?.criteria.review}
                          session={session}
                          sessionId={sessionId}
                          onOpenArtifact={openArtifact}
                          onOpenExecution={(id) => chooseExecution(id)}
                        />
                        <AccordionItem value="tasks">
                          <AccordionTrigger>{t('tabs.tasks')}</AccordionTrigger>
                          <AccordionContent>
                            <TaskBoard session={session} onOpenArtifact={openArtifact} />
                          </AccordionContent>
                        </AccordionItem>
                        {Object.keys(shown?.questions ?? {}).length ? (
                          <AccordionItem value="questions">
                            <AccordionTrigger>{t('tabs.questions')}</AccordionTrigger>
                            <AccordionContent>
                              <QuestionsPanel session={session} onOpenArtifact={openArtifact} />
                            </AccordionContent>
                          </AccordionItem>
                        ) : null}
                        {past || !evidence || sharedState ? null : (
                          <>
                            <AccordionItem value="reads" data-run-info="reads">
                              <AccordionTrigger>
                                {observation(
                                  evidence.reported?.writes
                                    ? 'sections.fileActivity'
                                    : 'sections.reads',
                                )}
                              </AccordionTrigger>
                              <AccordionContent>
                                <ObservedReads evidence={evidence} />
                              </AccordionContent>
                            </AccordionItem>
                            <AccordionItem value="commands" data-run-info="commands">
                              <AccordionTrigger>
                                {observation('sections.commands')}
                              </AccordionTrigger>
                              <AccordionContent>
                                <ObservedCommands
                                  evidence={evidence}
                                  {...(openCall && projection
                                    ? {
                                        callOf: (command) =>
                                          commandCall(projection.toolCalls, command),
                                        onOpenCall: openCall,
                                      }
                                    : {})}
                                />
                              </AccordionContent>
                            </AccordionItem>
                          </>
                        )}
                        {past ? null : (
                          <>
                            <AccordionItem value="settings">
                              <AccordionTrigger>{m('settings')}</AccordionTrigger>
                              <AccordionContent>
                                <SettingsPatchPanel session={session} />
                              </AccordionContent>
                            </AccordionItem>
                            <RunStatusCards
                              session={session}
                              sessionId={sessionId}
                              executionId={null}
                            />
                          </>
                        )}
                      </Accordion>
                    </TabPanel>
                    <TabPanel value="usage" keepMounted className="space-y-3 pt-3" data-run-usage>
                      <UsageInspector session={session} prices={prices} headed={false} />
                    </TabPanel>
                  </Tabs>
                ) : null}
                {panel === 'call' && call && shown ? (
                  <TraceCallInspector
                    call={call}
                    trace={readTrace()}
                    projection={shown}
                    events={shownEvents}
                    snapshot={snapshot}
                    progressText={progressText}
                    output={
                      outputRef
                        ? {
                            readable: readableOutput(outputRef),
                            ...(outputText === undefined || shown.artifacts[outputRef]?.media
                              ? {}
                              : { text: outputText }),
                            open: () => openArtifact(outputRef),
                          }
                        : null
                    }
                    changes={
                      changeCount && openCall && sessionId
                        ? {
                            name: review('reviewCallChanges'),
                            files: workspaces ? (
                              <TraceCallFiles
                                workspaces={workspaces}
                                sessionId={sessionId}
                                runId={runId}
                                toolCallId={call.callId}
                              />
                            ) : (
                              <p className="text-caption text-muted-foreground">
                                {review('fileEvidenceUnavailable')}
                              </p>
                            ),
                            anchor: (el) => {
                              if (tabSelected)
                                restoreInspection(
                                  inspectionTarget('call', sessionId, runId, call.callId),
                                  el,
                                );
                            },
                            open: (el) => openCall(call.callId, el),
                          }
                        : null
                    }
                    onSteer={canSteerCall ? () => openSteering(call.executionId) : undefined}
                    onOpenExecution={() => chooseExecution(call.executionId)}
                    onOpenRecord={
                      call.eventId ? () => openRecord(call.eventId as string) : undefined
                    }
                  />
                ) : null}
                {panel === 'selection' && selected && sessionId && !past ? (
                  <ExecutionEvidence
                    session={session}
                    sessionId={sessionId}
                    executionId={selected.executionId}
                    onOpenArtifact={openArtifact}
                  />
                ) : null}
                {panel === 'selection' && (failedError || failedTools.length) ? (
                  <section
                    aria-label={m('failedSteps')}
                    data-testid="execution-failure"
                    className="mt-4 grid gap-2"
                  >
                    {failedError ? <FailureNotice message={failedError} open /> : null}
                    {failedTools.map((call) => (
                      <div key={call.toolCallId} data-testid={`failed-step-${call.toolCallId}`}>
                        <p
                          className="text-caption"
                          style={{ fontVariationSettings: fontWeights.semibold }}
                        >
                          {call.name}
                        </p>
                        <FailureNotice code={call.errorCode} message={call.reason ?? ''} />
                      </div>
                    ))}
                  </section>
                ) : null}
                {panel === 'selection' && selected ? (
                  <div className="mt-4 grid gap-4">
                    {past ? null : (
                      <ExecutionContext session={session} executionId={selected.executionId} />
                    )}
                    <section aria-label={m('calls')} className="-mx-4 grid">
                      <ExecutionTranscript
                        session={session}
                        executionId={selected.executionId}
                        onOpenArtifact={openArtifact}
                        failureShown={Boolean(failedError)}
                        releasedAt={releasedAt}
                        onTimePoint={viewAt}
                        {...(openCall
                          ? {
                              callChanges: (toolCallId: string) =>
                                callChanges(shown?.toolCalls[toolCallId], evidence),
                              onOpenCall: openCall,
                            }
                          : {})}
                        {...(workspaces
                          ? {
                              readContext: (checkpointId: string) =>
                                workspaces.runtimeCheckpointContext(runId, checkpointId),
                            }
                          : {})}
                        {...(harnesses
                          ? {
                              readSkillBody: (key) =>
                                harnesses
                                  .readEntry({ ...key, kind: 'skill' })
                                  .then((entry) => entry.content),
                            }
                          : {})}
                      />
                    </section>
                  </div>
                ) : null}
              </RunDisplayProvider>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/**
 * The smallest zoom at which the map's names stay readable: its 12px labels at 9px. A narrower
 * stage starts the graph view as the list.
 */
const READABLE_MAP_ZOOM = 0.75;

/** A draft belongs to its explicitly opened execution, independently of inspected nodes. */
function RunInstructions({
  session,
  executionId,
}: {
  session: RunSessionStore;
  executionId: string;
}) {
  const target = useSteerTarget(session, executionId);
  return <ReinsPanel session={session} target={target} compact />;
}

/** A compact, bounded run heading; optional diagnostics belong to the run inspector. */
function RunHeader({
  recoveryLine,
  session,
  snapshot,
  request,
  lead,
  operable = false,
  waiting = 0,
  onRespond,
  onOpenExecution,
}: {
  recoveryLine: ReactNode;
  session: RunSessionStore;
  snapshot: RunSnapshot;
  request: string | null;
  /** One line above the header's own, from the caller. */
  lead?: ReactNode;
  /**
   * Beside an operable conversation: the head keeps only what the conversation does not say
   * (Respond, open receipts, a failed run's reason and entry), and is not there
   * without any (features/execution-monitor.md).
   */
  operable?: boolean;
  /** Questions and approvals waiting for the person; the status becomes the way to them. */
  waiting?: number;
  onRespond?: () => void;
  /** Opens an execution's detail: a failed run's one way to the execution that failed. */
  onOpenExecution?: (executionId: string) => void;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const tp = useTranslations('Presence');
  const nameOf = useAgentName(snapshot);
  const projection = useRunDisplay(session, (s) => s.projection);
  const events = useRunDisplay(session, (s) => s.events);
  const carriesControls = useRunHeadCarriesControls();
  const receiptsOpen = useOpenReceipts(session, `run:${projection?.runId ?? ''}`);
  if (!projection) return null;
  // A head without the controls (a run in progress while the conversation is operable, or a
  // finished run) keeps only the run's receipts that still need confirming.
  const receiptsOnly = !carriesControls;
  // The run's state, as every screen says it (docs/specs/features/presence.md): every open
  // request once, by the order the record holds them.
  const presence = projectionPresence(projection, events);
  // A failed run says why beside its state, in Run info's words, and leads to what failed. With
  // one agent, "{agent} failed" only restates the state chip, so it is left out.
  const failed = presence.kind === 'failed';
  const failedExecution = failed ? failedExecutionId(projection) : null;
  const soleAgent =
    new Set(
      Object.values(projection.executions)
        .filter((execution) => execution.purpose !== 'advisor')
        .map((execution) => execution.taskId),
    ).size <= 1;
  const endReason =
    projection.statusReason &&
    !(soleAgent && projection.statusReason.split(': ')[0] === 'execution_failed')
      ? projection.statusReason
      : null;
  const labelOf = nameOf;
  // The path bar names the run by its number; the header is its request.
  const title = request ?? snapshot.authoredRequest ?? snapshot.input.brief;
  const failure =
    failed && (endReason || (failedExecution && onOpenExecution)) ? (
      <div className="flex min-w-0 items-center gap-2 @max-[44rem]/run-head:flex-1">
        {endReason ? (
          <span
            data-testid="run-end-reason"
            className="min-w-0 truncate text-caption text-muted-foreground"
          >
            <RunReason code={endReason} nodeLabel={labelOf} />
          </span>
        ) : null}
        {failedExecution && onOpenExecution ? (
          <Button
            variant="tertiary"
            size="compact"
            className="shrink-0"
            onClick={() => onOpenExecution(failedExecution)}
          >
            {m('openFailure')}
          </Button>
        ) : null}
      </div>
    ) : null;
  // While something waits the state is the way to respond. Beside an operable conversation,
  // which says the state, Respond keeps its own words only.
  const respond =
    waiting > 0 && onRespond ? (
      <Button
        variant="tertiary"
        tone="warning"
        size="compact"
        data-testid="run-respond"
        className="shrink-0"
        onClick={onRespond}
      >
        {operable ? null : (
          <>
            <span data-presence-label={`run:${projection.runId}`}>{tp(presence.labelKey)}</span> ·{' '}
          </>
        )}
        {m('respond', { count: waiting })}
      </Button>
    ) : null;
  if (operable) {
    // What the conversation's answer row and activity bar say (the request, the state, the clock)
    // is not said again.
    if (!respond && !failure && !receiptsOpen && !recoveryLine) return null;
    return (
      <section
        data-testid="run-header"
        aria-label={t('summary')}
        className="@container/run-head max-h-[40%] shrink-0 overflow-auto border-b border-border px-4 py-2"
      >
        {respond || failure || receiptsOpen || recoveryLine ? (
          <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {respond}
            {recoveryLine}
            {failure}
            {receiptsOpen ? (
              // Alone on the row they start at the left; after Respond or the failure they follow
              // it, and take the next line, cut to its width, when they do not fit beside it.
              <div className={cn('flex min-w-0 max-w-full items-center gap-1', HEAD_ACTIONS)}>
                <RunActions session={session} compact narrowIcons receiptsOnly receiptLines />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }
  return (
    <section
      data-testid="run-header"
      aria-label={t('summary')}
      className="@container/run-head max-h-[40%] shrink-0 overflow-auto border-b border-border px-4 py-2"
    >
      {lead}
      {/* One line on a wide header. On a narrow one the title, its state and clock keep the
          first line and the controls take the next, instead of leaving the screen. */}
      <div className="flex min-h-9 min-w-0 items-center gap-x-3 gap-y-1 @max-[44rem]/run-head:flex-wrap">
        <div className="flex items-center gap-3 @max-[44rem]/run-head:basis-full">
          <h2
            title={title}
            tabIndex={-1}
            data-run-title
            className="line-clamp-2 min-w-[16ch] shrink whitespace-pre-line text-subtitle outline-none [overflow-wrap:anywhere]"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {title}
          </h2>
          <span aria-live="polite" data-testid="run-status" className="shrink-0">
            {respond ?? <PresenceBadge presence={presence} target={`run:${projection.runId}`} />}
          </span>
          <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
            <RunElapsed
              startedAt={projection.startedAt}
              endedAt={projection.endedAt}
              live={!TERMINAL_RUN_STATUSES.has(projection.status)}
            />
          </span>
        </div>
        {recoveryLine}
        {failure}
        <div
          className={cn(
            'ml-auto flex shrink-0 items-center gap-1 [&>section>div:not([aria-live])]:justify-end',
            NARROW_HEAD_RECEIPTS,
            HEAD_ACTIONS,
          )}
        >
          {TERMINAL_RUN_STATUSES.has(projection.status) ? (
            <ExportReplayButton runId={projection.runId} size="compact" />
          ) : null}
          <RunActions session={session} compact narrowIcons receiptsOnly={receiptsOnly} />
        </div>
      </div>
    </section>
  );
}

/**
 * In a narrow run header the whole-run controls give up their words before the title gives up
 * its first sixteen characters: Pause/Resume and Cancel show the icons RunActions carries for a
 * narrow window, and their words stay their accessible names.
 */
const HEAD_ACTIONS = [
  // The controls' receipts live region stays mounted; empty, it must not lift the buttons.
  '[&>section]:gap-0 [&>section>[aria-live]:not(:empty)]:mt-2',
  '@max-[44rem]/run-head:[&_[data-run-action-label]]:sr-only',
  '@max-[44rem]/run-head:[&_button_svg]:inline',
  '@max-[44rem]/run-head:[&_button:has([data-run-action-label])]:w-7',
  '@max-[44rem]/run-head:[&_button:has([data-run-action-label])]:px-0',
].join(' ');

const NARROW_HEAD_RECEIPTS = [
  '@max-[44rem]/run-head:max-w-full @max-[44rem]/run-head:min-w-0 @max-[44rem]/run-head:shrink',
  '@max-[44rem]/run-head:flex-wrap @max-[44rem]/run-head:justify-end',
  '@max-[44rem]/run-head:has-[[aria-live]:not(:empty)]:basis-full',
  '@max-[44rem]/run-head:[&>section:has(>[aria-live]:not(:empty))]:basis-full',
  '@max-[44rem]/run-head:[&>[aria-live]:not(:empty)]:basis-full',
].join(' ');

/** Diagnostics live in the run inspector, not in a second expanding workspace header. */
function RunFacts({
  session,
  snapshot,
  request,
  beside,
  canRerun,
  modelRequestsUnobserved,
}: {
  session: RunSessionStore;
  snapshot: RunSnapshot;
  request: string | null;
  beside: boolean;
  canRerun: boolean;
  modelRequestsUnobserved: boolean;
}) {
  const t = useTranslations('RunPage');
  const tr = useTranslations('Run');
  const observation = useTranslations('Observation');
  const format = useFormatter();
  const projection = useRunDisplay(session, (s) => s.projection);
  const events = useRunDisplay(session, (s) => s.events);
  const playbookName = usePlaybookName();
  const labelOf = useAgentName(snapshot);
  if (!projection) return null;
  const executions = projection.executionOrder.flatMap((id) => projection.executions[id] ?? []);
  const kinds = executions.map((e) => ({ e, presence: executionViewPresence(e, projection) }));
  const working = [
    ...new Set(
      kinds
        .filter(({ presence }) => presence.kind === 'working' && !presence.detail)
        .map(({ e }) => labelOf(e.purpose, e.name)),
    ),
  ];
  const waiting = kinds.filter(({ presence }) => presence.detail || presence.need).length;
  const runKind = projectionPresence(projection).kind;
  const tasks = Object.values(projection.tasks);
  const calls = Object.values(projection.toolCalls);
  const requests = Object.values(projection.modelCalls);
  const inFlight = modelRequestsUnobserved ? 0 : requests.filter((c) => !c.finished).length;
  const ended = TERMINAL_RUN_STATUSES.has(projection.status);
  const facts = [
    projection.startedFrom ? (
      <span key="from">
        {t('startedFrom')}:{' '}
        <Link
          to="/runs/$runId"
          params={{ runId: projection.startedFrom.runId }}
          search={{ artifact: projection.startedFrom.artifactVersionId }}
          className="underline"
        >
          {t('startedFromLink', {
            name: projection.startedFrom.artifactVersionId,
            runId: projection.startedFrom.runId,
          })}
        </Link>
      </span>
    ) : null,
    projection.statusReason ? (
      <span key="reason">
        {tr('reasonPrefix')} <RunReason code={projection.statusReason} nodeLabel={labelOf} />
      </span>
    ) : null,
  ];
  // What is still moving; an ended run keeps only requests whose end was never confirmed.
  const progress = [
    runKind === 'stopping' ? (
      <span key="working">{t('cancelling')}</span>
    ) : ended ? null : working.length ? (
      <span key="working">{t('working', { labels: working.join(', ') })}</span>
    ) : inFlight || waiting || runKind === 'paused' ? null : (
      <span key="working">{t('starting')}</span>
    ),
    waiting ? <span key="waiting">{t('waitingExecutions', { count: waiting })}</span> : null,
    inFlight ? (
      <span key="requests">
        {t(ended || runKind === 'stopping' ? 'unconfirmedRequests' : 'requests', {
          count: inFlight,
        })}
      </span>
    ) : null,
  ];
  const marks = toolMarks(calls.map((call) => call.name));
  return (
    <div data-testid="run-facts" className="grid gap-3 text-caption text-muted-foreground">
      {request ? (
        <p title={request} className="line-clamp-6 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {request}
        </p>
      ) : null}
      <div data-run-meta className="flex flex-wrap items-center gap-2">
        <span>{playbookName(snapshot.playbook)}</span>
        {snapshot.playbook ? (
          <span className="font-mono" title={snapshot.playbook.hash}>
            {snapshot.playbook.hash.slice(0, 8)}
          </span>
        ) : null}
        {snapshot.round > 1 ? <span>{tr('round', { no: snapshot.round })}</span> : null}
        {projection.startedAt ? (
          <time dateTime={projection.startedAt}>
            {format.dateTime(new Date(projection.startedAt), {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </time>
        ) : null}
        <details className="min-w-0">
          <summary className="cursor-pointer">{t('runId')}</summary>
          <div className="flex items-center gap-1">
            <span className="break-all font-mono">{projection.runId}</span>
            <CopyRunId runId={projection.runId} />
          </div>
        </details>
      </div>
      {canRerun && ended ? (
        <MessageBranch
          runId={projection.runId}
          request={snapshot.authoredRequest ?? snapshot.input.brief}
          disabled={false}
        />
      ) : null}
      {marks.length ? <ToolStack tools={marks} max={5} size={20} /> : null}
      <p data-run-stats className="flex flex-wrap items-center gap-2 tabular-nums">
        <span>
          {t('stats.tasks', {
            done: tasks.filter((task) => task.status === 'completed').length,
            total: tasks.length,
          })}
        </span>
        <span>{t('stats.toolCalls', { count: calls.length })}</span>
        <span>
          {modelRequestsUnobserved
            ? `${observation('modelRequests')} ${observation('unobserved')}`
            : t('stats.modelRequests', { count: requests.length })}
        </span>
      </p>
      {beside ? null : <RunPermission events={events} className="text-foreground" />}
      <MetaLine items={progress} />
      <MetaLine items={facts} />
    </div>
  );
}

/** Copies the run's id; the icon turns into a check once it is on the clipboard. */
function CopyRunId({ runId }: { runId: string }) {
  const t = useTranslations('RunPage');
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('copyRunId')}
        onClick={() =>
          void navigator.clipboard?.writeText(runId).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <span role="status" className="sr-only">
        {copied ? t('runIdCopied') : ''}
      </span>
    </>
  );
}

/** Caption-sized facts separated by the kit's meta dot; empty entries are skipped. */
function MetaLine({ items }: { items: ReactNode[] }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground">
      {shown.map((item, index) => (
        <Fragment key={(item as ReactElement).key ?? index}>
          {index > 0 ? <MetaDot /> : null}
          {item}
        </Fragment>
      ))}
    </p>
  );
}

/**
 * Run time as a clock. It ticks only while the latest view of a live run is shown; a past
 * record without an observed end shows no clock rather than one running to the present.
 */
function RunElapsed({
  startedAt,
  endedAt,
  live,
  lead,
}: {
  startedAt: string | null;
  endedAt: string | null;
  live: boolean;
  /** Shown before the clock, only when there is one. */
  lead?: ReactNode;
}) {
  const t = useTranslations('RunPage');
  const now = useNow(1000, live && startedAt !== null);
  if (!startedAt) return null;
  const end = endedAt ? Date.parse(endedAt) : live ? now : null;
  if (end === null) return null;
  const clock = formatClock(end - Date.parse(startedAt));
  return (
    <>
      {lead}
      <span className="tabular-nums">
        <span className="sr-only">{t('elapsed')} </span>
        {clock}
      </span>
    </>
  );
}

function ExecutionIdentity({
  projection,
  executionId,
}: {
  projection: RunProjection;
  executionId: string;
}) {
  const t = useTranslations('Run');
  const reins = useTranslations('Reins');
  const execution = projection.executions[executionId];
  if (!execution) return null;
  const number = projection.executionOrder.indexOf(executionId) + 1;
  const round = projection.round;
  const parts = [
    number ? reins('executionNumber', { number }) : executionId,
    ...(round > 1 ? [t('round', { no: round })] : []),
    t('attempt', { no: execution.attemptNo }),
  ];
  return <span title={executionId}>{parts.join(' · ')}</span>;
}

/** Exact executions of one observed agent, either a quick list or its complete inspector. */
function NodeExecutions({
  projection,
  snapshot,
  nodeId,
  selectedExecutionId,
  onChoose,
  preview = false,
  onShowAll,
  onOpenArtifact,
  onSteer,
}: {
  projection: RunProjection;
  snapshot: RunSnapshot;
  nodeId: string;
  selectedExecutionId: string | null;
  onChoose: (executionId: string) => void;
  preview?: boolean;
  onShowAll?: () => void;
  onOpenArtifact?: (artifactVersionId: string) => void;
  onSteer?: (executionId: string) => void;
}) {
  const t = useTranslations('RunPage');
  const m = useTranslations('RunMonitor');
  const results = useTranslations('Results');
  const identityPrefix = useId();
  const nameOf = useAgentName(snapshot);
  const label = taskLabel(projection, nodeId, nameOf);
  const ids = projection.executionOrder.filter(
    (id) => projection.executions[id]?.taskId === nodeId,
  );
  const runEnded = TERMINAL_RUN_STATUSES.has(projection.status);
  const isActive = (id: string) => {
    const execution = projection.executions[id];
    return !!execution && !runEnded && !TERMINAL_EXECUTION_STATUSES.has(execution.status);
  };
  const visibleIds = preview
    ? [...ids]
        .reverse()
        .sort((a, b) => Number(isActive(b)) - Number(isActive(a)))
        .slice(0, 3)
    : ids;
  return (
    <section
      aria-label={t('nodeExecutions', { label })}
      className="flex flex-col gap-2 text-caption"
    >
      {ids.length === 0 ? <p className="text-muted-foreground">{t('noNodeExecutions')}</p> : null}
      <ul className="flex flex-col divide-y divide-border">
        {visibleIds.map((id) => {
          const e = projection.executions[id];
          if (!e) return null;
          const identityId = `${identityPrefix}-${id}`;
          const artifacts = Object.values(projection.artifacts).filter(
            (artifact) => artifact.authorExecutionId === id,
          );
          const latest = artifacts.at(-1);
          const readable = artifacts
            .filter((artifact) => canReadArtifactBody(projection, artifact.artifactVersionId))
            .at(-1);
          return (
            <li key={id} data-execution-id={id} className="grid gap-1 px-2 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  {latest ? (
                    readable?.artifactVersionId === latest.artifactVersionId && onOpenArtifact ? (
                      <Button
                        variant="ghost"
                        className="max-w-full justify-start whitespace-normal text-left"
                        aria-describedby={identityId}
                        onClick={() => onOpenArtifact(latest.artifactVersionId)}
                      >
                        {results('itemName', { name: latest.name, version: latest.version })}
                      </Button>
                    ) : (
                      <div style={{ fontVariationSettings: fontWeights.semibold }}>
                        {results('itemName', { name: latest.name, version: latest.version })}
                      </div>
                    )
                  ) : null}
                  <div id={identityId}>
                    <ExecutionIdentity projection={projection} executionId={id} />
                  </div>
                </div>
                <PresenceBadge
                  presence={executionViewPresence(e, projection)}
                  target={`execution:${id}`}
                />
              </div>
              <div className="flex flex-wrap gap-1">
                <Button
                  variant={id === selectedExecutionId ? 'secondary' : 'ghost'}
                  aria-pressed={id === selectedExecutionId}
                  aria-describedby={identityId}
                  onClick={() => onChoose(id)}
                >
                  {m('details')}
                </Button>
                {readable &&
                readable.artifactVersionId !== latest?.artifactVersionId &&
                onOpenArtifact ? (
                  <Button
                    variant="ghost"
                    aria-describedby={identityId}
                    onClick={() => onOpenArtifact(readable.artifactVersionId)}
                  >
                    {results('itemName', { name: readable.name, version: readable.version })}
                  </Button>
                ) : null}
                {isActive(id) &&
                takesInstruction(e) &&
                projection.status !== 'cancelling' &&
                e.status !== 'cancelling' &&
                onSteer ? (
                  <Button variant="ghost" aria-describedby={identityId} onClick={() => onSteer(id)}>
                    {m('steer')}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {preview && ids.length > visibleIds.length ? (
        <Button variant="ghost" className="justify-start" onClick={onShowAll}>
          {t('allExecutions')} · {ids.length}
        </Button>
      ) : null}
    </section>
  );
}

function taskLabel(
  projection: RunProjection,
  taskId: string,
  nameOf: ReturnType<typeof useAgentName>,
) {
  const task = projection.tasks[taskId];
  const source =
    task ?? Object.values(projection.executions).find((execution) => execution.taskId === taskId);
  return task?.label ?? (source ? nameOf(source.purpose, source.name) : taskId);
}

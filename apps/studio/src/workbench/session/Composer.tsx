import { ApiError, parseGoalCommand } from '@corral/client';
import type { ConversationBranchDraft } from '@corral/contracts';
import {
  type GitHubPinDeniedReason,
  IMAGE_MAX_COUNT,
  type ModelChoice,
  TERMINAL_RUN_STATUSES,
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import {
  createTextAttachment,
  type RunSummary,
  type SessionEntry,
  type SessionIntent,
  type WorkSession,
} from '@corral/core';
import { useCancelConfirmation } from '@corral/react';
import { type AnswerAsRequest, Button, Tooltip } from '@corral/react/components';
import { Archive, CircleHelp, Settings, Target } from '@corral/react/icons';
import { useRouter } from '@tanstack/react-router';
import {
  type ClipboardEvent,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import {
  type AppCommand,
  useRegisterCommands,
  useRegisteredCommands,
} from '../../commandRegistry.ts';
import { useRemembered } from '../../pages/Workbench.tsx';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { useShortcutBindings } from '../../shortcutBindings.ts';
import { isStashChord } from '../../shortcuts.ts';
import { usePublishComposerAnnotate } from '../browser/annotate.tsx';
import { noteNumber } from '../browser/noteChips.ts';
import { ComposerSurface } from '../ComposerSurface.tsx';
import { ConversationGrantsDialog } from '../ConversationGrants.tsx';
import type { SendKeyRole } from '../composerIntent.ts';
import {
  hasPin,
  isWholePinAt,
  type PinItem,
  type PinSpan,
  removeMention,
  removePin,
  removePinAt,
  selectMention,
  shiftPinSpans,
  threadPin,
  valueCommand,
  withoutMentions,
} from '../composerMenu.ts';
import { useConversationPermission, useGrantList } from '../conversationPermission.ts';
import { useComposerSources } from '../conversationToolsData.ts';
import type { FileReference } from '../FilePanel.tsx';
import { FileDropContext, useFileDropArea } from '../fileDrop.ts';
import { useFirstSend } from '../firstRequest.ts';
import { sessionRunMode } from '../modelChoice.ts';
import { StopCommandContext } from '../panel/runHeadControls.ts';
import { usePreferences } from '../preferences.ts';
import {
  PROMPT_STASH_MAX_ENTRIES,
  PROMPT_STASH_MAX_SESSION_BYTES,
  type StashEntry,
  type StashRefusal,
  usePromptStash,
} from '../promptStash.ts';
import { ReviewSetup } from '../ReviewSetup.tsx';
import {
  clearSentComposerDraft,
  composerDraftRevision,
  hasComposerDraftHistory,
  isComposerDraftChangedElsewhere,
  readComposerDraft,
  storeComposerDraft,
} from '../sessionDraft.ts';
import { useMentionSearch } from '../useMentionSearch.ts';
import { useModelProfiles } from '../useModels.ts';
import { type FolderState, UNKNOWN_FOLDER } from '../WorkFolderNotice.tsx';
import { OverviewAccess } from '../widgets/OverviewWidgets.tsx';
import { ComposerActivity } from './ComposerActivity.tsx';
import { ComposerQueue } from './ComposerQueue.tsx';
import { ComposerHeader, ComposerStatus, PreRun } from './ComposerStatus.tsx';
import { AdvisorControl, openAdvisorControl } from './composer/AdvisorControl.tsx';
import { AsideCard, useAside } from './composer/AsideCard.tsx';
import { AdmissionFailed, useWorktreeAdmission } from './composer/admission.tsx';
import { useAnswerSender } from './composer/answerSend.ts';
import { composerAvailability, requestTextLimit } from './composer/availability.ts';
import { CompareLaunch } from './composer/CompareLaunch.tsx';
import { ComposerCard, type ComposerStop, type SendTarget } from './composer/ComposerCard.tsx';
import { ComposerNotices } from './composer/ComposerNotices.tsx';
import {
  AttachMenu,
  insertMentionTrigger,
  RequestTools,
  WorkFolderEntry,
  type WorkPlace,
} from './composer/ComposerTools.tsx';
import {
  autoCompaction,
  compactContext,
  composerCommands,
  type RunCommandFailure,
  runCommand,
} from './composer/commands.ts';
import { MaterialsDialog, ModelsDialog, StopRunDialog } from './composer/dialogs.tsx';
import { backToInput as backToInputOf } from './composer/focus.ts';
import { useComposerKeys } from './composer/keys.ts';
import { type MeetingComposerProps, MeetingSend } from './composer/meeting.tsx';
import { useNoteCollector } from './composer/noteCollect.ts';
import { useNoteSender } from './composer/noteSend.ts';
import { usePlaybookPicker } from './composer/PlaybookPicker.tsx';
import { PromptStash } from './composer/PromptStash.tsx';
import { useQueuedRequests } from './composer/queue.ts';
import { useRequestTools } from './composer/RequestTools.tsx';
import { menuSends, noTargetReason, SendMenu, TargetChip } from './composer/SendControls.tsx';
import {
  type CommandSlot,
  cancelPendingStart,
  newCommandId,
  type PendingStart,
  pendingSessionCommands,
  type Refusal,
  sendRequest,
} from './composer/send.ts';
import { useComposerDraft, useFileReference } from './composer/useComposerDraft.ts';
import { useComposerIntent } from './composer/useIntent.ts';
import { useSteerTargets } from './composer/useRunState.ts';
import { useSendQueuedNow } from './composer/useSendQueuedNow.ts';
import { useSessionSettings } from './composer/useSessionSettings.ts';
import type { PanelResponse } from './PendingTray.tsx';
import { useSettledAppearance } from './settle.ts';
import { useCommandSending, useStopAsks } from './useActivity.ts';
import { pendingWork, type ResultActions, useWorkResponse } from './WorkResponse.tsx';

const GOAL_COMMAND = 'composer:goal';

/**
 * The composer (features/composer-flow.md "화면 틀"): one component for a conversation and a
 * meeting. Both draw the same card; the send target adapter decides where a send goes — the join
 * target in a conversation, the recipients in a meeting — and which tools the place supports.
 */
export function Composer(props: ComposerProps) {
  return 'meeting' in props ? <MeetingSend {...props.meeting} /> : <SessionComposer {...props} />;
}

export type ComposerProps = SessionComposerProps | { meeting: MeetingComposerProps };
type SessionComposerProps = Parameters<typeof SessionComposer>[0];

const GITHUB_PIN_REASONS: readonly GitHubPinDeniedReason[] = [
  'not_github',
  'gh_missing',
  'gh_signed_out',
  'rate_limited',
  'timeout',
  'read_failed',
  'is_issue',
  'is_pull_request',
];

function SessionComposer({
  branchDraft,
  session,
  runs,
  runsListed = true,
  active,
  onViewRun,
  revealRun,
  queued,
  onChange,
  onSent,
  onGoalShown,
  onRunStarted,
  reference,
  onReferenceUsed,
  conversationInoperable = false,
  onWorkFolder,
  folder = UNKNOWN_FOLDER,
  onFolderAction,
  answerRef,
  resultRef,
  response: pendingResponse = null,
  openArtifact,
}: {
  branchDraft?: ConversationBranchDraft;
  session: WorkSession;
  runs: RunSummary[];
  runsListed?: boolean;
  active: RunSummary | null;
  /** Opens a run's record, at one of its executions when given. */
  onViewRun?: (runId: string, executionId?: string) => void;
  /** Brings a run's item into the conversation's window (`null` lets it go); false without one. */
  revealRun?: (runId: string | null) => boolean;
  queued: SessionEntry[];
  onChange: () => void;
  /** The person sent. The conversation follows the end again. */
  onSent?: () => void;
  onGoalShown?: () => void;
  onRunStarted?: (runId: string) => void;
  reference: FileReference | null;
  onReferenceUsed: () => void;
  /**
   * The conversation cannot be operated (the panel is maximized or a drawer): its whole-run
   * confirmation never shows; the selected run tab's head asks instead.
   */
  conversationInoperable?: boolean;
  /** Opens file-work setup; given while the project has no work folder yet. */
  onWorkFolder?: () => void;
  /** Whether this session's agent can read and change files. Unknown hides the notice. */
  folder?: FolderState;
  /** The one next step, when the notice has one: link or check the folder. */
  onFolderAction?: () => void;
  answerRef?: Ref<AnswerAsRequest>;
  resultRef?: Ref<ResultActions>;
  response?: PanelResponse | null;
  openArtifact?: (run: string, id: string) => void;
}) {
  useShortcutBindings();
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const tGoal = useTranslations('Goal');
  const format = useFormatter();
  const destinationId = useId();
  const tr = useTranslations('Reins');
  const tStatus = useTranslations('RunStatus');
  const tContext = useTranslations('ProfileContext');
  const tActivity = useTranslations('Activity');
  const tApprovals = useTranslations('Approvals');
  const services = useServices();
  const { mode, live } = services;
  const prefs = usePreferences();
  const router = useRouter();
  const invalidate = () => router.invalidate();
  // UX-02: the draft comes back with its intent, target and exact references.
  const [seenBranch, setSeenBranch] = useState<string | null>(null);
  const [restored] = useState(() => readComposerDraft(session.sessionId));
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const textFiles = useRef<HTMLInputElement>(null);
  const outerDrop = useContext(FileDropContext);
  const ownDrop = useFileDropArea();
  const drop = outerDrop ?? ownDrop.drop;
  const imageFiles = useRef<HTMLInputElement>(null);
  const settingsSaving = useRef(false);
  const mounted = useRef(true);
  const releaseAside = useRef(() => {});
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseAside.current();
    };
  }, []);
  const runMode = sessionRunMode(mode, live);
  const [busy, setBusy] = useState(false);
  const [pinning, setPinning] = useState(0);
  const pendingPins = useRef<PinSpan[]>([]);
  const nextPinId = useRef(0);
  const currentSession = useRef(session.sessionId);
  if (currentSession.current !== session.sessionId) {
    currentSession.current = session.sessionId;
    pendingPins.current = [];
  }
  const currentText = useRef('');
  const lastTrackedText = useRef(restored.text);
  const [starting, setStarting] = useState(false);
  const pendingStart = useRef<PendingStart | null>(null);
  const cancelStart = useCallback(
    () => cancelPendingStart(services, session.sessionId, pendingStart.current, newCommandId),
    [services, session.sessionId],
  );
  useEffect(() => () => cancelStart(), [cancelStart]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pasteStatus, setPasteStatus] = useState<
    'inline' | 'tooLarge' | 'full' | 'busy' | 'invalid' | null
  >(null);
  const inlinePasteKeyAt = useRef<number | null>(null);
  // UX-04: why the last request did not start; the text stays in the box to send again.
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [queueOptionsOpen, setQueueOptionsOpen] = useState(false);
  const queueOptionsId = useId();
  const [autoModelOpen, setAutoModelOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const profileRead = useModelProfiles(true);
  const profiles = profileRead === 'failed' ? null : profileRead;
  const failed = (message: string) => t('failed', { message });
  const {
    choice,
    updateChoice,
    pinned,
    pin,
    autoStart,
    updateAutoStart,
    advisor,
    advisorUnknown,
    advisorSaving,
    advisorProblem,
    updateAdvisor,
    recheckAdvisor,
  } = useSessionSettings({
    session,
    profiles,
    busy,
    setBusy,
    setError,
    settingsSaving,
    mounted,
    failed,
  });
  const [workPlace, setWorkPlace] = useRemembered<WorkPlace>(
    `corral:work-place:${session.sessionId}`,
    'worktree',
  );
  const admission = useWorktreeAdmission(session.sessionId, mounted);
  const input = useRef<HTMLTextAreaElement>(null);
  const connectModel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (session.entries.length === 0) input.current?.focus();
  }, [session.entries.length]);
  const ownActive =
    active?.sessionId === session.sessionId && !TERMINAL_RUN_STATUSES.has(active.status)
      ? active
      : null;
  const [confirmStop, setConfirmStop] = useCancelConfirmation(
    ownActive?.runId ?? null,
    ownActive?.status === 'cancelling',
  );
  // a follow-up carries the session's turns through the newest ended run.
  const lastEnded = runs.findLast((run) => TERMINAL_RUN_STATUSES.has(run.status)) ?? null;
  const sources = useComposerSources(session.sessionId);
  const searchMentions = useMentionSearch({
    projectId: session.projectId,
    sessionId: session.sessionId,
    runs,
    pins: mode === 'server',
  });
  const pending = useRef(pendingSessionCommands.get(session.sessionId) ?? null);
  const sending = useRef(false);
  const commands: CommandSlot = {
    sessionId: session.sessionId,
    pending,
    store: pendingSessionCommands,
    newId: newCommandId,
    sending,
  };
  // An interrupt the runtime could not deliver was read at the next request instead.
  const [lowered, setLowered] = useState(false);

  const {
    targets,
    lead,
    ready,
    ended,
    targetNames,
    projection: steerProjection,
  } = useSteerTargets(ownActive, restored);
  // Once the run's own record says it ended, the composer is idle at once, before the run list
  // says so: a send is a new request that carries the conversation through that run.
  const going = ended ? null : ownActive;
  const holder = runs.findLast(pendingWork);
  const waitingOn = holder ?? (ended && active?.runId === ownActive?.runId ? null : active);
  const postRun = useWorkResponse({
    run: holder && TERMINAL_RUN_STATUSES.has(holder.status) ? holder : undefined,
    onChange,
    input,
    openArtifact,
  });
  const response = pendingResponse ?? postRun?.response ?? null;
  const throughRunId = (ended ? ownActive?.runId : lastEnded?.runId) ?? null;
  const worktreeChosen = folder.access === 'direct' && folder.git && workPlace === 'worktree';
  const permission = useConversationPermission(session.sessionId, {
    plannedWorktree: Boolean(worktreeChosen),
    simulated: services.mode === 'browser',
  });
  const waitingPermission = useRef<symbol | null>(null);
  const needsPermission = (intent: SessionIntent) => intent === 'next' || intent === 'queue';
  const permissionBlocked = permission.failed || permission.mode === null;
  const grants = useGrantList(session.sessionId);
  const [grantsOpen, setGrantsOpen] = useState(false);
  const grantsFrom = useRef<HTMLElement | null>(null);
  const admits = (sendIntent: SessionIntent) =>
    !going &&
    !holder &&
    (sendIntent === 'next' || sendIntent === 'queue') &&
    (worktreeChosen || (admission.failure !== null && folder.access !== 'direct'));
  const prepareCopy = async () => {
    if (busy || admission.busy) return;
    setBusy(true);
    const ready = await admission.admit();
    if (!mounted.current || currentSession.current !== session.sessionId) return;
    setBusy(false);
    if (!ready) return;
    setWorkPlace('worktree');
    setRefusal(null);
  };
  const draft = useComposerDraft({
    session,
    runs,
    restored,
    branchDraft,
    busy,
    input,
    targetLabel: (id) => targetNames.current.get(id) ?? null,
    onEditRequest: () => setRefusal(null),
  });
  if (branchDraft && seenBranch !== branchDraft.sessionId) {
    setSeenBranch(branchDraft.sessionId);
    if (
      branchDraft.composer &&
      session.entries.length === 0 &&
      !hasComposerDraftHistory(session.sessionId)
    ) {
      draft.restoreInputs(branchDraft.composer);
      if (branchDraft.composer.unavailableReferences?.length)
        setNotice(tc('branchInputsUnavailable'));
    }
  }
  const { text, attachments, setAttachments } = draft;
  const { images, picked, setPicked, missing } = draft;
  const {
    situation,
    keys: sendKeys,
    blocked,
    loading,
    intent,
    forKey,
    selectionUnavailable,
    steerTarget,
    targetName,
    write,
    chooseIntent,
    chooseTarget,
  } = useComposerIntent({
    draft,
    targets,
    lead,
    ready,
    targetNames,
    ownActive: going,
    active: waitingOn,
    followUp: prefs.followUp,
  });
  const tBooks = useTranslations('Playbooks');
  const hasGoal =
    mode === 'server' &&
    parseGoalCommand(text, [...draft.references, ...attachments, ...images])?.kind === 'set';
  const playbook = usePlaybookPicker({
    projectId: session.projectId,
    sessionId: session.sessionId,
    transport: services.transport,
    context: {
      profiles,
      external: !!choice.externalAgent,
      hasGoal,
      ...(services.mode === 'browser'
        ? { checks: [{ id: 'demo-login', name: 'demo-login' }] }
        : {}),
      loadSkills: services.harnesses?.entries ? () => services.harnesses!.entries() : undefined,
    },
    ...(services.harnesses
      ? {
          loadChecks: async () =>
            (await services.harnesses?.projectTools(session.projectId))?.checks ?? [],
        }
      : {}),
    draft: draft.playbook,
    pinned,
    pin,
    setDraft: draft.setPlaybook,
    disabled: busy || admission.busy,
    error: refusal?.field ? refusal.message : error,
    returnTo: input,
    onChoose: () => {
      if (workPlace === 'direct' && folder.access === 'direct') admission.clear();
      setRefusal(null);
      setError(null);
      if (intent === 'steer') chooseIntent('queue');
    },
  });
  const tools = useRequestTools({
    external: Boolean(choice.externalAgent),
    sessionId: session.sessionId,
    projectId: session.projectId,
    value: draft.tools,
    apply: (value) => {
      draft.setTools(value);
      setRefusal(null);
      setError(null);
      if (value && intent === 'steer') chooseIntent('queue');
    },
    disabled: busy || admission.busy,
    returnTo: input,
  });
  const joinTargetChanged = Boolean(
    text.trim() && draft.joinRunId && draft.joinRunId !== going?.runId,
  );
  const confirmNewRequest = joinTargetChanged && (runsListed || ended);
  const heldJoin = joinTargetChanged
    ? tc(confirmNewRequest ? 'joinTargetChanged' : 'joinTargetChecking')
    : null;
  useFileReference({ reference, input, text, write, setPicked, onReferenceUsed });
  const { references, chips, missingChips } = draft;
  // Whether a send of this intent can go now, and why not. Until the run's record is read the
  // send key's target is unknown; only an explicit next request goes meanwhile.
  const offeredTarget = targets.find((item) => item.id === steerTarget);
  const queueTarget = offeredTarget ? steerProjection?.executions[offeredTarget.id] : null;
  const promotion = useSendQueuedNow(
    session,
    mode === 'server' ? (ownActive?.runId ?? null) : null,
    queueTarget &&
      steerProjection?.tasks[queueTarget.taskId]?.activeExecutionId === queueTarget.executionId
      ? queueTarget
      : null,
    () => {
      void invalidate().catch(onChange);
    },
    setNotice,
  );
  const availableFor = (sendIntent: typeof intent, explicitQueue = false) =>
    composerAvailability({
      intent: sendIntent,
      runMode,
      live,
      profiles,
      choice,
      draft,
      // A fixed target that ended holds its instruction; a next request is another send.
      blocked: sendIntent === 'steer' ? blocked : null,
      steerTarget,
      loading: loading && !explicitQueue,
    });
  const { modelBlocked, profile, reasoningBlocked, ...availability } = availableFor(intent);
  const { liveUnavailable, unavailable, heldForNew } = availability;
  const held = [
    ...heldForNew,
    ...(going && worktreeChosen && text.trim() ? (['worktree'] as const) : []),
  ];

  const refusalText = useTranslations('Refusal');
  const startDeps = {
    services,
    session,
    choice,
    tools: draft.tools,
    playbook: playbook.current,
    throughRunId,
    messages: {
      failed,
      settingUp: refusalText('heldSetup'),
    },
    commands,
    pendingStart,
    onStarting: setStarting,
    onTitleChange: projectsChanged,
    invalidate,
    onChange,
    setBusy,
    setError,
  };

  // A refused or lost send is tried again the way it was sent.
  const lastPick = useRef<SendKeyRole>('send');
  /** Send and every explicit shortcut resolve through the same destination table. */
  const send = async (pick: SendKeyRole, readOnly = false) => {
    if (pinning) return;
    const typed = valueCommand(text, slashCommands);
    if (typed && typed.command.id !== GOAL_COMMAND) {
      if (typed.command.disabled) return busy ? undefined : setNotice(typed.command.hint ?? null);
      if (!typed.command.multiline) onText('');
      return void typed.command.run(typed.value);
    }
    setNotice(null);
    const body = text.trim();
    const how = forKey(pick);
    const explicitQueue = pick === 'queue';
    if (joinTargetChanged && (!confirmNewRequest || !explicitQueue)) return;
    if (how.unavailable)
      return setNotice(tc(how.kind === 'interrupt' ? 'interruptUnavailable' : 'targetNone'));
    const typedGoal =
      services.mode === 'server'
        ? parseGoalCommand(body, [...references, ...attachments, ...images])
        : null;
    const goalControl = typedGoal?.kind === 'show' || typedGoal?.kind === 'clear';
    const goal = goalControl || how.intent === 'next' ? typedGoal : null;
    if (typedGoal && !goal) return busy ? undefined : setNotice(tGoal('newRequestOnly'));
    const now = availableFor(how.intent, explicitQueue);
    if (
      !body ||
      busy ||
      admission.busy ||
      settingsSaving.current ||
      (!goalControl && now.unavailable)
    ) {
      if (body && now.modelBlocked) connectModel.current?.focus();
      return;
    }
    const revision = draft.revision();
    const requiresPermission = !goalControl && needsPermission(how.intent);
    if (requiresPermission && (permissionBlocked || waitingPermission.current)) return;
    const wait = requiresPermission && permission.saving ? Symbol() : null;
    if (wait) {
      waitingPermission.current = wait;
      setBusy(true);
    }
    const remembered = requiresPermission ? await permission.remembered() : null;
    if (!mounted.current || currentSession.current !== session.sessionId) return;
    if (wait) {
      if (waitingPermission.current !== wait) return;
      waitingPermission.current = null;
      setBusy(false);
      if (revision !== draft.revision()) return;
    }
    if (remembered === undefined) return;
    // Whether the advisor rides along is not known: the session is read first, or nothing goes.
    if (!goalControl && advisorUnknown && !(await recheckAdvisor())) {
      if (mounted.current) setError(tc('advisor.unconfirmedSend'));
      return;
    }
    onSent?.();
    lastPick.current = how.kind === 'new' ? pick : how.kind;
    setLowered(false);
    if (!goalControl && (readOnly || admits(how.intent))) {
      setBusy(true);
      const ready = readOnly ? await admission.dropCopy() : await admission.admit();
      if (!mounted.current) return;
      setBusy(false);
      if (!ready) return;
      if (readOnly) setWorkPlace('direct');
    }
    const outcome = await sendRequest(
      {
        ...startDeps,
        ownActive,
        runMode,
        setRefusal,
        clearDraft: (sent, keepAttachments, keepImages) =>
          clearSentComposerDraft(session.sessionId, sent, keepAttachments, keepImages),
      },
      {
        body,
        intent: goalControl ? 'next' : how.intent,
        delivery: how.delivery,
        steerTarget,
        references,
        attachments,
        images,
        permissionMode: how.intent === 'queue' ? (remembered ?? undefined) : undefined,
        ...(draft.skill
          ? { invokedSkill: { resourceHash: draft.skill.resourceHash, entry: draft.skill.entry } }
          : {}),
        revision,
      },
    );
    if (!mounted.current) return;
    setLowered(outcome.lowered);
    if (goal?.kind === 'show') {
      if (session.goal) onGoalShown?.();
      else setNotice(tGoal('none'));
    }
    if (outcome.startedRunId) onRunStarted?.(outcome.startedRunId);
  };

  const first = useTranslations('FirstRequest');
  useFirstSend({
    router,
    session,
    folder,
    model: choice,
    playbook: playbook.current,
    profile: profiles?.find((p) => p.profileId === choice.modelProfile),
    permission: permission.mode,
    text,
    attachments,
    ready:
      (!live || profileRead !== null) &&
      (mode === 'browser' || folder.access !== 'unknown' || Boolean(folder.failed)) &&
      (permission.mode !== null || permission.unread),
    blocked: !!(
      busy ||
      going ||
      active ||
      intent !== 'next' ||
      admission.busy ||
      permission.unread ||
      permission.saving ||
      permission.failed ||
      folder.failed ||
      folder.access === 'copy' ||
      (folder.git && workPlace !== 'worktree') ||
      choice.externalAgent ||
      session.advisor ||
      (profileRead === 'failed' && live) ||
      draft.skill ||
      images.length ||
      references.length ||
      text.trimStart().startsWith('/')
    ),
    hold: () => setNotice(first('hold')),
    send: () => {
      if (unavailable) setNotice(first('hold'));
      else void send('send');
    },
  });

  // Browser annotation reads the draft's side (features/browser-annotate.md 계약): its counts
  // against the limits and whether the send key would carry an image now.
  const keyIntent = forKey('send').intent;
  const imagesNow = keyIntent === 'next' || keyIntent === 'queue';
  const tRefusal = useTranslations('Refusal');
  const tBrowser = useTranslations('Browser');
  const tAnnotate = useTranslations('Annotate');
  const tHarness = useTranslations('Harness');
  const notes = useNoteSender({
    services,
    sessionId: session.sessionId,
    projectId: session.projectId,
    sendDeps: () => ({ ...startDeps, ownActive, runMode }),
    how: (role) => forKey(role),
    unavailable: (sendIntent, explicitQueue) =>
      Boolean(availableFor(sendIntent, explicitQueue).unavailable) || admits(sendIntent),
    steerTarget: () => steerTarget,
    advisorConfirmed: async () => !advisorUnknown || (await recheckAdvisor()),
    refusalText: (kind) => tRefusal(kind),
    advisorUnconfirmed: tc('advisor.unconfirmedSend'),
    imageFailed: tc('imageFailed'),
    imageLimit: tBrowser('noteImageLimit'),
  });
  const answers = useAnswerSender({
    sessionId: session.sessionId,
    sendDeps: () => ({ ...startDeps, ownActive, runMode }),
    how: (role) => forKey(role),
    unavailable: (sendIntent, explicitQueue) =>
      Boolean(going || availableFor(sendIntent, explicitQueue).unavailable) || admits(sendIntent),
    steerTarget: () => steerTarget,
    advisorConfirmed: async () => !advisorUnknown || (await recheckAdvisor()),
    refusalText: (kind) => tRefusal(kind),
    advisorUnconfirmed: tc('advisor.unconfirmedSend'),
    unconfirmed: tHarness('answerUnconfirmed'),
  });
  useImperativeHandle(
    resultRef,
    (): ResultActions => ({
      improve: playbook.improve,
      revise: (work, feedback) => {
        if (
          work.sessionId !== session.sessionId ||
          busy ||
          admission.busy ||
          waitingOn ||
          response ||
          draft.attachmentsBusy ||
          draft.imagesBusy
        ) {
          setNotice(tBooks('busyDraft'));
          return 'busyDraft';
        }
        if (
          text ||
          references.length ||
          attachments.length ||
          images.length ||
          draft.skill ||
          draft.playbook !== undefined ||
          draft.tools
        ) {
          setNotice(tBooks('existingDraft'));
          input.current?.focus();
          return 'existingDraft';
        }
        draft.restoreInputs({
          text: tBooks('findingDraft', { feedback }),
          references: [{ kind: 'run', runId: work.currentRunId }],
        });
        const { playbook: book, reviewer } = work.options;
        draft.setPlaybook(
          book ? { ...book, ...(reviewer ? { reviewer } : {}) } : pinned ? null : undefined,
        );
        chooseIntent('queue');
        setRefusal(null);
        setError(null);
        setNotice(null);
        input.current?.focus();
        return { input: input.current };
      },
    }),
  );
  useImperativeHandle(answerRef, () => answers, [answers]);
  const collector = useNoteCollector({
    services,
    sessionId: session.sessionId,
    projectId: session.projectId,
    attachmentsFull: tAnnotate('reason.attachments'),
    imagesFull: tAnnotate('reason.images'),
    imageFailed: tc('imageFailed'),
    imageLimit: tBrowser('noteImageLimit'),
  });
  // Each collected note's marker, by the pick this page remembers it was made from.
  const markers = attachments.flatMap((item) => {
    const n = noteNumber(item);
    const pickId = n === null ? null : collector.pickOf(textAttachmentKey(item));
    return n !== null && pickId ? [{ pickId, n }] : [];
  });
  usePublishComposerAnnotate(
    {
      state: () => ({
        textAttachments: attachments.length,
        images: images.length,
        imagesNow,
        markers,
      }),
      attachScreenshot: async (file) => Boolean(await drop.intake.current?.([file])),
      sendNote: notes.sendNote,
      forgetNote: notes.forgetNote,
      addNote: collector.addNote,
    },
    `${attachments.length}:${images.length}:${imagesNow}:${markers.map((m) => `${m.pickId}=${m.n}`).join(',')}`,
  );

  const backToInput = () => backToInputOf(input);

  const routeStop = useContext(StopCommandContext);
  // A run command the run refused or whose answer was lost: the activity bar's line says so, where
  // it says a refused decision, until the next press. A lost answer goes once the run changes state
  // or ends: whatever it was, the run has moved on. The refusal of a run no longer going is said
  // once, under the input.
  const [commandFailed, setCommandFailed] = useState<{
    runId: string;
    text: string;
    /** A lost answer, and the run's state when it was pressed. */
    lost: boolean;
    status: string | undefined;
  } | null>(null);
  const runDeps = {
    services,
    newId: newCommandId,
    setError,
    onChange,
    onResult: (runId: string, failure: RunCommandFailure | null) => {
      const text = !failure
        ? null
        : failure.kind === 'refused'
          ? tApprovals('refused', { message: failure.message })
          : tActivity('commandUnconfirmed');
      setCommandFailed(
        text && failure
          ? { runId, text, lost: failure.kind === 'unconfirmed', status: going?.status }
          : null,
      );
    },
  };
  // The run moves on, settled as it renders so no frame says what no longer holds: a lost answer
  // goes with the state it was pressed in; the refusal of a run no longer going is said under the
  // input, as another run's is.
  const runGone = commandFailed !== null && going?.runId !== commandFailed.runId;
  if (
    commandFailed &&
    (runGone || (commandFailed.lost && going?.status !== commandFailed.status))
  ) {
    if (runGone && !commandFailed.lost) setError(commandFailed.text);
    setCommandFailed(null);
  }
  const stopAsksFirst = useStopAsks(going?.runId ?? null);
  const stopRun = () => {
    if (!ownActive || ownActive.status === 'cancelling') return;
    if (stopAsksFirst) setConfirmStop(true);
    else void runCommand(runDeps, 'cancel', ownActive.runId);
  };
  const requestStop = () => {
    if (postRun) return void postRun.send('stop');
    if (routeStop?.()) return;
    stopRun();
  };
  // A run command on its way: Stop waits for its receipt, as the run record's controls do.
  const commandSending = useCommandSending(going?.runId ?? null);
  const stopSettled = useSettledAppearance(Boolean(going) && !text.trim());
  const stop: ComposerStop | null = going
    ? {
        label: tActivity('stop'),
        disabled: going.status === 'cancelling' || commandSending || !stopSettled,
        onStop: stopRun,
      }
    : null;
  const queue = useQueuedRequests({
    deps: {
      ...startDeps,
      busy,
      active: Boolean(active || holder),
      settingsSaving,
    },
    runs,
    pending,
    resolvePendingMessage: t('resolvePendingBeforeRetry'),
    onEdit: draft.takeBack,
  });
  const keys = useComposerKeys({ draft, entries: session.entries, write });
  if (lastTrackedText.current !== text) {
    pendingPins.current = shiftPinSpans(lastTrackedText.current, text, pendingPins.current, null);
    lastTrackedText.current = text;
  }
  currentText.current = text;
  const applyText = (value: string, caret: number | null) => {
    pendingPins.current = shiftPinSpans(lastTrackedText.current, value, pendingPins.current, caret);
    lastTrackedText.current = value;
    currentText.current = value;
    keys.resetRecall();
    if (pasteStatus !== 'inline') setPasteStatus(null);
    write(value);
  };
  const onText = (value: string) => applyText(value, input.current?.selectionStart ?? null);

  const runNumber = (runId: string) => runs.findIndex((run) => run.runId === runId) + 1;
  const activeNumber = ownActive ? runNumber(ownActive.runId) : 0;
  const queueDestination =
    activeNumber && offeredTarget
      ? {
          run: t('runNumber', { number: activeNumber }),
          description: tc('destination.steer', { number: activeNumber, name: offeredTarget.label }),
        }
      : undefined;
  const destination =
    heldJoin ??
    (intent === 'steer'
      ? ownActive && !blocked
        ? tc(sendKeys.send === 'interrupt' ? 'destination.interrupt' : 'destination.steer', {
            number: activeNumber,
            name: targetName(steerTarget),
          })
        : tc('destination.steerUnavailable', { name: targetName(steerTarget) })
      : tc(`destination.${intent}`));
  // What Send does now, said where it is pressed (#89); its name stays Send.
  // While no role can take an instruction, why is said on Send, not on the tool line.
  const sendMeaning =
    !draft.skill && noTargetReason({ situation, target: steerTarget || null, loading })
      ? `${tc(`sendAs.${sendKeys.send}`)} · ${tc('targetNone')}`
      : intent === 'steer' && steerTarget
        ? [tc(`sendAs.${sendKeys.send}`), targetName(steerTarget)].join(' · ')
        : tc(`sendAs.${sendKeys.send}`);
  const attachBusy = busy || draft.attachmentsBusy || draft.imagesBusy;
  // Text attachments ride every send; images only a new request.
  const textAttachable = attachments.length < TEXT_ATTACHMENT_MAX_COUNT;
  const addAttachment = draft.addAttachment;
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const fromInlineKey =
      inlinePasteKeyAt.current !== null && performance.now() - inlinePasteKeyAt.current < 1000;
    inlinePasteKeyAt.current = null;
    setPasteStatus(null);
    const pasted = event.clipboardData.getData('text/plain');
    const pastedFiles = [...(event.clipboardData.files ?? [])];
    const richText =
      Boolean(pasted) && [...(event.clipboardData.types ?? [])].includes('text/html');
    if (pastedFiles.length && !richText) {
      event.preventDefault();
      drop.intake.current?.(pastedFiles, true);
      return;
    }
    if (fromInlineKey || pasteStatus === 'inline') return;
    if (!pasted) return;
    const field = event.currentTarget;
    const replaced = field.selectionEnd - field.selectionStart;
    const length = field.value.length - replaced + pasted.replace(/\r\n?/g, '\n').length;
    if (length <= requestTextLimit(keyIntent)) return;
    event.preventDefault();
    if (new TextEncoder().encode(pasted).length > TEXT_ATTACHMENT_MAX_BYTES)
      return setPasteStatus('tooLarge');
    if (!textAttachable) return setPasteStatus('full');
    if (attachBusy) return setPasteStatus('busy');
    try {
      const attachment = createTextAttachment('pasted-text.txt', 'text/plain', pasted);
      if (!addAttachment(attachment)) setPasteStatus('full');
    } catch {
      setPasteStatus('invalid');
    }
  };
  const pinContext = async (item: PinItem, start: number) => {
    const api = services.workspaces;
    if (!api) return;
    const sessionId = session.sessionId;
    const here = () => mounted.current && currentSession.current === sessionId;
    const pinId = ++nextPinId.current;
    const entry: PinSpan = { id: pinId, token: item.token, start };
    pendingPins.current = [...pendingPins.current, entry];
    const currentEntry = () => pendingPins.current.find((span) => span.id === pinId);
    const unpin = () => {
      const span = currentEntry();
      if (!span || span.start < 0 || !isWholePinAt(currentText.current, span.start, item.token))
        return;
      const removed = removePinAt(currentText.current, span.start, item.token);
      span.start = -1;
      applyText(removed.text, removed.caret);
    };
    const clearPending = () => {
      pendingPins.current = pendingPins.current.filter((span) => span.id !== pinId);
    };
    setNotice(null);
    if (draft.attachmentsRef.current.length >= TEXT_ATTACHMENT_MAX_COUNT) {
      unpin();
      clearPending();
      return setNotice(tc('pin.full'));
    }
    setPinning((count) => count + 1);
    try {
      const { attachment } = await api.pinContext(sessionId, item.request);
      const span = currentEntry();
      if (
        !here() ||
        !span ||
        span.start < 0 ||
        !isWholePinAt(currentText.current, span.start, item.token)
      )
        return;
      if (!addAttachment(attachment)) {
        unpin();
        setNotice(tc('pin.full'));
        return;
      }
      if (item.request.kind === 'thread')
        draft.recordPinToken(textAttachmentKey(attachment), item.token);
    } catch (failure) {
      if (!here()) return;
      unpin();
      const code = failure instanceof ApiError ? failure.code : null;
      const request = item.request;
      if (request.kind !== 'thread') {
        const reason = failure instanceof ApiError ? failure.reason : undefined;
        const github =
          code === 'TARGET_NOT_FOUND'
            ? 'missing'
            : code === 'CAPABILITY_DENIED'
              ? GITHUB_PIN_REASONS.find((known) => known === reason)
              : undefined;
        setNotice(
          github
            ? tc(`pin.github.${github}`, {
                number: request.number,
                remote: 'origin',
                command: 'gh auth login',
              })
            : tc('pin.failed'),
        );
        return;
      }
      setNotice(
        tc(
          code === 'CAPABILITY_DENIED'
            ? 'pin.denied'
            : code === 'TARGET_NOT_FOUND'
              ? 'pin.missing'
              : 'pin.failed',
        ),
      );
    } finally {
      clearPending();
      if (mounted.current) setPinning((count) => count - 1);
    }
  };
  const pinTokenOf = (attachment: TextAttachment) => {
    const source = attachment.provenance;
    if (source?.kind === 'pull_request' || source?.kind === 'issue') return `#${source.number}`;
    if (source?.kind === 'thread')
      return (
        draft.pinTokensRef.current[textAttachmentKey(attachment)] ??
        threadPin({ sessionId: source.sessionId, title: attachment.name.replace(/\.md$/, '') })
          .token
      );
    return null;
  };
  const [stashing, setStashing] = useState(false);
  const canStash = Boolean(text.trim() || attachments.length || images.length);
  const stashRefusal = (reason: StashRefusal) =>
    reason === 'full'
      ? tc('stash.full', { max: PROMPT_STASH_MAX_ENTRIES })
      : reason === 'overTotal'
        ? tc('stash.overTotal', { size: `${PROMPT_STASH_MAX_SESSION_BYTES / 1024 / 1024} MiB` })
        : tc(`stash.${reason}`);
  const stillHere = (sessionId: string) => mounted.current && currentSession.current === sessionId;
  const draftShape = () => {
    const current = draft.currentDraft.current.draft;
    return JSON.stringify([current.text, current.attachments, current.images]);
  };
  const mayEmptyAfterStash = (sessionId: string) => {
    if (isComposerDraftChangedElsewhere(sessionId)) {
      setNotice(tc('stash.changedWhileStashing'));
      return false;
    }
    draft.guardStashWrite(() => setNotice(tc('stash.changedAfterStashing')));
    return true;
  };
  const stashText = async (source: string) => {
    const sessionId = session.sessionId;
    const pinned: string[] = [];
    let unpinned = source;
    for (const attachment of draft.attachmentsRef.current) {
      const token = pinTokenOf(attachment);
      if (!token || !hasPin(unpinned, token)) continue;
      pinned.push(token);
      unpinned = removePin(unpinned, token);
    }
    const named = withoutMentions(unpinned, picked);
    const tokens = [...pinned, ...named.tokens];
    if (!named.rest.trim()) return setNotice(tc('stash.empty'));
    if (isComposerDraftChangedElsewhere(sessionId)) return setNotice(tc('stash.changed'));
    const before = draftShape();
    setStashing(true);
    try {
      const result = await services.promptStash.stash(sessionId, {
        text: named.rest,
        textAttachments: [],
        pinTokens: {},
        images: [],
      });
      if (!stillHere(sessionId)) return;
      if (!result.ok) return setNotice(stashRefusal(result.reason));
      if (draftShape() !== before) return;
      const kept = tokens.length ? `${tokens.join(' ')} ` : '';
      if (!mayEmptyAfterStash(sessionId)) return;
      applyText(kept, null);
      setNotice(
        draft.attachmentsRef.current.length || images.length || tokens.length
          ? tc('stash.keptAttachments')
          : null,
      );
      input.current?.focus();
    } finally {
      if (mounted.current) setStashing(false);
    }
  };
  const stashDraft = async () => {
    const sessionId = session.sessionId;
    const named = withoutMentions(text, picked);
    const textAttachments = draft.attachmentsRef.current;
    const held = new Set(textAttachments.map(textAttachmentKey));
    const pinTokens = Object.fromEntries(
      Object.entries(draft.pinTokensRef.current).filter(([key]) => held.has(key)),
    );
    if (!named.rest.trim() && !textAttachments.length && !images.length)
      return setNotice(tc('stash.nothing'));
    if (isComposerDraftChangedElsewhere(sessionId)) return setNotice(tc('stash.changed'));
    const before = draftShape();
    const workspaces = services.workspaces;
    setStashing(true);
    try {
      let blobs: { name: string; sha256: string; blob: Blob }[];
      try {
        blobs = await Promise.all(
          images.map(async (image) => {
            if (!workspaces) throw new Error('Image attachments require the local server.');
            return {
              name: image.name,
              sha256: image.sha256,
              blob: await workspaces.imageBlob(sessionId, image.imageId),
            };
          }),
        );
      } catch {
        if (stillHere(sessionId)) setNotice(tc('stash.unavailable'));
        return;
      }
      const result = await services.promptStash.stash(sessionId, {
        text: named.rest,
        textAttachments,
        pinTokens,
        images: blobs,
      });
      if (!stillHere(sessionId)) return;
      if (!result.ok) return setNotice(stashRefusal(result.reason));
      if (draftShape() !== before) return;
      const kept = named.tokens.length ? `${named.tokens.join(' ')} ` : '';
      if (!mayEmptyAfterStash(sessionId)) return;
      draft.resetAttachments();
      draft.setAttachments([]);
      draft.setImages([]);
      applyText(kept, null);
      setNotice(named.tokens.length ? tc('stash.keptReferences') : null);
      input.current?.focus();
    } finally {
      if (mounted.current) setStashing(false);
    }
  };
  const restoreStashed = async (entry: StashEntry) => {
    const sessionId = session.sessionId;
    setStashing(true);
    try {
      const result = await services.promptStash.restore(sessionId, entry.id, {
        current: () => {
          const current = draft.currentDraft.current.draft;
          return {
            sessionId: currentSession.current,
            revision: composerDraftRevision(sessionId),
            text: current.text,
            attachments: current.attachments ?? [],
            images: current.images ?? [],
            pinTokens: current.pinTokens ?? {},
          };
        },
        upload: async (image) => {
          if (!services.workspaces) throw new Error('Image attachments require the local server.');
          return services.workspaces.uploadImage(sessionId, image.name, image.blob);
        },
        commit: (merged) => {
          if (!stillHere(sessionId)) return 'failed';
          const stored = storeComposerDraft(sessionId, {
            ...draft.currentDraft.current.draft,
            ...merged,
          });
          if (stored !== 'stored') return stored === 'changed' ? 'changed' : 'failed';
          draft.applyRestored(merged);
          return 'committed';
        },
      });
      if (!stillHere(sessionId)) return;
      setNotice(
        result.ok
          ? result.expired
            ? tc('stash.restoredExpired', { count: result.expired })
            : null
          : result.reason === 'attachments'
            ? tc('stash.restoreAttachments', { max: TEXT_ATTACHMENT_MAX_COUNT })
            : result.reason === 'images'
              ? tc('stash.restoreImages', { max: IMAGE_MAX_COUNT })
              : result.reason === 'changed'
                ? tc('stash.restoreChanged')
                : tc('stash.restoreFailed'),
      );
      input.current?.focus();
    } finally {
      if (mounted.current) setStashing(false);
    }
  };
  const stashEntries = usePromptStash(services.promptStash, session.sessionId);
  const [stashRequest, setStashRequest] = useState(0);
  const stashByKey = () => {
    if (busy || stashing) return;
    if (canStash) {
      void stashDraft();
      return;
    }
    const sessionId = session.sessionId;
    const before = draftShape();
    setStashing(true);
    void services.promptStash.refresh(sessionId).then((current) => {
      if (mounted.current) setStashing(false);
      if (!stillHere(sessionId) || draftShape() !== before) return;
      const [only, ...more] = current;
      if (only && !more.length) void restoreStashed(only);
      else if (only) {
        void services.promptStash.pruneExpired(sessionId);
        setStashRequest((count) => count + 1);
      }
    });
  };
  const aside = useAside({
    sessionId: session.sessionId,
    modelProfile: choice.modelProfile,
    mode: runMode,
    runNumber: (runId) => {
      const index = runs.findIndex((run) => run.runId === runId);
      return index < 0 ? null : index + 1;
    },
  });
  releaseAside.current = aside.release;
  const contextCommands: AppCommand[] = [
    {
      id: 'composer:aside',
      title: tc('aside.command'),
      group: tc('groupRequest'),
      slash: 'aside',
      icon: CircleHelp,
      keywords: ['aside', 'btw', '곁질문', '질문'],
      takesValue: true,
      multiline: true,
      disabled: !aside.available,
      hint: tc('aside.unavailable'),
      run: (value) => {
        void aside.open(value);
        onText('');
      },
    },
    {
      id: 'composer:stash',
      title: tc('stash.command'),
      group: tc('groupRequest'),
      slash: 'stash',
      icon: Archive,
      keywords: ['stash', '보관'],
      takesValue: true,
      multiline: true,
      disabled: !text.trim() || busy || stashing,
      hint: tc('stash.empty'),
      run: (value) => void stashText(value ?? ''),
    },
    ...(services.mode === 'server'
      ? [
          {
            id: GOAL_COMMAND,
            title: tGoal('command'),
            group: tc('groupRequest'),
            slash: 'goal',
            icon: Target,
            keywords: ['goal', '목표'],
            takesValue: true,
            multiline: true,
            run: (value?: string) => onText(value ? `/goal ${value}` : '/goal '),
          },
        ]
      : []),
  ];
  useRegisterCommands('composer-context', contextCommands);
  useRegisterCommands(
    'composer',
    composerCommands({
      tc,
      tr,
      tStatus,
      // `/next` while nothing runs is a new request, as every key is then.
      available: { ...menuSends(situation), queue: true },
      ownActive,
      postRun,
      chooseIntent,
      focus: () => input.current?.focus(),
      run: (type) =>
        postRun ? void postRun.send(type) : void runCommand(runDeps, type, ownActive?.runId),
      compact: () => void compactContext({ ...runDeps, ownActive, tStatus }),
      autocompaction: (value) =>
        void autoCompaction(
          {
            models: services.models,
            modelProfile: choice.modelProfile,
            tc,
            sourceName: tContext,
            setError,
            setNotice,
          },
          value,
        ),
      requestStop,
      playbooks: playbook.commands,
      openModels: () => setModelsOpen(true),
    }),
  );
  const slashCommands = useRegisteredCommands();
  const requestTools = {
    projectId: session.projectId,
    harnesses: services.harnesses,
    intent,
    browserMode: services.mode === 'browser',
    externalAgents: services.mode === 'server',
    choice,
    profiles,
    busy,
    modelOpen: autoModelOpen,
    onModelOpenChange: setAutoModelOpen,
    onChoiceChange: (value: ModelChoice) => void updateChoice(value),
    permission,
    grantCount: grants.grants?.length ?? 0,
    onPermissionOpen: grants.load,
    ...(services.mode === 'browser'
      ? {}
      : {
          onOpenGrants: (from: HTMLElement | null) => {
            grantsFrom.current = from;
            setGrantsOpen(true);
          },
        }),
  };
  const queuedOptions = intent === 'queue' && situation !== 'idle' && !blocked && !loading;
  const pinnedOptions = permission.chosen;
  const showOptions = pinnedOptions || queueOptionsOpen || autoModelOpen;
  const setup = loading ? null : (
    <>
      <RequestTools {...requestTools} />
      {runMode === 'live' &&
      services.workspaces?.compareLaunch &&
      (intent === 'next' || intent === 'queue') ? (
        <CompareLaunch
          sessionId={session.sessionId}
          prompt={text.trim()}
          playbook={playbook.current}
          snapshot={playbook.snapshot}
          loadingPlaybook={playbook.loading}
          references={[...references, ...attachments, ...images]}
          unresolved={missingChips.length > 0}
          profiles={profiles}
          preferred={choice.modelProfile}
          permissionMode={permission.chosen ? (permission.mode ?? undefined) : undefined}
          disabled={attachBusy || permission.saving || permissionBlocked}
        />
      ) : null}
    </>
  );
  // The send target adapter: the join target, and what each key sends to it.
  const joinTarget: SendTarget = {
    badge: heldJoin ? null : (
      <TargetChip
        kind={sendKeys.send}
        situation={situation}
        target={steerTarget || null}
        targets={targets}
        name={targetName(steerTarget)}
        loading={loading}
        disabled={busy}
        onChoose={chooseTarget}
        onClose={backToInput}
      />
    ),
    meaning: heldJoin ?? sendMeaning,
    menu: heldJoin ? null : (
      <SendMenu
        situation={situation}
        keys={sendKeys}
        loading={loading}
        sendKey={prefs.sendKey}
        disabled={busy}
        onChoose={(choice) => {
          setNotice(null);
          chooseIntent(choice);
        }}
        onClose={backToInput}
      />
    ),
    sendDisabled:
      busy ||
      (needsPermission(keyIntent) && permissionBlocked && !valueCommand(text, slashCommands)) ||
      pinning > 0 ||
      !text.trim() ||
      ((joinTargetChanged || selectionUnavailable || unavailable) &&
        !valueCommand(text, slashCommands)),
    send: (role) => void send(role),
  };
  const activity = (
    <ComposerActivity
      sessionId={session.sessionId}
      ownActive={going}
      target={going && !heldJoin ? steerTarget || null : null}
      targets={targets}
      onJoin={(id) => {
        chooseTarget(id);
        input.current?.focus();
      }}
      stop={stop}
      response={response}
      runNumber={runNumber}
      onPause={() => void runCommand(runDeps, 'pause', ownActive?.runId)}
      onResume={() => void runCommand(runDeps, 'resume', ownActive?.runId)}
      onViewRun={onViewRun}
      {...(revealRun ? { revealRun } : {})}
      notice={commandFailed?.text ?? null}
      line={going ? null : admission.line}
      unsent={session.entries.length === 0 && runs.length === 0}
      request={
        ownActive
          ? session.entries.find((entry) => entry.runId === ownActive.runId)?.text.slice(0, 80)
          : undefined
      }
    />
  );
  const compose = (
    <ComposerCard
      label={t('requestLabel')}
      placeholder={tc('placeholder')}
      describedBy={destinationId}
      inputRef={input}
      text={text}
      onText={onText}
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.keyCode !== 229 && isStashChord(event)) {
          event.preventDefault();
          if (!event.repeat) stashByKey();
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v')
          inlinePasteKeyAt.current = performance.now();
        else inlinePasteKeyAt.current = null;
        keys.onKeyDown(event);
      }}
      onPaste={onPaste}
      dropping={drop.dragging}
      {...(outerDrop ? {} : { dropHandlers: ownDrop.handlers })}
      sendKey={prefs.sendKey}
      sendLabel={t('send')}
      target={joinTarget}
      menus={{
        commands: slashCommands,
        searchMentions,
        sources,
        onSkill: draft.setSkill,
        onMention: (item) => {
          const selected = selectMention(item, picked);
          setPicked((list) =>
            list.some((existing) => existing.id === selected.id) ? list : [...list, selected],
          );
          return selected;
        },
        ...(mode === 'server'
          ? { onPin: (item: PinItem, start: number) => void pinContext(item, start) }
          : {}),
      }}
      notices={
        <>
          {permission.saving ? (
            <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
              <span role="status">
                {tc(waitingPermission.current ? 'permissionMode.waiting' : 'permissionMode.saving')}
              </span>
              {waitingPermission.current ? (
                <Button
                  variant="tertiary"
                  onClick={() => {
                    waitingPermission.current = null;
                    setBusy(false);
                    input.current?.focus();
                  }}
                >
                  {tc('permissionMode.cancelSend')}
                </Button>
              ) : null}
            </div>
          ) : permission.failed || (permission.unread && needsPermission(keyIntent)) ? (
            <div className="flex flex-wrap items-center gap-2 text-caption">
              <span role="alert" className="text-destructive">
                {tc(permission.failed ? 'permissionMode.saveFailed' : 'permissionMode.unread')}
              </span>
              {permission.unread ? (
                <Button variant="tertiary" onClick={() => void permission.reload()}>
                  {tc('permissionMode.reload')}
                </Button>
              ) : (
                <Button variant="tertiary" onClick={permission.retry}>
                  {t('retry')}
                </Button>
              )}
              {permission.failed ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    permission.dismissFailure();
                    input.current?.focus();
                  }}
                >
                  {t('cancel')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {queuedOptions ? (
            <fieldset
              id={queueOptionsId}
              aria-label={tc('queueOptions')}
              className={
                showOptions ? 'flex min-w-0 flex-wrap items-center gap-1.5 pb-1' : 'hidden'
              }
            >
              {setup}
            </fieldset>
          ) : null}
          {pasteStatus ? (
            <p role="status" className="text-caption text-muted-foreground">
              {tc(`paste.${pasteStatus}`)}
            </p>
          ) : null}
          {admission.failure ? (
            <AdmissionFailed
              failure={admission.failure}
              disabled={busy}
              onOutput={admission.openOutput}
              onRetry={workPlace === 'direct' ? prepareCopy : () => void send(lastPick.current)}
              onReadOnly={() => void send(lastPick.current, true)}
            />
          ) : null}
          {confirmNewRequest ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
              <p role="status" className="m-0 text-muted-foreground">
                {tc('joinTargetChanged')}
              </p>
              <Button
                variant="tertiary"
                disabled={busy || Boolean(availableFor(forKey('queue').intent, true).unavailable)}
                onClick={() => void send('queue')}
              >
                {response?.kind === 'recover' ? tHarness('sendRecoveryDraft') : tc('sendJoinAsNew')}
              </Button>
            </div>
          ) : null}
          {!heldJoin && !loading && !blocked && selectionUnavailable ? (
            <p role="status" className="text-caption text-warning">
              {tc(sendKeys.send === 'interrupt' ? 'interruptUnavailable' : 'targetNone')}
            </p>
          ) : null}
          {intent !== 'steer' ? playbook.chip : null}
          {intent !== 'steer' ? tools.chip : null}
          {hasGoal && intent === 'next' ? (
            <span className="text-caption text-muted-foreground">
              {tBooks('limit', { count: playbook.limit })}
            </span>
          ) : null}
          <ComposerNotices
            sessionId={session.sessionId}
            intent={intent}
            blocked={blocked}
            onChooseIntent={(value) => {
              chooseIntent(value);
              input.current?.focus();
            }}
            blockedModel={modelBlocked ? (profile?.label ?? choice.modelProfile) : null}
            connectRef={connectModel}
            refusal={refusal}
            prepareActions={
              refusal?.field ? (
                <>
                  {refusal.field === 'checkIds' && refusal.code === 'REPOSITORY_TRUST_REQUIRED' ? (
                    <ReviewSetup
                      sessionId={session.sessionId}
                      projectId={session.projectId}
                      setup={null}
                      setupCommand={null}
                      configShown
                      onChanged={onChange}
                      onTrusted={() => setRefusal(null)}
                    />
                  ) : refusal.field === 'checkIds' &&
                    folder.access === 'direct' &&
                    folder.git &&
                    !admission.failure ? (
                    <Button
                      variant="secondary"
                      disabled={busy || admission.busy}
                      onClick={prepareCopy}
                    >
                      {tBooks('makeCopy')}
                    </Button>
                  ) : null}
                  {refusal.field === 'checkIds' && playbook.skipChecks ? (
                    <Button
                      variant="secondary"
                      disabled={busy || admission.busy}
                      onClick={playbook.skipChecks}
                    >
                      {tBooks('skipChecks')}
                    </Button>
                  ) : null}
                  {refusal.field === 'mcpTools' || refusal.field === 'harness' ? (
                    <Button
                      variant="secondary"
                      disabled={busy || admission.busy}
                      onClick={tools.open}
                    >
                      {tools.title}
                    </Button>
                  ) : null}
                  {playbook.current &&
                  [
                    'reviewer',
                    'checkIds',
                    'parallelInvestigation',
                    'playbook',
                    'skills',
                    'harness',
                  ].includes(refusal.field) ? (
                    <Button variant="tertiary" disabled={busy} onClick={playbook.edit}>
                      {tBooks('editSelection')}
                    </Button>
                  ) : null}
                </>
              ) : null
            }
            onRetry={() => void send(lastPick.current)}
            onAdvisor={openAdvisorControl}
            missingChipCount={missingChips.length}
            chips={chips}
            missing={missing}
            onRemoveChip={(item) => {
              write(removeMention(text, item, chips));
              setPicked((list) => list.filter((x) => x.id !== item.id));
            }}
            draft={draft}
            imageFiles={imageFiles}
            textFiles={textFiles}
            intake={drop.intake}
            dropping={drop.dragging}
            busy={busy}
            destinationId={destinationId}
            destination={destination}
          />
        </>
      }
      attach={
        <>
          <AttachMenu
            onPlaybook={playbook.open}
            onRequestTools={mode === 'server' ? tools.open : undefined}
            playbookDisabled={busy || admission.busy}
            onAddReference={() => insertMentionTrigger(input.current, text, write)}
            onStash={() => void stashDraft()}
            stashDisabled={busy || stashing || !canStash}
            serverMode={mode === 'server'}
            imagesDisabled={attachBusy || images.length >= IMAGE_MAX_COUNT}
            textDisabled={attachBusy || !textAttachable}
            onAttachImages={() => imageFiles.current?.click()}
            onAttachText={() => textFiles.current?.click()}
            onPasteInline={() => {
              setPasteStatus('inline');
              backToInput();
            }}
            onAttachMaterials={() => setMaterialsOpen(true)}
          />
          <PromptStash
            sessionId={session.sessionId}
            canStash={canStash}
            disabled={busy || stashing}
            openRequest={stashRequest}
            onStash={() => void stashDraft()}
            onRestore={(entry) => void restoreStashed(entry)}
          />
        </>
      }
      beforeTarget={
        <WorkFolderEntry
          folder={folder}
          place={going ? 'direct' : workPlace}
          placeDisabled={busy || Boolean(going)}
          baseChoice={{
            projectId: session.projectId,
            ref: admission.baseRef,
            onChange: admission.chooseBase,
          }}
          onPlace={(value) => {
            setWorkPlace(value);
            admission.clear();
          }}
          onAction={onFolderAction}
          onWorkFolder={onWorkFolder}
        />
      }
      afterTarget={
        <>
          <OverviewAccess withoutRun />
          {/* A session setting for the next requests: it stays in view while a run goes. */}
          <AdvisorControl
            value={advisor}
            unknown={advisorUnknown}
            onRecheck={() => void recheckAdvisor()}
            defaultModel={choice.modelProfile}
            profiles={profiles}
            saving={advisorSaving}
            disabled={busy && !advisorSaving}
            problem={advisorProblem}
            onChange={async (next) => {
              if (await updateAdvisor(next))
                setRefusal((current) => (current?.field === 'advisor' ? null : current));
            }}
          />
        </>
      }
      settings={
        queuedOptions ? (
          pinnedOptions ? null : (
            <Tooltip content={tc('queueOptions')}>
              <Button
                variant="ghost"
                size="icon-compact"
                aria-label={tc('queueOptions')}
                aria-expanded={showOptions}
                aria-controls={queueOptionsId}
                onClick={() => setQueueOptionsOpen(!showOptions)}
              >
                <Settings />
              </Button>
            </Tooltip>
          )
        ) : (
          setup
        )
      }
      above={
        <>
          <AsideCard
            aside={aside}
            modelLabel={profile?.label ?? choice.modelProfile}
            inputRef={input}
            onCite={addAttachment}
          />
          <div
            data-slot="composer-notes"
            className="flex min-w-0 flex-nowrap items-center gap-1 px-1.5 empty:hidden"
          >
            <ComposerHeader starting={starting} onCancelStart={cancelStart} />
            {held.length ? (
              <span role="status" className="min-w-0 truncate px-2 text-caption text-warning">
                {tc('heldForNew', {
                  items: format.list(held.map((item) => tc(`held.${item}`))),
                })}
              </span>
            ) : null}
          </div>
          {admission.output}
          <PreRun session={session} runMode={runMode} intent={intent} />
          <ComposerQueue
            queued={queued}
            autoStart={autoStart}
            // Auto start is the server's; the browser demo has none, so it has no such setting.
            autoStartShown={services.mode !== 'browser'}
            onAutoStartChange={(value) => void updateAutoStart(value)}
            running={Boolean(active || holder)}
            startDisabled={busy}
            promotion={{ ...promotion, destination: queueDestination }}
            onStart={(entry) => void queue.start(entry)}
            onEdit={(entry) => void queue.edit(entry)}
            onRemove={(entry) => void queue.remove(entry)}
          />
        </>
      }
      pending={admission.busy || waitingPermission.current !== null}
    />
  );
  return (
    <ComposerSurface.Shell>
      {activity}
      {compose}
      {playbook.dialog}
      {tools.dialog}
      <ComposerStatus
        runs={runs}
        liveUnavailable={liveUnavailable}
        reasoningBlocked={reasoningBlocked}
        error={error}
        notice={notice}
      />
      {lowered ? (
        <p role="status" className="sr-only">
          {tc('lowered')}
        </p>
      ) : null}
      <MaterialsDialog
        open={materialsOpen}
        onOpenChange={setMaterialsOpen}
        epoch={draft.attachmentEpoch}
        projectId={session.projectId}
        value={attachments}
        onChange={setAttachments}
        onBusyChange={draft.setAttachmentsBusy}
        disabled={busy}
      />
      <ModelsDialog
        open={modelsOpen}
        onOpenChange={setModelsOpen}
        runMode={runMode}
        model={profile?.label ?? choice.modelProfile}
        serverMode={mode === 'server'}
      />
      <ConversationGrantsDialog
        open={grantsOpen}
        onOpenChange={setGrantsOpen}
        returnTo={grantsFrom}
        store={grants}
        runNumber={runNumber}
      />
      <StopRunDialog
        open={confirmStop && !conversationInoperable}
        onOpenChange={setConfirmStop}
        onConfirm={() => {
          if (ownActive) void runCommand(runDeps, 'cancel', ownActive.runId);
        }}
      />
    </ComposerSurface.Shell>
  );
}

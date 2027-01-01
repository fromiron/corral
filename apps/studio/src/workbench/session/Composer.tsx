import { ApiError, parseGoalCommand } from '@corral/client';
import {
  ASSISTANT_PROJECT_ID,
  type ConversationBranchDraft,
  type GitHubPinDeniedReason,
  IMAGE_MAX_COUNT,
  type ModelChoice,
  TERMINAL_RUN_STATUSES,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import {
  effectiveContinuationLimit,
  type RunSummary,
  requestMode,
  type SessionEntry,
  type SessionIntent,
  type WorkSession,
} from '@corral/core';
import { useCancelConfirmation } from '@corral/react';
import { type AnswerAsRequest, Button, Select } from '@corral/react/components';
import { Archive, CircleHelp, ListChecks, ListEnd, Repeat2, Target } from '@corral/react/icons';
import { useRouter } from '@tanstack/react-router';
import {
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
import { useStore } from 'zustand';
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
import { useComposerDrop } from '../fileDrop.ts';
import { useFirstSend } from '../firstRequest.ts';
import { choiceUnread, modelReadProblem } from '../implicitChoice.ts';
import { ModelReadNotice } from '../ModelReadNotice.tsx';
import { sessionRunMode } from '../modelChoice.ts';
import { StopCommandContext } from '../panel/conversationStop.ts';
import { usePreferences } from '../preferences.ts';
import {
  PROMPT_STASH_MAX_ENTRIES,
  PROMPT_STASH_MAX_SESSION_BYTES,
  type StashEntry,
  type StashRefusal,
  usePromptStash,
} from '../promptStash.ts';
import { usePromptSuggestion } from '../promptSuggestion.ts';
import { ReviewSetup } from '../ReviewSetup.tsx';
import {
  clearSentComposerDraft,
  composerDraftRevision,
  composerDraftStamp,
  hasComposerDraftHistory,
  isComposerDraftChangedElsewhere,
  readComposerDraft,
  storeComposerDraft,
} from '../sessionDraft.ts';
import { useMentionSearch } from '../useMentionSearch.ts';
import { useModelProfiles } from '../useModels.ts';
import { type FolderState, UNKNOWN_FOLDER } from '../WorkFolderNotice.tsx';
import { RunningChanges } from '../widgets/ChatWidgets.tsx';
import { OverviewAccess } from '../widgets/OverviewWidgets.tsx';
import { ComposerActivity } from './ComposerActivity.tsx';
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
  RequestModel,
  RequestPermission,
  startsRun,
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
import { PromptStash } from './composer/PromptStash.tsx';
import { useQueuedRequests } from './composer/queue.ts';
import { useRequestTools } from './composer/RequestTools.tsx';
import { useReturnCompaction } from './composer/ReturnCompaction.tsx';
import { useSendAdvice, useToolAdvice } from './composer/SendAdvice.tsx';
import {
  type CommandSlot,
  type ComposerSend,
  cancelPendingStart,
  newCommandId,
  sendRequest,
} from './composer/send.ts';
import { useComposerDraft, useFileReference } from './composer/useComposerDraft.ts';
import { useComposerPaste } from './composer/useComposerPaste.tsx';
import { useComposerIntent } from './composer/useIntent.ts';
import { useMainReceiver } from './composer/useRunState.ts';
import { useSendQueuedNow } from './composer/useSendQueuedNow.ts';
import { useSessionSettings } from './composer/useSessionSettings.ts';
import { useSubmission } from './composer/useSubmission.ts';
import { type OnSent, useSendPreview } from './OutgoingMessage.tsx';
import { useTrayStore } from './pendingTrayState.ts';
import { useCommandSending, useStopAsks } from './useActivity.ts';
import { pendingWork, type ResultActions, type WorkResponse } from './WorkResponse.tsx';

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
  reference,
  onReferenceUsed,
  conversationInoperable = false,
  onWorkFolder,
  folder = UNKNOWN_FOLDER,
  onFolderAction,
  answerRef,
  resultRef,
  work: postRun = null,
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
  onSent?: OnSent;
  onGoalShown?: () => void;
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
  work?: WorkResponse | null;
}) {
  useShortcutBindings();
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const ta = useTranslations('Assistant');
  const tGoal = useTranslations('Goal');
  const format = useFormatter();
  const destinationId = useId();
  const tr = useTranslations('RunCommands');
  const tStatus = useTranslations('RunStatus');
  const tContext = useTranslations('ProfileContext');
  const tActivity = useTranslations('Activity');
  const tApprovals = useTranslations('Approvals');
  const services = useServices();
  const { mode, live } = services;
  const withAssistant = session.projectId === ASSISTANT_PROJECT_ID;
  const prefs = usePreferences();
  const router = useRouter();
  const invalidate = () => router.invalidate();
  // UX-02: the draft comes back with its intent, target and exact references.
  const [seenBranch, setSeenBranch] = useState<string | null>(null);
  const [restored] = useState(() => readComposerDraft(session.sessionId));
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const textFiles = useRef<HTMLInputElement>(null);
  const { drop, dropProps } = useComposerDrop();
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
  const [localBusy, setBusy] = useState(false);
  const {
    busy: submitting,
    store: commandStore,
    remember,
    pending,
    sending,
    pendingStart,
    setSending,
    acceptedRunId,
    setAcceptedRun,
    edited,
    recoveredEdit,
    editError,
    rememberEdit,
    stageEdit,
    consumeEdit,
    starting,
    setStarting,
    confirmingMessage,
    refusal,
    setRefusal,
    notice,
    noticeRunId,
    setNotice,
    error,
    setError,
    clearFeedback,
  } = useSubmission(session, services);
  const showRefusalNotice = (message: string) => setNotice({ refusal: message });
  const busy = localBusy || submitting;
  const recovering = Boolean(refusal?.network || refusal?.withdrawal);
  const clearRefusal = () =>
    setRefusal((current) => (current?.network || current?.withdrawal ? current : null));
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
  const [sentRevision, setSentRevision] = useState<number | null>(null);
  const cancelStart = useCallback(
    () => cancelPendingStart(services, session.sessionId, pendingStart.current, newCommandId),
    [services, session.sessionId, pendingStart],
  );
  useEffect(
    () => () => {
      clearFeedback();
      if (!pendingStart.current?.queueEntry) cancelStart();
    },
    [cancelStart, pendingStart, clearFeedback],
  );
  const [queueOptionsOpen, setQueueOptionsOpen] = useState(false);
  const queueOptionsId = useId();
  const [autoModelOpen, setAutoModelOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);
  const profileRead = useModelProfiles(true);
  const profiles = profileRead === 'failed' ? null : profileRead;
  const failed = (message: string) => t('failed', { message });
  const {
    choice,
    explicitChoice,
    implicitChoice,
    updateChoice,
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
  const commands: CommandSlot = {
    sessionId: session.sessionId,
    pending,
    store: commandStore,
    newId: newCommandId,
    sending,
  };
  // An interrupt the runtime could not deliver was read at the next request instead.
  const [lowered, setLowered] = useState(false);

  const {
    receiver: offeredTarget,
    ready,
    ended,
    projection: steerProjection,
  } = useMainReceiver(ownActive);
  // Once the run's own record says it ended, the composer is idle at once, before the run list
  // says so: a send is a new request that carries the conversation through that run.
  const going = ended ? null : ownActive;
  const holder = runs.findLast(pendingWork);
  const waitingOn = holder ?? (ended && active?.runId === ownActive?.runId ? null : active);
  const openCompare = useRef<() => void>(null);
  const tray = useTrayStore();
  const recovers = useStore(tray, (state) => state.recover !== null);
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
    clearRefusal();
  };
  const draft = useComposerDraft({
    session,
    runs,
    restored,
    pendingCommandId: pending.current?.commandId,
    protectDraft: submitting || !!edited,
    branchDraft,
    busy,
    input,
    onEditRequest: clearRefusal,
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
  const { text, attachments, setAttachments, takeBack } = draft;
  const { preview, onEdit, visibleText } = useSendPreview(
    session.sessionId,
    text,
    draft.draftRevision,
    onSent,
  );
  useEffect(() => {
    if (recoveredEdit) return stageEdit(recoveredEdit);
    if (edited && (editError || !consumeEdit(edited, takeBack))) return;
    if (
      input.current?.closest('[inert]') ||
      document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')
    )
      return;
    if (edited || session.entries.length === 0) input.current?.focus();
  }, [edited, recoveredEdit, stageEdit, editError, consumeEdit, takeBack, session.entries.length]);
  const { images, picked, setPicked, missing } = draft;
  const unlistedRunId =
    acceptedRunId && !runs.some((run) => run.runId === acceptedRunId) ? acceptedRunId : null;
  const {
    changed: joinTargetChanged,
    chooseQueue,
    loading,
    intent,
    forKey,
    selectionUnavailable,
    steerTarget,
    write,
  } = useComposerIntent({
    followUp: prefs.followUp,
    receiver: going ? offeredTarget : null,
    draft,
    ready: Boolean(going && ready),
    runId: going?.runId ?? unlistedRunId,
    active: waitingOn,
  });
  const feedbackText = useTranslations('FeedbackDraft');
  const hasGoal =
    mode === 'server' &&
    parseGoalCommand(text, [...draft.references, ...attachments, ...images])?.kind === 'set';
  const tools = useRequestTools({
    external: Boolean(choice.externalAgent),
    sessionId: session.sessionId,
    projectId: session.projectId,
    value: draft.tools,
    apply: (value) => {
      draft.setTools(value);
      clearRefusal();
      setError(null);
      if (value && intent === 'steer') chooseQueue();
    },
    disabled: busy || admission.busy,
    returnTo: input,
  });
  const confirmNewRequest = joinTargetChanged && (runsListed || ended);
  const heldJoin = joinTargetChanged
    ? tc(confirmNewRequest ? 'joinTargetChanged' : 'joinTargetChecking')
    : null;
  useFileReference({ reference, input, text, write, setPicked, onReferenceUsed });
  const { references, chips, missingChips } = draft;
  // Whether a send of this intent can go now, and why not. Until the run's record is read the
  // send key's target is unknown; only an explicit next request goes meanwhile.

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
  const modelReads = {
    live: runMode === 'live',
    explicit: explicitChoice,
    implicit: implicitChoice,
    profileRead,
  };
  const unreadChoice = choiceUnread(modelReads);
  const readProblem = startsRun(intent) ? modelReadProblem(modelReads) : null;
  const availableFor = (sendIntent: typeof intent, explicitQueue = false) =>
    composerAvailability({
      intent: sendIntent,
      runMode,
      live,
      profiles,
      choice,
      advisor: withAssistant || advisorUnknown ? null : advisor,
      choiceUnread: unreadChoice,
      draft,
      steerTarget,
      loading: loading && !explicitQueue,
    });
  const { modelBlocked, profile, reasoningBlocked, ...availability } = availableFor(intent);
  const { liveUnavailable, unavailable, heldForNew } = availability;
  const modelLabel =
    runMode === 'mock' && !session.choice && !profiles?.length && !choice.externalAgent
      ? tc('modelPicker.demo')
      : (profile?.label ?? choice.modelProfile);
  const held = [
    ...heldForNew,
    ...(going && worktreeChosen && text.trim() ? (['worktree'] as const) : []),
  ];

  const piConversation = runMode === 'live' && !withAssistant && !choice.externalAgent;
  const returnCompaction = useReturnCompaction(
    session.sessionId,
    throughRunId,
    piConversation && !going && !holder && intent === 'next',
  );
  const toolAdvice = useToolAdvice(
    session.sessionId,
    unlistedRunId ?? going?.runId ?? throughRunId,
    piConversation && startsRun(intent) && !unreadChoice && !draft.tools && visibleText.trim()
      ? profile
      : undefined,
  );

  const refusalText = useTranslations('Refusal');
  const startDeps = {
    services,
    session,
    choice,
    tools: draft.tools,
    throughRunId,
    messages: {
      failed,
      settingUp: refusalText('heldSetup'),
      refreshFailed: t('refreshFailed'),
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

  const submit = async (submission: ComposerSend, checking = false, commandId?: string) => {
    const { input, settings, withdrawal } = submission;
    const checkOnly = () =>
      checking &&
      !withdrawal &&
      (input.revision !== composerDraftRevision(session.sessionId) ||
        isComposerDraftChangedElsewhere(session.sessionId));
    let volatile = checking && !!refusal?.volatile;
    let steerCommandId = input.intent === 'steer' ? pending.current?.commandId : undefined;
    setLowered(false);
    const outcome = await sendRequest(
      {
        ...startDeps,
        ...settings,
        checkOnly,
        commands: {
          ...commands,
          newId: commandId ? () => commandId : commands.newId,
          remember: (command, withdrawal) => {
            if (input.intent === 'steer') {
              steerCommandId = command.commandId;
              input.revision = draft.bindSteering(command.commandId, input.revision);
              submission.stamp = composerDraftStamp(session.sessionId, input.revision);
            }
            volatile =
              remember(command, withdrawal ? { ...submission, withdrawal } : submission) === false;
          },
        },
        runMode,
        onStarted: setAcceptedRun,
        setBusy: (value) => setSending(value, value && input.intent === 'steer'),
        setRefusal: (failure) => {
          if (failure?.network && pending.current) pending.current.retry = submission;
          setRefusal(failure?.network && volatile ? { ...failure, volatile } : failure);
        },
        clearDraft: (sent, keepAttachments, keepForNext) => {
          if (
            !keepForNext &&
            !settings.tools &&
            settings.choice.modelProfile === choice.modelProfile
          )
            toolAdvice?.accept();
          if (settings.ownActive && draft.revision() === sent) setSentRevision(sent);
          clearSentComposerDraft(
            session.sessionId,
            sent,
            keepAttachments,
            keepForNext,
            steerCommandId
              ? { commandId: steerCommandId, attachments: input.attachments }
              : undefined,
          );
        },
      },
      input,
    );
    if (outcome.unconfirmedWithdrawal && pending.current) {
      pending.current.retry = { ...submission, withdrawal: outcome.unconfirmedWithdrawal };
      setRefusal({ message: '', withdrawal: true, volatile });
    }
    if (checking && !withdrawal && !pending.current) {
      if (outcome.sent) setNotice(t('requestConfirmed'));
      else if (checkOnly()) setNotice(first('hold'));
    }
    if (outcome.queueCancellation) {
      setNotice(
        t(
          outcome.queueCancellation === 'started'
            ? 'queueAlreadyStarted'
            : outcome.queueCancellation === 'rejected'
              ? 'queueCancelRejected'
              : 'queueCancelled',
        ),
        outcome.startedRunId,
      );
    }
    if (mounted.current && outcome.sent && outcome.goalLookup) {
      if (outcome.goalLookup === 'present') onGoalShown?.();
      else setNotice(tGoal('none'));
    }
    if (mounted.current) setLowered(outcome.lowered);
    return outcome.sent;
  };

  const lastPick = useRef<SendKeyRole>('send');
  /** Send and every explicit shortcut resolve through the same destination table. */
  const send = async (pick: SendKeyRole, action?: 'readOnly' | 'retry' | 'new') => {
    if (pinning) return;
    const retry = pending.current?.retry;
    if (retry || action === 'retry') {
      if (!retry || busy || admission.busy || settingsSaving.current) return;
      const revision = draft.revision();
      const restored =
        retry.input.revision < 0 &&
        retry.stamp &&
        retry.stamp === composerDraftStamp(session.sessionId, revision);
      setNotice(null);
      return submit(restored ? { ...retry, input: { ...retry.input, revision } } : retry, true);
    }
    const readOnly = action === 'readOnly';
    const typed = valueCommand(text, slashCommands);
    const next = typed?.command.slash === 'next';
    const dedicated = typed?.command.slash === 'plan' || typed?.command.slash === 'persistent';
    if ((next || dedicated) && !typed?.value) {
      setNotice(tc('writeRequest'));
      input.current?.focus();
      return;
    }
    if (typed && !dedicated && !next && typed.command.id !== GOAL_COMMAND) {
      if (typed.command.disabled) return busy ? undefined : setNotice(typed.command.hint ?? null);
      if (!typed.command.multiline) onText('');
      return void typed.command.run(typed.value);
    }
    setNotice(null);
    const body = next ? typed.value! : text.trim();
    const how = forKey(pick);
    const explicitQueue = pick === 'queue' || next;
    if (joinTargetChanged && (!confirmNewRequest || !explicitQueue)) return;
    if (how.unavailable) return loading ? undefined : setNotice(tc('targetNone'));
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
    const stamp = composerDraftStamp(session.sessionId, revision);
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
    const outgoing =
      !goalControl && (how.intent === 'next' || how.intent === 'steer')
        ? {
            commandId: newCommandId(),
            text: body,
            kind: how.intent,
            attachments,
            images: how.intent === 'next' ? images : [],
          }
        : undefined;
    const finish = preview(outgoing);
    let accepted = false;
    try {
      // Whether the advisor rides along is not known: the session is read first, or nothing goes.
      if (!goalControl && advisorUnknown && !(await recheckAdvisor())) {
        if (mounted.current) setError(tc('advisor.unconfirmedSend'));
        return;
      }
      lastPick.current = pick;
      if (!goalControl && (readOnly || admits(how.intent))) {
        setBusy(true);
        const ready = readOnly ? await admission.dropCopy() : await admission.admit();
        if (!mounted.current) return;
        setBusy(false);
        if (!ready) return;
        if (readOnly) setWorkPlace('direct');
      }
      accepted = await submit(
        {
          stamp,
          settings: {
            ownActive: ownActive ? { runId: ownActive.runId } : null,
            choice,
            tools: draft.tools,
            throughRunId,
            ...(how.intent === 'next' && returnCompaction.chosen ? { compact: true } : {}),
          },
          input: {
            body,
            intent: goalControl ? 'next' : how.intent,
            delivery: how.delivery,
            steerTarget,
            references,
            attachments,
            images,
            permissionMode: how.intent === 'queue' ? (remembered ?? undefined) : undefined,
            ...(draft.skill
              ? {
                  invokedSkill: {
                    resourceHash: draft.skill.resourceHash,
                    entry: draft.skill.entry,
                  },
                }
              : {}),
            revision,
          },
        },
        false,
        outgoing?.commandId,
      );
    } finally {
      finish(accepted);
    }
  };

  const first = useTranslations('FirstRequest');
  useFirstSend({
    router,
    session,
    folder,
    model: choice,
    profile: profiles?.find((p) => p.profileId === choice.modelProfile),
    permission: permission.mode,
    text,
    attachments,
    ready:
      (!live || !!choice.externalAgent || profileRead !== null) &&
      (!unreadChoice || readProblem !== null) &&
      (mode === 'browser' || folder.access !== 'unknown' || Boolean(folder.failed)) &&
      (permission.mode !== null || permission.unread),
    blocked: !!(
      recovering ||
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
      session.advisor ||
      readProblem ||
      draft.skill ||
      images.length ||
      references.length ||
      (text.trimStart().startsWith('/') && !requestMode(text))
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
      revise: (work, feedback) => {
        if (
          work.sessionId !== session.sessionId ||
          busy ||
          admission.busy ||
          waitingOn ||
          tray.getState().waiting > 0 ||
          draft.attachmentsBusy ||
          draft.imagesBusy
        ) {
          setNotice(feedbackText('busyDraft'));
          return 'busyDraft';
        }
        if (
          text ||
          references.length ||
          attachments.length ||
          images.length ||
          draft.skill ||
          draft.tools
        ) {
          setNotice(feedbackText('existingDraft'));
          input.current?.focus();
          return 'existingDraft';
        }
        draft.restoreInputs({
          text: feedbackText('findingDraft', { feedback }),
          references: [{ kind: 'run', runId: work.currentRunId }],
        });
        chooseQueue();
        clearRefusal();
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
  const stopFromCard = (byKeyboard: boolean) => {
    stopRun();
    if (byKeyboard && !stopAsksFirst) input.current?.focus();
  };
  const requestStop = () => {
    routeStop?.();
    if (postRun) return void postRun.send('stop');
    stopRun();
  };
  // A run command on its way: Stop waits for its receipt, as the run record's controls do.
  const commandSending = useCommandSending(going?.runId ?? null);
  const stop: ComposerStop | null = going
    ? {
        label: tActivity('stop'),
        targetId: going.runId,
        sentRevision,
        disabled: going.status === 'cancelling' || commandSending,
        onStop: stopFromCard,
      }
    : null;
  const queue = useQueuedRequests({
    draft,
    deps: {
      ...startDeps,
      setBusy: setSending,
      busy,
      active: Boolean(active || holder),
      settingsSaving,
    },
    runs,
    pending,
    resolvePendingMessage: t('resolvePendingBeforeRetry'),
    rememberEdit,
    onEdit: stageEdit,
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
    paste.onEdit();
    write(value);
  };
  const onText = (value: string) => {
    onEdit(value);
    applyText(value, input.current?.selectionStart ?? null);
  };

  const runNumber = (runId: string) => runs.findIndex((run) => run.runId === runId) + 1;
  const destination = recovering
    ? t(refusal?.withdrawal ? 'checkCancellation' : 'checkRequest')
    : (heldJoin ??
      (loading
        ? tc('joinTargetChecking')
        : intent === 'steer'
          ? tc('activeMessage')
          : tc(`destination.${intent}`)));
  const sendMeaning = selectionUnavailable && !loading ? tc('targetNone') : destination;
  const attachBusy = busy || draft.attachmentsBusy || draft.imagesBusy;
  // Text attachments ride every send; images only a new request.
  const textAttachable = attachments.length < TEXT_ATTACHMENT_MAX_COUNT;
  const addAttachment = draft.addAttachment;
  const paste = useComposerPaste({
    intake: drop.intake,
    limit: requestTextLimit(keyIntent),
    textAttachable,
    attachBusy,
    addAttachment,
  });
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
      return showRefusalNotice(tc('pin.full'));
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
        showRefusalNotice(tc('pin.full'));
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
        showRefusalNotice(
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
      showRefusalNotice(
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
      if (!result.ok) return showRefusalNotice(stashRefusal(result.reason));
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
      if (!result.ok) return showRefusalNotice(stashRefusal(result.reason));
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
      if (result.ok)
        setNotice(result.expired ? tc('stash.restoredExpired', { count: result.expired }) : null);
      else
        showRefusalNotice(
          result.reason === 'attachments'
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
  usePromptStash(services.promptStash, session.sessionId);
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
    ...(services.mode === 'server' && !withAssistant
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
    ...(withAssistant ? (['next'] as const) : (['plan', 'persistent', 'next'] as const)).map(
      (slash) => ({
        id: `composer:${slash}`,
        title: tc(`actions.${slash}`),
        group: tc('groupRequest'),
        slash,
        icon: slash === 'plan' ? ListChecks : slash === 'persistent' ? Repeat2 : ListEnd,
        takesValue: 'required' as const,
        multiline: true,
        run: () => {
          onText(`/${slash} ${text}`);
          input.current?.focus();
        },
      }),
    ),
  ];
  useRegisterCommands('composer-context', contextCommands);
  useRegisterCommands(
    'composer',
    composerCommands({
      tc,
      tr,
      tStatus,
      ownActive,
      postRun,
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
      openModels: () => setModelsOpen(true),
    }),
  );
  const slashCommands = useRegisteredCommands();
  const permissionChip =
    loading || withAssistant ? null : (
      <RequestPermission
        intent={intent}
        busy={busy}
        permission={permission}
        grantCount={grants.grants?.length ?? 0}
        onOpen={grants.load}
        {...(services.mode === 'browser'
          ? {}
          : {
              onOpenGrants: (from: HTMLElement | null) => {
                grantsFrom.current = from;
                setGrantsOpen(true);
              },
            })}
        projectId={session.projectId}
        harnesses={services.harnesses}
      />
    );
  const comparable =
    !withAssistant &&
    runMode === 'live' &&
    !loading &&
    !recovering &&
    !!services.workspaces?.compareLaunch &&
    (intent === 'next' || intent === 'queue');
  const choosesDestination =
    !recovering &&
    going &&
    !!text.trim() &&
    !heldJoin &&
    !draft.skill &&
    !requestMode(text) &&
    !/^\/next(?:\s|$)/u.test(text.trimStart());
  const destinationControls: SendTarget = {
    hideSend: recovering,
    badge:
      !recovering && intent === 'queue' && !heldJoin && !choosesDestination ? (
        <span className="whitespace-nowrap text-caption text-muted-foreground">
          {tc('nextBadge')}
        </span>
      ) : null,
    meaning: heldJoin ?? sendMeaning,
    menu: choosesDestination ? (
      <Select
        variant="chip"
        label={tc('sendTo.label')}
        value={intent === 'queue' ? 'next' : 'now'}
        disabled={busy}
        finalFocus={input}
        onValueChange={(value) => chooseQueue(value === 'next')}
        options={[
          {
            value: 'now',
            label: tc('sendTo.now'),
            hint: tc('sendTo.nowHint'),
          },
          {
            value: 'next',
            label: tc('sendTo.next'),
            hint: tc('sendTo.nextHint'),
          },
        ]}
      />
    ) : null,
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
      queue={
        queued.length
          ? {
              queued,
              autoStart,
              autoStartShown: services.mode !== 'browser',
              onAutoStartChange: (value) => void updateAutoStart(value),
              running: Boolean(active || holder),
              busy,
              editBusy:
                !!edited || draft.attachmentsBusy || draft.imagesBusy || pinning > 0 || stashing,
              promotion: {
                ...promotion,
                description: offeredTarget ? tc('activeMessage') : undefined,
              },
              onStart: recovering ? undefined : (entry) => void queue.start(entry),
              onEdit: (entry) => void queue.edit(entry),
              onRemove: (entry) => void queue.remove(entry),
            }
          : undefined
      }
      work={postRun}
      onResume={() => void runCommand(runDeps, 'resume', ownActive?.runId)}
      onViewRun={onViewRun}
      {...(revealRun ? { revealRun } : {})}
      notice={commandFailed?.text ?? null}
      line={going ? null : admission.line}
    />
  );
  const suggestion = usePromptSuggestion(
    { session, runs, runsListed },
    {
      text,
      predict: prefs.promptSuggestions && runMode === 'live',
      available:
        !going &&
        !holder &&
        !unlistedRunId &&
        !queued.length &&
        !attachBusy &&
        !admission.busy &&
        !stashing &&
        !refusal &&
        !draft.skill &&
        !attachments.length &&
        !images.length &&
        !references.length &&
        !missingChips.length,
    },
  );
  const visibleError =
    typeof error === 'string' || !error
      ? error
      : error.attachments === attachments && error.images === images
        ? error.message
        : null;
  const advice = useSendAdvice({
    attachments,
    compaction: returnCompaction.chip,
    tools: toolAdvice && {
      tokens: toolAdvice.tokens,
      open: tools.open,
      disabled: busy || admission.busy,
    },
  });
  const noticeIsRefusal = notice !== null && typeof notice !== 'string';
  const hideAdvice =
    noticeIsRefusal ||
    visibleError ||
    editError ||
    paste.refused ||
    admission.failure ||
    permission.failed ||
    (permission.unread && needsPermission(keyIntent)) ||
    liveUnavailable ||
    reasoningBlocked ||
    availability.advisorReasoningBlocked;
  const compose = (
    <ComposerCard
      stop={stop}
      label={t('requestLabel')}
      placeholder={withAssistant ? ta('ask') : tc('placeholder')}
      suggestion={suggestion}
      describedBy={destinationId}
      inputRef={input}
      text={visibleText}
      onText={onText}
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.keyCode !== 229 && isStashChord(event)) {
          event.preventDefault();
          if (!event.repeat) stashByKey();
          return;
        }
        paste.onKeyDown(event);
        keys.onKeyDown(event);
      }}
      onPaste={paste.onPaste}
      {...dropProps}
      sendKey={prefs.sendKey}
      sendLabel={t('send')}
      target={destinationControls}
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
          {edited && editError ? (
            <ComposerSurface.Notice role="alert" status="warning" contrast="high" title={editError}>
              <Button
                variant="tertiary"
                disabled={attachBusy || pinning > 0 || stashing}
                onClick={() => {
                  if (consumeEdit(edited, (entry) => takeBack(entry, true))) input.current?.focus();
                }}
              >
                {t('queueRestoreToDraft')}
              </Button>
            </ComposerSurface.Notice>
          ) : null}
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
          {paste.notice}
          {admission.failure ? (
            <AdmissionFailed
              failure={admission.failure}
              disabled={busy}
              onOutput={admission.openOutput}
              onRetry={workPlace === 'direct' ? prepareCopy : () => void send(lastPick.current)}
              onReadOnly={() => void send(lastPick.current, 'readOnly')}
            />
          ) : null}
          {!recovering && confirmNewRequest ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
              <p role="status" className="m-0 text-muted-foreground">
                {tc('joinTargetChanged')}
              </p>
              <Button
                variant="tertiary"
                disabled={busy || Boolean(availableFor(forKey('queue').intent, true).unavailable)}
                onClick={() => void send('queue', 'new')}
              >
                {recovers ? tHarness('sendRecoveryDraft') : tc('sendJoinAsNew')}
              </Button>
            </div>
          ) : null}
          {!recovering && !heldJoin && !loading && going && selectionUnavailable ? (
            <p role="status" className="text-caption text-warning">
              {tc('targetNone')}
            </p>
          ) : null}
          {intent !== 'steer' ? tools.chip : null}
          {hasGoal && intent === 'next' ? (
            <span className="text-caption text-muted-foreground">
              {feedbackText('limit', { count: effectiveContinuationLimit({}) })}
            </span>
          ) : null}
          {availability.advisorReasoningBlocked ? (
            <ComposerSurface.Notice
              role="alert"
              status="warning"
              contrast="high"
              title={tc('advisor.reasoningUnsupported')}
            >
              <Button disabled={busy} onClick={openAdvisorControl}>
                {tRefusal('chooseAdvisor')}
              </Button>
            </ComposerSurface.Notice>
          ) : null}
          <ComposerNotices
            sessionId={session.sessionId}
            intent={intent}
            advice={hideAdvice ? null : advice}
            blockedModel={modelBlocked ? modelLabel : null}
            modelRead={
              readProblem ? (
                <ModelReadNotice
                  problem={readProblem}
                  implicit={implicitChoice}
                  onRead={() => input.current?.focus()}
                />
              ) : null
            }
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
                      {feedbackText('makeCopy')}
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
                </>
              ) : null
            }
            onRetry={() => void send(lastPick.current, 'retry')}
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
            onRequestTools={mode === 'server' && !withAssistant ? tools.open : undefined}
            toolsDisabled={busy || admission.busy}
            onAddReference={() => insertMentionTrigger(input.current, text, write)}
            onStash={() => void stashDraft()}
            stashDisabled={busy || stashing || !canStash}
            onPlan={
              withAssistant
                ? undefined
                : () => {
                    onText(`/plan ${text}`);
                    input.current?.focus();
                  }
            }
            onCompare={comparable ? () => openCompare.current?.() : undefined}
            compareDisabled={!text.trim() || attachBusy || permission.saving || !!permissionBlocked}
            onAdvisor={withAssistant ? undefined : openAdvisorControl}
            serverMode={mode === 'server'}
            imagesDisabled={attachBusy || images.length >= IMAGE_MAX_COUNT}
            textDisabled={attachBusy || !textAttachable}
            onAttachImages={() => imageFiles.current?.click()}
            onAttachText={() => textFiles.current?.click()}
            onPasteInline={() => {
              paste.inline();
              backToInput();
            }}
            onAttachMaterials={withAssistant ? undefined : () => setMaterialsOpen(true)}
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
        withAssistant ? null : (
          <>
            {permissionChip}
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
        )
      }
      settings={
        loading ? null : (
          <RequestModel
            intent={intent}
            browserMode={services.mode === 'browser'}
            simulatedDefault={runMode === 'mock' && !session.choice}
            externalAgents={services.mode === 'server'}
            readOnly={withAssistant}
            choice={choice}
            profiles={profiles}
            unread={unreadChoice}
            busy={busy}
            open={autoModelOpen}
            onOpenChange={setAutoModelOpen}
            onChange={(value) => void updateChoice(value)}
          />
        )
      }
      base={
        withAssistant ? null : (
          <>
            <WorkFolderEntry
              external={Boolean(choice.externalAgent)}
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
            <RunningChanges />
            <OverviewAccess />
          </>
        )
      }
      above={
        <>
          <div
            data-slot="composer-notes"
            className="flex min-w-0 flex-nowrap items-center gap-1 px-2 pt-2 pb-1 empty:hidden"
          >
            <ComposerHeader
              starting={submitting && pending.current?.retry?.withdrawal ? 'cancelling' : starting}
              onCancelStart={() => {
                setStarting('cancelling');
                cancelStart();
              }}
            />
            {confirmingMessage ? (
              <span
                role="status"
                className="min-w-0 truncate px-2 text-caption text-muted-foreground"
              >
                {tc('confirmingMessage')}
              </span>
            ) : null}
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
        </>
      }
      pending={confirmingMessage || admission.busy || waitingPermission.current !== null}
    />
  );
  return (
    <ComposerSurface.Shell>
      {activity}
      <AsideCard aside={aside} modelLabel={modelLabel} inputRef={input} onCite={addAttachment} />
      {compose}
      {tools.dialog}
      {comparable ? (
        <CompareLaunch
          openRef={openCompare}
          sessionId={session.sessionId}
          prompt={text.trim()}
          references={[...references, ...attachments, ...images]}
          unresolved={missingChips.length > 0}
          profiles={profiles}
          preferred={choice.modelProfile}
          permissionMode={permission.chosen ? (permission.mode ?? undefined) : undefined}
        />
      ) : null}
      <ComposerStatus
        liveUnavailable={liveUnavailable}
        reasoningBlocked={reasoningBlocked}
        error={visibleError}
        notice={noticeIsRefusal ? notice.refusal : notice}
        onViewRun={noticeRunId && onViewRun ? () => onViewRun(noticeRunId) : undefined}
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
        model={modelLabel}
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
        focusAfterStop={input}
        onConfirm={() => {
          if (ownActive) void runCommand(runDeps, 'cancel', ownActive.runId);
        }}
      />
    </ComposerSurface.Shell>
  );
}

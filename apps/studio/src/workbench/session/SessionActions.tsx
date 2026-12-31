import { ApiError, type FileChangeView } from '@corral/client';
import { ASSISTANT_PROJECT_ID } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { Button, MenuItem, MenuSeparator, MenuShortcut, Tooltip } from '@corral/react/components';
import {
  Copy,
  FileDiff,
  History,
  ListTree,
  PanelBottom,
  PanelRight,
  ScanEye,
} from '@corral/react/icons';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { useContext, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  type AppCommand,
  useRegisterCommands,
  useRegisteredCommands,
} from '../../commandRegistry.ts';
import { WORKSPACE_CHANGED } from '../../pages/FilesViews.tsx';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { useShortcutBindings } from '../../shortcutBindings.ts';
import { shortcutLabel } from '../../shortcuts.ts';
import { SessionMenu } from '../Breadcrumbs.tsx';
import { useHeldBrief } from '../briefReading.ts';
import { checkStanding, useStandingLabel } from '../briefStanding.ts';
import { useChatDensityRow } from '../ChatView.tsx';
import { OUTLINE_COMMAND } from '../ConversationOutline.tsx';
import { useRegenerateTitle } from '../conversationToolsData.ts';
import { focusOrigin } from '../focusOrigin.ts';
import { type LivePreviews, shownCandidates, useCandidateOwner } from '../livePreviews.tsx';
import { useSettingsNavigation } from '../navigation.ts';
import { OpenInEditorControl } from '../OpenInEditorControl.tsx';
import type { CopyIdentity } from '../panel/tabs.ts';
import { PANE_CATALOG, type SessionPanel } from '../panels/registry.ts';
import { RenameSessionDialog } from '../RenameSessionDialog.tsx';
import { SessionDeletionDialog } from '../SessionDeletionDialog.tsx';
import { useSessionArchive } from '../sessionArchive.ts';
import { TopbarActions, TopbarTitle } from '../TopbarSlot.tsx';
import { SessionListUpdates, useSessionSettle } from '../useConversationSignals.ts';
import { useModelProfiles } from '../useModels.ts';
import { type CriteriaSave, SessionCriteriaDialog } from './SessionCriteriaDialog.tsx';
import { DETAILS_COMMAND } from './SessionDetailsCard.tsx';

function BriefButton({
  sessionId,
  revision,
  busy,
  onOpen,
}: {
  sessionId: string;
  revision: string | undefined;
  busy: boolean;
  onOpen: () => void;
}) {
  const brief = useHeldBrief(sessionId, revision);
  const status = useStandingLabel(brief ? checkStanding(brief) : null);
  const t = useTranslations('Commands');
  const source = useTranslations('Provenance');
  const title = t('brief');
  const stale = brief?.overallProvenance.kind === 'stale';
  return (
    <Tooltip content={title} shortcut={shortcutLabel('view.brief')}>
      <Button
        variant="ghost"
        size="icon-compact"
        data-session-brief=""
        aria-busy={busy || undefined}
        aria-label={
          status
            ? t('briefStatus', { status: stale ? status + ', ' + source('stale') : status })
            : title
        }
        onClick={onOpen}
      >
        <ScanEye aria-hidden />
      </Button>
    </Tooltip>
  );
}

const sameLines = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * The session's own actions: a menu on its title, and in the top bar's end the trace, the bottom
 * dock and the panel.
 */
export function SessionActions({
  session,
  liveRunId = null,
  changes,
  panel,
  onPanel,
  onOpenBrief,
  briefRevision,
  briefBusy = false,
  panelToggle,
  dockToggle,
  traceToggle = null,
  canOpenSubSession = false,
  activeCopy = null,
  previews = null,
}: {
  session: WorkSession;
  liveRunId?: string | null;
  previews?: Pick<LivePreviews, 'leases' | 'candidates' | 'openCandidate'> | null;
  canOpenSubSession?: boolean;
  activeCopy?: CopyIdentity | null;
  changes: FileChangeView[] | null;
  panel: SessionPanel | undefined;
  onOpenBrief?: (() => void) | undefined;
  briefRevision?: string;
  briefBusy?: boolean;
  onPanel: (panel: SessionPanel | undefined) => void;
  /**
   * The panel beside the conversation: pressed while it is on screen. Null when the
   * conversation has no tab open and nothing it could open (features/session-panel.md).
   */
  panelToggle: { pressed: boolean; onToggle: () => void } | null;
  traceToggle?: {
    chat: boolean;
    trace: boolean;
    onChat: () => void;
    onTrace: () => void;
  } | null;
  /**
   * The bottom dock under the conversation and the panel: pressed while it is open (withdrawn
   * included). Its dot says a running terminal, or one whose end needs confirming, is off
   * screen while the dock is closed (features/session-panel.md 하단 도크). Null without terminals.
   */
  dockToggle?: {
    pressed: boolean;
    dot: 'running' | 'warning' | null;
    onToggle: () => void;
  } | null;
}) {
  useShortcutBindings();
  const withAssistant = session.projectId === ASSISTANT_PROJECT_ID;
  const ta = useTranslations('Assistant');
  const t = useTranslations('Sessions');
  const tw = useTranslations('Workbench');
  const td = useTranslations('Desktop');
  const tTriage = useTranslations('SessionTriage');
  const chatDensityRow = useChatDensityRow();
  const { repository, sessionDeletion, models, live } = useServices();
  const router = useRouter();
  const navigate = useNavigate();
  const [localError, setError] = useState<string | null>(null);
  const { archiving, setArchived, refusedSessionId } = useSessionArchive(setError, () =>
    JSON.stringify([session.sessionId, liveRunId, session.archivedAt]),
  );
  const error = localError ?? (refusedSessionId === session.sessionId ? t('archiveActive') : null);
  const toggleArchive = () => setArchived(session.sessionId, !session.archivedAt);
  const [renaming, setRenaming] = useState<WorkSession | null>(null);
  const regenerate = useRegenerateTitle(session.sessionId);
  const profiles = useModelProfiles();
  const settings = useSettingsNavigation();
  const modelLabel = useTranslations('RunStatus');
  const copyLabel = useTranslations('MessageBody');
  const shell = useTranslations('Shell');
  const selectedProfile = session.choice?.modelProfile;
  const hasModel =
    live &&
    profiles?.some(
      (profile) => profile.available && (!selectedProfile || profile.profileId === selectedProfile),
    );
  const noModel = !live || !models || (profiles !== null && !hasModel);
  const [generating, setGenerating] = useState(false);
  const titleCommand = useRef<{ sessionId: string; operationId: string; revision: number } | null>(
    null,
  );
  const [copied, setCopied] = useState<{ sessionId: string; what: 'link' | 'id' } | null>(null);
  const copiedItem = copied?.sessionId === session.sessionId ? copied.what : null;
  async function regenerateTitle() {
    if (generating || !hasModel || session.archivedAt) return;
    setGenerating(true);
    setError(null);
    if (titleCommand.current?.sessionId !== session.sessionId) {
      titleCommand.current = {
        sessionId: session.sessionId,
        operationId: newCommandId(),
        revision: session.revision,
      };
    }
    const { operationId, revision } = titleCommand.current;
    try {
      await regenerate(operationId, revision);
      titleCommand.current = null;
      projectsChanged();
      await router.invalidate();
    } catch (failure) {
      if (failure instanceof ApiError) {
        if (failure.code !== 'REQUEST_OUTCOME_UNKNOWN') titleCommand.current = null;
        if (failure.reason === 'no_messages') return setError(t('titleActions.noMessages'));
        if (failure.code === 'REVISION_CONFLICT') {
          setError(t('titleActions.changed'));
          await router.invalidate();
          return;
        }
        if (failure.reason === 'no_model') return setError(shell('noModel'));
        if (failure.code === 'TARGET_NOT_FOUND') return setError(t('notFound'));
      }
      setError(t('titleActions.failed'));
    } finally {
      setGenerating(false);
    }
  }
  async function copy(what: 'link' | 'id') {
    setError(null);
    const id = session.sessionId;
    try {
      await navigator.clipboard.writeText(
        what === 'id'
          ? id
          : new URL('/sessions/' + encodeURIComponent(id), window.location.origin).href,
      );
      setCopied({ sessionId: id, what });
    } catch {
      setCopied(null);
      setError(t('titleActions.copyFailed'));
    }
  }
  const [deleting, setDeleting] = useState(false);
  // The saved lines the criteria dialog opened with, while it is open; the control it was opened
  // from outlasts it, to take focus back. `criteriaBase` is what a save is checked against: the
  // stored lines as last read and their revision.
  const [criteria, setCriteria] = useState<string[] | null>(null);
  const criteriaOpener = useRef<HTMLElement | null>(null);
  const criteriaBase = useRef<{ lines: string[]; revision: number }>({ lines: [], revision: 0 });
  const editCriteria = () => {
    criteriaOpener.current = focusOrigin();
    const lines = session.criteria ?? [];
    criteriaBase.current = { lines, revision: session.revision };
    setCriteria(lines);
  };
  const togglePin = async () => {
    const result = await repository.updateSession(session.sessionId, {
      pinned: !session.pinned,
      expectedRevision: session.revision,
    });
    if (!result.ok) {
      setError(t('failed', { message: result.message }));
      return false;
    }
    setError(null);
    projectsChanged();
    await router.invalidate();
    return true;
  };
  // Saved against the revision last read (docs/specs/workbench.md#세션-완료-기준). Refused for
  // that revision, the session is read again: if only something else changed (its name, its pin)
  // the save is tried once more with the new revision; if the criteria themselves changed
  // elsewhere, the dialog says so and the next Save replaces them. Never more than one retry per
  // press. A run already started keeps the criteria it started with.
  const saveCriteria = async (lines: string[]): Promise<CriteriaSave> => {
    const sessionId = session.sessionId;
    const base = criteriaBase.current;
    if (sameLines(lines, base.lines)) return { kind: 'saved' };
    const write = (expectedRevision: number) =>
      repository.updateSession(sessionId, { criteria: lines, expectedRevision });
    const saved = async () => {
      projectsChanged();
      await router.invalidate();
      return { kind: 'saved' } as const;
    };
    const failed = (message: string) =>
      ({ kind: 'failed', message: t('failed', { message }) }) as const;
    const first = await write(base.revision);
    if (first.ok) return saved();
    if (first.error !== 'revision_conflict') return failed(first.message);
    let current: WorkSession | null;
    try {
      current = await repository.getSession(sessionId);
    } catch (failure) {
      return failed(failure instanceof Error ? failure.message : String(failure));
    }
    if (!current) return failed(first.message);
    const stored = current.criteria ?? [];
    criteriaBase.current = { lines: stored, revision: current.revision };
    if (!sameLines(stored, base.lines))
      return { kind: 'notice', message: t('criteria.changedElsewhere') };
    const second = await write(current.revision);
    return second.ok ? saved() : failed(second.message);
  };
  const tcmd = useTranslations('Commands');
  const tdock = useTranslations('Docking');
  const { workspaces, browser, mode } = useServices();
  const triage = useSessionSettle(
    workspaces,
    session.sessionId,
    session.revision,
    session.pinned,
    'title',
  );
  const settled = triage.settled ?? session.triage?.settled;
  const [settling, setSettling] = useState(false);
  const toggleSettled = async () => {
    if (!workspaces || settling) return;
    setSettling(true);
    try {
      if (triage.undoRevision !== null) await triage.undo();
      else if (settled) await triage.activate();
      else await triage.settle();
      setError(null);
      await router.invalidate();
    } catch {
      setError(tTriage('failed'));
      await router.invalidate();
    } finally {
      setSettling(false);
    }
  };
  const [openingSub, setOpeningSub] = useState(false);
  const unfinishedSub = useRef<{ commandId: string; title: string } | null>(null);
  const openSubSession = async () => {
    if (!workspaces || openingSub) return;
    setOpeningSub(true);
    const request = unfinishedSub.current ?? { commandId: newCommandId(), title: t('new') };
    unfinishedSub.current = request;
    try {
      const opened = await workspaces.openSubSession(session.sessionId, request);
      unfinishedSub.current = null;
      setError(null);
      projectsChanged();
      await router.invalidate();
      void navigate({ to: '/sessions/$sessionId', params: { sessionId: opened.sessionId } });
    } catch (failure) {
      setError(
        t('failed', { message: failure instanceof Error ? failure.message : String(failure) }),
      );
    } finally {
      setOpeningSub(false);
    }
  };
  const panelGroup = tcmd('groups.panel');
  const sessionGroup = tcmd('groups.session');
  const tpanel = useTranslations('SessionPanel');
  const tterm = useTranslations('Terminals');
  const tpreview = useTranslations('Preview');
  const candidateOwner = useCandidateOwner();
  const openCandidate = previews?.openCandidate;
  const candidateCommands =
    openCandidate && previews
      ? shownCandidates(previews).map(
          (candidate): AppCommand => ({
            id: `preview:candidate:${candidate.id}`,
            title: tpreview('openLocalhost', { port: String(candidate.port) }),
            detail: candidateOwner(candidate),
            group: panelGroup,
            keywords: [
              '로컬 앱',
              'local app',
              'localhost',
              '미리보기',
              'preview',
              String(candidate.port),
            ],
            run: () => openCandidate(candidate),
          }),
        )
      : [];
  const projectCommands: AppCommand[] = [
    {
      id: 'git:commit',
      title: tcmd('gitCommit'),
      group: sessionGroup,
      keywords: ['git', 'commit', 'stage'],
      disabled: !workspaces,
      hint: workspaces ? undefined : tw('serverOnly'),
      run: () => {
        onPanel('git');
        // The commit box appears once the Git pane has read the index.
        let tries = 0;
        const focus = () => {
          const box = document.getElementById('git-commit-message');
          if (box) box.focus();
          else if (++tries < 40) window.setTimeout(focus, 50);
        };
        focus();
      },
    },
    {
      id: 'session:brief',
      title: tcmd('brief'),
      group: sessionGroup,
      slash: 'brief',
      keywords: ['브리프', '근거', '검증', 'proof', 'brief', 'evidence'],
      shortcutId: 'view.brief',
      shortcut: shortcutLabel('view.brief'),
      icon: ScanEye,
      disabled: !onOpenBrief,
      hint: onOpenBrief ? undefined : workspaces ? t('subSessionNeedsPaddock') : tw('serverOnly'),
      run: () => onOpenBrief?.(),
    },
    {
      id: 'session:review',
      title: tcmd('review'),
      group: sessionGroup,
      slash: 'review',
      icon: FileDiff,
      disabled: !workspaces,
      hint: workspaces ? undefined : tw('serverOnly'),
      run: () =>
        navigate({ to: '/sessions/$sessionId/review', params: { sessionId: session.sessionId } }),
    },
    {
      id: 'session:copy',
      title: tcmd('makeCopy'),
      group: sessionGroup,
      slash: 'copy',
      icon: Copy,
      disabled: !workspaces,
      hint: workspaces ? undefined : tw('serverOnly'),
      run: async () => {
        if (!workspaces) return;
        try {
          const existing = await workspaces.worktree(session.sessionId).catch(() => null);
          if (existing && !existing.missing) return setError(tcmd('copyExists'));
          await workspaces.createWorktree(session.sessionId);
          window.dispatchEvent(new Event(WORKSPACE_CHANGED));
          onPanel('changes');
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    },
    {
      id: 'session:criteria',
      title: t('criteria.label'),
      group: sessionGroup,
      run: editCriteria,
    },
  ];
  useRegisterCommands('session', [
    ...(panelToggle
      ? [
          {
            id: 'panel:toggle',
            title: tpanel('toggle'),
            group: panelGroup,
            shortcutId: 'view.panel',
            shortcut: shortcutLabel('view.panel'),
            run: panelToggle.onToggle,
          } satisfies AppCommand,
        ]
      : []),
    ...(traceToggle
      ? [
          {
            id: 'panel:trace',
            title: tpanel('openTrace'),
            group: panelGroup,
            keywords: ['trace', '트레이스', '실행 기록', 'waterfall', '폭포'],
            run: traceToggle.onTrace,
          } satisfies AppCommand,
        ]
      : []),
    ...(dockToggle
      ? [
          {
            id: 'dock:toggle',
            title: tpanel('dockToggle'),
            group: panelGroup,
            shortcutId: 'view.dock',
            shortcut: shortcutLabel('view.dock'),
            run: dockToggle.onToggle,
          } satisfies AppCommand,
        ]
      : []),
    // Every pane from the one catalog: its tab's name, its `/` name and the words other screens
    // use for it (#70, #86).
    // 브라우저 only where the desktop app's browser tab is (features/browser-tab.md 여는 곳).
    ...PANE_CATALOG.filter((entry) =>
      withAssistant
        ? entry.view === 'run' || entry.view === 'artifacts'
        : entry.view !== 'browser' || browser,
    ).map(
      (entry): AppCommand => ({
        id: `panel:${entry.view}`,
        title: tcmd('openPanel', {
          panel: tdock(entry.view),
        }),
        group: panelGroup,
        keywords: [...entry.aliases, entry.slash],
        slash: entry.slash,
        icon: entry.icon,
        run: () => onPanel(entry.view),
      }),
    ),
    ...candidateCommands,
    ...(withAssistant ? [] : projectCommands),
    {
      id: 'session:rename',
      title: tcmd('rename'),
      group: sessionGroup,
      slash: 'rename',
      run: () => setRenaming(session),
    },
    {
      id: 'session:pin',
      title: session.pinned ? tcmd('unpin') : tcmd('pin'),
      group: sessionGroup,
      slash: session.pinned ? 'unpin' : 'pin',
      run: () => void togglePin(),
    },
    {
      id: 'session:archive',
      title: session.archivedAt ? tcmd('restore') : tcmd('archive'),
      group: sessionGroup,
      slash: session.archivedAt ? 'restore' : 'archive',
      disabled: archiving !== null,
      run: toggleArchive,
    },
    ...(sessionDeletion
      ? [
          {
            id: 'session:delete',
            title: tcmd('deleteSession'),
            group: sessionGroup,
            slash: 'delete',
            run: () => setDeleting(true),
          },
        ]
      : []),
  ]);
  const commands = useRegisteredCommands();
  const outline = commands.find((command) => command.id === OUTLINE_COMMAND);
  const details = commands.find((command) => command.id === DETAILS_COMMAND);
  const list = useContext(SessionListUpdates);
  const changeCount = changes?.length ?? 0;
  const actions = (
    <>
      {details ? <MenuItem onClick={() => void details.run()}>{details.title}</MenuItem> : null}
      {onOpenBrief && !withAssistant ? (
        <MenuItem icon={ScanEye} onClick={onOpenBrief}>
          {tcmd('brief')}
          <MenuShortcut>{shortcutLabel('view.brief')}</MenuShortcut>
        </MenuItem>
      ) : null}
      {withAssistant ? null : <MenuItem onClick={editCriteria}>{t('criteria.label')}</MenuItem>}
      {outline ? <MenuItem onClick={() => void outline.run()}>{outline.title}</MenuItem> : null}
      {chatDensityRow()}
      <MenuSeparator />
      <MenuItem onClick={() => setRenaming(session)}>{td('rename')}</MenuItem>
      <MenuItem
        disabled={!hasModel || generating || Boolean(session.archivedAt)}
        onClick={() => void regenerateTitle()}
      >
        {t(generating ? 'titleActions.pending' : 'titleActions.regenerate')}
      </MenuItem>
      {noModel && !session.archivedAt ? (
        <MenuItem onClick={() => void navigate(settings.link('models', session.projectId))}>
          {modelLabel('modelSettings')}
        </MenuItem>
      ) : null}
      <MenuItem onClick={() => void copy('link')}>{t('titleActions.copyLink')}</MenuItem>
      <MenuItem onClick={() => void copy('id')}>{t('titleActions.copyId')}</MenuItem>
      <MenuSeparator />
      {withAssistant ? null : (
        <>
          <MenuItem
            disabled={!canOpenSubSession || openingSub}
            onClick={() => void openSubSession()}
          >
            {t('openSubSession')}
            {canOpenSubSession ? null : (
              <span className="ml-auto pl-3 text-caption text-muted-foreground">
                {t('subSessionNeedsPaddock')}
              </span>
            )}
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <MenuItem onClick={() => void togglePin()}>{session.pinned ? t('unpin') : t('pin')}</MenuItem>
      {mode === 'server' && workspaces?.settleSession && !session.archivedAt ? (
        <MenuItem disabled={settling} onClick={() => void toggleSettled()}>
          {tTriage(settled ? 'unsettle' : 'settle')}
        </MenuItem>
      ) : null}
      <MenuItem disabled={archiving !== null} onClick={() => void toggleArchive()}>
        {session.archivedAt ? t('restore') : t('archive')}
      </MenuItem>
      {sessionDeletion ? (
        <MenuItem onClick={() => setDeleting(true)}>{t('delete')}</MenuItem>
      ) : null}
    </>
  );
  return (
    <>
      <TopbarTitle>
        <SessionMenu
          sessions={list?.sessions ?? []}
          runs={list?.runs ?? []}
          projectId={session.projectId}
          sessionId={session.sessionId}
          title={session.title}
          onOpen={(sessionId) =>
            void navigate({ to: '/sessions/$sessionId', params: { sessionId } })
          }
          actions={actions}
        />
      </TopbarTitle>
      <TopbarActions>
        {withAssistant ? (
          <Button variant="ghost" size="compact" render={<Link to="/assistant" />}>
            <History />
            {ta('status')}
          </Button>
        ) : null}
        <OpenInEditorControl sessionId={session.sessionId} copy={activeCopy} />
        <span role="status" className="sr-only">
          {copiedItem ? copyLabel('copied') : ''}
        </span>
        {error ? (
          <p role="alert" className="max-w-64 truncate text-caption text-destructive" title={error}>
            {error}
          </p>
        ) : null}
        {changeCount > 0 ? (
          <Button
            variant="ghost"
            size="compact"
            aria-pressed={panel === 'changes'}
            onClick={() => onPanel(panel === 'changes' ? undefined : 'changes')}
            className="gap-1.5 text-muted-foreground"
          >
            <FileDiff />
            {tw('sessionChangeCount', { count: changeCount })}
          </Button>
        ) : null}
        {onOpenBrief && !withAssistant ? (
          <BriefButton
            sessionId={session.sessionId}
            revision={briefRevision}
            busy={briefBusy}
            onOpen={onOpenBrief}
          />
        ) : null}
        {traceToggle ? (
          <Button
            variant="ghost"
            size="compact"
            aria-pressed={traceToggle.trace}
            data-session-trace-toggle=""
            onClick={traceToggle.trace ? traceToggle.onChat : traceToggle.onTrace}
          >
            <ListTree />
            {tpanel('trace')}
          </Button>
        ) : null}
        {/* The bottom dock's button never folds into the menu, in any panel state. */}
        {dockToggle ? (
          <Tooltip content={tpanel('dock')} shortcut={shortcutLabel('view.dock')}>
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={tpanel('dock')}
              aria-pressed={dockToggle.pressed}
              aria-description={
                dockToggle.dot
                  ? tterm(dockToggle.dot === 'warning' ? 'uncertainTab' : 'runningTab')
                  : undefined
              }
              data-session-dock-toggle=""
              className="relative"
              onClick={dockToggle.onToggle}
            >
              <PanelBottom />
              {dockToggle.dot ? (
                <span
                  aria-hidden="true"
                  data-dock-dot={dockToggle.dot}
                  className={`absolute top-1 right-1 size-1.5 rounded-full ${
                    dockToggle.dot === 'warning' ? 'bg-warning' : 'bg-emphasis'
                  }`}
                />
              ) : null}
            </Button>
          </Tooltip>
        ) : null}
        {/* The panel's toggle never folds into the menu. */}
        {panelToggle ? (
          <Tooltip content={tpanel('toggle')} shortcut={shortcutLabel('view.panel')}>
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={tpanel('toggle')}
              aria-pressed={panelToggle.pressed}
              data-session-panel-toggle=""
              onClick={panelToggle.onToggle}
            >
              <PanelRight />
            </Button>
          </Tooltip>
        ) : null}
        <RenameSessionDialog session={renaming} onClose={() => setRenaming(null)} />
        <SessionCriteriaDialog
          criteria={criteria}
          opener={criteriaOpener}
          onSave={saveCriteria}
          onClose={() => setCriteria(null)}
        />
        <SessionDeletionDialog
          open={deleting}
          sessionId={session.sessionId}
          projectId={session.projectId}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            projectsChanged();
            void router.invalidate();
            void navigate(
              withAssistant
                ? { to: '/assistant' }
                : { to: '/projects/$projectId', params: { projectId: session.projectId } },
            );
          }}
        />
      </TopbarActions>
    </>
  );
}

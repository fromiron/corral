import type { SessionEvidenceView, WorkspaceBindingView, WorktreeView } from '@corral/client';
import type { NeedsYouItem } from '@corral/contracts';
import {
  DEFAULT_PROJECT_ID,
  type ProjectSummary,
  type RunSummary,
  type WorkSession,
} from '@corral/core';

import {
  Badge,
  Banner,
  BannerActions,
  BannerTitle,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  EmptyView,
  fontWeights,
  InputField,
  InputGroup,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Page,
  rowClass,
  SectionLabel,
  TabItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TabPanel,
  Tabs,
  TabsList,
  TermHint,
  tabStripItem,
  tabStripList,
  useSize,
} from '@corral/react/components';
import {
  ArrowRight,
  Ellipsis,
  MessageCircle,
  Pin,
  Search,
  SquarePen,
  Users,
} from '@corral/react/icons';
import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import {
  type FormEvent,
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { projectName, projectsChanged, setCurrentProject } from '../../projects.ts';
import { workspaceRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { latestEmptySession } from '../../workbench/emptySession.ts';
import { FirstRequest } from '../../workbench/FirstRequestCard.tsx';
import {
  firstCreation,
  forgetFirstChoice,
  forgetFirstCreation,
  pendingFirstCreation,
  readFirstChoice,
  readFirstDraft,
  transferFirstDraft,
} from '../../workbench/firstRequest.ts';
import { NewMeetingDialog } from '../../workbench/NewMeeting.tsx';
import { sessionIdInPath, useSettingsNavigation, workHref } from '../../workbench/navigation.ts';
import { type SetupWord, setupWord } from '../../workbench/PaddockSetupStatus.tsx';
import { ProjectMaterials } from '../../workbench/ProjectMaterials.tsx';
import { usePreferences } from '../../workbench/preferences.ts';
import { ReviewSetup } from '../../workbench/ReviewSetup.tsx';
import { RunList } from '../../workbench/RunList.tsx';
import { rowFocus } from '../../workbench/rowFocus.ts';
import { SessionDeletionDialog } from '../../workbench/SessionDeletionDialog.tsx';
import { SessionTriageStatus } from '../../workbench/SessionTriageStatus.tsx';
import { SharedConfigEcho } from '../../workbench/SharedConfigEcho.tsx';
import { archiveListScope, useSessionArchive } from '../../workbench/sessionArchive.ts';
import { useDraftSessions } from '../../workbench/sessionDraft.ts';
import {
  type AttentionReason,
  latestSessionRun,
  listedRunPresence,
  type SessionFact,
  type SessionGroupId,
  type SessionGroupRow,
  sessionFacts,
  sessionGroups,
  sessionLiveStates,
  uncertainSessionTerminal,
} from '../../workbench/sessionList.ts';
import { useProjectMeetings } from '../../workbench/useConversationSignals.ts';
import { useModelProfiles } from '../../workbench/useModels.ts';
import { useSessionAge } from '../../workbench/useSessionAge.ts';
import { useSettledPresence } from '../../workbench/useSettledPresence.ts';
import { useWorkspaceReading } from '../../workbench/workspaceReading.ts';
import { useRemembered, WorkbenchLayout } from '../Workbench.tsx';
import { CliImportDialog } from './CliImportDialog.tsx';
import { ProjectPullRequests } from './ProjectPullRequests.tsx';

// A project's workspace (docs/specs/workbench.md#전역-셸과-화면-틀): the kit page frame with the
// project's name, folder state, pending count and actions, then Sessions · Runs · Environment ·
// Instructions & memory.

export function WorkspacePage() {
  const t = useTranslations('Workspace');
  const tp = useTranslations('Projects');
  const tm = useTranslations('Meetings');
  const { project, runs, sessions, originRepository } = workspaceRoute.useLoaderData();
  const projectId = project.projectId;
  const archived = project.archivedAt !== null;
  useEffect(() => setCurrentProject(projectId), [projectId]);
  const href = useRouterState({ select: (state) => state.location.href });
  const [errors, setErrors] = useState<string[]>([]);
  const inbox = useProjectInbox(projectId);
  const inboxItems = inbox.items;
  const folder = useFolder(projectId);
  const { newSession } = workspaceRoute.useSearch();
  const [meeting, setMeeting] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const unlisted = !showArchived && sessions.every((x) => x.archivedAt);
  const shown = projectName(project, tp('defaultName'));
  const inboxReturn = workHref(href);

  const runsPanel = (
    <section aria-labelledby="runs-heading" className="flex flex-col gap-2">
      <h2 id="runs-heading" className="sr-only">
        {t('runsHeading')}
      </h2>
      {runs.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('runsEmpty')}</p>
      ) : (
        <RunList runs={runs} sessions={sessions} />
      )}
    </section>
  );

  return (
    <WorkbenchLayout
      main={
        <main
          id="studio-main"
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col focus-visible:-outline-offset-2"
        >
          <Page
            title={shown}
            toolbar={
              <div className="flex flex-col gap-3">
                {/* State on the left, the ways to start and the project's menu on the right. */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-2">
                    {archived ? (
                      <Badge variant="dot" size="compact" color="gray">
                        {tp('archived')}
                      </Badge>
                    ) : null}
                    <FolderBadge folder={folder} />
                    {inboxItems.length > 0 ? (
                      <Button
                        variant="ghost"
                        size="compact"
                        render={
                          <Link to="/inbox" search={inboxReturn ? { returnTo: inboxReturn } : {}} />
                        }
                      >
                        {t('pending', { count: inboxItems.length })}
                        <ArrowRight aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                  {/* The row fills from its end, so when it wraps New conversation takes the
                      first line alone and the menu stays beside New meeting; the reversed order
                      and direction cancel out, so it still reads left to right in source order. */}
                  <div className="flex flex-row-reverse flex-wrap-reverse items-center justify-end gap-2 [&>*]:order-2 [&>:first-child]:order-3 [&>:last-child]:order-1">
                    {archived ? null : (
                      <>
                        <NewConversation
                          key={`${projectId}:${newSession ? 'new' : 'start'}`}
                          focus={Boolean(newSession)}
                          projectId={projectId}
                          offered={!unlisted}
                        />
                        <Button variant="tertiary" size="compact" onClick={() => setMeeting(true)}>
                          <Users aria-hidden />
                          {tm('new')}
                        </Button>
                      </>
                    )}
                    {/* One box: an open menu adds focus guards, and the order above counts children. */}
                    <div className="flex">
                      <ProjectMenu
                        key={projectId}
                        project={project}
                        linked={folder.state === 'ready' && !folder.binding.missing}
                        onError={(message) => setErrors([message])}
                      />
                    </div>
                  </div>
                </div>
                {project.archivedAt ? (
                  <p role="note" className="text-body text-warning">
                    {tp('archivedNote')}
                  </p>
                ) : null}
                {errors.length > 0 ? (
                  <div role="alert" className="text-body text-destructive">
                    {errors.map((error) => (
                      <p key={error}>{error}</p>
                    ))}
                  </div>
                ) : null}
              </div>
            }
          >
            <ProjectTabs
              projectId={projectId}
              counts={{ sessions: sessions.filter((x) => !x.archivedAt).length, runs: runs.length }}
              sessions={
                <SessionList
                  projectId={projectId}
                  folder={folder}
                  sessions={sessions}
                  runs={runs}
                  inbox={inbox}
                  showArchived={showArchived}
                  onShowArchived={setShowArchived}
                  canStart={!archived}
                />
              }
              runs={runsPanel}
              environment={
                <EnvironmentPanel projectId={projectId} folder={folder} sessions={sessions} />
              }
              materials={<ProjectMaterials key={projectId} projectId={projectId} />}
              pullRequests={
                originRepository ? (
                  <ProjectPullRequests key={projectId} projectId={projectId} />
                ) : null
              }
            />
            {meeting ? (
              <NewMeetingDialog projectId={projectId} onClose={() => setMeeting(false)} />
            ) : null}
          </Page>
        </main>
      }
    />
  );
}

interface ProjectInbox {
  items: NeedsYouItem[];
  /** The latest read failed; `items` are what the last good read found, or none. */
  failed: boolean;
  /** Each session's recorded check, decision and applying, by session. */
  evidence: ReadonlyMap<string, SessionEvidenceView>;
  /** The latest evidence read failed; `evidence` is then empty, never the last values. */
  evidenceFailed: boolean;
  /** Reads the lists again. */
  retry: () => void;
}

const NO_EVIDENCE: ReadonlyMap<string, SessionEvidenceView> = new Map();

/**
 * The project's pending items, as the header counts them and the Sessions tab groups them, and
 * its sessions' recorded facts, read on the same schedule (docs/specs/features/session-evidence.md).
 */
function useProjectInbox(projectId: string): ProjectInbox {
  const { workspaces, mode } = useServices();
  const router = useRouter();
  const [items, setItems] = useState<NeedsYouItem[]>([]);
  const [failed, setFailed] = useState(false);
  const [evidence, setEvidence] = useState(NO_EVIDENCE);
  const [evidenceFailed, setEvidenceFailed] = useState(false);
  const reload = useRef<() => void>(() => {});
  // Only a server workspace records checks, decisions and applying; the demo has none to read.
  const recorded = mode === 'server';
  useEffect(() => {
    setItems([]);
    setFailed(false);
    setEvidence(NO_EVIDENCE);
    setEvidenceFailed(false);
    reload.current = () => {};
    if (!workspaces) return;
    let live = true;
    // Reads overlap (the timer, a retry): an older answer never replaces a newer one.
    const latest = <T,>(read: () => Promise<T>, shown: (value: T) => void, lost: () => void) => {
      let sent = 0;
      let answered = 0;
      return () => {
        const id = ++sent;
        const current = () => live && id > answered;
        new Promise<T>((resolve) => resolve(read())).then(
          (value) => {
            if (!current()) return;
            answered = id;
            shown(value);
          },
          () => {
            if (!current()) return;
            answered = id;
            lost();
          },
        );
      };
    };
    const inbox = latest(
      () => workspaces.inbox(projectId),
      (list) => {
        setItems(list);
        setFailed(false);
      },
      () => setFailed(true),
    );
    // A failed read drops what an earlier one said: a fact that cannot be read is not shown.
    const facts = recorded
      ? latest(
          () => workspaces.sessionEvidence(projectId),
          (list) => {
            setEvidence(new Map(list.map((item) => [item.sessionId, item])));
            setEvidenceFailed(false);
          },
          () => {
            setEvidence(NO_EVIDENCE);
            setEvidenceFailed(true);
          },
        )
      : () => {};
    let triageKey = '[]';
    const triageList =
      recorded && workspaces.sessionTriage
        ? latest(
            () => workspaces.sessionTriage(projectId),
            (list) => {
              const key = JSON.stringify(list);
              if (key === triageKey) return;
              triageKey = key;
              projectsChanged();
              void router.invalidate();
            },
            () => {},
          )
        : () => {};
    const load = () => {
      inbox();
      facts();
      triageList();
    };
    reload.current = load;
    load();
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [workspaces, projectId, recorded, router]);
  const retry = useCallback(() => reload.current(), []);
  return { items, failed, evidence, evidenceFailed, retry };
}

type Folder =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'failed' }
  | { state: 'ready'; binding: WorkspaceBindingView };

/** The linked source folder; a failed read is "unknown", never "no folder". */
function useFolder(projectId: string): Folder {
  const { workspaces } = useServices();
  const reading = useWorkspaceReading(['project-binding', projectId], 0, async () =>
    workspaces ? workspaces.binding(projectId) : null,
  );
  if (reading.state !== 'ready') return { state: reading.state };
  return reading.value ? { state: 'ready', binding: reading.value } : { state: 'none' };
}

function folderState(folder: Folder) {
  if (folder.state !== 'ready') return folder.state === 'failed' ? 'unknown' : folder.state;
  return folder.binding.missing ? 'missing' : 'ready';
}

const FOLDER_TONE = {
  loading: 'gray',
  none: 'gray',
  unknown: 'gray',
  missing: 'red',
  ready: 'green',
} as const;

function FolderBadge({ folder }: { folder: Folder }) {
  const t = useTranslations('Workspace.folder');
  if (folder.state === 'loading') return null;
  const state = folderState(folder);
  return (
    <Badge variant="dot" size="compact" color={FOLDER_TONE[state]}>
      {t(state)}
    </Badge>
  );
}

type ProjectTab = 'sessions' | 'runs' | 'environment' | 'materials' | 'pullRequests';
const TABS: ProjectTab[] = ['sessions', 'runs', 'environment', 'materials', 'pullRequests'];
const LINKED_TABS: Partial<Record<string, ProjectTab>> = {
  runs: 'runs',
  'pull-requests': 'pullRequests',
};

/** The project's lists, one at a time; the choice is remembered per project. */
function ProjectTabs({
  projectId,
  counts,
  ...panels
}: Record<ProjectTab, React.ReactNode> & {
  projectId: string;
  counts: { sessions: number; runs: number };
}) {
  const t = useTranslations('Projects');
  const hash = useRouterState({ select: (s) => s.location.hash });
  const navigate = useNavigate({ from: '/projects/$projectId' });
  const [saved, setTab] = useRemembered<ProjectTab | null>(`corral:project-tab:${projectId}`, null);
  // A saved tab or an explicit runs link is an intentional choice. First visits start with
  // conversations; designing a Corral is never a prerequisite for sending a request.
  const shown = TABS.filter((value) => panels[value] !== null);
  const linked = LINKED_TABS[hash];
  const tab: ProjectTab =
    linked && shown.includes(linked) ? linked : saved && shown.includes(saved) ? saved : 'sessions';
  const chooseTab = (value: ProjectTab) => {
    setTab(value);
    if (linked) void navigate({ hash: '', search: (search) => search, replace: true });
  };
  const label = (value: ProjectTab) => {
    const name = t(`tab.${value}`);
    const count = value === 'sessions' || value === 'runs' ? counts[value] : 0;
    return count ? `${name} ${count}` : name;
  };
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => chooseTab(value as ProjectTab)}
      className="@container flex min-w-0 flex-col gap-4"
    >
      <TabsList aria-label={t('tabsLabel')} className={cn(tabStripList, 'self-start')}>
        {shown.map((value) => (
          <TabItem key={value} value={value} label={label(value)} className={tabStripItem} />
        ))}
      </TabsList>
      <TabPanel value={tab} className="min-w-0">
        {panels[tab]}
      </TabPanel>
    </Tabs>
  );
}

/** The project's "more" menu: rename, archive or restore, and the way to all projects. */
function ProjectMenu({
  project,
  linked,
  onError,
}: {
  project: ProjectSummary;
  linked: boolean;
  onError: (message: string) => void;
}) {
  const t = useTranslations('Projects');
  const ti = useTranslations('CliImport');
  const { repository, cliImports } = useServices();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const shown = projectName(project, t('defaultName'));

  const update = async (change: { name?: string; description?: string; archived?: boolean }) => {
    const result = await repository.updateProject(project.projectId, {
      ...change,
      expectedRevision: project.revision,
    });
    if (!result.ok) return onError(t('failed', { message: result.message }));
    setEditing(false);
    projectsChanged();
    await router.invalidate();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void update({ name, description });
  };

  return (
    <>
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="icon" aria-label={t('actions', { name: shown })} />}
        >
          <Ellipsis />
        </MenuTrigger>
        <MenuPopup align="end" className="min-w-52">
          {cliImports && !project.archivedAt ? (
            <MenuItem onClick={() => setImportOpen(true)}>{ti('title')}</MenuItem>
          ) : null}
          <MenuItem
            onClick={() => {
              setName(shown);
              setDescription(project.description);
              setEditing(true);
            }}
          >
            {t('rename')}
          </MenuItem>
          {project.projectId === DEFAULT_PROJECT_ID ? null : (
            <MenuItem onClick={() => void update({ archived: !project.archivedAt })}>
              {project.archivedAt ? t('restore') : t('archive')}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem render={<Link to="/projects" />}>{t('allProjects')}</MenuItem>
        </MenuPopup>
      </Menu>
      {importOpen ? (
        <CliImportDialog
          projectId={project.projectId}
          linked={linked}
          onClose={() => setImportOpen(false)}
        />
      ) : null}
      <Dialog open={editing} onOpenChange={(open) => !open && setEditing(false)}>
        <DialogContent>
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>{t('rename')}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <InputGroup className="w-full">
                <InputField
                  index={0}
                  label={t('nameLabel')}
                  id="project-name"
                  value={name}
                  onChange={setName}
                  maxLength={80}
                  required
                />
                <InputField
                  index={1}
                  label={t('descriptionLabel')}
                  id="project-description"
                  value={description}
                  onChange={setDescription}
                  maxLength={500}
                />
              </InputGroup>
            </DialogPanel>
            <DialogFooter>
              <Button variant="tertiary" onClick={() => setEditing(false)}>
                {t('cancel')}
              </Button>
              <Button type="submit">{t('save')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function NewConversation({
  focus,
  projectId,
  offered,
}: {
  focus: boolean;
  projectId: string;
  offered: boolean;
}) {
  const t = useTranslations('Sessions');
  const tw = useTranslations('Workspace');
  const services = useServices();
  const { repository } = services;
  const { newAdvisor } = usePreferences();
  const first = useTranslations('FirstRequest');
  const navigate = useNavigate();
  const router = useRouter();
  const creating = useRef(false);
  const active = useRef(true);
  const automatic = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const create = async () => {
    if (creating.current) return;
    creating.current = true;
    setSaving(true);
    setError(null);
    try {
      if (!active.current) return;
      const quick = readFirstDraft(services, projectId);
      const choice = readFirstChoice(services, projectId);
      const advisor = services.live ? newAdvisor : null;
      const pending = pendingFirstCreation(services, projectId);
      const reused =
        quick || choice || pending
          ? null
          : latestEmptySession(await repository.listSessions(projectId));
      if (reused) {
        if (!active.current || router.state.location.search.settings) return;
        await navigate({
          to: '/sessions/$sessionId',
          params: { sessionId: reused.sessionId },
          replace: focus,
        });
        return;
      }
      const firstInput =
        quick || choice || advisor || pending ? firstCreation(services, projectId, t('new')) : null;
      const result = await repository.createSession(
        firstInput ?? {
          projectId,
          title: t('new'),
          autoTitle: true,
        },
      );
      if (!result.ok) return setError(result.message);
      let session = result.session;
      if (firstInput) {
        if (session.revision !== 1 || session.entries.length || session.projectId !== projectId) {
          forgetFirstCreation(services, projectId, firstInput.operationId);
          return setError(first('hold'));
        }
        if (choice || advisor) {
          const saved = await repository.updateSession(session.sessionId, {
            ...(choice ? { choice } : {}),
            ...(advisor ? { advisor } : {}),
            expectedRevision: session.revision,
          });
          if (!saved.ok) return setError(first('failed'));
          session = saved.session;
        }
        if (quick && !transferFirstDraft(services, session, quick))
          return setError(first('storage'));
        forgetFirstCreation(services, projectId, firstInput.operationId);
        if (choice) forgetFirstChoice(services, projectId, choice);
      }
      projectsChanged();
      // A completed background creation must not dismiss the person's settings or retarget work.
      if (!active.current || router.state.location.search.settings) return;
      await navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: session.sessionId },
        replace: focus,
      });
    } catch (failure) {
      if (active.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      creating.current = false;
      if (active.current) setSaving(false);
    }
  };

  // The explicit new-session link opens the composer once; it never starts a Run.
  // biome-ignore lint/correctness/useExhaustiveDependencies: handle the link once per mount
  useEffect(() => {
    if (!focus || automatic.current) return;
    automatic.current = true;
    void create();
  }, [focus]);

  return (
    <>
      {offered ? (
        <Button size="compact" disabled={saving} onClick={() => void create()}>
          <SquarePen aria-hidden />
          {tw('newConversation')}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="basis-full text-body text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

type Copy =
  | { state: 'none' }
  | { state: 'unknown' }
  | {
      state: 'copy';
      worktree: WorktreeView;
      git: { branch: string | null; changed: number } | null;
    };

/** Each active session's working copy and its Git state; what cannot be read stays unknown. */
function useWorkingCopies(projectId: string, sessions: WorkSession[]) {
  const { workspaces } = useServices();
  const [copies, setCopies] = useState<Map<string, Copy> | null>(null);
  const [version, setVersion] = useState(0);
  const ids = sessions
    .filter((session) => !session.archivedAt)
    .map((session) => session.sessionId)
    .join('\n');
  useEffect(() => {
    void version;
    if (!workspaces) return setCopies(new Map());
    const active = ids ? ids.split('\n') : [];
    if (workspaces.projectWorktrees) {
      const reading = new AbortController();
      const show = (copyOf: (id: string) => Copy) => {
        if (!reading.signal.aborted) setCopies(new Map(active.map((id) => [id, copyOf(id)])));
      };
      workspaces.projectWorktrees(projectId, reading.signal).then(
        (found) => {
          const bySession = new Map(found.map((row) => [row.worktree.sessionId, row]));
          show((id) => {
            const row = bySession.get(id);
            return row ? { state: 'copy', ...row } : { state: 'none' };
          });
        },
        () => show(() => ({ state: 'unknown' })),
      );
      return () => reading.abort();
    }
    let live = true;
    const read = async (sessionId: string): Promise<Copy> => {
      const worktree = await workspaces.worktree(sessionId).catch(() => undefined);
      if (worktree === undefined) return { state: 'unknown' };
      if (!worktree) return { state: 'none' };
      if (worktree.missing) return { state: 'copy', worktree, git: null };
      // A tab that was left starts no Git inspection.
      if (!live) return { state: 'unknown' };
      const status = await workspaces
        .gitStatus({ kind: 'session', id: sessionId })
        .catch(() => null);
      return {
        state: 'copy',
        worktree,
        git: status ? { branch: status.head.branch, changed: status.entries.length } : null,
      };
    };
    void (async () => {
      const queue = [...active];
      const found = new Map<string, Copy>();
      // A few at a time: a project can hold hundreds of sessions.
      await Promise.all(
        Array.from({ length: Math.min(4, queue.length) }, async () => {
          const next = () => (live ? queue.shift() : undefined);
          for (let id = next(); id !== undefined; id = next()) found.set(id, await read(id));
        }),
      );
      if (live) setCopies(found);
    })();
    return () => {
      live = false;
    };
  }, [workspaces, projectId, ids, version]);
  return { copies, reread: () => setVersion((value) => value + 1) };
}

const SETUP_COLOR = { setupRunning: 'blue', setupFailed: 'red', setupUncertain: 'amber' } as const;

/** The source folder, and each session's working copy (branch, uncommitted, session). */
function EnvironmentPanel({
  projectId,
  folder,
  sessions,
}: {
  projectId: string;
  folder: Folder;
  sessions: WorkSession[];
}) {
  const t = useTranslations('Workspace.environment');
  const tf = useTranslations('Workspace.folder');
  const tFiles = useTranslations('Files');
  const tGit = useTranslations('Git');
  const navigation = useSettingsNavigation();
  const { copies, reread } = useWorkingCopies(projectId, sessions);
  const noInfo = t('noInfo');
  const binding = folder.state === 'ready' ? folder.binding : null;
  const rows = sessions.flatMap((session) => {
    const copy = copies?.get(session.sessionId);
    return copy && copy.state !== 'none' ? [{ session, copy }] : [];
  });
  return (
    <div className="flex flex-col gap-8">
      <section aria-label={t('folder')} className="flex flex-col gap-3">
        <SectionLabel>{t('folder')}</SectionLabel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* The folder's state is the header's badge; this section holds its details. */}
          <div className="flex min-w-0 flex-col gap-1">
            {folder.state === 'loading' ? (
              <p role="status" className="text-body text-muted-foreground">
                {tf('loading')}
              </p>
            ) : null}
            {binding ? (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body">
                <dt className="text-muted-foreground">{t('path')}</dt>
                <dd className="break-all font-mono text-foreground">{binding.path}</dd>
                <dt className="text-muted-foreground">{t('branch')}</dt>
                <dd className="text-foreground">{binding.status?.branch ?? noInfo}</dd>
                <dt className="text-muted-foreground">{t('changes')}</dt>
                <dd className="text-foreground">
                  {binding.status ? t('changed', { count: binding.status.changed }) : noInfo}
                </dd>
              </dl>
            ) : null}
          </div>
          <Button
            variant="tertiary"
            size="compact"
            render={<Link {...navigation.link('project', projectId)} />}
          >
            {tf('settings')}
          </Button>
        </div>
        <SharedConfigEcho projectId={projectId} />
      </section>
      <section aria-label={t('copies')} className="flex flex-col gap-3">
        {/* The tab's one place for the Worktree term (glossary.md): after the list's label. */}
        <div className="flex items-center gap-1">
          <SectionLabel {...(copies ? { count: rows.length } : {})}>{t('copies')}</SectionLabel>
          <TermHint term="paddock" />
        </div>
        {copies === null ? (
          <p role="status" className="text-body text-muted-foreground">
            {t('loading')}
          </p>
        ) : rows.length === 0 ? (
          <EmptyView title={t('noCopies')} />
        ) : (
          <Table aria-label={t('copies')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('session')}</TableHead>
                <TableHead>{t('branch')}</TableHead>
                <TableHead>{t('changes')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ session, copy }, index) => (
                <TableRow key={session.sessionId} index={index}>
                  <TableCell>
                    <Link
                      to="/sessions/$sessionId"
                      params={{ sessionId: session.sessionId }}
                      className="rounded-sm text-foreground hover:underline"
                    >
                      {session.title}
                    </Link>
                    {copy.state === 'copy' && copy.worktree.missing ? (
                      <Badge variant="dot" size="compact" color="red" className="ml-2">
                        {t('copyMissing')}
                      </Badge>
                    ) : null}
                    {session.reviewPrOrigin && copy.state === 'copy' && !copy.worktree.setup ? (
                      <ReviewSetup
                        sessionId={session.sessionId}
                        projectId={projectId}
                        setup={null}
                        setupCommand={binding?.setupCommand}
                        className="ml-2 inline-flex"
                        onChanged={reread}
                      />
                    ) : null}
                    {copy.state === 'copy' && setupWord(copy.worktree.setup) ? (
                      <Badge
                        variant="dot"
                        size="compact"
                        color={SETUP_COLOR[setupWord(copy.worktree.setup) as SetupWord]}
                        className="ml-2"
                      >
                        {tFiles(setupWord(copy.worktree.setup) as SetupWord)}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {copy.state === 'copy' && copy.git?.branch
                      ? copy.git.branch
                      : copy.state === 'copy' && copy.git && session.reviewPrOrigin
                        ? tGit('detached')
                        : noInfo}
                  </TableCell>
                  <TableCell>
                    {copy.state === 'copy' && copy.git
                      ? t('changed', { count: copy.git.changed })
                      : noInfo}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

/** Groups a person closes less often than they open; the others start open. */
const START_COLLAPSED: readonly SessionGroupId[] = ['cancelled', 'empty', 'settled'];

/**
 * The project's work sessions and meetings, grouped by state (docs/specs/workbench.md#세션-목록의-
 * 상태와-처리할-항목) and searchable. Without any, one empty state holds the first request, unless the project is archived,
 * and the ways to a model and a folder while they are missing.
 */
function SessionList({
  projectId,
  folder,
  sessions: loadedSessions,
  runs: loadedRuns,
  inbox,
  showArchived,
  onShowArchived,
  canStart,
}: {
  projectId: string;
  folder: Folder;
  sessions: WorkSession[];
  runs: RunSummary[];
  inbox: ProjectInbox;
  showArchived: boolean;
  onShowArchived: (shown: boolean) => void;
  canStart: boolean;
}) {
  const { sessions, runs } = useProjectMeetings(loadedSessions, loadedRuns);
  const ago = useSessionAge();
  const runsBySession = useMemo(() => Map.groupBy(runs, (run) => run.sessionId), [runs]);
  const attentionBySession = useMemo(
    () => Map.groupBy(inbox.items, (item) => item.sessionId),
    [inbox.items],
  );
  const t = useTranslations('Sessions');
  const tp = useTranslations('Projects');
  const tf = useTranslations('Workspace.folder');
  const navigation = useSettingsNavigation();
  const services = useServices();
  const { mode, live, models, workspaces, sessionDeletion } = services;
  const profiles = useModelProfiles();
  const needsModel =
    mode === 'server' &&
    live &&
    models !== null &&
    profiles !== null &&
    !profiles.some((profile) => profile.available);
  const id = useId();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const navigate = useNavigate();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const [deleting, setDeleting] = useState<WorkSession | null>(null);
  const needle = query.trim().toLowerCase();
  // While searching every group opens; what is closed then lasts only until the search ends.
  const searching = needle !== '';
  const [collapsed, setCollapsed] = useState<ReadonlySet<SessionGroupId>>(
    () => new Set(START_COLLAPSED),
  );
  const [closedInSearch, setClosedInSearch] = useState<ReadonlySet<SessionGroupId>>(
    () => new Set(),
  );
  const [wasSearching, setWasSearching] = useState(searching);
  if (wasSearching !== searching) {
    setWasSearching(searching);
    setClosedInSearch(new Set());
  }
  const closed = searching ? closedInSearch : collapsed;
  // The disclosure owns its open state; this follows it, so a render never undoes a toggle.
  const toggled = (group: SessionGroupId, open: boolean) => {
    if (open !== closed.has(group)) return;
    (searching ? setClosedInSearch : setCollapsed)((previous) => {
      const next = new Set(previous);
      if (open) next.delete(group);
      else next.add(group);
      return next;
    });
  };
  const archivedCount = sessions.filter((x) => x.archivedAt).length;
  const none = sessions.length === archivedCount && !showArchived;
  // A row stays in its group through the exit grace, held to the same end as its sidebar row.
  const drafts = useDraftSessions();
  const livePresence = useMemo(
    () => sessionLiveStates(sessions, runs, undefined, drafts),
    [sessions, runs, drafts],
  );
  const shownPresence = useSettledPresence(livePresence);
  const { archiving, setArchived, refusedSessionId } = useSessionArchive(setError, (id) =>
    archiveListScope(path, livePresence.get(id)),
  );
  const archiveRefusal = refusedSessionId
    ? sessions.find((item) => item.sessionId === refusedSessionId)
    : null;
  const groups = sessionGroups(
    sessions.filter(
      (x) =>
        (showArchived || !x.archivedAt) &&
        (!needle || `${x.title}\n${x.objective}`.toLowerCase().includes(needle)),
    ),
    runs,
    inbox.items,
    shownPresence,
    drafts,
  );
  // Rows keep room for the pin when any is shown, so pinned or not their meta ends together.
  const pinned = (row: SessionGroupRow): boolean => row.session.pinned || row.children.some(pinned);
  const pinSlot = groups.some((group) => group.rows.some(pinned));
  const loadFailed =
    inbox.failed && inbox.evidenceFailed
      ? 'reviewAndEvidenceLoadFailed'
      : inbox.failed
        ? 'reviewLoadFailed'
        : inbox.evidenceFailed
          ? 'evidenceLoadFailed'
          : null;
  const starter =
    canStart &&
    (none || (pendingFirstCreation(services, projectId) && readFirstDraft(services, projectId))) ? (
      <FirstRequest
        key={projectId}
        projectId={projectId}
        focus={none && !navigation.overlay}
        binding={
          folder.state === 'ready' ? folder.binding : folder.state === 'none' ? null : undefined
        }
      />
    ) : null;
  const linked = folder.state === 'ready' && !folder.binding.missing;
  const offersFolder = none
    ? folderState(folder) === 'none' || folderState(folder) === 'missing'
    : true;
  const entryActions = (
    <>
      {needsModel && canStart ? (
        <Button
          variant="tertiary"
          size="compact"
          render={<Link data-connect-model="" {...navigation.link('models')} />}
        >
          {t('connectModel')}
        </Button>
      ) : null}
      {canStart && workspaces && offersFolder ? (
        <Button
          variant="tertiary"
          size="compact"
          render={<Link {...navigation.link('project', projectId)} />}
        >
          {linked ? tf('settings') : tp('linkAgain')}
        </Button>
      ) : null}
    </>
  );
  return (
    <section aria-labelledby="sessions-heading" className="flex flex-col gap-4">
      <h2 id="sessions-heading" className="sr-only">
        {t('heading')}
      </h2>
      {!none ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <InputGroup size="compact" className="min-w-32 max-w-64 flex-1">
            <InputField
              index={0}
              icon={Search}
              type="search"
              label={t('search')}
              labelHidden
              placeholder={t('search')}
              value={query}
              onChange={setQuery}
            />
          </InputGroup>
          <div className="flex flex-wrap items-center gap-2 empty:hidden">{entryActions}</div>
        </div>
      ) : null}
      {loadFailed ? (
        // The groups below are then by run state, or the last items read: no Needs attention group
        // is not "nothing waiting", and rows without facts are not "nothing recorded". One line says
        // what could not be read, and one retry reads both again.
        <Banner status="error" size="compact">
          <BannerTitle>{t(loadFailed)}</BannerTitle>
          <BannerActions>
            <Button variant="tertiary" size="compact" onClick={inbox.retry}>
              {t('retry')}
            </Button>
          </BannerActions>
        </Banner>
      ) : null}
      {error || archiveRefusal ? (
        <p role="alert" className="text-caption text-destructive">
          {error ?? `${archiveRefusal?.title}: ${t('archiveActive')}`}
        </p>
      ) : null}
      {!none ? starter : null}
      {none && canStart ? (
        <div
          data-slot="empty-state"
          className="grid min-h-[min(55dvh,520px)] grid-cols-[minmax(0,1fr)] content-center justify-items-center gap-4 py-6 text-center"
        >
          <b className="sr-only">{t('emptyTitle')}</b>
          {starter}
          <div className="flex max-w-full flex-wrap items-center justify-center gap-2 empty:hidden">
            {entryActions}
          </div>
        </div>
      ) : none ? (
        <EmptyView title={t('emptyTitle')} />
      ) : groups.length === 0 ? (
        <p className="px-2 py-2 text-body text-muted-foreground">{t('noMatches')}</p>
      ) : (
        // One column for the rows and one for their action, shared by every row of every group
        // (subgrid through each disclosure's content), so the meta's right edge is the same
        // whether or not a row, or its group, can be archived. Narrow rows keep their own.
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-4">
          {groups.map((group) => (
            <details
              key={group.id}
              open={!closed.has(group.id)}
              onToggle={(event) => toggled(group.id, event.currentTarget.open)}
              className="col-span-full grid grid-cols-subgrid details-content:col-span-full details-content:grid details-content:grid-cols-subgrid"
            >
              {/* Headed like the Needs you groups; the row's inset lines the name up with them. */}
              <SessionGroupSummary>
                <SessionGroupHeading
                  id={`${id}-${group.id}`}
                  name={t(`listState.${group.id}`)}
                  count={group.count}
                />
              </SessionGroupSummary>
              <ul
                aria-labelledby={`${id}-${group.id}`}
                className="col-span-full mt-1 grid grid-cols-subgrid"
              >
                {group.rows.map((row) => (
                  <SessionRow
                    key={row.session.sessionId}
                    row={row}
                    facts={sessionFacts(inbox.evidence.get(row.session.sessionId))}
                    factsOf={(session) => sessionFacts(inbox.evidence.get(session.sessionId))}
                    runsBySession={runsBySession}
                    attentionBySession={attentionBySession}
                    ago={ago}
                    pinSlot={pinSlot}
                    archivable={Boolean(row.session.archivedAt) || row.empty}
                    archiving={archiving !== null}
                    onArchive={(session, pressed) =>
                      void setArchived(session.sessionId, !session.archivedAt).then(
                        rowFocus(pressed, 'data-session-row'),
                      )
                    }
                    onDelete={
                      sessionDeletion
                        ? (session) => {
                            if (session.archivedAt) setDeleting(session);
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
      {archivedCount > 0 ? (
        <Button
          variant="ghost"
          size="compact"
          className="self-start"
          aria-pressed={showArchived}
          onClick={() => onShowArchived(!showArchived)}
        >
          {showArchived ? t('hideArchived') : t('showArchived', { count: archivedCount })}
        </Button>
      ) : null}
      {deleting ? (
        <SessionDeletionDialog
          open
          sessionId={deleting.sessionId}
          projectId={deleting.projectId}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            const gone = deleting;
            setDeleting(null);
            projectsChanged();
            void router.invalidate();
            if (sessionIdInPath(path) === gone.sessionId)
              void navigate({
                to: '/projects/$projectId',
                params: { projectId: gone.projectId },
              });
          }}
        />
      ) : null}
    </section>
  );
}

/** A group's disclosure header, inset like a row so its name sits over the rows' icons. */
function SessionGroupSummary({ children }: { children: React.ReactNode }) {
  const size = useSize();
  return (
    <summary
      className={cn(
        'col-span-full',
        size.variant === 'compact' ? 'min-h-6 px-1.5' : 'min-h-7 px-2',
      )}
    >
      {children}
    </summary>
  );
}

/**
 * The kit SectionLabel's look one level under the tab's Sessions heading: the kit copy draws an
 * h2 only.
 */
function SessionGroupHeading({ id, name, count }: { id: string; name: string; count: number }) {
  const size = useSize();
  return (
    <h3
      className={cn(size.type.caption, 'm-0 flex items-center gap-2 text-muted-foreground')}
      style={{ fontVariationSettings: fontWeights.semibold }}
    >
      <span id={id}>{name}</span>
      <span className="tabular-nums">{count}</span>
    </h3>
  );
}

/**
 * One session: its title, then its recorded facts (docs/specs/features/session-evidence.md) and
 * only what its group does not already say (docs/specs/workbench.md#세션-목록의-상태와-처리할-항목):
 * why it needs attention; then its runs and when it last changed,
 * worded as the sidebar words it. Pinned is the sidebar's pin, at the row's end.
 */
function SessionRow({
  row,
  facts,
  factsOf,
  runsBySession,
  attentionBySession,
  ago,
  pinSlot,
  archivable,
  archiving,
  onArchive,
  onDelete,
  depth = 0,
}: {
  row: SessionGroupRow;
  depth?: number;
  factsOf: (session: WorkSession) => SessionFact[];
  /** Check · decision · applied, as recorded; none when they could not be read. */
  facts: SessionFact[];
  runsBySession: ReadonlyMap<string | null, RunSummary[]>;
  attentionBySession: ReadonlyMap<string, NeedsYouItem[]>;
  ago: ReturnType<typeof useSessionAge>;
  /** Some listed row is pinned: every row keeps the pin's room. */
  pinSlot: boolean;
  archivable: boolean;
  archiving: boolean;
  onArchive: (session: WorkSession, pressed: HTMLElement) => void;
  onDelete?: (session: WorkSession) => void;
}) {
  const { session: x, attention: reasons } = row;
  const presenceText = useTranslations('Presence');
  const t = useTranslations('Sessions');
  const ti = useTranslations('Inbox');
  const imported = useTranslations('CliImport');
  const format = useFormatter();
  const size = useSize();
  const runs = runsBySession.get(x.sessionId) ?? [];
  const attention = attentionBySession.get(x.sessionId) ?? [];
  const terminal = uncertainSessionTerminal(x.sessionId, attention);
  const Icon = x.meeting ? Users : MessageCircle;
  const runCount = runs.length;
  // A run's state is the one state name this row writes: Needs attention does not name it.
  const reason = (value: AttentionReason) =>
    value === 'uncertain_terminal'
      ? t('terminalNeedsAttention')
      : value === 'uncertain_write'
        ? ti('kind.uncertain_write')
        : presenceText(`state.${value}`);
  // The latest run's own state names that run; a decision's "waiting" is not its state.
  const latest = latestSessionRun(x, runs);
  const latestKind = latest ? listedRunPresence(latest).kind : null;
  const revises =
    latest?.work?.phase === 'needs_revision' && latestKind === 'succeeded' && !x.triage?.settled;
  const state = row.state ?? (revises ? 'needs_revision' : null);
  // A decision's run is the one that waits, whatever the latest run is doing.
  const decisionRun = attention.find(
    (item) => item.kind === 'decision' && item.sessionId === x.sessionId,
  )?.runId;
  const target = (value: AttentionReason) =>
    latest && value === latestKind
      ? (`run:${latest.runId}` as const)
      : value === 'awaiting_user' && decisionRun
        ? (`run:${decisionRun}` as const)
        : undefined;
  return (
    // Narrow, the meta sits under the title, so only the row's own action takes room from it.
    <li className="col-span-full grid grid-cols-subgrid">
      <div
        data-session-row={x.sessionId}
        className="col-span-full flex items-center gap-2 sm:grid sm:grid-cols-subgrid"
      >
        <Link
          to="/sessions/$sessionId"
          params={{ sessionId: x.sessionId }}
          {...(terminal ? { search: { panel: 'terminal' as const, terminal } } : {})}
          data-session-kind={x.meeting ? 'meeting' : 'session'}
          className={cn(
            rowClass,
            'flex min-w-0 flex-1 items-center rounded-lg',
            // The row takes the density's control height, as sidebar and table rows do.
            size.variant === 'compact'
              ? 'min-h-7 gap-2 px-1.5 py-1'
              : 'min-h-9 gap-2.5 px-2 py-1.5',
          )}
          style={
            depth
              ? {
                  paddingInlineStart: `calc(var(--spacing) * ${(size.variant === 'compact' ? 1.5 : 2) + depth * 5})`,
                }
              : undefined
          }
        >
          <Icon aria-hidden size={size.icon} className="shrink-0 text-muted-foreground" />
          {x.meeting ? <span className="sr-only">{t('meeting')}</span> : null}
          {/* Narrow: the facts and time take a second line under the title. */}
          <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="flex min-w-0 flex-col">
              <span
                className={cn('flex min-w-0 items-center gap-1.5 text-foreground', size.type.body)}
              >
                <span className="truncate">{x.title}</span>
                {row.draft ? <Badge className="shrink-0">{t('localDraft')}</Badge> : null}
              </span>
              {x.imported ? (
                <span className="mt-0.5 flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
                  <Badge>{imported('provenance')}</Badge>
                  {imported(`source.${x.imported.source}`)}
                  {' · '}
                  <time dateTime={x.imported.importedAt}>
                    {imported('importedAt', {
                      time: format.dateTime(new Date(x.imported.importedAt), {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }),
                    })}
                  </time>
                  {x.imported.omittedMessageCount
                    ? ` · ${imported('truncated', { count: x.imported.omittedMessageCount })}`
                    : null}
                </span>
              ) : null}
              {x.triage?.reason && !x.archivedAt ? (
                <span className="text-caption text-muted-foreground first-letter:uppercase">
                  <SessionTriageStatus triage={x.triage} evidenceOnly />
                </span>
              ) : null}
            </span>
            <span
              className={cn(
                'min-w-0 text-muted-foreground sm:shrink-0 sm:text-right',
                size.type.caption,
              )}
            >
              {/* A long line wraps between items, never inside one; the dot ends its line. */}
              {[
                state
                  ? {
                      text: presenceText(`state.${state}`),
                      label: latest ? (`run:${latest.runId}` as const) : undefined,
                    }
                  : null,
                ...facts.map((fact) => ({ text: t(`fact.${fact}`) })),
                ...reasons.map((value) => ({ text: reason(value), label: target(value) })),
                runCount ? { text: t('runCount', { count: runCount }) } : null,
                { text: ago(x.updatedAt) },
              ]
                .filter((item): item is { text: string; label?: `run:${string}` } => Boolean(item))
                .map((item, index, items) => (
                  <Fragment key={item.text}>
                    <span className="whitespace-nowrap">
                      {item.label ? (
                        <span data-presence-label={item.label}>{item.text}</span>
                      ) : (
                        item.text
                      )}
                      {index < items.length - 1 ? ' ·' : null}
                    </span>
                    {index < items.length - 1 ? ' ' : null}
                  </Fragment>
                ))}
            </span>
          </span>
          {pinSlot ? (
            <span className="flex w-3 shrink-0 justify-center">
              {x.pinned ? (
                <Pin
                  role="img"
                  aria-label={t('pinned')}
                  size={12}
                  className="shrink-0 text-muted-foreground"
                />
              ) : null}
            </span>
          ) : null}
        </Link>
        {archivable ? (
          <Button
            variant="ghost"
            size="compact"
            disabled={archiving}
            aria-label={t(x.archivedAt ? 'restoreNamed' : 'archiveEmpty', { title: x.title })}
            onClick={(event) => onArchive(x, event.currentTarget)}
          >
            {t(x.archivedAt ? 'restoreSession' : 'archive')}
          </Button>
        ) : null}
        {x.archivedAt && onDelete ? (
          <Button
            variant="ghost"
            size="compact"
            aria-label={t('deleteNamed', { title: x.title })}
            onClick={() => onDelete(x)}
          >
            {t('delete')}
          </Button>
        ) : null}
      </div>
      {row.children.length ? (
        <ul className="col-span-full grid grid-cols-subgrid">
          {row.children.map((child) => (
            <SessionRow
              key={child.session.sessionId}
              row={child}
              depth={depth + 1}
              facts={factsOf(child.session)}
              factsOf={factsOf}
              runsBySession={runsBySession}
              attentionBySession={attentionBySession}
              ago={ago}
              pinSlot={pinSlot}
              archivable={Boolean(child.session.archivedAt) || child.empty}
              archiving={archiving}
              onArchive={onArchive}
              {...(onDelete ? { onDelete } : {})}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

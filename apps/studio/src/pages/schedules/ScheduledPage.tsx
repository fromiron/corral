import {
  type Schedule,
  ScheduleDraft,
  type ScheduledOccurrence,
  type ScheduleRule,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import type { ProjectSummary, RunSummary, WorkSession } from '@corral/core';
import { runPresence } from '@corral/react';
import {
  Badge,
  Banner,
  BannerActions,
  BannerTitle,
  Button,
  EmptyState,
  fontWeights,
  Input,
  Page,
  PresenceBadge,
  SectionLabel,
  Select,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { projectName } from '../../projects.ts';
import { schedulesApi } from '../../schedules-api.ts';
import { useServices } from '../../services.tsx';
import { ABOVE_CHOSEN_TABLE_ROW, CHOSEN_TABLE_ROW } from '../../workbench/chosenRow.ts';
import { watchRefresh } from '../../workbench/refresh.ts';
import { watchRunList } from '../../workbench/runList.ts';
import { automationShownRuns, scheduleHistoryStatus } from '../../workbench/scheduledRuns.ts';
import { useConfirmFocus } from '../../workbench/useConfirmFocus.ts';

/** Sunday first, as the rule's weekday numbers count them. */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DATE_TIME = { dateStyle: 'medium', timeStyle: 'short' } as const;
const semibold = { fontVariationSettings: fontWeights.semibold };

function scheduleDraft(schedule: Schedule): ScheduleDraft {
  const {
    id: _id,
    revision: _revision,
    createdAt: _created,
    updatedAt: _updated,
    nextAt: _next,
    deletedAt: _deleted,
    ...value
  } = schedule;
  return value;
}

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const statusOf = (cause: unknown) =>
  typeof cause === 'object' && cause && 'status' in cause ? cause.status : undefined;
const REFUSALS = {
  REVISION_CONFLICT: 'changedElsewhere',
  TARGET_NOT_FOUND: 'gone',
  SCHEMA_INVALID: 'fieldsRefused',
  SESSION_INVALID: 'sessionEnded',
} as const;
const refusalKey = (cause: unknown) =>
  typeof cause === 'object' && cause && 'code' in cause
    ? REFUSALS[cause.code as keyof typeof REFUSALS]
    : undefined;
const focusOnMount = (node: HTMLElement | null) => node?.focus();
const knownZone = (zone: string) => ScheduleDraft.shape.timezone.safeParse(zone).success;
const NEW = 'new';
type SaveRefusal = { id: number; text: string; conflict: boolean };

/** A session read on its own, so a title its runs gave it since the page opened shows. */
const readTarget = (
  repository: { getSession(id: string): Promise<WorkSession | null> },
  sessionId: string,
) =>
  Promise.resolve()
    .then(() => repository.getSession(sessionId))
    .then((session) => ({ sessionId, session: session ?? null }));

/**
 * Server-owned schedules; no renderer timer dispatches work. The list leads to one schedule's
 * details and its history, where each firing's result stays apart from its run's own status.
 */
export function ScheduledPage() {
  const { repository, models, mode, live, transport } = useServices();
  const t = useTranslations('Schedules');
  const said = (cause: unknown) => {
    const key = refusalKey(cause);
    return key ? t(key) : message(cause);
  };
  const tp = useTranslations('Projects');
  const shell = useTranslations('Shell');
  const format = useFormatter();
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [sessions, setSessions] = useState<WorkSession[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [selected, setSelected] = useState<Schedule | null>(null);
  /** Each schedule's occurrences, newest first. */
  const [histories, setHistories] = useState<Record<string, ScheduledOccurrence[]>>({});
  /** Null until read, and after a failed read: a run's status is then unknown. */
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  /** The schedule list has been read once: only then can an empty list be the verdict. */
  const [listRead, setListRead] = useState(false);
  /** The editor: a new schedule (`base` null) or a change to `base`. */
  const [editing, setEditing] = useState<{ base: Schedule | null; draft: ScheduleDraft } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<SaveRefusal | null>(null);
  const [kept, setKept] = useState<Record<string, { base: Schedule | null; draft: ScheduleDraft }>>(
    {},
  );
  const keepForm = (base: Schedule | null, draft: ScheduleDraft) =>
    setKept((forms) => ({ ...forms, [base?.id ?? NEW]: { base, draft } }));
  const forget = (base: Schedule | null) =>
    setKept(({ [base?.id ?? NEW]: _gone, ...forms }) => forms);
  const refusals = useRef(0);
  const [busy, setBusy] = useState(false);
  /** The sessions and profiles were read; until then no session is not known to be none. */
  const [loaded, setLoaded] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsRead, setSessionsRead] = useState(0);
  /** The shown schedule's session as last read: its current title, or null once it is gone. */
  const [target, setTarget] = useState<{ sessionId: string; session: WorkSession | null } | null>(
    null,
  );
  // A second click lands before the disabled state renders; one action at a time.
  const inFlight = useRef(false);
  const manualCommand = useRef<{ scheduleId: string; revision: number; id: string } | null>(null);
  // The listing holds the current revision; the snapshot covers the moment before it is read.
  const shown = selected ? (schedules.find((s) => s.id === selected.id) ?? selected) : null;
  const chosenIndex = shown ? schedules.findIndex((s) => s.id === shown.id) : -1;
  const selectedId = useRef<string | null>(null);
  selectedId.current = selected?.id ?? null;
  const targetId = useRef<string | null>(null);
  targetId.current = shown?.sessionId ?? null;
  const reads = useRef(0);
  /**
   * The list and histories: every schedule's when `every`, else only the one shown. An older read
   * that finishes after a newer one has started is dropped. Runs come from the shared run list.
   */
  const readSchedules = async (every: boolean, current: () => boolean = () => true) => {
    const id = ++reads.current;
    const chosen = selectedId.current;
    const chosenTarget = targetId.current;
    const [listed, session] = await Promise.allSettled([
      schedulesApi.list().then(async ({ schedules }) => ({
        schedules,
        histories: Object.fromEntries(
          await Promise.all(
            schedules
              .filter((schedule) => every || schedule.id === chosen)
              .map(
                async (schedule) =>
                  [schedule.id, (await schedulesApi.history(schedule.id)).occurrences] as const,
              ),
          ),
        ),
      })),
      chosenTarget ? readTarget(repository, chosenTarget) : Promise.resolve(null),
    ]);
    if (!current() || id !== reads.current) return;
    // A failed read keeps the title shown before; only an answer says the session is gone.
    if (session.status === 'fulfilled' && session.value) setTarget(session.value);
    if (listed.status === 'fulfilled') {
      setSchedules(listed.value.schedules);
      setHistories((known) =>
        every ? listed.value.histories : { ...known, ...listed.value.histories },
      );
      setReadError(null);
      setListRead(true);
    } else setReadError(said(listed.reason));
  };
  const readRef = useRef(readSchedules);
  readRef.current = readSchedules;
  // The run list the sidebar and its scheduled-run notice read: when a run settles, its history
  // row changes with the same snapshot that raises the notice, not at this page's next tick.
  const runList = useRef<{ refresh(): void } | null>(null);
  useEffect(() => {
    if (mode !== 'server') return;
    const watcher = watchRunList(transport, async (result, current) => {
      if (!current()) return;
      // A failed run lookup never leaves an older status standing in for the current one.
      setRuns('error' in result ? null : result.runs);
    });
    runList.current = watcher;
    return () => {
      runList.current = null;
      watcher.dispose();
    };
  }, [mode, transport]);
  const refresh = () => {
    runList.current?.refresh();
    return readSchedules(true);
  };
  useEffect(() => {
    if (mode !== 'server') return;
    void sessionsRead;
    let active = true;
    void Promise.all([
      repository.listProjects().then(async (projects) => {
        if (active) setProjects(projects.filter((project) => !project.archivedAt));
        return (
          await Promise.all(
            projects
              .filter((p) => !p.archivedAt)
              .map((project) => repository.listSessions(project.projectId)),
          )
        )
          .flat()
          .filter((session) => !session.archivedAt && !session.corralId);
      }),
      models?.profiles() ?? Promise.resolve([]),
    ])
      .then(([available, configured]) => {
        if (!active) return;
        setSessions(available);
        setProfiles(configured.map((profile) => profile.profileId));
        setLoaded(true);
        setSessionsError(null);
      })
      .catch((cause) => {
        if (active) setSessionsError(message(cause));
      });
    return () => {
      active = false;
    };
  }, [repository, models, mode, sessionsRead]);
  // Choosing a schedule reads its session at once rather than at the next tick.
  const shownTarget = shown?.sessionId;
  useEffect(() => {
    if (mode !== 'server' || !shownTarget) return;
    let active = true;
    readTarget(repository, shownTarget).then(
      (read) => {
        if (active) setTarget(read);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [mode, shownTarget, repository]);
  useEffect(() => {
    if (mode !== 'server') return;
    // Opening, focus and reconnection read every history; the tick reads only the one shown.
    const watcher = watchRefresh((current, every) => readRef.current(every, current), 3000);
    return watcher.dispose;
  }, [mode]);
  const perform = async (
    action: () => Promise<void>,
    fail: (cause: unknown) => void = (cause) => setError(said(cause)),
  ) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      fail(cause);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const select = (schedule: Schedule) => {
    setError(null);
    setSaveError(null);
    setEditing(null);
    setSelected(schedule);
  };
  const choose = (schedule: Schedule) => {
    select(schedule);
    const form = kept[schedule.id];
    if (form) setEditing(form);
  };
  const refuseSave = (cause: unknown) => {
    const status = statusOf(cause);
    setSaveError({
      id: ++refusals.current,
      conflict: status === 409 && Boolean(editing?.base),
      text: status === 404 && editing?.base ? t('deletedElsewhere') : said(cause),
    });
  };
  const latest = async (id: string) => {
    const found = (await schedulesApi.list()).schedules.find((schedule) => schedule.id === id);
    if (!found) throw Object.assign(new Error(t('deletedElsewhere')), { status: 404 });
    return found;
  };
  const create = () => {
    const session = sessions[0];
    if (!session) return;
    setSelected(null);
    setSaveError(null);
    const form = kept[NEW];
    if (form) return setEditing(form);
    setEditing({
      base: null,
      draft: {
        title: '',
        hostId: 'local',
        projectId: session.projectId,
        sessionId: session.sessionId,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        rule: { kind: 'daily', time: '09:00' },
        enabled: false,
        request: {
          brief: '',
          choice: session.auto ?? { modelProfile: profiles[0] ?? 'simulated' },
          mode: 'mock',
          permissionMode: 'ask',
          configRevision: 1,
        },
      },
    });
  };
  const save = (draft: ScheduleDraft) => {
    const base = editing?.base ?? null;
    setSaveError(null);
    void perform(async () => {
      const saved = base
        ? await schedulesApi.update(base, draft)
        : await schedulesApi.create(draft);
      forget(base);
      select(saved);
    }, refuseSave);
  };
  const saveMine = (draft: ScheduleDraft) => {
    const base = editing?.base;
    if (!base) return;
    void perform(async () => {
      const saved = await schedulesApi.update(await latest(base.id), draft);
      forget(base);
      select(saved);
    }, refuseSave);
  };
  const loadLatest = () => {
    const base = editing?.base;
    if (!base) return;
    void perform(async () => {
      const stored = await latest(base.id);
      setSaveError(null);
      forget(base);
      setEditing({ base: stored, draft: scheduleDraft(stored) });
    }, refuseSave);
  };
  /** Stops or resumes future firings only; a run already started keeps going. */
  const setEnabled = (schedule: Schedule, enabled: boolean) =>
    void perform(async () => {
      const saved = await schedulesApi.update(schedule, { ...scheduleDraft(schedule), enabled });
      setSelected(saved);
    });
  const runNow = (schedule: Schedule) => {
    // A retry after a lost response reuses its command ID, so it never starts a second run.
    if (
      manualCommand.current?.scheduleId !== schedule.id ||
      manualCommand.current?.revision !== schedule.revision
    )
      manualCommand.current = {
        scheduleId: schedule.id,
        revision: schedule.revision,
        id: `manual_${crypto.randomUUID()}`,
      };
    const commandId = manualCommand.current.id;
    void perform(async () => {
      const { occurrences } = await schedulesApi.run(schedule, commandId);
      setHistories((current) => ({ ...current, [schedule.id]: occurrences }));
      manualCommand.current = null;
    });
  };
  const remove = (schedule: Schedule) =>
    void perform(async () => {
      await schedulesApi.remove(schedule);
      forget(schedule);
      setSelected(null);
    });
  const summary = (rule: ScheduleRule) =>
    rule.kind === 'once'
      ? t('summaryOnce', { time: format.dateTime(new Date(rule.at), DATE_TIME) })
      : rule.kind === 'daily'
        ? t('summaryDaily', { time: rule.time })
        : t('summaryWeekly', {
            days: [...rule.weekdays]
              .sort((a, b) => a - b)
              .map((day) => t(`weekday.${WEEKDAYS[day] ?? 'sun'}`))
              .join(', '),
            time: rule.time,
          });
  // A disabled schedule has no next run, whatever time its rule would give.
  const nextRun = (schedule: Schedule) =>
    schedule.enabled && schedule.nextAt
      ? format.dateTime(new Date(schedule.nextAt), DATE_TIME)
      : t('noUpcoming');
  /** The run's own current or final status; unknown when it cannot be read, never assumed. */
  const runStatus = (occurrence: ScheduledOccurrence) => {
    const status = scheduleHistoryStatus(occurrence, runs ?? []);
    return status ? (
      <PresenceBadge presence={runPresence({ status }, [], [])} />
    ) : (
      <span>{t('unavailable')}</span>
    );
  };
  const lastResult = (schedule: Schedule) => {
    const latest = histories[schedule.id]?.[0];
    if (!latest) return t('notRun');
    return latest.runId ? runStatus(latest) : t(`occurrence.${latest.status}`);
  };
  // The settled runs whose status this page shows now: each schedule's last result, and the
  // shown schedule's history. Their banners are dismissed (ScheduledRunNotifications); while the
  // schedules or the runs cannot be read, what is on screen may be stale, so none is reported.
  const settled = (runId: string) => {
    const status = runs?.find((run) => run.runId === runId)?.status;
    return status !== undefined && TERMINAL_RUN_STATUSES.has(status);
  };
  const shownRunKey =
    readError || !runs
      ? ''
      : [
          ...new Set([
            ...schedules.flatMap((schedule) => histories[schedule.id]?.[0]?.runId ?? []),
            ...(shown && !editing
              ? (histories[shown.id] ?? []).flatMap((entry) => entry.runId ?? [])
              : []),
          ]),
        ]
          .filter(settled)
          .sort()
          .join(',');
  useEffect(() => {
    automationShownRuns.setState({ runIds: shownRunKey ? shownRunKey.split(',') : [] });
  }, [shownRunKey]);
  useEffect(() => () => automationShownRuns.setState({ runIds: [] }), []);
  // What New schedule waits for, once the sessions were read and there is none to run in. Never
  // said while they are unread or their read failed: then the failure is the reason.
  const needsSession = loaded && !sessions.length;
  // Without the local server the empty state's title is the reason, as in Library resources.
  // In server mode an empty list is a verdict only once the list was read and the read holds:
  // nothing stands in its place while it is read, and a failed read shows only its error.
  const empty =
    mode !== 'server'
      ? { title: t('localOnly'), text: undefined }
      : listRead && !readError
        ? { title: t('emptyTitle'), text: needsSession ? t('needsSession') : undefined }
        : null;
  /** The session's current name when it can be read, else the one listed when the page opened. */
  const targetSession = (sessionId: string) =>
    target?.sessionId === sessionId
      ? target.session
      : (sessions.find((session) => session.sessionId === sessionId) ?? undefined);
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Page
        title={shell('automation')}
        // Without the local server there is nothing to create; the empty state says why.
        {...(mode === 'server' && !(empty && !schedules.length)
          ? {
              toolbar: (
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={!sessions.length || busy} onClick={create}>
                    {t('new')}
                  </Button>
                </div>
              ),
            }
          : {})}
      >
        {readError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-body text-destructive"
          >
            <p className="m-0">{readError}</p>
            <Button
              variant="tertiary"
              size="compact"
              onClick={() => {
                void refresh();
                if (sessionsError === readError) {
                  setSessionsError(null);
                  setSessionsRead((count) => count + 1);
                }
              }}
            >
              {t('retry')}
            </Button>
          </div>
        ) : null}
        {sessionsError && sessionsError !== readError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-body text-destructive"
          >
            <p className="m-0">{sessionsError}</p>
            <Button
              variant="tertiary"
              size="compact"
              onClick={() => {
                setSessionsError(null);
                setSessionsRead((count) => count + 1);
              }}
            >
              {t('retry')}
            </Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        ) : null}
        {schedules.length ? (
          <div className="min-w-0 overflow-x-auto">
            <Table aria-label={t('title')}>
              <TableHeader>
                <TableRow className={chosenIndex === 0 ? ABOVE_CHOSEN_TABLE_ROW : undefined}>
                  <TableHead>{t('name')}</TableHead>
                  <TableHead className="max-md:hidden">{t('schedule')}</TableHead>
                  <TableHead>{t('state')}</TableHead>
                  <TableHead className="max-md:hidden">{t('nextRun')}</TableHead>
                  <TableHead>{t('lastResult')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {schedules.map((schedule, index) => {
                  const current = index === chosenIndex;
                  return (
                    <TableRow
                      key={schedule.id}
                      index={index}
                      data-selected={current}
                      className={
                        current
                          ? CHOSEN_TABLE_ROW
                          : index === chosenIndex - 1
                            ? ABOVE_CHOSEN_TABLE_ROW
                            : undefined
                      }
                    >
                      <TableCell className="w-1/3 max-w-0">
                        {/* The row's one control; it stretches over the row for the pointer. */}
                        <button
                          type="button"
                          aria-pressed={current}
                          onClick={() => choose(schedule)}
                          className="block w-full truncate rounded-sm text-left text-foreground after:absolute after:inset-0 after:content-['']"
                          style={current ? semibold : undefined}
                        >
                          {schedule.title}
                        </button>
                        {kept[schedule.id] ? (
                          <Badge size="compact" color="amber">
                            {t('unsaved')}
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-md:hidden">{summary(schedule.rule)}</TableCell>
                      <TableCell>{schedule.enabled ? t('enabled') : t('disabled')}</TableCell>
                      <TableCell className="tabular-nums max-md:hidden">
                        {nextRun(schedule)}
                      </TableCell>
                      <TableCell>{lastResult(schedule)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : editing || !empty ? null : (
          <EmptyState
            title={empty.title}
            text={empty.text}
            action={
              mode === 'server' ? (
                <Button variant="primary" disabled={!sessions.length || busy} onClick={create}>
                  {t('new')}
                </Button>
              ) : undefined
            }
          />
        )}
        {/* Where no empty state carries it, the reason New schedule is disabled stays on screen. */}
        {needsSession && !editing && !(empty && !schedules.length) ? (
          <p className="m-0 text-body text-muted-foreground">{t('needsSession')}</p>
        ) : null}
        {editing ? (
          <ScheduleEditor
            key={editing.base ? `${editing.base.id}:${editing.base.revision}` : 'new'}
            initial={editing.draft}
            refusal={saveError}
            onDraft={(draft) => keepForm(editing.base, draft)}
            onSaveMine={saveMine}
            onLoadLatest={loadLatest}
            sessions={sessions}
            projects={projects}
            profiles={profiles}
            live={live}
            busy={busy}
            onSave={save}
            onClose={() => {
              setSaveError(null);
              forget(editing.base);
              setEditing(null);
            }}
          />
        ) : shown ? (
          <ScheduleDetail
            key={shown.id}
            schedule={shown}
            summary={summary(shown.rule)}
            nextRun={nextRun(shown)}
            projectLabel={projectName(
              projects.find((project) => project.projectId === shown.projectId),
              tp('defaultName'),
            )}
            session={targetSession(shown.sessionId)}
            busy={busy}
            onRun={() => runNow(shown)}
            onEnabled={(enabled) => setEnabled(shown, enabled)}
            onEdit={() => setEditing({ base: shown, draft: scheduleDraft(shown) })}
            onDelete={() => remove(shown)}
          />
        ) : null}
        {shown && !editing ? (
          <section aria-label={t('history')} className="flex min-w-0 flex-col gap-3">
            <SectionLabel count={histories[shown.id]?.length ?? 0}>{t('history')}</SectionLabel>
            {histories[shown.id]?.length ? (
              <div className="min-w-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('due')}</TableHead>
                      {/* Narrow: the firing's result stacks under its time, like the list above. */}
                      <TableHead className="max-md:hidden">{t('dispatchResult')}</TableHead>
                      <TableHead>{t('runStatus')}</TableHead>
                      <TableHead>
                        <span className="sr-only">{t('openRun')}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {histories[shown.id]?.map((entry, index) => {
                      // Known to wait for the person (from the runs already read): respond.
                      const waiting = scheduleHistoryStatus(entry, runs ?? []) === 'awaiting_user';
                      return (
                        <TableRow key={entry.id} index={index}>
                          <TableCell className="tabular-nums">
                            {format.dateTime(new Date(entry.dueAt), DATE_TIME)}
                            {entry.manual ? ` · ${t('manual')}` : ''}
                            <span className="block text-caption md:hidden">
                              {t(`occurrence.${entry.status}`)}
                              {entry.detail ? ` · ${entry.detail}` : ''}
                            </span>
                          </TableCell>
                          <TableCell className="max-md:hidden">
                            {t(`occurrence.${entry.status}`)}
                            {entry.detail ? (
                              <p className="m-0 text-caption text-muted-foreground">
                                {entry.detail}
                              </p>
                            ) : null}
                          </TableCell>
                          <TableCell>{entry.runId ? runStatus(entry) : null}</TableCell>
                          <TableCell className="text-right">
                            {entry.runId ? (
                              <Button
                                variant="ghost"
                                size="compact"
                                render={
                                  <Link
                                    to="/sessions/$sessionId"
                                    params={{ sessionId: shown.sessionId }}
                                    search={{
                                      panel: 'run',
                                      view: 'run',
                                      run: entry.runId,
                                      ...(waiting ? { respond: true as const } : {}),
                                    }}
                                  />
                                }
                              >
                                {t(waiting ? 'respond' : 'openRun')}
                              </Button>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="m-0 text-body text-muted-foreground">{t('notRun')}</p>
            )}
          </section>
        ) : null}
      </Page>
    </main>
  );
}

function ScheduleDetail({
  schedule,
  summary,
  nextRun,
  projectLabel,
  session,
  busy,
  onRun,
  onEnabled,
  onEdit,
  onDelete,
}: {
  schedule: Schedule;
  summary: string;
  nextRun: string;
  projectLabel: string;
  /** Undefined until read; null when the session no longer exists. */
  session: WorkSession | null | undefined;
  busy: boolean;
  onRun(): void;
  onEnabled(enabled: boolean): void;
  onEdit(): void;
  onDelete(): void;
}) {
  const t = useTranslations('Schedules');
  const heading = useId();
  const [confirming, setConfirming] = useState(false);
  const focus = useConfirmFocus();
  const term = 'text-caption text-muted-foreground';
  return (
    <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id={heading}
          className="m-0 min-w-0 flex-1 basis-48 truncate text-title"
          style={semibold}
        >
          {schedule.title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" disabled={busy} onClick={onRun}>
            {t('runNow')}
          </Button>
          <Button variant="tertiary" disabled={busy} onClick={onEdit}>
            {t('edit')}
          </Button>
          {confirming ? (
            <>
              <Button variant="tertiary" tone="destructive" disabled={busy} onClick={onDelete}>
                {t('confirmDelete')}
              </Button>
              <Button
                ref={focus.answer}
                variant="ghost"
                onClick={() => {
                  focus.cancelled();
                  setConfirming(false);
                }}
              >
                {t('cancel')}
              </Button>
            </>
          ) : (
            <Button
              ref={focus.opener}
              variant="ghost"
              tone="destructive"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              {t('delete')}
            </Button>
          )}
        </div>
      </div>
      {/* What the row lacks. Its timing and next run show here only where the row drops them. */}
      <dl className="m-0 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1 md:hidden">
          <dt className={term}>{t('schedule')}</dt>
          <dd className="m-0 text-body">{summary}</dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1 md:hidden">
          <dt className={term}>{t('nextRun')}</dt>
          <dd className="m-0 text-body tabular-nums">{nextRun}</dd>
        </div>
        {schedule.rule.kind === 'once' ? null : (
          <div className="flex min-w-0 flex-col gap-1">
            <dt className={term}>{t('timeZone')}</dt>
            <dd className="m-0 text-body">{schedule.timezone}</dd>
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-1">
          <dt className={term}>{t('target')}</dt>
          <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1 text-body">
            <span className="truncate">{projectLabel}</span>
            <span aria-hidden className="text-muted-foreground">
              /
            </span>
            {session ? (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: schedule.sessionId }}
                className="truncate rounded-sm text-foreground hover:underline"
              >
                {session.title}
              </Link>
            ) : (
              <span className="truncate text-muted-foreground">
                {t(session === null ? 'targetMissing' : 'session')}
              </span>
            )}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <dt className={term}>{t('execution')}</dt>
          <dd className="m-0 text-body">
            {schedule.request.mode === 'live' ? t('connectedModel') : t('simulation')}
          </dd>
        </div>
      </dl>
      {/* The one control for enabled; with the row's state it is also the result of a save. */}
      <Switch
        label={t('enable')}
        checked={schedule.enabled}
        disabled={busy}
        onToggle={() => onEnabled(!schedule.enabled)}
      />
    </section>
  );
}

function ScheduleEditor({
  initial,
  refusal,
  onDraft,
  onSaveMine,
  onLoadLatest,
  sessions,
  projects,
  profiles,
  live,
  busy,
  onSave,
  onClose,
}: {
  initial: ScheduleDraft;
  refusal: SaveRefusal | null;
  onDraft(draft: ScheduleDraft): void;
  onSaveMine(draft: ScheduleDraft): void;
  onLoadLatest(): void;
  sessions: WorkSession[];
  projects: ProjectSummary[];
  profiles: string[];
  live: boolean;
  busy: boolean;
  onSave(draft: ScheduleDraft): void;
  onClose(): void;
}) {
  const t = useTranslations('Schedules');
  const tp = useTranslations('Projects');
  const [draft, setDraftState] = useState(initial);
  const setDraft = (next: ScheduleDraft) => {
    setDraftState(next);
    onDraft(next);
  };
  const [zoneUnknown, setZoneUnknown] = useState(false);
  const zone = useRef<HTMLInputElement>(null);
  const ids = useId();
  const labelClass = 'flex min-w-0 flex-col gap-1.5 text-caption text-muted-foreground';
  const checked = (send: (draft: ScheduleDraft) => void) => {
    if (knownZone(draft.timezone)) return send(draft);
    setZoneUnknown(true);
    zone.current?.focus();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    checked(onSave);
  };
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4" aria-label={t('settings')}>
      <label htmlFor={`${ids}-title`} className={labelClass}>
        {t('name')}
        <Input
          id={`${ids}-title`}
          required
          maxLength={120}
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={labelClass}>
          <span aria-hidden="true">{t('project')}</span>
          <Select
            label={t('project')}
            value={draft.projectId}
            onValueChange={(projectId) => {
              const session = sessions.find((s) => s.projectId === projectId);
              if (session)
                setDraft({
                  ...draft,
                  projectId: session.projectId,
                  sessionId: session.sessionId,
                });
            }}
            options={projects
              .filter((project) =>
                sessions.some((session) => session.projectId === project.projectId),
              )
              .map((project) => ({
                value: project.projectId,
                label: projectName(project, tp('defaultName')),
              }))}
          />
        </div>
        <div className={labelClass}>
          <span aria-hidden="true">{t('session')}</span>
          <Select
            label={t('session')}
            value={draft.sessionId}
            onValueChange={(sessionId) => {
              const session = sessions.find((s) => s.sessionId === sessionId);
              if (session)
                setDraft({
                  ...draft,
                  sessionId: session.sessionId,
                  projectId: session.projectId,
                });
            }}
            options={sessions
              .filter((session) => session.projectId === draft.projectId)
              .map((session) => ({ value: session.sessionId, label: session.title }))}
          />
        </div>
      </div>
      <label htmlFor={`${ids}-request`} className={labelClass}>
        {t('request')}
        <Textarea
          id={`${ids}-request`}
          required
          maxLength={20000}
          rows={4}
          value={draft.request.brief}
          onChange={(e) =>
            setDraft({ ...draft, request: { ...draft.request, brief: e.target.value } })
          }
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={labelClass}>
          <span aria-hidden="true">{t('repeat')}</span>
          <Select
            label={t('repeat')}
            value={draft.rule.kind}
            onValueChange={(kind) =>
              setDraft({
                ...draft,
                rule:
                  kind === 'once'
                    ? { kind: 'once', at: new Date(Date.now() + 3600000).toISOString() }
                    : kind === 'weekly'
                      ? { kind: 'weekly', time: '09:00', weekdays: [1] }
                      : { kind: 'daily', time: '09:00' },
              })
            }
            options={[
              { value: 'once', label: t('once') },
              { value: 'daily', label: t('daily') },
              { value: 'weekly', label: t('weekly') },
            ]}
          />
        </div>
        <label htmlFor={`${ids}-time`} className={labelClass}>
          {draft.rule.kind === 'once' ? t('utcTime') : t('localTime')}
          <Input
            id={`${ids}-time`}
            required
            nativeInput
            type={draft.rule.kind === 'once' ? 'datetime-local' : 'time'}
            value={draft.rule.kind === 'once' ? draft.rule.at.slice(0, 16) : draft.rule.time}
            onChange={(e) => {
              if (!e.target.value) return;
              setDraft({
                ...draft,
                rule:
                  draft.rule.kind === 'once'
                    ? { kind: 'once', at: new Date(`${e.target.value}Z`).toISOString() }
                    : { ...draft.rule, time: e.target.value },
              });
            }}
          />
        </label>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${ids}-zone`} className={labelClass}>
            {t('timeZone')}
            <Input
              ref={zone}
              id={`${ids}-zone`}
              required
              aria-invalid={zoneUnknown || undefined}
              aria-describedby={zoneUnknown ? `${ids}-zone-error` : undefined}
              value={draft.timezone}
              onChange={(e) => {
                setZoneUnknown(false);
                setDraft({ ...draft, timezone: e.target.value });
              }}
            />
          </label>
          {zoneUnknown ? (
            <p id={`${ids}-zone-error`} className="m-0 text-caption text-destructive">
              {t('zoneUnknown')}
            </p>
          ) : null}
        </div>
      </div>
      {draft.rule.kind === 'weekly' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-caption text-muted-foreground">{t('days')}</legend>
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((day) => t(`weekday.${day}`)).map((day, index) => {
              const on = draft.rule.kind === 'weekly' && draft.rule.weekdays.includes(index);
              return (
                <Button
                  key={day}
                  size="compact"
                  variant={on ? 'secondary' : 'ghost'}
                  aria-pressed={on}
                  onClick={() => {
                    if (draft.rule.kind === 'weekly')
                      setDraft({
                        ...draft,
                        rule: {
                          ...draft.rule,
                          weekdays: on
                            ? draft.rule.weekdays.filter((d) => d !== index)
                            : [...draft.rule.weekdays, index],
                        },
                      });
                  }}
                >
                  {day}
                </Button>
              );
            })}
          </div>
        </fieldset>
      ) : null}
      <p className="m-0 text-caption text-muted-foreground">{t('whenRuns')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className={labelClass}>
          <span aria-hidden="true">{t('modelProfile')}</span>
          <Select
            label={t('modelProfile')}
            value={draft.request.choice.modelProfile}
            onValueChange={(modelProfile) =>
              setDraft({
                ...draft,
                request: { ...draft.request, choice: { modelProfile } },
              })
            }
            options={[...new Set([...profiles, draft.request.choice.modelProfile])].map(
              (profile) => ({ value: profile, label: profile }),
            )}
          />
        </div>
        <div className={labelClass}>
          <span aria-hidden="true">{t('execution')}</span>
          <Select
            label={t('execution')}
            value={draft.request.mode}
            onValueChange={(value) =>
              setDraft({ ...draft, request: { ...draft.request, mode: value } })
            }
            options={[
              { value: 'mock' as const, label: t('simulation') },
              {
                value: 'live' as const,
                label: t('connectedModel'),
                disabled: !live,
              },
            ]}
          />
        </div>
        <div className={labelClass}>
          <span aria-hidden="true">{t('permissions')}</span>
          <Select
            label={t('permissions')}
            value={draft.request.permissionMode}
            onValueChange={(permissionMode) =>
              setDraft({ ...draft, request: { ...draft.request, permissionMode } })
            }
            options={[
              { value: 'ask' as const, label: t('permission.ask') },
              { value: 'accept_edits' as const, label: t('permission.accept_edits') },
              { value: 'auto' as const, label: t('permission.auto') },
            ]}
          />
        </div>
      </div>
      <p className="m-0 text-caption text-muted-foreground">{t('howRuns')}</p>
      <Switch
        label={t('enable')}
        checked={draft.enabled}
        onToggle={() => setDraft({ ...draft, enabled: !draft.enabled })}
      />
      {refusal ? (
        <Banner
          key={refusal.id}
          ref={focusOnMount}
          tabIndex={-1}
          status={refusal.conflict ? 'warning' : 'error'}
          size="compact"
        >
          <BannerTitle>{refusal.conflict ? t('changedElsewhere') : refusal.text}</BannerTitle>
          {refusal.conflict ? (
            <BannerActions>
              <Button
                variant="primary"
                size="compact"
                disabled={busy}
                onClick={() => checked(onSaveMine)}
              >
                {t('saveMine')}
              </Button>
              <Button variant="secondary" size="compact" disabled={busy} onClick={onLoadLatest}>
                {t('loadLatest')}
              </Button>
            </BannerActions>
          ) : null}
        </Banner>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} type="submit">
          {t('save')}
        </Button>
        <Button variant="ghost" type="button" onClick={onClose}>
          {t('close')}
        </Button>
      </div>
    </form>
  );
}

import { ApiError, SchedulesApi } from '@corral/client';
import {
  Identifier,
  type Schedule,
  type ScheduleCondition,
  ScheduleDraft,
  type ScheduledOccurrence,
  type ScheduleRule,
} from '@corral/contracts';
import {
  Button,
  cn,
  focusRingOutside,
  Input,
  ModelSelect,
  profileChoices,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import {
  type RefObject,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useFormatter, useTimeZone, useTranslations } from 'use-intl';
import { z } from 'zod';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { modelChoiceFor, sessionRunMode } from '../../workbench/modelChoice.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { SettingsEmpty, SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useScheduleOccurrences, useSchedules } from '../../workbench/scheduleData.ts';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useModelProfiles } from '../../workbench/useModels.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';
import { useWorkspaceReading } from '../../workbench/workspaceReading.ts';
import {
  SettingsFormDialog,
  SettingsRow,
  SettingsRowActions,
  SettingsRowRemove,
} from './SettingsRow.tsx';

const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const HOUR = 3_600_000;
const MINUTE = 60_000;
const PAGE = 20;
const CONDITIONS: ScheduleCondition[] = ['always', 'files_changed', 'pull_requests_changed'];

const creation = ScheduleDraft.safeExtend({ commandId: Identifier });
const manualRun = z.strictObject({
  scheduleId: Identifier,
  expectedRevision: z.int().positive(),
  commandId: Identifier,
});

function useScheduleCommand<T extends { commandId: string }>(scope: string, schema: z.ZodType<T>) {
  const { workspaceId, mode } = useServices();
  const key = `corral:schedules:v1:${workspaceId ?? mode}:${scope}`;
  const subscribe = useCallback(
    (notify: () => void) => {
      window.addEventListener(key, notify);
      return () => window.removeEventListener(key, notify);
    },
    [key],
  );
  const read = () => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const saved = useSyncExternalStore(subscribe, read, () => null);
  const pending = useMemo(() => {
    try {
      return saved ? schema.parse(JSON.parse(saved)) : null;
    } catch {
      return null;
    }
  }, [saved, schema]);
  const send = async <R,>(build: () => T, deliver: (command: T) => Promise<R>) => {
    const command = pending ?? build();
    const value = JSON.stringify(command);
    sessionStorage.setItem(key, value);
    const clear = () => {
      if (read() === value) sessionStorage.removeItem(key);
    };
    try {
      const result = await deliver(command);
      clear();
      return result;
    } catch (error) {
      if (error instanceof ApiError && [400, 404, 409].includes(error.status)) clear();
      throw error;
    } finally {
      window.dispatchEvent(new Event(key));
    }
  };
  return { pending, send };
}

type When = 'weekdays' | 'daily' | 'hourly' | 'weekly' | 'once' | 'interval';
type Problem = 'conflict' | 'missing' | 'again' | 'invalid';

interface Form {
  title: string;
  brief: string;
  when: When;
  time: string;
  days: number[];
  at: string;
  minutes: string;
  where: string;
  condition: ScheduleCondition;
  model: string;
}

function problemOf(error: unknown): Problem {
  if (error instanceof ApiError) {
    if (error.code === 'REVISION_CONFLICT') return 'conflict';
    if (error.code === 'TARGET_NOT_FOUND') return 'missing';
    if (error.code === 'SCHEMA_INVALID') return 'invalid';
  }
  return 'again';
}

function useStamp() {
  const format = useFormatter();
  return (iso: string, timeZone?: string) =>
    format.dateTime(new Date(iso), {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...(timeZone ? { timeZone } : {}),
    });
}

function useWhen() {
  const t = useTranslations('Schedules');
  const format = useFormatter();
  const stamp = useStamp();
  const windowZone = useTimeZone();
  const day = (weekday: number) =>
    format.dateTime(new Date(Date.UTC(2024, 0, 7 + weekday)), {
      weekday: 'short',
      timeZone: 'UTC',
    });
  return (schedule: Schedule) => {
    const rule = schedule.rule;
    const zone = schedule.timezone !== windowZone ? ` (${schedule.timezone})` : '';
    switch (rule.kind) {
      case 'daily':
        return t('when.daily', { time: rule.time + zone });
      case 'weekly':
        return rule.weekdays.length === 5 && WEEKDAYS.every((d) => rule.weekdays.includes(d))
          ? t('when.weekdays', { time: rule.time + zone })
          : t('when.weekly', {
              time: rule.time + zone,
              days: WEEK.filter((d) => rule.weekdays.includes(d))
                .map(day)
                .join(t('daySeparator')),
            });
      case 'interval':
        return rule.everyMs === HOUR
          ? t('when.hourly')
          : t('when.interval', { minutes: Math.round(rule.everyMs / MINUTE) });
      case 'once':
        return t('when.once', { time: stamp(rule.at, schedule.timezone) + zone });
    }
  };
}

export function Schedules({ projectId }: { projectId: string }) {
  const t = useTranslations('Schedules');
  const commands = useTranslations('RunCommands');
  const api = useServerApi(SchedulesApi);
  const create = useScheduleCommand(`create:${projectId}`, creation);
  const [version, reread] = useState(0);
  const read = useSchedules(version);
  const [held, setHeld] = useState<Record<string, Schedule> | null>(null);
  if (held && read.state === 'ready') setHeld(null);
  const { item } = useSettingsNavigation();
  const scheduled = item?.startsWith('schedule:') ? item.slice('schedule:'.length) : null;
  const [openId, setOpenId] = useState<string | null>(scheduled);
  const [editor, setEditor] = useState<{
    schedule?: Schedule;
    opener: RefObject<HTMLElement | null>;
  } | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const listed = read.value?.schedules ?? [];
  const schedules = [
    ...listed.map((item) => {
      const kept = held?.[item.id];
      return kept && (kept.deletedAt || kept.revision > item.revision) ? kept : item;
    }),
    ...Object.values(held ?? {}).filter((item) => !listed.some((each) => each.id === item.id)),
  ].filter((item) => item.projectId === projectId && !item.deletedAt);
  const refresh = () => reread((n) => n + 1);
  const keep = (schedule: Schedule) => {
    setHeld((all) => ({ ...all, [schedule.id]: schedule }));
    refresh();
  };
  if (!api) return null;
  return (
    <SettingsGroup
      {...settingsRowTarget(item, 'schedule-list')}
      title={t('section')}
      count={schedules.length || undefined}
      bare
      aside={
        <Button
          ref={add}
          variant="tertiary"
          size="compact"
          onClick={() => setEditor({ opener: add as RefObject<HTMLElement | null> })}
        >
          <Plus size={16} />
          {create.pending ? commands('retrySameCommand') : t('new')}
        </Button>
      }
    >
      {read.state === 'failed' && !read.value ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-body">
            {t('problem.readFailed')}
          </p>
          <Button size="compact" variant="tertiary" onClick={refresh}>
            {t('retry')}
          </Button>
        </div>
      ) : read.value && !schedules.length ? (
        <SettingsEmpty>{t('empty')}</SettingsEmpty>
      ) : schedules.length ? (
        <ul
          aria-label={t('section')}
          className="settings-list divide-y divide-border overflow-hidden"
        >
          {schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              api={api}
              schedule={schedule}
              open={openId === schedule.id}
              onToggle={() => setOpenId((id) => (id === schedule.id ? null : schedule.id))}
              onSaved={keep}
              onStale={refresh}
              onEdit={(opener) => setEditor({ schedule, opener })}
              onRemoved={(removed) => {
                keep(removed);
                add.current?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      {editor ? (
        <ScheduleDialog
          save={(draft) =>
            editor.schedule
              ? api.update(editor.schedule.id, editor.schedule.revision, draft)
              : create.send(
                  () => ({ ...draft, commandId: newCommandId() }),
                  (command) => api.create(command),
                )
          }
          pending={editor.schedule ? null : create.pending}
          projectId={projectId}
          {...(editor.schedule ? { schedule: editor.schedule } : {})}
          returnFocus={editor.opener}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            keep(saved);
            setEditor(null);
          }}
          onStale={refresh}
        />
      ) : null}
    </SettingsGroup>
  );
}

function ScheduleRow({
  api,
  schedule,
  open,
  onToggle,
  onSaved,
  onStale,
  onEdit,
  onRemoved,
}: {
  api: SchedulesApi;
  schedule: Schedule;
  open: boolean;
  onToggle: () => void;
  onSaved: (schedule: Schedule) => void;
  onStale: () => void;
  onEdit: (opener: RefObject<HTMLElement | null>) => void;
  onRemoved: (schedule: Schedule) => void;
}) {
  const t = useTranslations('Schedules');
  const commands = useTranslations('RunCommands');
  const result = useTranslations('WorkResult');
  const when = useWhen();
  const stamp = useStamp();
  const errorId = useId();
  const [busy, setBusy] = useState<'switch' | 'run' | 'remove' | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [latest, setLatest] = useState<ScheduledOccurrence | null>(null);
  const [history, rehistory] = useState(0);
  const run = useScheduleCommand(`run:${schedule.id}`, manualRun);
  const edit = useRef<HTMLButtonElement>(null);
  const perform = async (kind: 'switch' | 'run' | 'remove', work: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      const found = problemOf(error);
      if (found === 'missing') {
        onRemoved({ ...schedule, deletedAt: new Date().toISOString() });
        return;
      }
      setProblem(found);
      if (found === 'conflict') onStale();
    } finally {
      setBusy(null);
    }
  };
  const runNow = () =>
    perform('run', async () => {
      const made = await run.send(
        () => ({
          scheduleId: schedule.id,
          expectedRevision: schedule.revision,
          commandId: newCommandId(),
        }),
        ({ scheduleId, ...command }) => api.runNow(scheduleId, command),
      );
      setLatest(made);
      rehistory((n) => n + 1);
    });
  const meta = [
    when(schedule),
    schedule.condition === 'always' ? '' : t(`condition.${schedule.condition}`),
    schedule.enabled && schedule.nextAt ? t('next', { time: stamp(schedule.nextAt) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const uncertain = run.pending && busy !== 'run';
  const error = uncertain ? result('lost') : problem ? t(`problem.${problem}`) : null;
  const note = error ? (
    <p role="alert" id={errorId} className="text-caption text-destructive">
      {error}
    </p>
  ) : null;
  return (
    <SettingsRow
      name={schedule.title}
      meta={meta}
      open={open}
      onToggle={onToggle}
      note={note}
      control={
        <Switch
          label={t('follow', { name: schedule.title })}
          checked={schedule.enabled}
          aria-busy={busy === 'switch'}
          aria-disabled={busy !== null}
          aria-describedby={problem && !uncertain ? errorId : undefined}
          className="-mr-3 [&>span:last-child]:sr-only"
          onToggle={() =>
            void perform('switch', async () =>
              onSaved(await api.setEnabled(schedule.id, schedule.revision, !schedule.enabled)),
            )
          }
        />
      }
    >
      <p className="whitespace-pre-wrap break-words text-body">{schedule.request.brief}</p>
      <Destination schedule={schedule} />
      <SettingsRowActions>
        <Button
          variant="tertiary"
          size="compact"
          aria-busy={busy === 'run'}
          aria-disabled={busy !== null}
          aria-describedby={uncertain ? errorId : undefined}
          onClick={() => void runNow()}
        >
          {run.pending ? commands('retrySameCommand') : t('runNow')}
        </Button>
        <Button
          ref={edit}
          variant="tertiary"
          size="compact"
          onClick={() => onEdit(edit as RefObject<HTMLElement | null>)}
        >
          {t('edit')}
        </Button>
        <SettingsRowRemove
          key={schedule.revision}
          label={t('delete')}
          title={t('deleteTitle', { name: schedule.title })}
          description={t('deleteBody')}
          cancelLabel={t('cancel')}
          disabled={busy !== null}
          onConfirm={() =>
            void perform('remove', async () => {
              await api.remove(schedule.id, schedule.revision);
              onRemoved({ ...schedule, deletedAt: new Date().toISOString() });
            })
          }
        />
      </SettingsRowActions>
      {open ? <History scheduleId={schedule.id} latest={latest} revision={history} /> : null}
    </SettingsRow>
  );
}

function Destination({ schedule }: { schedule: Schedule }) {
  const t = useTranslations('Schedules');
  const { repository } = useServices();
  const destination = schedule.destination;
  const sessions = useWorkspaceReading(['schedule-destination', schedule.projectId], 0, () =>
    destination.kind === 'existing'
      ? repository.listSessions(schedule.projectId)
      : Promise.resolve([]),
  );
  const where =
    destination.kind === 'new'
      ? t(`destination.${destination.target}`)
      : (sessions.value?.find((session) => session.sessionId === destination.sessionId)?.title ??
        '');
  return where ? <p className="text-caption text-muted-foreground">{where}</p> : null;
}

function History({
  scheduleId,
  latest,
  revision,
}: {
  scheduleId: string;
  latest: ScheduledOccurrence | null;
  revision: number;
}) {
  const t = useTranslations('Schedules');
  const first = useScheduleOccurrences(scheduleId, { limit: PAGE }, revision);
  const page = first.value?.occurrences ?? [];
  const rows = latest && !page.some((item) => item.id === latest.id) ? [latest, ...page] : page;
  if (!first.value && !latest) return null;
  if (!rows.length) return <p className="text-caption text-muted-foreground">{t('noHistory')}</p>;
  return (
    <ol aria-label={t('history')} className="flex flex-col gap-2">
      {rows.map((occurrence) => (
        <Occurrence key={occurrence.id} occurrence={occurrence} />
      ))}
      {first.value?.nextCursor ? (
        <Earlier scheduleId={scheduleId} before={first.value.nextCursor} />
      ) : null}
    </ol>
  );
}

function Earlier({ scheduleId, before }: { scheduleId: string; before: string }) {
  const t = useTranslations('Schedules');
  const [shown, setShown] = useState(false);
  if (!shown)
    return (
      <li>
        <Button variant="tertiary" size="compact" onClick={() => setShown(true)}>
          {t('earlier')}
        </Button>
      </li>
    );
  return <OlderPage scheduleId={scheduleId} before={before} />;
}

function OlderPage({ scheduleId, before }: { scheduleId: string; before: string }) {
  const read = useScheduleOccurrences(scheduleId, { before, limit: PAGE });
  return (
    <>
      {(read.value?.occurrences ?? []).map((occurrence) => (
        <Occurrence key={occurrence.id} occurrence={occurrence} />
      ))}
      {read.value?.nextCursor ? (
        <Earlier scheduleId={scheduleId} before={read.value.nextCursor} />
      ) : null}
    </>
  );
}

function Occurrence({ occurrence }: { occurrence: ScheduledOccurrence }) {
  const t = useTranslations('Schedules');
  const p = useTranslations('Permission');
  const modes = useTranslations('Composer.permissionMode');
  const stamp = useStamp();
  const due = occurrence.missedThrough
    ? t('window', { from: stamp(occurrence.dueAt), through: stamp(occurrence.missedThrough) })
    : stamp(occurrence.dueAt);
  const permission =
    occurrence.permissionMode && occurrence.permissionModeSource
      ? `${p('label')} ${modes(occurrence.permissionMode)} · ${p(`source.${occurrence.permissionModeSource}`)}`
      : null;
  const linkClass = cn(
    'ml-auto rounded-sm text-muted-foreground underline underline-offset-2 hover:text-foreground',
    focusRingOutside,
  );
  return (
    <li className="flex flex-col gap-0.5 text-caption">
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <time dateTime={occurrence.dueAt} className="tabular-nums text-muted-foreground">
          {due}
        </time>
        <span>
          {occurrence.manual ? `${t('manual')} · ` : ''}
          {t(`outcome.${occurrence.outcome ?? 'pending'}`)}
        </span>
        {permission ? <span className="text-muted-foreground">{permission}</span> : null}
        {occurrence.runId ? (
          occurrence.sessionId ? (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: occurrence.sessionId }}
              search={{ panel: 'run', run: occurrence.runId, view: 'run' }}
              className={linkClass}
            >
              {t('openRun')}
            </Link>
          ) : (
            <Link
              to="/runs/$runId"
              params={{ runId: occurrence.runId }}
              search={{ view: 'run' }}
              className={linkClass}
            >
              {t('openRun')}
            </Link>
          )
        ) : null}
      </span>
      {occurrence.reason ? (
        <span className="text-muted-foreground">{t(`reason.${occurrence.reason}`)}</span>
      ) : null}
    </li>
  );
}

function nextHour() {
  const at = new Date(Date.now() + HOUR);
  at.setMinutes(0, 0, 0);
  return localInput(at);
}

function localInput(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formOf(schedule: ScheduleDraft | undefined): Form {
  const blank: Form = {
    title: '',
    brief: '',
    when: 'weekdays',
    time: '09:00',
    days: WEEKDAYS,
    at: nextHour(),
    minutes: '15',
    where: 'worktree',
    condition: 'always',
    model: '',
  };
  if (!schedule) return blank;
  const rule = schedule.rule;
  const destination = schedule.destination;
  const form: Form = {
    ...blank,
    title: schedule.title,
    brief: schedule.request.brief,
    model: schedule.request.choice.modelProfile,
    condition: schedule.condition,
    where: destination.kind === 'new' ? destination.target : `session:${destination.sessionId}`,
  };
  switch (rule.kind) {
    case 'daily':
      return { ...form, when: 'daily', time: rule.time };
    case 'weekly':
      return rule.weekdays.length === 5 && WEEKDAYS.every((d) => rule.weekdays.includes(d))
        ? { ...form, when: 'weekdays', time: rule.time }
        : { ...form, when: 'weekly', time: rule.time, days: rule.weekdays };
    case 'interval':
      return rule.everyMs === HOUR
        ? { ...form, when: 'hourly' }
        : { ...form, when: 'interval', minutes: String(Math.round(rule.everyMs / MINUTE)) };
    case 'once':
      return { ...form, when: 'once', at: localInput(new Date(rule.at)) };
  }
}

function ruleOf(form: Form): ScheduleRule | null {
  switch (form.when) {
    case 'weekdays':
      return form.time ? { kind: 'weekly', time: form.time, weekdays: WEEKDAYS } : null;
    case 'daily':
      return form.time ? { kind: 'daily', time: form.time } : null;
    case 'hourly':
      return { kind: 'interval', everyMs: HOUR };
    case 'weekly':
      return form.time && form.days.length
        ? { kind: 'weekly', time: form.time, weekdays: WEEK.filter((d) => form.days.includes(d)) }
        : null;
    case 'once': {
      const at = new Date(form.at);
      return Number.isNaN(at.getTime()) ? null : { kind: 'once', at: at.toISOString() };
    }
    case 'interval': {
      const minutes = Number(form.minutes);
      return Number.isInteger(minutes) && minutes >= 1
        ? { kind: 'interval', everyMs: minutes * MINUTE }
        : null;
    }
  }
}

function ScheduleDialog({
  save,
  pending,
  projectId,
  schedule,
  returnFocus,
  onClose,
  onSaved,
  onStale,
}: {
  save: (draft: ScheduleDraft) => Promise<Schedule>;
  pending: ScheduleDraft | null;
  projectId: string;
  schedule?: Schedule;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: (schedule: Schedule) => void;
  onStale: () => void;
}) {
  const t = useTranslations('Schedules');
  const commands = useTranslations('RunCommands');
  const result = useTranslations('WorkResult');
  const tm = useTranslations('ModelSelect');
  const tn = useTranslations('Connections');
  const { repository, mode, live } = useServices();
  const profiles = useModelProfiles();
  const windowZone = useTimeZone();
  const zone =
    schedule?.timezone ??
    pending?.timezone ??
    windowZone ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const runMode = sessionRunMode(mode, live);
  const [initial] = useState(() => formOf(schedule ?? pending ?? undefined));
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const sessions = useWorkspaceReading(['schedule-sessions', projectId], 0, () =>
    repository.listSessions(projectId),
  );
  const open = (sessions.value ?? []).filter(
    (session) =>
      form.where === `session:${session.sessionId}` || !(session.meeting || session.archivedAt),
  );
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));
  const rule = ruleOf(form);
  const fresh = !form.where.startsWith('session:');
  const format = useFormatter();
  const model = form.model || modelChoiceFor(null, profiles).modelProfile;
  const submit = async () => {
    if (!rule) return;
    setBusy(true);
    setProblem(null);
    const choice =
      schedule && schedule.request.choice.modelProfile === model
        ? schedule.request.choice
        : { modelProfile: model };
    const settings = schedule?.request ?? {};
    const draft: ScheduleDraft = {
      title: form.title.trim(),
      projectId,
      destination: fresh
        ? { kind: 'new', target: form.where === 'direct' ? 'direct' : 'worktree' }
        : { kind: 'existing', sessionId: form.where.slice('session:'.length) },
      timezone: zone,
      rule,
      condition: form.when === 'once' ? 'always' : form.condition,
      request: {
        ...settings,
        brief: form.brief.trim(),
        choice,
        mode: runMode,
      },
    };
    try {
      onSaved(await save(draft));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      const found = problemOf(error);
      setProblem(found);
      if (found === 'conflict' || found === 'missing') onStale();
    } finally {
      setBusy(false);
    }
  };
  const presets: When[] = ['weekdays', 'daily', 'hourly', 'weekly', 'once', 'interval'];
  const timed = form.when === 'weekdays' || form.when === 'daily' || form.when === 'weekly';
  const fields = (
    <fieldset className="contents" disabled={Boolean(pending)}>
      <label className="flex flex-col gap-1">
        {t('fields.name')}
        <Input
          value={form.title}
          maxLength={120}
          onChange={(event) => set({ title: event.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t('fields.request')}
        <Textarea
          rows={4}
          value={form.brief}
          onChange={(event) => set({ brief: event.target.value })}
        />
      </label>
      <div className="flex flex-col gap-1">
        <span aria-hidden>{t('fields.when')}</span>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            label={t('fields.when')}
            value={form.when}
            options={presets.map((value) => ({
              value,
              label: t(`presets.${value}`),
              separatorBefore: value === 'weekly',
            }))}
            onValueChange={(when) => set({ when })}
          />
          {form.when === 'weekly' ? (
            <fieldset className="flex flex-wrap items-center gap-1">
              <legend className="sr-only">{t('fields.days')}</legend>
              {WEEK.map((weekday) => {
                const pressed = form.days.includes(weekday);
                return (
                  <Button
                    key={weekday}
                    size="compact"
                    variant="ghost"
                    aria-pressed={pressed}
                    onClick={() =>
                      set({
                        days: pressed
                          ? form.days.filter((d) => d !== weekday)
                          : [...form.days, weekday],
                      })
                    }
                  >
                    {format.dateTime(new Date(Date.UTC(2024, 0, 7 + weekday)), {
                      weekday: 'short',
                      timeZone: 'UTC',
                    })}
                  </Button>
                );
              })}
            </fieldset>
          ) : null}
          {timed ? (
            <Input
              type="time"
              aria-label={t('fields.time')}
              className="w-32"
              value={form.time}
              onChange={(event) => set({ time: event.target.value })}
            />
          ) : form.when === 'once' ? (
            <Input
              type="datetime-local"
              aria-label={t('fields.at')}
              className="w-56"
              value={form.at}
              onChange={(event) => set({ at: event.target.value })}
            />
          ) : form.when === 'interval' ? (
            <label className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                className="w-24"
                value={form.minutes}
                onChange={(event) => set({ minutes: event.target.value })}
              />
              {t('fields.minutes')}
            </label>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span aria-hidden>{t('fields.where')}</span>
        <Select
          label={t('fields.where')}
          value={form.where}
          options={[
            { value: 'worktree', label: t('destination.worktree') },
            { value: 'direct', label: t('destination.direct') },
            ...open.map((session, index) => ({
              value: `session:${session.sessionId}`,
              label: session.title,
              separatorBefore: index === 0,
            })),
          ]}
          onValueChange={(where) => set({ where })}
        />
      </div>
      {form.when === 'once' ? null : (
        <div className="flex flex-col gap-1">
          <span aria-hidden>{t('fields.condition')}</span>
          <Select
            label={t('fields.condition')}
            value={form.condition}
            options={CONDITIONS.map((value) => ({ value, label: t(`condition.${value}`) }))}
            onValueChange={(condition) => set({ condition })}
          />
        </div>
      )}
      {fresh && runMode === 'live' ? (
        <div className="flex flex-col gap-1">
          <span aria-hidden>{t('fields.model')}</span>
          <ModelSelect
            label={t('fields.model')}
            value={model}
            options={profileChoices(profiles ?? [], {
              profiles: tm('profiles'),
              unavailable: tm('unavailable'),
              environment: tn('environmentCredential'),
            })}
            onValueChange={(model) => set({ model })}
          />
        </div>
      ) : null}
    </fieldset>
  );
  return (
    <SettingsFormDialog
      title={schedule ? t('editTitle') : t('new')}
      dirty={JSON.stringify(form) !== JSON.stringify(initial)}
      busy={busy}
      error={pending && !busy ? result('lost') : problem ? t(`problem.${problem}`) : ''}
      cancelLabel={t('cancel')}
      submitLabel={pending ? commands('retrySameCommand') : schedule ? t('save') : t('create')}
      submitDisabled={!form.title.trim() || !form.brief.trim() || !rule}
      returnFocus={returnFocus}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {fields}
    </SettingsFormDialog>
  );
}

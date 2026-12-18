import { ApiError, SchedulesApi } from '@corral/client';
import type { Schedule, ScheduleDraft, ScheduledOccurrence, ScheduleRule } from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  focusRing,
  Input,
  ModelSelect,
  profileChoices,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type RefObject, useId, useRef, useState } from 'react';
import { useFormatter, useTimeZone, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { modelChoiceFor, sessionRunMode } from '../../workbench/modelChoice.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { usePlaybookSelect } from '../../workbench/PlaybookSelect.tsx';
import { useScheduleOccurrences, useSchedules } from '../../workbench/scheduleData.ts';
import { useModelProfiles } from '../../workbench/useModels.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';
import { useWorkspaceReading } from '../../workbench/workspaceReading.ts';
import { SettingsLayout } from './SettingsPage.tsx';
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
  model: string;
}

export function ScheduleSettingsPage() {
  const { mode } = useServices();
  const { projectId } = useSettingsNavigation();
  const t = useTranslations('Schedules');
  return (
    <SettingsLayout active="schedules">
      <main className="settings-content">
        {mode !== 'server' ? (
          <p className="text-body text-muted-foreground">{t('localOnly')}</p>
        ) : projectId ? (
          <Schedules key={projectId} projectId={projectId} />
        ) : null}
      </main>
    </SettingsLayout>
  );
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
  const api = useServerApi(SchedulesApi);
  const [version, reread] = useState(0);
  const read = useSchedules(version);
  const [held, setHeld] = useState<Record<string, Schedule>>({});
  const { item } = useSettingsNavigation();
  const [openId, setOpenId] = useState<string | null>(item ?? null);
  const [editor, setEditor] = useState<{
    schedule?: Schedule;
    opener: RefObject<HTMLElement | null>;
  } | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const listed = read.value?.schedules ?? [];
  const schedules = [
    ...listed.map((item) => {
      const kept = held[item.id];
      return kept && kept.revision > item.revision ? kept : item;
    }),
    ...Object.values(held).filter((item) => !listed.some((each) => each.id === item.id)),
  ].filter((item) => item.projectId === projectId && !item.deletedAt);
  const keep = (schedule: Schedule) => setHeld((all) => ({ ...all, [schedule.id]: schedule }));
  const refresh = () => reread((n) => n + 1);
  if (!api) return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button
          ref={add}
          variant="tertiary"
          onClick={() => setEditor({ opener: add as RefObject<HTMLElement | null> })}
        >
          <Plus size={16} />
          {t('new')}
        </Button>
      </div>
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
        <p className="text-body text-muted-foreground">{t('empty')}</p>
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
                refresh();
                add.current?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      {editor ? (
        <ScheduleDialog
          api={api}
          projectId={projectId}
          {...(editor.schedule ? { schedule: editor.schedule } : {})}
          returnFocus={editor.opener}
          onClose={() => setEditor(null)}
          onSaved={(saved) => {
            keep(saved);
            refresh();
            setEditor(null);
          }}
          onStale={refresh}
        />
      ) : null}
    </div>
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
  const when = useWhen();
  const stamp = useStamp();
  const errorId = useId();
  const [busy, setBusy] = useState<'switch' | 'run' | 'remove' | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [latest, setLatest] = useState<ScheduledOccurrence | null>(null);
  const [history, rehistory] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const command = useRef<string | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLElement | null>(null);
  const perform = async (kind: 'switch' | 'run' | 'remove', work: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      const found = problemOf(error);
      setProblem(found === 'missing' ? 'conflict' : found);
      if (found === 'conflict' || found === 'missing') onStale();
    } finally {
      setBusy(null);
    }
  };
  const runNow = () =>
    perform('run', async () => {
      command.current ??= newCommandId();
      const sent = command.current;
      try {
        const made = await api.runNow(schedule.id, {
          commandId: sent,
          expectedRevision: schedule.revision,
        });
        setLatest(made);
        rehistory((n) => n + 1);
        command.current = null;
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) command.current = null;
        throw error;
      }
    });
  const meta = [
    when(schedule),
    schedule.enabled && schedule.nextAt ? t('next', { time: stamp(schedule.nextAt) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const note = problem ? (
    <p role="alert" id={errorId} className="text-caption text-danger">
      {t(`problem.${problem}`)}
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
          aria-describedby={problem ? errorId : undefined}
          className="[&>span:last-child]:sr-only"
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
          onClick={() => void runNow()}
        >
          {t('runNow')}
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
          label={t('delete')}
          disabled={busy !== null}
          onClick={() => {
            remove.current = document.activeElement as HTMLElement | null;
            setConfirming(true);
          }}
        />
      </SettingsRowActions>
      {open ? <History scheduleId={schedule.id} latest={latest} revision={history} /> : null}
      <Dialog open={confirming} onOpenChange={(next) => !next && setConfirming(false)}>
        <DialogContent className="p-6" showCloseButton={false} finalFocus={remove}>
          <DialogTitle>{t('deleteTitle', { name: schedule.title })}</DialogTitle>
          <DialogDescription className="my-4">{t('deleteBody')}</DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="tertiary" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button
              tone="destructive"
              onClick={() => {
                setConfirming(false);
                void perform('remove', async () => {
                  await api.remove(schedule.id, schedule.revision);
                  onRemoved({ ...schedule, deletedAt: new Date().toISOString() });
                });
              }}
            >
              {t('delete')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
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
    focusRing,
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

function formOf(schedule: Schedule | undefined): Form {
  const blank: Form = {
    title: '',
    brief: '',
    when: 'weekdays',
    time: '09:00',
    days: WEEKDAYS,
    at: nextHour(),
    minutes: '15',
    where: 'worktree',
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
  api,
  projectId,
  schedule,
  returnFocus,
  onClose,
  onSaved,
  onStale,
}: {
  api: SchedulesApi;
  projectId: string;
  schedule?: Schedule;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: (schedule: Schedule) => void;
  onStale: () => void;
}) {
  const t = useTranslations('Schedules');
  const tm = useTranslations('ModelSelect');
  const { repository, mode, live } = useServices();
  const profiles = useModelProfiles();
  const zone = useTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const runMode = sessionRunMode(mode, live);
  const [form, setForm] = useState(() => formOf(schedule));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const sessions = useWorkspaceReading(['schedule-sessions', projectId], 0, () =>
    repository.listSessions(projectId),
  );
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));
  const rule = ruleOf(form);
  const fresh = !form.where.startsWith('session:');
  const format = useFormatter();
  const books = usePlaybookSelect({
    projectId,
    sessionId: fresh ? undefined : form.where.slice('session:'.length),
    active: true,
    initial: schedule?.request,
    profiles,
    disabled: busy,
    freshCopy: form.where === 'worktree',
  });
  const model = form.model || modelChoiceFor(null, profiles).modelProfile;
  const submit = async () => {
    if (!rule || books.unavailable) return;
    setBusy(true);
    setProblem(null);
    const choice =
      schedule && schedule.request.choice.modelProfile === model
        ? schedule.request.choice
        : { modelProfile: model };
    const { playbook: _previous, reviewer: _model, ...settings } = schedule?.request ?? {};
    const draft: ScheduleDraft = {
      title: form.title.trim(),
      projectId,
      destination: fresh
        ? { kind: 'new', target: form.where === 'direct' ? 'direct' : 'worktree' }
        : { kind: 'existing', sessionId: form.where.slice('session:'.length) },
      timezone: zone,
      rule,
      request: {
        ...settings,
        ...books.execution,
        brief: form.brief.trim(),
        choice,
        mode: runMode,
      },
    };
    try {
      onSaved(
        schedule
          ? await api.update(schedule.id, schedule.revision, draft)
          : await api.create(draft),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      const found = problemOf(error);
      setProblem(found);
      if (found === 'conflict') onStale();
    } finally {
      setBusy(false);
    }
  };
  const presets: When[] = ['weekdays', 'daily', 'hourly', 'weekly', 'once', 'interval'];
  const timed = form.when === 'weekdays' || form.when === 'daily' || form.when === 'weekly';
  return (
    <SettingsFormDialog
      title={schedule ? t('editTitle') : t('new')}
      busy={busy}
      error={problem ? t(`problem.${problem}`) : ''}
      cancelLabel={t('cancel')}
      submitLabel={schedule ? t('save') : t('create')}
      submitDisabled={!form.title.trim() || !form.brief.trim() || !rule || books.unavailable}
      returnFocus={returnFocus}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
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
                    variant={pressed ? 'secondary' : 'ghost'}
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
            ...(sessions.value ?? []).map((session, index) => ({
              value: `session:${session.sessionId}`,
              label: session.title,
              separatorBefore: index === 0,
            })),
          ]}
          onValueChange={(where) => set({ where })}
        />
      </div>
      {fresh && runMode === 'live' ? (
        <div className="flex flex-col gap-1">
          <span aria-hidden>{t('fields.model')}</span>
          <ModelSelect
            label={t('fields.model')}
            value={model}
            options={profileChoices(profiles ?? [], {
              profiles: tm('profiles'),
              unavailable: tm('unavailable'),
            })}
            onValueChange={(model) => set({ model })}
          />
        </div>
      ) : null}
      {books.control}
    </SettingsFormDialog>
  );
}

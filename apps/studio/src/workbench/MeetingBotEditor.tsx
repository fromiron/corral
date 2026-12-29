import {
  MEETING_BOT_FACES,
  type MeetingBot,
  type MeetingBotDraft,
  type MeetingBotFace,
  type MeetingConfig,
  type ModelChoice,
  type PetFace,
  TEAM_BOTS_MAX,
} from '@corral/contracts';
import { canonicalJson } from '@corral/core';
import {
  AgentAvatar,
  BotFace,
  BotFigure,
  BusyStatus,
  Button,
  CheckboxGroup,
  CheckboxItem,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  fontWeights,
  Input,
  isPetFace,
  ScrollArea,
  Textarea,
  Tooltip,
} from '@corral/react/components';
import { Plus, X } from '@corral/react/icons';
import { type FormEvent, type ReactNode, type Ref, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useAssistant } from './assistant.ts';
import { downloadJson, jsonFileName } from './jsonFile.ts';
import {
  aliasProblem,
  type BotCard,
  differsFrom,
  newBotId,
  newTeamId,
  parseAliases,
  type TeamCard,
  useMeetingBots,
} from './meetingBots.ts';
import { useMeetingModels } from './meetingModels.tsx';
import { freeName } from './meetingRoster.ts';
import { HatchPetButton, HatchPetDialog } from './pet/HatchPet.tsx';
import { readPetPackage } from './pet/petPackage.ts';
import { useReading } from './reading.ts';
import { writeTeamFile } from './teamFile.ts';

type Problem = 'conflict' | 'saveFailed' | 'deleteFailed' | 'nameUsed';

export const problemOf = (error: unknown): Problem =>
  error instanceof Error && 'code' in error && error.code === 'REVISION_CONFLICT'
    ? 'conflict'
    : 'saveFailed';

const removeProblem = (error: unknown): Problem =>
  problemOf(error) === 'conflict' ? 'conflict' : 'deleteFailed';

export function useSaving<T = unknown>(reload: () => Promise<void>, onDone: (saved: T) => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const act = async (work: () => Promise<T>, failed: (error: unknown) => Problem) => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await work();
      await reload();
      onDone(saved);
    } catch (error) {
      setProblem(failed(error));
      if (failed(error) === 'conflict') await reload();
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, setProblem, act };
}

export function BotSummary({
  bot,
  size = 36,
}: {
  bot: Pick<BotCard, 'name' | 'role' | 'description'> & { face?: MeetingBotFace | undefined };
  size?: number;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <AgentAvatar name={bot.name} face={bot.face} size={size} round />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2 text-body">
          <span
            className="max-w-full shrink-0 truncate"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {bot.name}
          </span>
          {bot.role ? (
            <span className="min-w-0 truncate text-caption text-muted-foreground">{bot.role}</span>
          ) : null}
        </span>
        {bot.description ? (
          <span className="truncate text-caption text-muted-foreground">{bot.description}</span>
        ) : null}
      </span>
    </span>
  );
}

export function BotPickList({
  bots,
  chosen,
  onChange,
  max = TEAM_BOTS_MAX,
  modelOf,
  searchRef,
}: {
  bots: readonly BotCard[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  max?: number;
  modelOf?: (bot: BotCard) => string | undefined;
  searchRef?: Ref<HTMLInputElement>;
}) {
  const t = useTranslations('MeetingBots');
  const [query, setQuery] = useState('');
  const [making, setMaking] = useState<string | null>(null);
  const wanted = query.trim().toLocaleLowerCase();
  const shown = bots.filter((bot) =>
    [bot.name, bot.role, bot.description, ...(bot.aliases ?? [])].some((text) =>
      text?.toLocaleLowerCase().includes(wanted),
    ),
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {making === null ? null : (
        <BotEditor
          name={making}
          onSaved={(botId) => {
            setQuery('');
            if (chosen.length < max) onChange([...chosen, botId]);
          }}
          onClose={() => setMaking(null)}
        />
      )}
      <div className="flex min-w-0 gap-2">
        <Input
          ref={searchRef}
          type="search"
          aria-label={t('search')}
          placeholder={t('search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        <Button type="button" variant="tertiary" leadingIcon={Plus} onClick={() => setMaking('')}>
          {t('makeBot')}
        </Button>
      </div>
      {shown.length ? (
        <CheckboxGroup
          aria-label={t('bots')}
          className="w-full"
          checkedIndices={
            new Set(shown.flatMap((bot, index) => (chosen.includes(bot.botId) ? [index] : [])))
          }
        >
          {shown.map((bot, index) => {
            const checked = chosen.includes(bot.botId);
            return (
              <CheckboxItem
                key={bot.botId}
                index={index}
                checked={checked}
                disabled={!checked && chosen.length >= max}
                label={[bot.name, bot.role, bot.description].filter(Boolean).join(', ')}
                onToggle={() =>
                  onChange(
                    checked ? chosen.filter((id) => id !== bot.botId) : [...chosen, bot.botId],
                  )
                }
                className="gap-3 py-2.5"
              >
                <BotSummary bot={bot} />
                <span className="max-w-32 shrink-0 truncate text-caption text-muted-foreground empty:hidden">
                  {modelOf?.(bot)}
                </span>
              </CheckboxItem>
            );
          })}
        </CheckboxGroup>
      ) : (
        <div className="flex flex-col items-center gap-3 px-2.5 py-6 text-center">
          <p role="status" className="text-muted-foreground">
            {t('noMatch')}
          </p>
          <Button
            type="button"
            variant="tertiary"
            className="max-w-full"
            onClick={() => setMaking(query.trim())}
          >
            <span className="truncate">{t('makeNamed', { name: query.trim() })}</span>
          </Button>
        </div>
      )}
    </div>
  );
}

export function Labelled({
  label,
  problem,
  children,
}: {
  label: string;
  problem?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the field is the child. */}
      <label className="flex min-w-0 flex-col gap-1">
        <span className="pl-2.5 text-muted-foreground">{label}</span>
        {children}
      </label>
      {problem ? (
        <p role="alert" className="pl-2.5 text-caption text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function OptionalModel({
  label,
  value,
  models,
  onChange,
}: {
  label: string;
  value: ModelChoice | undefined;
  models: ReturnType<typeof useMeetingModels>;
  onChange: (value: ModelChoice | undefined) => void;
}) {
  const t = useTranslations('MeetingBots');
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span aria-hidden className="pl-2.5 text-muted-foreground">
        {label}
      </span>
      <div className="flex min-w-0 items-center gap-2">
        {models.field(label, value ?? { modelProfile: '' }, onChange, t('modelLater'))}
        {value ? (
          <Tooltip content={t('clearModel')}>
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={t('clearModel')}
              onClick={() => onChange(undefined)}
            >
              <X aria-hidden />
            </Button>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

const focusOnMount = (element: HTMLElement | null) => element?.focus();

export function EditorDialog({
  title,
  busy,
  dirty,
  ready,
  why,
  problem,
  removal,
  onCopy,
  onExport,
  onReload,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  dirty: boolean;
  ready: boolean;
  why?: string | undefined;
  problem: Problem | null;
  removal?: { warning: string; run: () => Promise<void> } | undefined;
  onCopy?: (() => void) | undefined;
  onExport?: (() => void) | undefined;
  onReload: () => void;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useTranslations('MeetingBots');
  const [asking, setAsking] = useState<'remove' | 'leave' | null>(null);
  const leave = () => {
    if (busy) return;
    if (dirty) setAsking('leave');
    else onClose();
  };
  const keep = (
    <Button ref={focusOnMount} variant="tertiary" disabled={busy} onClick={() => setAsking(null)}>
      {t(asking === 'leave' ? 'keepEditing' : 'cancel')}
    </Button>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && leave()}>
      <DialogContent size="lg" position="top" className="origin-top overflow-hidden">
        <form
          className="grid max-h-[calc(88dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (ready && !busy) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <ScrollArea scrollFade className="-mx-4 -my-1 h-auto min-h-0 w-[calc(100%+2rem)]">
            <div className="flex flex-col gap-4 px-4 py-1">{children}</div>
          </ScrollArea>
          <div>
            <div className="mt-4 flex flex-col gap-2 empty:hidden">
              {problem ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
                  <span>{t(problem)}</span>
                  {problem === 'conflict' ? (
                    <Button variant="tertiary" size="compact" onClick={onReload}>
                      {t('reload')}
                    </Button>
                  ) : null}
                </div>
              ) : why ? (
                <p className="text-muted-foreground">{why}</p>
              ) : null}
              {asking === 'remove' && removal ? <p role="alert">{removal.warning}</p> : null}
              {asking === 'leave' ? <p role="alert">{t('unsaved')}</p> : null}
            </div>
            {asking === 'remove' && removal ? (
              <DialogFooter>
                {keep}
                <Button
                  tone="destructive"
                  disabled={busy}
                  onClick={() => void removal.run().then(() => setAsking(null))}
                >
                  {t('delete')}
                </Button>
              </DialogFooter>
            ) : asking === 'leave' ? (
              <DialogFooter>
                <Button
                  variant="ghost"
                  tone="destructive"
                  className="mr-auto"
                  disabled={busy}
                  onClick={onClose}
                >
                  {t('discard')}
                </Button>
                {keep}
                <Button type="submit" loading={busy} disabled={!ready}>
                  {t('save')}
                </Button>
                <BusyStatus busy={busy}>{t('saving')}</BusyStatus>
              </DialogFooter>
            ) : (
              <DialogFooter>
                <span className="mr-auto flex">
                  {removal ? (
                    <Button
                      variant="ghost"
                      tone="destructive"
                      disabled={busy}
                      onClick={() => setAsking('remove')}
                    >
                      {t('delete')}
                    </Button>
                  ) : null}
                  {onCopy ? (
                    <Button variant="ghost" disabled={busy} onClick={onCopy}>
                      {t('copy')}
                    </Button>
                  ) : null}
                  {onExport ? (
                    <Button variant="ghost" disabled={busy} onClick={onExport}>
                      {t('export')}
                    </Button>
                  ) : null}
                </span>
                <Button variant="tertiary" disabled={busy} onClick={leave}>
                  {t('cancel')}
                </Button>
                <Button type="submit" loading={busy} disabled={!ready}>
                  {t('save')}
                </Button>
                <BusyStatus busy={busy}>{t('saving')}</BusyStatus>
              </DialogFooter>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FaceField({
  value,
  onChange,
  beside,
  imports = true,
}: {
  value: MeetingBotFace;
  onChange: (face: MeetingBotFace, name?: string) => void;
  beside?: ReactNode;
  imports?: boolean;
}) {
  const t = useTranslations('MeetingBots');
  const { pets } = useServices();
  const { bots } = useMeetingBots();
  const installed = useReading('codex-pets', '', () => pets?.installed() ?? Promise.resolve([]));
  const [imported, setImported] = useState<{ face: PetFace; name?: string | undefined }[]>([]);
  const [problem, setProblem] = useState<'petUnreadable' | 'petFailed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [hatching, setHatching] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const group = useId();
  const known = new Map<MeetingBotFace, string | undefined>();
  for (const pet of [...imported, ...(installed.state === 'ready' ? installed.value : [])])
    if (!known.get(pet.face)) known.set(pet.face, pet.name);
  for (const bot of bots)
    if (isPetFace(bot.face) && !known.get(bot.face)) known.set(bot.face, bot.name);
  if (isPetFace(value) && !known.has(value)) known.set(value, undefined);
  const faces = [
    ...[...known].map(([face, name]) => ({ face, name, label: name ?? t('pet') })),
    ...MEETING_BOT_FACES.map((face) => ({ face, name: undefined, label: t(`faces.${face}`) })),
  ];
  const take = async (chosen: File[]) => {
    if (!pets || !chosen.length) return;
    setBusy(true);
    setProblem(null);
    try {
      const pet = await readPetPackage(chosen).catch(() => null);
      if (!pet) return setProblem('petUnreadable');
      const face = await pets.save(pet.sheet);
      setImported((held) => [{ face, name: pet.name }, ...held]);
      onChange(face, pet.name);
    } catch (error) {
      setProblem(
        error instanceof Error && 'code' in error && error.code === 'SCHEMA_INVALID'
          ? 'petUnreadable'
          : 'petFailed',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {pets && hatching ? (
        <HatchPetDialog
          pets={pets}
          onMade={(face) => {
            setImported((held) => [{ face }, ...held]);
            onChange(face);
          }}
          onClose={() => setHatching(false)}
        />
      ) : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping is a shortcut for the import button. */}
      <div
        className={cn(
          'flex min-w-0 gap-4 rounded-xl',
          beside ? 'flex-col' : 'items-center',
          over && 'outline-2 outline-dashed outline-focus-ring',
        )}
        onDragOver={(event) => {
          if (!pets || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          if (!pets) return;
          event.preventDefault();
          setOver(false);
          void take([...event.dataTransfer.files]);
        }}
      >
        {beside ? (
          <div className="flex min-w-0 items-center gap-4">
            <BotFigure face={value} size={72} />
            {beside}
          </div>
        ) : (
          <span className="grid size-28 shrink-0 place-items-center">
            <BotFigure face={value} size={100} />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
          <fieldset className="flex min-w-0 flex-wrap gap-1">
            <legend className="sr-only">{t('face')}</legend>
            {faces.map(({ face, name, label }) => (
              <label
                key={face}
                title={label}
                className={cn(
                  'pet-greets relative size-fit cursor-pointer rounded-full p-0.5 transition-opacity motion-reduce:transition-none',
                  'has-focus-visible:focus-ring-outside',
                  face === value
                    ? 'before:pointer-events-none before:absolute before:-inset-[2px] before:rounded-full before:border-2 before:border-foreground'
                    : 'opacity-70 hover:opacity-100',
                )}
              >
                <input
                  type="radio"
                  className="sr-only"
                  name={group}
                  aria-label={label}
                  checked={face === value}
                  onChange={() => onChange(face, name)}
                />
                <BotFace face={face} size={36} />
              </label>
            ))}
          </fieldset>
          {pets && imports ? (
            <>
              <input
                ref={files}
                type="file"
                hidden
                multiple
                accept=".zip,.json,.webp,.png"
                aria-label={t('importPet')}
                onChange={(event) => {
                  void take([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
              <span className="flex flex-wrap gap-2">
                <HatchPetButton pets={pets} onOpen={() => setHatching(true)} />
                <Button
                  variant="tertiary"
                  size="compact"
                  disabled={busy}
                  onClick={() => files.current?.click()}
                >
                  {t('importPet')}
                </Button>
              </span>
            </>
          ) : null}
          {problem ? (
            <p role="alert" className="text-destructive">
              {t(problem)}
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}

const blankBot = (bots: readonly { face: MeetingBotFace }[], name: string): MeetingBotDraft => ({
  name: name.slice(0, 40),
  prompt: '',
  face: MEETING_BOT_FACES.find((face) => !bots.some((bot) => bot.face === face)) ?? 'rabbit',
});

function writtenBot(draft: MeetingBotDraft, aliases: string): MeetingBotDraft {
  const role = draft.role?.trim();
  const description = draft.description?.trim();
  const callings = parseAliases(aliases, draft.name);
  return {
    name: draft.name.trim(),
    prompt: draft.prompt.trim(),
    face: draft.face,
    ...(callings.length ? { aliases: callings } : {}),
    ...(role ? { role } : {}),
    ...(description ? { description } : {}),
    ...(draft.model ? { model: draft.model } : {}),
  };
}

const listed = (aliases: readonly string[] | undefined) => aliases?.join(', ') ?? '';

export function BotEditor({
  bot,
  name = '',
  offered,
  onSaved,
  onClose,
}: {
  bot?: BotCard | undefined;
  name?: string;
  offered?: { draft: MeetingBotDraft; make(draft: MeetingBotDraft): Promise<unknown> };
  onSaved?: (botId: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('MeetingBots');
  const { client, reload, bots, teams } = useMeetingBots();
  const [target, setTarget] = useState(() => ({
    botId: bot?.revision ? bot.botId : newBotId(),
    revision: bot?.revision ?? 0,
  }));
  const assistant = useAssistant();
  const [first] = useState<MeetingBotDraft>(
    () => offered?.draft ?? bot ?? blankBot([assistant, ...bots], name),
  );
  const [draft, setDraft] = useState(first);
  const [copied, setCopied] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const [aliases, setAliases] = useState(listed(first.aliases));
  const [opened, setOpened] = useState(() => writtenBot(first, listed(first.aliases)));
  const written = writtenBot(draft, aliases);
  const isAssistant = (calling: string) =>
    assistant.profile?.name.toLowerCase() === calling.toLowerCase();
  const nameTaken = isAssistant(written.name);
  const misnamed =
    aliasProblem(written.aliases ?? []) ??
    (written.aliases?.some(isAssistant) ? 'nameTaken' : null);
  const { busy, problem, setProblem, act } = useSaving<MeetingBot | undefined>(reload, (saved) => {
    if (saved) onSaved?.(saved.botId);
    onClose();
  });
  const models = useMeetingModels(busy);
  const change = (patch: Partial<MeetingBotDraft>) => setDraft((now) => ({ ...now, ...patch }));
  const save = async () => {
    if (!offered)
      return client?.saveBot(target.botId, { expectedRevision: target.revision, draft: written });
    await offered.make(written);
    return undefined;
  };
  const copy = () => {
    const taken = new Set(bots.map((item) => item.name.toLowerCase()));
    setTarget({ botId: newBotId(), revision: 0 });
    setDraft({ ...draft, name: freeName(draft.name.trim().replace(/ \(\d+\)$/, ''), taken) });
    setAliases('');
    setProblem(null);
    setCopied(true);
    requestAnimationFrame(() => nameField.current?.select());
  };
  const removal = () => {
    const joined = teams.filter((team) => team.revision && team.botIds.includes(target.botId));
    const names = (left: typeof joined) => left.map((team) => team.name).join(', ');
    const alone = joined.filter((team) => team.botIds.length === 1);
    const kept = joined.filter((team) => team.botIds.length > 1);
    return [
      t('deleteBot', { name: draft.name }),
      kept.length ? t('leavesTeams', { teams: names(kept) }) : null,
      alone.length ? t('emptiesTeams', { teams: names(alone) }) : null,
    ]
      .filter(Boolean)
      .join(' ');
  };
  const takeSaved = () => {
    const current = bots.find((item) => item.botId === target.botId);
    setProblem(null);
    if (!current?.revision) return setTarget({ ...target, revision: 0 });
    setTarget({ botId: current.botId, revision: current.revision });
    setDraft(current);
    setAliases(listed(current.aliases));
    setOpened(writtenBot(current, listed(current.aliases)));
  };
  return (
    <EditorDialog
      title={t(
        target.revision ? 'editBot' : copied ? 'copyBot' : bot ? 'fromStarterBot' : 'newBot',
      )}
      busy={busy}
      dirty={canonicalJson(written) !== canonicalJson(opened)}
      ready={Boolean(client && written.name && !misnamed && !nameTaken)}
      problem={problem}
      removal={
        target.revision
          ? {
              warning: removal(),
              run: () =>
                act(async () => {
                  await client?.removeBot(target.botId, { expectedRevision: target.revision });
                  return undefined;
                }, removeProblem),
            }
          : undefined
      }
      onCopy={target.revision ? copy : undefined}
      onReload={takeSaved}
      onSubmit={() =>
        void act(save, (error) => {
          const failed = problemOf(error);
          return offered && failed === 'conflict' ? 'nameUsed' : failed;
        })
      }
      onClose={onClose}
    >
      <FaceField
        value={draft.face}
        onChange={(face, name) =>
          change({ face, ...(name && !draft.name.trim() ? { name: name.slice(0, 40) } : {}) })
        }
      />
      <div className="flex min-w-0 gap-3">
        <Labelled label={t('name')} problem={nameTaken ? t('nameTaken') : undefined}>
          <Input
            ref={nameField}
            value={draft.name}
            aria-invalid={nameTaken}
            maxLength={40}
            required
            onChange={(event) => change({ name: event.target.value })}
          />
        </Labelled>
        <Labelled label={t('role')}>
          <Input
            value={draft.role ?? ''}
            maxLength={40}
            placeholder={t('rolePlaceholder')}
            onChange={(event) => change({ role: event.target.value })}
          />
        </Labelled>
      </div>
      <Labelled label={t('description')}>
        <Input
          value={draft.description ?? ''}
          maxLength={200}
          placeholder={t('descriptionPlaceholder')}
          onChange={(event) => change({ description: event.target.value })}
        />
      </Labelled>
      <Labelled label={t('prompt')}>
        <Textarea
          value={draft.prompt}
          maxLength={4000}
          rows={5}
          placeholder={t('promptPlaceholder')}
          onChange={(event) => change({ prompt: event.target.value })}
        />
      </Labelled>
      <Labelled label={t('aliases')} problem={misnamed ? t(misnamed) : undefined}>
        <Input
          value={aliases}
          aria-invalid={Boolean(misnamed)}
          placeholder={t('aliasesPlaceholder')}
          onChange={(event) => setAliases(event.target.value)}
        />
      </Labelled>
      <OptionalModel
        label={t('model')}
        value={draft.model}
        models={models}
        onChange={(model) =>
          setDraft(({ model: _model, ...rest }) => (model ? { ...rest, model } : rest))
        }
      />
    </EditorDialog>
  );
}

export function TeamEditor({
  team,
  onClose,
}: {
  team?: TeamCard | undefined;
  onClose: () => void;
}) {
  const t = useTranslations('MeetingBots');
  const { client, reload, bots, teams, membersOf } = useMeetingBots();
  const [target, setTarget] = useState(() => ({
    teamId: team?.revision ? team.teamId : newTeamId(),
    revision: team?.revision ?? 0,
  }));
  const [name, setName] = useState(team?.name ?? '');
  const [botIds, setBotIds] = useState<string[]>(team?.botIds ?? []);
  const [secretary, setSecretary] = useState(team?.secretary);
  const written = { name: name.trim(), botIds, ...(secretary ? { secretary } : {}) };
  const [opened, setOpened] = useState(written);
  const [masked, setMasked] = useState(false);
  const { busy, problem, setProblem, act } = useSaving(reload, onClose);
  const models = useMeetingModels(busy);
  const exportTeam = () => {
    const file = writeTeamFile(written.name, membersOf(written));
    downloadJson(jsonFileName(written.name, 'team'), file.text);
    setMasked(file.masked);
  };
  const takeSaved = () => {
    const current = teams.find((item) => item.teamId === target.teamId);
    setProblem(null);
    if (!current?.revision) return setTarget({ ...target, revision: 0 });
    setTarget({ teamId: current.teamId, revision: current.revision });
    setName(current.name);
    setBotIds(current.botIds);
    setSecretary(current.secretary);
    setOpened({
      name: current.name,
      botIds: current.botIds,
      ...(current.secretary ? { secretary: current.secretary } : {}),
    });
  };
  return (
    <EditorDialog
      title={t(target.revision ? 'editTeam' : team ? 'fromStarterTeam' : 'newTeam')}
      busy={busy}
      dirty={canonicalJson(written) !== canonicalJson(opened)}
      ready={Boolean(client && written.name && botIds.length)}
      why={name.trim() && !botIds.length ? t('tooFew') : masked ? t('masked') : undefined}
      problem={problem}
      onExport={written.name && botIds.length ? exportTeam : undefined}
      removal={
        target.revision
          ? {
              warning: t('deleteTeam', { name }),
              run: () =>
                act(
                  async () =>
                    client?.removeTeam(target.teamId, { expectedRevision: target.revision }),
                  removeProblem,
                ),
            }
          : undefined
      }
      onReload={takeSaved}
      onSubmit={() =>
        void act(
          async () =>
            client?.saveTeam(target.teamId, {
              expectedRevision: target.revision,
              draft: written,
            }),
          problemOf,
        )
      }
      onClose={onClose}
    >
      <Labelled label={t('teamName')}>
        <Input
          value={name}
          maxLength={60}
          required
          onChange={(event) => setName(event.target.value)}
        />
      </Labelled>
      <BotPickList bots={bots} chosen={botIds} onChange={setBotIds} />
      <OptionalModel
        label={t('secretary')}
        value={secretary}
        models={models}
        onChange={setSecretary}
      />
    </EditorDialog>
  );
}

export function SaveTeamDialog({
  config,
  onClose,
}: {
  config: MeetingConfig;
  onClose: () => void;
}) {
  const t = useTranslations('MeetingBots');
  const { client, reload, bots, state } = useMeetingBots();
  const [teamId] = useState(newTeamId);
  const [newIds] = useState(() => config.participants.map(newBotId));
  const [name, setName] = useState('');
  const { busy, problem, act } = useSaving(reload, onClose);
  const spareFaces = MEETING_BOT_FACES.filter(
    (face) => !config.participants.some((person) => person.face === face),
  );
  const people = config.participants.map((person, index) => {
    const { participantId: _id, botId, face, name, aliases, role, prompt, ...model } = person;
    const saved = bots.find((bot) => bot.botId === botId);
    const known = saved && !differsFrom(saved, person);
    return {
      known,
      botId: known ? saved.botId : (newIds[index] ?? newBotId()),
      draft: {
        name,
        prompt,
        face: face ?? spareFaces.shift() ?? 'rabbit',
        ...(aliases ? { aliases } : {}),
        ...(role ? { role } : {}),
        model,
      },
    };
  });
  const { prompt: _prompt, name: _name, ...secretary } = config.secretary;
  const save = async () =>
    client?.saveTeam(teamId, {
      expectedRevision: 0,
      draft: { name: name.trim(), botIds: people.map((person) => person.botId), secretary },
      newBots: people.flatMap(({ known, botId, draft }) => (known ? [] : [{ botId, draft }])),
    });
  return (
    <EditorDialog
      title={t('saveTeam')}
      busy={busy}
      dirty={Boolean(name.trim())}
      ready={Boolean(client && state === 'ready' && name.trim())}
      why={state === 'failed' ? t('loadFailed') : undefined}
      problem={problem}
      onReload={() => void reload()}
      onSubmit={() => void act(save, problemOf)}
      onClose={onClose}
    >
      <Labelled label={t('teamName')}>
        <Input
          value={name}
          maxLength={60}
          required
          onChange={(event) => setName(event.target.value)}
        />
      </Labelled>
      <ul aria-label={t('bots')} className="flex flex-col gap-2 px-2.5">
        {people.map(({ known, botId, draft }) => (
          <li key={botId} className="flex items-center gap-3">
            <BotSummary bot={draft} size={28} />
            {known ? null : (
              <span className="shrink-0 text-caption text-muted-foreground">{t('savedAsNew')}</span>
            )}
          </li>
        ))}
      </ul>
    </EditorDialog>
  );
}

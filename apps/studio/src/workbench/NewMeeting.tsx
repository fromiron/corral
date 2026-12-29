import type { MeetingConfig, ModelChoice } from '@corral/contracts';
import {
  AgentAvatar,
  BotFaces,
  Button,
  Collapse,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  ScrollArea,
  Textarea,
  Tooltip,
} from '@corral/react/components';
import { ChevronRight, Users, X } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { useAssistant } from './assistant.ts';
import { BotPickList } from './MeetingBotEditor.tsx';
import { useMeetingJudge } from './MeetingJudgeField.tsx';
import { facesOf, parseAliases, type TeamCard, useMeetingBots } from './meetingBots.ts';
import { useMeetingModels } from './meetingModels.tsx';
import {
  blankDraft,
  callingProblem,
  callingsOf,
  draftsFrom,
  freeName,
  NO_MODEL,
  pickedBots,
  type RosterDraft,
  sameBots,
  seatBots,
  seatsFor,
} from './meetingRoster.ts';
import { useSettingsNavigation } from './navigation.ts';
import { NEW_MEETING, type NewMeetingRequest, type NewMeetingSeed } from './newMeetingRequest.ts';
import { useReading } from './reading.ts';
import { writeComposerDraft } from './sessionDraft.ts';

const TEMPLATE = ['architect', 'builder', 'tester'] as const;

/** A field's persistent label, set like the kit's InputField label above its control. */
const FIELD_LABEL = 'pl-2.5 text-muted-foreground';

/** A participant's row: its fold, name, model and Remove; the model drops under the name when narrow. */
const COLUMNS =
  'grid-cols-[1.75rem_minmax(0,1fr)_1.75rem] @sm:grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_1.75rem]';

const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** Hosts the dialog `openNewMeeting` asks for, once for the whole frame. */
export function NewMeetingHost() {
  const [request, setRequest] = useState<NewMeetingRequest | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const asked = (event as CustomEvent<NewMeetingRequest>).detail;
      if (asked?.projectId) setRequest(asked);
    };
    window.addEventListener(NEW_MEETING, open);
    return () => window.removeEventListener(NEW_MEETING, open);
  }, []);
  return request ? (
    <NewMeetingDialog
      key={request.projectId}
      projectId={request.projectId}
      seed={request.seed}
      onClose={() => setRequest(null)}
    />
  ) : null;
}

export function NewMeetingDialog({
  projectId,
  seed,
  onClose,
}: {
  projectId: string;
  seed?: NewMeetingSeed | undefined;
  onClose(): void;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBots');
  const ts = useTranslations('Sessions');
  const settings = useSettingsNavigation();
  const { repository, live, models: api } = useServices();
  const navigate = useNavigate();
  const formId = useId();
  const [saving, setSaving] = useState(false);
  const models = useMeetingModels(saving);
  const { profile } = useAssistant();
  const library = useMeetingBots();
  const [picking, setPicking] = useState<string[] | null>(null);
  const [picked, setPicked] = useState(seed?.addPeople ?? false);
  const [title, setTitle] = useState(seed?.title || t('defaultTitle'));
  const offer = seed?.offer;
  const [question, setQuestion] = useState(offer?.question ?? '');
  const [draftParticipants, setParticipants] = useState<RosterDraft[]>(() =>
    seed?.participants ? draftsFrom(seed.participants) : TEMPLATE.map((id) => blankDraft(id)),
  );
  const settled = (choice: ModelChoice, wanted: ModelChoice | undefined, index: number) =>
    choice.modelProfile
      ? choice
      : wanted && models.isAvailable(wanted)
        ? wanted
        : models.pick(index);
  const usedNames = callingsOf(draftParticipants, profile?.name);
  const participants = draftParticipants.map((item, index) => {
    const choice = settled(item.choice, item.wanted, index);
    if (item.name !== null) return { ...item, name: item.name, choice };
    const model = models.nameOf(choice) || t('participantDefault', { number: index + 1 });
    const name = freeName(model.trim(), usedNames);
    usedNames.add(name.toLowerCase());
    return { ...item, name, choice };
  });
  const withFaces = participants.some((item) => item.bot || item.face);
  const [secretaryChoice, setSecretary] = useState<ModelChoice>(NO_MODEL);
  const [secretaryWanted, setSecretaryWanted] = useState(seed?.secretary);
  const secretary = settled(secretaryChoice, secretaryWanted ?? profile?.model, 0);
  const defaults = useReading('new-meeting-judge', '', async () =>
    live && api ? (await api.newMeetingJudge()).choice : null,
  );
  const pendingDefault = participants.length > 1 && live && !!api && defaults.state === 'loading';
  const judge = useMeetingJudge(
    participants.length > 1,
    saving || pendingDefault,
    defaults.value ?? undefined,
  );
  const [error, setError] = useState('');
  const written = JSON.stringify([
    title,
    question,
    draftParticipants.map(({ key: _key, open: _open, ...item }) => item),
    secretaryChoice,
  ]);
  const [opened] = useState(written);
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    if (saving) return;
    if (written === opened && !judge.dirty) onClose();
    else setLeaving(true);
  };
  const { isAvailable, field } = models;
  const unavailable = participants.filter((item) => !isAvailable(item.choice));
  const problems = new Map(
    participants.map(
      (item) => [item.key, callingProblem(item, participants, profile?.name)] as const,
    ),
  );
  const misnamed = [...problems.values()].some((problem) => problem.name || problem.aliases);
  const ready =
    !pendingDefault &&
    judge.ready &&
    unavailable.length === 0 &&
    isAvailable(secretary) &&
    !misnamed &&
    (!offer || Boolean(question.trim()));
  const change = (key: string, patch: Partial<RosterDraft>) =>
    setParticipants((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  const write = (key: string, patch: Partial<RosterDraft>) => change(key, { ...patch, kept: true });
  const callTeam = (team: TeamCard) => {
    setParticipants(seatBots([], library.membersOf(team), undefined, profile?.name));
    if (team.secretary) {
      setSecretary(NO_MODEL);
      setSecretaryWanted(team.secretary);
    }
  };
  const closePicker = () => {
    setPicking(null);
    setPicked(true);
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !ready) return;
    const meeting: MeetingConfig = {
      version: 1,
      ...(judge.judge ? { judge: judge.judge } : {}),
      participants: participants.map((item, index) => {
        const aliases = parseAliases(item.aliases, item.name);
        const role = item.role.trim();
        return {
          participantId: `p${index + 1}`,
          ...(item.face ? { face: item.face } : {}),
          ...item.bot,
          name: item.name.trim(),
          ...(aliases.length ? { aliases } : {}),
          ...(role ? { role } : {}),
          prompt: item.prompt.trim(),
          ...item.choice,
        };
      }),
      secretary: { ...secretary, ...(profile ? { name: profile.name } : {}) },
    };
    setSaving(true);
    setError('');
    try {
      if (offer) {
        await offer.start({
          title: title.trim() || t('defaultTitle'),
          question: question.trim(),
          meeting,
        });
        return onClose();
      }
      const result = await repository.createSession({
        projectId,
        title: title.trim() || t('defaultTitle'),
        autoTitle: ['', t('defaultTitle')].includes(title.trim()),
        meeting,
      });
      if (!result.ok) return setError(result.message);
      if (seed?.draft)
        writeComposerDraft(result.session.sessionId, { ...seed.draft, references: [] });
      projectsChanged();
      onClose();
      await navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: result.session.sessionId },
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };
  if (picking) {
    const chosen = library.bots.filter((bot) => picking.includes(bot.botId));
    return (
      <Dialog open onOpenChange={(next) => !next && closePicker()}>
        <DialogContent size="lg" position="top" className="origin-top overflow-hidden">
          <div className="grid max-h-[calc(88dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body">
            <DialogHeader className="min-h-7 flex-row items-center justify-between pe-8">
              <DialogTitle>{tb('pick')}</DialogTitle>
              {chosen.length ? (
                <span role="status" className="flex items-center gap-2 text-muted-foreground">
                  <BotFaces people={facesOf(chosen)} size={24} />
                  {tb('chosen', { count: chosen.length })}
                </span>
              ) : null}
            </DialogHeader>
            <ScrollArea scrollFade className="-mx-4 -my-1 h-auto min-h-0 w-[calc(100%+2rem)]">
              <div className="flex flex-col gap-3 px-4 py-1">
                {library.state === 'failed' ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
                    <span>{tb('loadFailed')}</span>
                    <Button size="compact" variant="tertiary" onClick={() => void library.reload()}>
                      {tb('retry')}
                    </Button>
                  </div>
                ) : null}
                <BotPickList
                  bots={library.bots}
                  chosen={picking}
                  onChange={setPicking}
                  max={seatsFor(draftParticipants, library.bots)}
                  modelOf={(bot) => (bot.model ? models.nameOf(bot.model) : undefined)}
                  searchRef={focusOnMount}
                />
              </div>
            </ScrollArea>
            <DialogFooter>
              <Button variant="tertiary" onClick={closePicker}>
                {t('cancel')}
              </Button>
              <Button
                onClick={() => {
                  setParticipants((current) =>
                    seatBots(current, chosen, library.bots, profile?.name),
                  );
                  closePicker();
                }}
              >
                {tb('seat')}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) leave();
      }}
    >
      <DialogContent size="lg" position="top" className="max-w-160 origin-top overflow-hidden">
        <form
          id={formId}
          className="grid max-h-[calc(88dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body"
          onSubmit={create}
        >
          <DialogHeader>
            <DialogTitle>{t('newTitle')}</DialogTitle>
          </DialogHeader>
          <ScrollArea
            orientation="both"
            scrollFade
            className="size-full min-h-0 rounded-[inherit] -m-1 h-auto w-[calc(100%+0.5rem)]"
          >
            <div className="flex flex-col gap-4 p-1">
              <label className="flex flex-col gap-1">
                <span className={FIELD_LABEL}>{t('title')}</span>
                <Input
                  value={title}
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              {offer ? (
                <label className="flex flex-col gap-1">
                  <span className={FIELD_LABEL}>{t('firstQuestion')}</span>
                  <Textarea
                    value={question}
                    maxLength={20_000}
                    rows={3}
                    required
                    onChange={(event) => setQuestion(event.target.value)}
                  />
                </label>
              ) : null}
              <div className="flex min-w-0 flex-col gap-1">
                <span id={`${formId}-teams`} className={FIELD_LABEL}>
                  {tb('teams')}
                </span>
                {/* biome-ignore lint/a11y/useSemanticElements: these buttons are not form fields. */}
                <div
                  role="group"
                  aria-labelledby={`${formId}-teams`}
                  className="flex min-w-0 flex-wrap gap-2"
                >
                  {library.teams.map((team) => {
                    const members = library.membersOf(team);
                    const here = sameBots(draftParticipants, team.botIds);
                    return (
                      <Button
                        key={team.teamId}
                        type="button"
                        variant={here ? 'secondary' : 'tertiary'}
                        aria-pressed={here}
                        className="max-w-full min-w-0 gap-2 px-2.5"
                        onClick={() => callTeam(team)}
                      >
                        <BotFaces people={facesOf(members)} size={20} />
                        <span className="truncate">{team.name}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>
              <fieldset className="@container flex min-w-0 flex-col gap-1">
                <legend className="sr-only">{t('participants')}</legend>
                <div
                  aria-hidden
                  className={`hidden gap-2 px-1.5 text-muted-foreground @sm:grid ${COLUMNS}`}
                >
                  <span className="col-start-2 pl-2.5">{t('nameLabel')}</span>
                  <span className="pl-2.5">{t('modelLabel')}</span>
                </div>
                {participants.map((item, index) => {
                  const number = index + 1;
                  const details = `${formId}-details-${item.key}`;
                  const problem = problems.get(item.key);
                  const open = item.open || Boolean(problem?.aliases);
                  return (
                    <fieldset
                      key={item.key}
                      aria-label={t('participantDefault', { number })}
                      className={`min-w-0 p-1.5 transition-colors motion-reduce:transition-none ${open ? 'fill-group' : ''}`}
                    >
                      <div className={`grid items-center gap-2 ${COLUMNS}`}>
                        <Tooltip content={t('participantDetails', { number })}>
                          <Button
                            type="button"
                            size="icon-compact"
                            variant="ghost"
                            aria-label={t('participantDetails', { number })}
                            aria-expanded={open}
                            aria-controls={details}
                            onClick={() => change(item.key, { open: !item.open })}
                          >
                            <ChevronRight
                              aria-hidden
                              className={`transition-transform duration-(--duration-fast) motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
                            />
                          </Button>
                        </Tooltip>
                        <div className="flex min-w-0 items-center gap-2">
                          {withFaces ? (
                            <AgentAvatar
                              name={item.name}
                              face={item.bot?.face ?? item.face}
                              size={28}
                              round
                            />
                          ) : null}
                          <Input
                            aria-label={t('participantName', { number })}
                            value={item.name}
                            maxLength={40}
                            required
                            aria-invalid={Boolean(problem?.name)}
                            onChange={(event) => write(item.key, { name: event.target.value })}
                          />
                          {item.role && !open ? (
                            <span className="max-w-24 shrink-0 truncate text-caption text-muted-foreground">
                              {item.role}
                            </span>
                          ) : null}
                        </div>
                        <div className="col-span-2 col-start-2 row-start-2 min-w-0 @sm:col-span-1 @sm:col-start-3 @sm:row-start-1">
                          {field(t('participantModel', { number }), item.choice, (choice) =>
                            write(item.key, { choice }),
                          )}
                        </div>
                        {participants.length > 1 ? (
                          <Tooltip content={t('removeParticipant', { number })}>
                            <Button
                              type="button"
                              size="icon-compact"
                              variant="ghost"
                              className="col-start-3 row-start-1 @sm:col-start-4"
                              aria-label={t('removeParticipant', { number })}
                              onClick={() =>
                                setParticipants((current) =>
                                  current.filter((x) => x.key !== item.key),
                                )
                              }
                            >
                              <X aria-hidden />
                            </Button>
                          </Tooltip>
                        ) : null}
                      </div>
                      {problem?.name ? (
                        <p role="alert" className="ps-11 pt-1 text-caption text-destructive">
                          {t(problem.name)}
                        </p>
                      ) : null}
                      <Collapse id={details} open={open}>
                        <div className="grid gap-2 ps-9 pt-2 pb-1.5 @sm:pe-9 @sm:grid-cols-[minmax(0,1fr)_7.5rem]">
                          <label className="flex min-w-0 flex-col gap-1">
                            <span aria-hidden className={FIELD_LABEL}>
                              {t('aliasesLabel')}
                            </span>
                            <Input
                              aria-label={t('participantAliases', { number })}
                              placeholder={t('aliasesPlaceholder')}
                              value={item.aliases}
                              aria-invalid={Boolean(problem?.aliases)}
                              onChange={(event) => write(item.key, { aliases: event.target.value })}
                            />
                            {problem?.aliases ? (
                              <span role="alert" className="pl-2.5 text-caption text-destructive">
                                {t(problem.aliases, { calling: problem.clash ?? '' })}
                              </span>
                            ) : null}
                          </label>
                          <label className="flex min-w-0 flex-col gap-1">
                            <span aria-hidden className={FIELD_LABEL}>
                              {t('roleTagLabel')}
                            </span>
                            <Input
                              aria-label={t('participantRoleTag', { number })}
                              value={item.role}
                              maxLength={40}
                              onChange={(event) => write(item.key, { role: event.target.value })}
                            />
                          </label>
                          <label className="flex min-w-0 flex-col gap-1 @sm:col-span-2">
                            <span aria-hidden className={FIELD_LABEL}>
                              {t('roleDescriptionLabel')}
                            </span>
                            <Textarea
                              size="sm"
                              className="[&_textarea]:min-h-[calc(2lh+0.75rem)]"
                              aria-label={t('participantRoleDescription', { number })}
                              value={item.prompt}
                              maxLength={4000}
                              rows={2}
                              onChange={(event) => write(item.key, { prompt: event.target.value })}
                            />
                          </label>
                        </div>
                      </Collapse>
                    </fieldset>
                  );
                })}
                <div className="flex flex-wrap gap-2 pt-1 pl-[2.625rem]">
                  <Button
                    ref={picked ? focusOnMount : undefined}
                    type="button"
                    size="compact"
                    variant="tertiary"
                    onClick={() => setPicking(pickedBots(draftParticipants, library.bots))}
                  >
                    {tb('pick')}
                  </Button>
                  {participants.length < 6 ? (
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      onClick={() =>
                        setParticipants((current) => [...current, blankDraft(undefined, true)])
                      }
                    >
                      {t('addParticipant')}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="compact"
                    variant="tertiary"
                    onClick={() =>
                      setParticipants((current) =>
                        current.map((item, index) => {
                          const role = TEMPLATE[index];
                          return role
                            ? {
                                ...item,
                                name: t(`template.${role}.name`),
                                prompt: t(`template.${role}.role`),
                                kept: true,
                                open: true,
                              }
                            : item;
                        }),
                      )
                    }
                  >
                    {t('applyDevelopmentRoles')}
                  </Button>
                </div>
              </fieldset>
              <div className="flex flex-col gap-1">
                <span aria-hidden className={FIELD_LABEL}>
                  {t('secretaryModel')}
                </span>
                {field(t('secretaryModel'), secretary, setSecretary)}
                {(participants.some((p) => p.choice.externalAgent) || secretary.externalAgent) && (
                  <p className="m-0 pl-2.5 text-caption text-muted-foreground">
                    {t('externalAccess')}
                  </p>
                )}
              </div>
              {judge.field}
              {judge.field && defaults.state === 'failed' ? (
                <p role="status" className="text-caption text-warning">
                  {t('judge.defaultUnavailable')}
                </p>
              ) : null}
            </div>
          </ScrollArea>
          <div>
            <div className="mt-4 flex flex-col gap-2 empty:hidden">
              {models.loading ? (
                <p role="status" className="text-muted-foreground">
                  {t('modelsLoading')}
                </p>
              ) : null}
              {models.none ? (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                  <p className="text-destructive">{t('noConnectedModels')}</p>
                  <Button
                    type="button"
                    size="compact"
                    variant="tertiary"
                    onClick={() => {
                      onClose();
                      void navigate(settings.link('models'));
                    }}
                  >
                    {ts('connectModel')}
                  </Button>
                </div>
              ) : null}
              {!models.loading && !models.none && unavailable.length ? (
                <div role="alert" className="flex flex-col gap-2">
                  <p className="text-destructive">
                    {t('unavailableParticipants', {
                      names: unavailable.map((item) => item.name).join(', '),
                    })}
                  </p>
                  {participants.length > unavailable.length ? (
                    <div>
                      <Button
                        type="button"
                        size="compact"
                        variant="tertiary"
                        onClick={() =>
                          setParticipants((current) =>
                            current.filter((item) => !unavailable.some((x) => x.key === item.key)),
                          )
                        }
                      >
                        {t('removeUnavailable')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {!models.loading && !models.none && !isAvailable(secretary) ? (
                <p role="alert" className="text-destructive">
                  {t('secretaryUnavailable')}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-destructive wrap-anywhere">
                  {error}
                </p>
              ) : null}
              {leaving ? <p role="alert">{tb('unsaved')}</p> : null}
            </div>
            <DialogFooter>
              {leaving ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    tone="destructive"
                    className="mr-auto"
                    disabled={saving}
                    onClick={onClose}
                  >
                    {tb('discard')}
                  </Button>
                  <Button
                    ref={focusOnMount}
                    type="button"
                    variant="tertiary"
                    disabled={saving}
                    onClick={() => setLeaving(false)}
                  >
                    {tb('keepEditing')}
                  </Button>
                </>
              ) : (
                <Button type="button" variant="tertiary" disabled={saving} onClick={leave}>
                  {t('cancel')}
                </Button>
              )}
              <Button type="submit" disabled={saving || !ready}>
                {saving ? t('creating') : offer ? t('startOffered') : t('create')}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

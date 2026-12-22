import type { MeetingConfig, ModelChoice } from '@corral/contracts';
import { modelNameAlone } from '@corral/core';
import { useModelDisplayName } from '@corral/react';

import {
  Button,
  Collapse,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  ModelSelect,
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
import { AutoModelMenu } from './AutoModelMenu.tsx';
import { useExternalAgents } from './automation.ts';
import { externalModelOptionId, useExternalModelOptions } from './externalModelOptions.ts';
import { sessionRunMode } from './modelChoice.ts';
import { useSettingsNavigation } from './navigation.ts';
import { useModelProfiles } from './useModels.ts';

const TEMPLATE = ['architect', 'builder', 'tester'] as const;

/** A field's persistent label, set like the kit's InputField label above its control. */
const FIELD_LABEL = 'pl-2.5 text-muted-foreground';

/** A participant's row: its fold, name, model and Remove; the model drops under the name when narrow. */
const COLUMNS =
  'grid-cols-[1.75rem_minmax(0,1fr)_1.75rem] @sm:grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_1.75rem]';

interface Draft {
  key: string;
  name: string | null;
  aliases: string;
  role: string;
  prompt: string;
  choice: ModelChoice;
  open: boolean;
}

const blank = (key: string, choice: ModelChoice): Draft => ({
  key,
  name: null,
  aliases: '',
  role: '',
  prompt: '',
  choice,
  open: false,
});

/** Comma-separated callings, without repeats or the participant's own name. */
function parseAliases(text: string, name: string) {
  const unique = new Map<string, string>();
  for (const alias of text.split(/[,，、]/)) {
    const value = alias.trim();
    const key = value.toLowerCase();
    if (value && key !== name.trim().toLowerCase() && !unique.has(key)) unique.set(key, value);
  }
  return [...unique.values()];
}

/** opens a group chat; nothing runs until the person sends a message. */
export function StartMeeting({ projectId }: { projectId: string }) {
  const t = useTranslations('Meetings');
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="tertiary" size="compact" onClick={() => setOpen(true)}>
        <Users size={14} aria-hidden />
        {t('new')}
      </Button>
      {open ? <NewMeetingDialog projectId={projectId} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

export const NEW_MEETING = 'corral:new-meeting';

/** Opens the same new-meeting dialog as the project page, from the sidebar or the palette. */
export function openNewMeeting(projectId: string) {
  window.dispatchEvent(new CustomEvent<string>(NEW_MEETING, { detail: projectId }));
}

/** Hosts the dialog `openNewMeeting` asks for, once for the whole frame. */
export function NewMeetingHost() {
  const [projectId, setProjectId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const target = (event as CustomEvent<string>).detail;
      if (typeof target === 'string' && target) setProjectId(target);
    };
    window.addEventListener(NEW_MEETING, open);
    return () => window.removeEventListener(NEW_MEETING, open);
  }, []);
  return projectId ? (
    <NewMeetingDialog key={projectId} projectId={projectId} onClose={() => setProjectId(null)} />
  ) : null;
}

export function NewMeetingDialog({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const t = useTranslations('Meetings');
  const ts = useTranslations('Sessions');
  const settings = useSettingsNavigation();
  const { repository, mode, live } = useServices();
  const navigate = useNavigate();
  const profiles = useModelProfiles();
  const modelName = useModelDisplayName();
  const formId = useId();
  const liveModels = sessionRunMode(mode, live) === 'live';
  const agents = useExternalAgents().value?.agents ?? [];
  const { options: externalOptions } = useExternalModelOptions(liveModels ? agents : [], true);
  const available = liveModels
    ? (profiles ?? []).filter((profile) => profile.available).map((p) => p.profileId)
    : ['model-a', 'model-b'];
  const pick = (index: number): ModelChoice => ({
    modelProfile: available[index % available.length] ?? '',
  });
  const [openField, setOpenField] = useState<string | null>(null);
  const field = (label: string, choice: ModelChoice, onChange: (choice: ModelChoice) => void) =>
    liveModels ? (
      <AutoModelMenu
        value={choice}
        profiles={profiles ?? []}
        agents={agents}
        disabled={saving}
        field={{ kind: 'meeting', label }}
        open={openField === label}
        onOpenChange={(open) =>
          setOpenField((current) => (open ? label : current === label ? null : current))
        }
        showReasoning={!!choice.modelProfile}
        onChange={onChange}
      />
    ) : (
      <ModelSelect
        label={label}
        value={choice.modelProfile}
        options={available.map((id) => ({ id, name: modelName(id, 'mock'), description: '' }))}
        onValueChange={(modelProfile) => onChange({ modelProfile })}
      />
    );
  const externalOption = ({ externalAgent: agent }: ModelChoice) =>
    agent
      ? externalOptions.find(
          (o) => o.option.id === externalModelOptionId(agent.agentId, agent.config?.model.value),
        )?.option
      : undefined;
  const [title, setTitle] = useState(t('defaultTitle'));
  const [draftParticipants, setParticipants] = useState<Draft[]>(() =>
    TEMPLATE.map((id, index) => blank(id, pick(index))),
  );
  const usedNames = new Set([
    'secretary',
    '비서',
    ...draftParticipants.map((_, index) => `p${index + 1}`),
    ...draftParticipants.flatMap((item) =>
      item.name === null ? [] : [item.name.trim().toLowerCase()],
    ),
  ]);
  const participants = draftParticipants.map((item, index) => {
    const choice = item.choice.modelProfile ? item.choice : pick(index);
    const profile = liveModels
      ? profiles?.find((entry) => entry.profileId === choice.modelProfile)
      : undefined;
    const model =
      externalOption(choice)?.name ??
      (profile && modelNameAlone(profile)) ??
      (profile && profile.label !== choice.modelProfile ? profile.label : undefined);
    const base = (model || t('participantDefault', { number: index + 1 })).trim();
    let name = item.name ?? base.slice(0, 40);
    if (item.name === null) {
      for (let duplicate = 2; usedNames.has(name.toLowerCase()); duplicate++) {
        const suffix = ` (${duplicate})`;
        name = `${base.slice(0, 40 - suffix.length)}${suffix}`;
      }
      usedNames.add(name.toLowerCase());
    }
    return { ...item, name, choice };
  });
  const [secretaryChoice, setSecretary] = useState(() => pick(0));
  const secretary = secretaryChoice.modelProfile ? secretaryChoice : pick(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const isAvailable = (model: ModelChoice) =>
    model.externalAgent
      ? externalOption(model)?.disabled === false
      : available.includes(model.modelProfile);
  const unavailable = participants.filter((item) => !isAvailable(item.choice));
  const ready = unavailable.length === 0 && isAvailable(secretary);
  const noModel =
    liveModels &&
    profiles !== null &&
    !available.length &&
    !externalOptions.some((o) => !o.option.disabled);
  const change = (key: string, patch: Partial<Draft>) =>
    setParticipants((current) =>
      current.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    );
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !ready) return;
    const meeting: MeetingConfig = {
      version: 1,
      participants: participants.map((item, index) => {
        const aliases = parseAliases(item.aliases, item.name);
        const role = item.role.trim();
        return {
          participantId: `p${index + 1}`,
          name: item.name.trim(),
          ...(aliases.length ? { aliases } : {}),
          ...(role ? { role } : {}),
          prompt: item.prompt.trim(),
          ...item.choice,
        };
      }),
      secretary,
    };
    setSaving(true);
    setError('');
    try {
      const result = await repository.createSession({
        projectId,
        title: title.trim() || t('defaultTitle'),
        meeting,
      });
      if (!result.ok) return setError(result.message);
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
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent size="lg" position="top" className="origin-top overflow-hidden">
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
                  return (
                    <fieldset
                      key={item.key}
                      aria-label={t('participantDefault', { number })}
                      className={`min-w-0 p-1.5 transition-colors motion-reduce:transition-none ${item.open ? 'fill-group' : ''}`}
                    >
                      <div className={`grid items-center gap-2 ${COLUMNS}`}>
                        <Tooltip content={t('participantDetails', { number })}>
                          <Button
                            type="button"
                            size="icon-compact"
                            variant="ghost"
                            aria-label={t('participantDetails', { number })}
                            aria-expanded={item.open}
                            aria-controls={details}
                            onClick={() => change(item.key, { open: !item.open })}
                          >
                            <ChevronRight
                              aria-hidden
                              className={`transition-transform duration-(--duration-fast) motion-reduce:transition-none ${item.open ? 'rotate-90' : ''}`}
                            />
                          </Button>
                        </Tooltip>
                        <Input
                          aria-label={t('participantName', { number })}
                          value={item.name}
                          maxLength={40}
                          required
                          onChange={(event) => change(item.key, { name: event.target.value })}
                        />
                        <div className="col-start-2 row-start-2 min-w-0 @sm:col-start-3 @sm:row-start-1">
                          {field(t('participantModel', { number }), item.choice, (choice) =>
                            change(item.key, { choice }),
                          )}
                        </div>
                        {participants.length > 2 ? (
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
                      <Collapse id={details} open={item.open}>
                        <div className="grid gap-2 px-9 pt-2 pb-1.5 @sm:grid-cols-[minmax(0,1fr)_7.5rem]">
                          <label className="flex min-w-0 flex-col gap-1">
                            <span aria-hidden className={FIELD_LABEL}>
                              {t('aliasesLabel')}
                            </span>
                            <Input
                              aria-label={t('participantAliases', { number })}
                              placeholder={t('aliasesPlaceholder')}
                              value={item.aliases}
                              maxLength={340}
                              onChange={(event) =>
                                change(item.key, { aliases: event.target.value })
                              }
                            />
                          </label>
                          <label className="flex min-w-0 flex-col gap-1">
                            <span aria-hidden className={FIELD_LABEL}>
                              {t('roleTagLabel')}
                            </span>
                            <Input
                              aria-label={t('participantRoleTag', { number })}
                              value={item.role}
                              maxLength={40}
                              onChange={(event) => change(item.key, { role: event.target.value })}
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
                              onChange={(event) => change(item.key, { prompt: event.target.value })}
                            />
                          </label>
                        </div>
                      </Collapse>
                    </fieldset>
                  );
                })}
                <div className="flex flex-wrap gap-2 pt-1 pl-[2.625rem]">
                  {participants.length < 6 ? (
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      onClick={() =>
                        setParticipants((current) => [
                          ...current,
                          blank(`extra_${globalThis.crypto.randomUUID()}`, pick(current.length)),
                        ])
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
            </div>
          </ScrollArea>
          <div>
            <div className="mt-4 flex flex-col gap-2 empty:hidden">
              {liveModels && profiles === null ? (
                <p role="status" className="text-muted-foreground">
                  {t('modelsLoading')}
                </p>
              ) : null}
              {noModel ? (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                  <p className="text-danger">{t('noConnectedModels')}</p>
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
              {liveModels && profiles !== null && !noModel && unavailable.length ? (
                <div role="alert" className="flex flex-col gap-2">
                  <p className="text-danger">
                    {t('unavailableParticipants', {
                      names: unavailable.map((item) => item.name).join(', '),
                    })}
                  </p>
                  {participants.length - unavailable.length >= 2 ? (
                    <div>
                      <Button
                        type="button"
                        size="compact"
                        variant="tertiary"
                        onClick={() =>
                          setParticipants((current) =>
                            current.filter((item) => isAvailable(item.choice)),
                          )
                        }
                      >
                        {t('removeUnavailable')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {liveModels && profiles !== null && !noModel && !isAvailable(secretary) ? (
                <p role="alert" className="text-danger">
                  {t('secretaryUnavailable')}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-danger wrap-anywhere">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="tertiary" disabled={saving} onClick={onClose}>
                {t('cancel')}
              </Button>
              <Button type="submit" disabled={saving || !ready}>
                {saving ? t('creating') : t('create')}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

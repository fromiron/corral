import { type AssistantDraft, type AssistantProfile, canonicalJson } from '@corral/contracts';
import {
  BusyStatus,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { ASSISTANT_FACE, useAssistant } from './assistant.ts';
import { NO_MODEL } from './implicitChoice.ts';
import { EditorDialog, FaceField, Labelled, problemOf, useSaving } from './MeetingBotEditor.tsx';
import { isStarterName, useMeetingBots } from './meetingBots.ts';
import { useMeetingModels } from './meetingModels.tsx';
import { useNewConversationDefault } from './newConversationDefault.ts';

const written = ({ name, face, model, instructions }: AssistantDraft): AssistantDraft => ({
  name: name.trim(),
  face,
  ...(model ? { model } : {}),
  ...(instructions?.trim() ? { instructions: instructions.trim() } : {}),
});

function useAssistantDraft(first: AssistantDraft, revision: number, onDone: () => void) {
  const t = useTranslations('Assistant');
  const { client, reload } = useAssistant();
  const { bots } = useMeetingBots();
  const [draft, setDraft] = useState(first);
  const saving = useSaving<AssistantProfile | undefined>(reload, onDone);
  const wanted = draft.name.trim().toLocaleLowerCase();
  const taken =
    isStarterName(wanted) ||
    bots.some((bot) =>
      [bot.name, ...(bot.aliases ?? [])].some((name) => name.toLocaleLowerCase() === wanted),
    );
  return {
    ...saving,
    draft,
    setDraft,
    change: (patch: Partial<AssistantDraft>) => setDraft((now) => ({ ...now, ...patch })),
    nameProblem: taken ? t('nameTaken') : undefined,
    ready: Boolean(client && wanted && !taken),
    save: (value: AssistantDraft) =>
      saving.act(
        async () => client?.save({ expectedRevision: revision, draft: written(value) }),
        problemOf,
      ),
  };
}

function AssistantFields({
  draft,
  busy,
  nameProblem,
  simple = false,
  onChange,
}: {
  draft: AssistantDraft;
  busy: boolean;
  nameProblem: string | undefined;
  simple?: boolean;
  onChange: (patch: Partial<AssistantDraft>) => void;
}) {
  const t = useTranslations('Assistant');
  const tb = useTranslations('MeetingBots');
  const tc = useTranslations('Composer.models');
  const models = useMeetingModels(busy);
  const standing = useNewConversationDefault();
  const inherited = !models.live
    ? models.pick(0)
    : (standing.choice ?? (standing.state === 'ready' ? models.pick(0) : NO_MODEL));
  return (
    <>
      <FaceField
        value={draft.face}
        imports={!simple}
        onChange={(face) => onChange({ face })}
        beside={
          <Labelled label={tb('name')} problem={nameProblem}>
            <Input
              value={draft.name}
              maxLength={40}
              required
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </Labelled>
        }
      />
      <div className="flex min-w-0 flex-col gap-1">
        <span aria-hidden className="pl-2.5 text-muted-foreground">
          {tb('model')}
        </span>
        {models.field(
          tb('model'),
          draft.model ?? inherited,
          (model) => onChange({ model }),
          standing.state === 'failed' ? tc('defaultFailed') : undefined,
        )}
      </div>
      {simple ? null : (
        <Labelled label={t('instructions')}>
          <Textarea
            value={draft.instructions ?? ''}
            maxLength={4000}
            rows={4}
            placeholder={t('instructionsPlaceholder')}
            onChange={(event) => onChange({ instructions: event.target.value })}
          />
        </Labelled>
      )}
    </>
  );
}

export function AssistantSetup() {
  const t = useTranslations('Assistant');
  const tb = useTranslations('MeetingBots');
  const [first] = useState<AssistantDraft>(() => ({
    name: t('defaultName'),
    face: ASSISTANT_FACE,
  }));
  const { draft, change, nameProblem, ready, busy, problem, save } = useAssistantDraft(
    first,
    0,
    () => {},
  );
  const [leaving, setLeaving] = useState(false);
  const later = () => {
    if (busy) return;
    setLeaving(true);
    void save(first);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && later()}>
      <DialogContent>
        <form
          className="flex flex-col gap-4 text-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || busy) return;
            setLeaving(false);
            void save(draft);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('settings')}</DialogTitle>
          </DialogHeader>
          <AssistantFields
            simple
            draft={draft}
            busy={busy}
            nameProblem={nameProblem}
            onChange={change}
          />
          {problem ? (
            <p role="alert" className="text-destructive">
              {tb(problem)}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" loading={busy && leaving} disabled={busy} onClick={later}>
              {t('later')}
            </Button>
            <Button type="submit" loading={busy && !leaving} disabled={busy || !ready}>
              {t('start')}
            </Button>
            <BusyStatus busy={busy}>{tb('saving')}</BusyStatus>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const draftOf = ({ revision: _revision, updatedAt: _at, ...draft }: AssistantProfile) => draft;

export function AssistantSettings({
  profile,
  onClose,
}: {
  profile: AssistantProfile;
  onClose: () => void;
}) {
  const t = useTranslations('Assistant');
  const current = useAssistant().profile ?? profile;
  const [opened, setOpened] = useState(profile);
  const { draft, setDraft, change, nameProblem, ready, busy, problem, setProblem, save } =
    useAssistantDraft(draftOf(profile), opened.revision, onClose);
  return (
    <EditorDialog
      title={t('settings')}
      busy={busy}
      dirty={canonicalJson(written(draft)) !== canonicalJson(written(draftOf(opened)))}
      ready={ready}
      problem={problem}
      onReload={() => {
        setProblem(null);
        setOpened(current);
        setDraft(draftOf(current));
      }}
      onSubmit={() => void save(draft)}
      onClose={onClose}
    >
      <AssistantFields draft={draft} busy={busy} nameProblem={nameProblem} onChange={change} />
    </EditorDialog>
  );
}

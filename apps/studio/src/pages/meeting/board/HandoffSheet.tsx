import { ApiError } from '@corral/client';
import {
  type MeetingDecisionContent,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  type MeetingView,
  type ModelChoice,
  SECRETARY_ID,
} from '@corral/contracts';
import type { SessionAdvisor, WorkSession } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  focusRing,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Check, Pencil, Plus } from '@corral/react/icons';
import { type ReactNode, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { newCommandId } from '../../../sessionActions.ts';
import { AutoModelMenu } from '../../../workbench/AutoModelMenu.tsx';
import { firstLine } from '../../../workbench/conversationOutline.ts';
import { useReason } from '../../../workbench/handoffOutcome.tsx';
import {
  choiceUnread,
  modelReadProblem,
  NO_MODEL,
  useImplicitChoice,
} from '../../../workbench/implicitChoice.ts';
import { ModelReadNotice } from '../../../workbench/ModelReadNotice.tsx';
import { hasUnsentInput, refreshHandoffs } from '../../../workbench/meetingHandoffs.ts';
import { useMeetingPeople } from '../../../workbench/meetingPeople.ts';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
} from '../../../workbench/modelChoice.ts';
import { PermissionModePicker } from '../../../workbench/PermissionModePicker.tsx';
import { type ProfileInfo, useModelProfiles } from '../../../workbench/useModels.ts';
import { cardName } from './boardModel.ts';
import { semibold } from './DecisionCards.tsx';
import { noting } from './DecisionPanel.tsx';
import {
  activeDecision,
  type CriteriaEdit,
  editedCriteria,
  type HandoffBase,
  handoffBases,
  handoffContent,
  handoffLines,
  handoffPreview,
  NOTHING,
  ruledCriteria,
  sameContent,
} from './handoffDraft.ts';

const TITLE_MAX = 120;
const SIMULATED: ProfileInfo[] = ['model-a', 'model-b'].map((profileId) => ({
  profileId,
  label: profileId,
  available: true,
  reasoningCapabilities: { providerDefault: true, levels: ['medium', 'high'] },
}));

interface DraftEdit {
  goal?: string;
  criteria?: CriteriaEdit;
}

const pendingKey = (sessionId: string) => `corral:meeting-handoff:v2:${sessionId}`;
function loadPending(sessionId: string) {
  try {
    const saved = window.localStorage.getItem(pendingKey(sessionId));
    return MeetingHandoffRequest.safeParse(JSON.parse(saved ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}

function targetOptions(targets: readonly WorkSession[], lastActive: (iso: string) => string) {
  const titles = targets.map((item) => item.title);
  return targets.map((item) => ({
    value: item.sessionId,
    label:
      titles.filter((title) => title === item.title).length > 1
        ? `${item.title} · ${lastActive(item.updatedAt)}`
        : item.title,
  }));
}

export function HandoffSheet({
  session,
  view,
  mode,
  open,
  onOpen,
  onChange,
  minutesDisabled,
  onMinutes,
}: {
  session: WorkSession;
  view: MeetingView;
  mode: 'mock' | 'live';
  open: boolean;
  onOpen(open: boolean, done?: boolean): void;
  onChange(): Promise<void>;
  minutesDisabled: boolean;
  onMinutes(): void;
}) {
  const t = useTranslations('MeetingsHandoff');
  const tb = useTranslations('MeetingBoard');
  const td = useTranslations('MeetingsDecisions');
  const tc = useTranslations('Composer');
  const tp = useTranslations('PlanPanel');
  const ts = useTranslations('Sessions');
  const failureText = useFailureText();
  const format = useFormatter();
  const { meetings, meetingHandoffs: api, repository, harnesses } = useServices();
  const { nameOf } = useMeetingPeople(view.config);
  const profileRead = useModelProfiles(true);
  const profiles = profileRead === 'failed' ? null : profileRead;
  const implicit = useImplicitChoice(false);
  const { sessionId, projectId } = session;
  const [pending, setPending] = useState(() => loadPending(sessionId));
  const [chosenBase, setChosenBase] = useState<string | null>(null);
  const [draftEdit, setEdit] = useState<DraftEdit>({});
  const [setAside, setSetAside] = useState<Readonly<Record<string, DraftEdit>>>({});
  const [withoutRest, setWithoutRest] = useState<string | null>(null);
  const [targetEdit, setTarget] = useState('new');
  const [targets, setTargets] = useState<WorkSession[] | null>(null);
  const [scenarios, setScenarios] = useState<{ id: string; name: string }[]>([]);
  const [scenarioEdit, setScenario] = useState<string | null>(null);
  const [savedChoice, setChoice] = useState<ModelChoice | null>(null);
  const [modelMenu, setModelMenu] = useState(false);
  const [advisorEdit, setAdvisor] = useState<SessionAdvisor | null>(null);
  const [advisorMenu, setAdvisorMenu] = useState(false);
  const [permissionEdit, setPermissionMode] = useState<MeetingHandoffRequest['permissionMode']>();
  const [busy, setBusy] = useState<'send' | 'retry' | null>(null);
  const [error, setError] = useState('');
  const [refused, setRefused] = useState<MeetingHandoffReceipt | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(() => pending !== null);
  const adopting = useRef<{ key: string; commandId: string } | null>(null);
  const mainButton = useRef<HTMLButtonElement>(null);
  const reason = useReason(refused);
  const why = refused ? (reason ?? t('state.refused')) : null;

  const target = !pending
    ? targetEdit
    : pending.target.kind === 'existing'
      ? pending.target.sessionId
      : 'new';
  const scenario = pending ? (pending.planOptions?.proofScenarioId ?? null) : scenarioEdit;
  const advisor = pending ? (pending.execution.advisor ?? null) : advisorEdit;
  const permissionMode = pending ? pending.permissionMode : permissionEdit;

  const bases = handoffBases(view, ({ chosen, agreed }) =>
    chosen
      ? t('decidedGoal', { names: chosen })
      : agreed
        ? t('agreedGoal', { names: agreed })
        : session.title,
  );
  const base = bases.find((item) => item.key === chosenBase) ?? bases[0];
  const { goal: goalEdit = null, criteria: criteriaEdit = null } = draftEdit;
  const edit = (change: DraftEdit) => setEdit((now) => ({ ...now, ...change }));
  const sent = pending
    ? view.decisions?.find((item) => item.versionId === pending.decisionVersionId)
    : undefined;
  const goal = sent?.content.goal ?? goalEdit ?? base.goal;
  const written = sent
    ? sent.content.acceptanceCriteria.join('\n')
    : criteriaOf(criteriaEdit, base, view);
  const criteria = linesOf(written);
  const restCount = linesIn(base.rest);
  const restKept = withoutRest !== base.key;
  const carried = restKept ? base : { ...base, rest: NOTHING };
  const { decided, agreed, background, backgroundCount, drafted } = handoffLines(
    sent ?? handoffPreview(view, carried),
  );
  const nameOfCard = (cardId: string | undefined) => {
    const card = view.board?.cards.find((item) => item.cardId === cardId);
    return card ? cardName(card) : '';
  };
  const reads = {
    live: mode === 'live',
    explicit: pending?.execution.choice ?? savedChoice,
    implicit,
    profileRead,
  };
  const unread = choiceUnread(reads);
  const readProblem = modelReadProblem(reads);
  const choice = modelChoiceFor(reads.explicit ?? implicit.choice, profiles);
  const menuProfiles = mode === 'mock' ? SIMULATED : (profiles ?? []);
  const modelBlocked =
    unread ||
    modelNotReady(choice, profiles, mode) ||
    reasoningUnsupported(choice, profiles, mode) ||
    (advisor !== null &&
      (modelNotReady(advisor, profiles, mode) || reasoningUnsupported(advisor, profiles, mode)));
  const unsure = pending !== null && busy !== 'send';
  const locked = busy !== null || pending !== null;
  const blocked = locked || !goal.trim() || modelBlocked;
  const drafting = noting(view);

  const savePending = (request: MeetingHandoffRequest | null) => {
    setPending(request);
    try {
      if (request) window.localStorage.setItem(pendingKey(sessionId), JSON.stringify(request));
      else window.localStorage.removeItem(pendingKey(sessionId));
    } catch {
      return;
    }
  };
  const accept = async (receipt: MeetingHandoffReceipt) => {
    if (receipt.state !== 'uncertain') savePending(null);
    refreshHandoffs();
    await onChange();
    if (receipt.state === 'refused') return setRefused(receipt);
    if (receipt.state === 'uncertain') return;
    setEdit({});
    setSetAside({});
    setChosenBase(null);
    setWithoutRest(null);
    onOpen(false, true);
  };
  const deliver = async (request: MeetingHandoffRequest) => {
    if (!api) return;
    try {
      await accept((await api.send(sessionId, request)).handoff);
    } catch (failure) {
      const { handoff } = await api.receipt(sessionId, request.commandId);
      if (handoff) return accept(handoff);
      if (failure instanceof ApiError && [400, 404, 422].includes(failure.status))
        savePending(null);
      setError(failureText(failure));
    }
  };
  const attempt = async (kind: 'send' | 'retry', work: () => Promise<void>) => {
    if (!api || busy) return;
    setBusy(kind);
    setError('');
    setRefused(null);
    try {
      await work();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(null);
    }
  };
  const decisionFor = async () => {
    const adoption = handoffContent(view, carried, goalEdit, criteria);
    const active = activeDecision(view);
    if (
      active &&
      active.generatedGoal === adoption.generatedGoal &&
      sameContent(active.content, adoption.content)
    )
      return active.versionId;
    const key = JSON.stringify(adoption);
    if (adopting.current?.key !== key) adopting.current = { key, commandId: newCommandId() };
    const result = await meetings.adopt(sessionId, {
      ...adoption,
      commandId: adopting.current.commandId,
    });
    if (result.ok) return result.decision.versionId;
    setError(result.message);
    return null;
  };
  const send = (action: MeetingHandoffRequest['action']) =>
    attempt('send', async () => {
      const decisionVersionId = await decisionFor();
      if (!decisionVersionId) return;
      const request: MeetingHandoffRequest = {
        commandId: newCommandId(),
        decisionVersionId,
        target:
          target === 'new'
            ? { kind: 'new', title: firstLine(goal).slice(0, TITLE_MAX) }
            : { kind: 'existing', sessionId: target },
        action,
        execution: { choice, ...(advisor ? { advisor } : {}) },
        ...(scenario ? { planOptions: { proofScenarioId: scenario } } : {}),
        mode,
        ...(permissionMode ? { permissionMode } : {}),
        targetHasDraft: target !== 'new' && hasUnsentInput(target),
      };
      savePending(request);
      await deliver(request);
    });
  const retry = (request: MeetingHandoffRequest) =>
    attempt('retry', async () => {
      if (!api) return;
      const { handoff } = await api.receipt(sessionId, request.commandId);
      if (handoff && handoff.state !== 'uncertain') return accept(handoff);
      const targetId =
        handoff?.targetSessionId ??
        (request.target.kind === 'existing' ? request.target.sessionId : null);
      if (
        request.action === 'start' &&
        !request.targetHasDraft &&
        targetId &&
        hasUnsentInput(targetId)
      )
        return setError(t('draftChanged'));
      await deliver(request);
    });
  const loadChoices = () => {
    if (targets) return;
    repository.listSessions(projectId).then(
      (sessions) =>
        setTargets(
          sessions.filter(
            (item) => item.projectId === projectId && !item.meeting && !item.archivedAt,
          ),
        ),
      (failure) => setError(failureText(failure)),
    );
    harnesses?.projectTools(projectId).then(
      (config) =>
        setScenarios(
          (config?.visualScenarios ?? []).map(({ scenarioId, name }) => ({
            id: scenarioId,
            name,
          })),
        ),
      () => {},
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => onOpen(next)}>
      <DialogContent
        size="lg"
        initialFocus={mainButton}
        data-handoff-sheet
        className="flex flex-col gap-0 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{tb('handOff')}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-5 text-body">
          {unsure ? (
            <p role="status" className="wrap-anywhere">
              {t('pending')}
            </p>
          ) : null}
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-5">
            <div className="grid">
              <div className="flex min-h-7 items-center gap-2">
                <label
                  htmlFor="handoff-goal"
                  className="flex-1 text-caption text-muted-foreground"
                  style={semibold}
                >
                  {t('goal')}
                </label>
                {bases.length > 1 && !unsure ? (
                  <Select
                    variant="chip"
                    label={td('candidate')}
                    value={base.key}
                    disabled={locked}
                    onValueChange={(key) => {
                      setSetAside((kept) => ({ ...kept, [base.key]: draftEdit }));
                      setEdit(setAside[key] ?? {});
                      setChosenBase(key);
                    }}
                    options={bases.map((item, at) => ({
                      value: item.key,
                      label: td('candidateOf', { number: at + 1, count: bases.length }),
                      hint: item.goal,
                    }))}
                  />
                ) : null}
                {unsure ? null : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    data-ask-draft
                    disabled={locked || minutesDisabled || drafting}
                    loading={drafting}
                    onClick={onMinutes}
                  >
                    {t('askDraft', { name: nameOf(SECRETARY_ID) })}
                  </Button>
                )}
              </div>
              <Textarea
                id="handoff-goal"
                unstyled
                className={cn(inPlace, 'text-subtitle')}
                style={semibold}
                rows={1}
                maxLength={4000}
                value={goal}
                onChange={(event) => edit({ goal: event.target.value })}
              />
            </div>
            {decided.length ? (
              <Lines id="decided" title={tb('lanes.settled')}>
                {decided.map(({ id, text, cardId }) => (
                  <Line
                    key={id}
                    icon={<Check className="size-4 text-success" />}
                    text={<Chosen line={text} name={nameOfCard(cardId)} />}
                  />
                ))}
              </Lines>
            ) : null}
            {agreed.length ? (
              <Lines id="agreed" title={tb('lanes.agreed')}>
                {agreed.map(({ id, text }) => (
                  <Line key={id} icon={dot} text={text} />
                ))}
              </Lines>
            ) : null}
            <Criteria
              lines={criteria}
              text={written}
              locked={locked}
              onChange={(text) => edit({ criteria: { text, ruled: ruledCriteria(view) } })}
            />
            {backgroundCount || (!sent && restCount) ? (
              <details data-draft-rest className="min-w-0">
                <summary className="text-caption text-muted-foreground">
                  {backgroundCount
                    ? t(drafted ? 'rest' : 'background', { count: backgroundCount })
                    : t('restLeftOut', { count: restCount })}
                </summary>
                <div className="mt-2 grid min-w-0 gap-3">
                  {background.map(({ field, lines }) => (
                    <Lines
                      key={field}
                      id={field === 'remainingDissent' ? 'undecided' : field}
                      title={field === 'remainingDissent' ? t('undecided') : td(field)}
                    >
                      {lines.map(({ id, text }) => (
                        <Line key={id} quiet icon={dot} text={text} />
                      ))}
                    </Lines>
                  ))}
                  {!sent && restCount ? (
                    <div>
                      <Button
                        type="button"
                        variant="tertiary"
                        size="compact"
                        onClick={() => setWithoutRest(restKept ? base.key : null)}
                      >
                        {t(restKept ? 'leaveOutRest' : 'keepRest', { count: restCount })}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}
            <details
              data-handoff-details
              className="min-w-0"
              open={optionsOpen}
              onToggle={(event) => {
                setOptionsOpen(event.currentTarget.open);
                if (event.currentTarget.open) loadChoices();
              }}
            >
              <summary className="text-caption text-muted-foreground">{t('options')}</summary>
              <div className="mt-2 grid min-w-0 gap-3">
                <Select
                  label={t('target')}
                  value={target}
                  disabled={locked}
                  onValueChange={setTarget}
                  options={[
                    { value: 'new', label: t('newSession') },
                    ...targetOptions(targets ?? [], (iso) =>
                      format.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' }),
                    ),
                  ]}
                />
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Switch
                    label={tc('advisor.name')}
                    checked={advisor !== null}
                    disabled={locked}
                    onToggle={() =>
                      setAdvisor(advisor ? null : { modelProfile: choice.modelProfile })
                    }
                  />
                  {advisor ? (
                    <AutoModelMenu
                      value={advisor}
                      profiles={menuProfiles}
                      showReasoning
                      missingName={tc('advisor.unavailable')}
                      disabled={locked}
                      open={advisorMenu}
                      onOpenChange={setAdvisorMenu}
                      onChange={setAdvisor}
                    />
                  ) : null}
                </div>
                <PermissionModePicker
                  variant="field"
                  projectId={projectId}
                  harnesses={harnesses}
                  value={permissionMode}
                  onChange={setPermissionMode}
                  disabled={locked}
                />
                {scenarios.length ? (
                  <Select
                    label={tp('proofScenario')}
                    value={scenario ?? ''}
                    disabled={locked}
                    onValueChange={(next) => setScenario(next || null)}
                    options={[
                      { value: '', label: t('noScenario') },
                      ...scenarios.map(({ id, name }) => ({ value: id, label: name })),
                    ]}
                  />
                ) : null}
                <div>
                  <Button
                    type="button"
                    variant="tertiary"
                    disabled={blocked}
                    onClick={() => void send('draft')}
                  >
                    {t('draft')}
                  </Button>
                </div>
              </div>
            </details>
          </fieldset>
          {readProblem ? (
            <ModelReadNotice
              problem={readProblem}
              implicit={implicit}
              settings={false}
              onRead={() => mainButton.current?.focus()}
            />
          ) : modelBlocked && !unread ? (
            <p role="status" className="text-warning">
              {t('modelUnavailable')}
            </p>
          ) : null}
          {error || why ? (
            <p role="alert" className="text-destructive wrap-anywhere">
              {error || why}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter className="mt-4 flex-wrap items-center">
          <div className="me-auto min-w-0 whitespace-nowrap">
            <AutoModelMenu
              value={unread ? NO_MODEL : choice}
              {...(unread ? { missingName: ts('autoModel') } : {})}
              profiles={menuProfiles}
              showReasoning={!unread}
              disabled={locked}
              open={modelMenu}
              onOpenChange={setModelMenu}
              onChange={setChoice}
            />
          </div>
          <Button variant="tertiary" onClick={() => onOpen(false)}>
            {tb('cancel')}
          </Button>
          <Button
            ref={mainButton}
            data-handoff-start
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
            }}
            disabled={unsure ? busy !== null : blocked}
            loading={busy !== null}
            onClick={() => void (pending ? retry(pending) : send('start'))}
          >
            {t(unsure ? 'retry' : 'start')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const linesIn = ({ goal: _goal, ...lines }: MeetingDecisionContent) =>
  Object.values(lines).reduce((sum, field) => sum + (field?.length ?? 0), 0);

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const criteriaOf = (edit: CriteriaEdit | null, base: HandoffBase, view: MeetingView) =>
  edit ? editedCriteria(edit, view) : base.criteria.join('\n');

const inPlace =
  '-mx-1 inline-flex w-[calc(100%+0.5rem)] rounded-lg transition-colors hover:bg-hover has-focus-visible:bg-hover has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-focus-ring has-disabled:bg-transparent motion-reduce:transition-none [&_textarea]:min-h-0 [&_textarea]:max-h-none [&_textarea]:resize-none [&_textarea]:px-1 [&_textarea]:py-0.5 [&_textarea]:[font-size:inherit] [&_textarea]:[line-height:inherit]';

const dot = (
  <span className="mt-1.5 ms-1.5 me-1 block size-1.5 rounded-full bg-muted-foreground/60" />
);

function Criteria({
  lines,
  text,
  locked,
  onChange,
}: {
  lines: readonly string[];
  text: string;
  locked: boolean;
  onChange(text: string): void;
}) {
  const t = useTranslations('MeetingsHandoff');
  const [editing, setEditing] = useState(false);
  if (editing && !locked)
    return (
      <div className="grid gap-1">
        <label
          htmlFor="handoff-criteria"
          className="text-caption text-muted-foreground"
          style={semibold}
        >
          {t('criteria')}
        </label>
        <Textarea
          id="handoff-criteria"
          ref={focusAtEnd}
          unstyled
          className={cn(inPlace, '-my-0.75 leading-6.5 [&_textarea]:py-0 [&_textarea]:ps-7')}
          rows={2}
          placeholder={t('criteriaPlaceholder')}
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    );
  if (!lines.length)
    return locked ? null : (
      <Button
        type="button"
        variant="ghost"
        size="row"
        leadingIcon={Plus}
        data-edit-criteria
        className="-ms-2 self-start"
        onClick={() => setEditing(true)}
      >
        {t('criteria')}
      </Button>
    );
  return (
    <div className="relative -mx-1 -my-0.5 px-1 py-0.5">
      {locked ? null : (
        <button
          type="button"
          data-edit-criteria
          aria-label={t('editCriteria')}
          title={t('editCriteria')}
          className={cn(
            'absolute inset-0 flex cursor-text justify-end rounded-lg px-1 py-1 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground motion-reduce:transition-none',
            focusRing,
          )}
          onClick={() => setEditing(true)}
        >
          <Pencil aria-hidden="true" className="size-3.5" />
        </button>
      )}
      <div className="pointer-events-none relative">
        <Lines id="criteria" title={t('criteria')}>
          {lines
            .map((text, at) => ({ text, key: `${at}:${text}` }))
            .map(({ text, key }) => (
              <Line key={key} icon={dot} text={text} />
            ))}
        </Lines>
      </div>
    </div>
  );
}

function focusAtEnd(node: HTMLTextAreaElement | null) {
  if (!node) return;
  node.focus();
  node.setSelectionRange(node.value.length, node.value.length);
}

function Lines({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section data-handoff-lines={id} className="grid min-w-0 gap-1">
      <h3 className="text-caption text-muted-foreground" style={semibold}>
        {title}
      </h3>
      <ul className="grid min-w-0 gap-1.5">{children}</ul>
    </section>
  );
}

function Chosen({ line, name }: { line: string; name: string }) {
  const at = line.startsWith(name) ? 0 : line.indexOf(`: ${name}`) + 2;
  if (!name || at === 1) return line;
  return (
    <span className="text-muted-foreground">
      {line.slice(0, at)}
      <span className="text-foreground">{name}</span>
      {line.slice(at + name.length)}
    </span>
  );
}

function Line({ icon, text, quiet }: { icon: ReactNode; text: ReactNode; quiet?: boolean }) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span aria-hidden="true" className="mt-0.5 shrink-0">
        {icon}
      </span>
      <span
        className={quiet ? 'min-w-0 text-muted-foreground wrap-anywhere' : 'min-w-0 wrap-anywhere'}
      >
        {text}
      </span>
    </li>
  );
}

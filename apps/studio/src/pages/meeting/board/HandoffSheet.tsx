import { ApiError } from '@corral/client';
import {
  type MeetingDecisionContent,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  type MeetingView,
  type ModelChoice,
  SECRETARY_ID,
} from '@corral/contracts';
import { planCriteriaLimit, type WorkSession } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { Check, CircleHelp } from '@corral/react/icons';
import { type ReactNode, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { newCommandId } from '../../../sessionActions.ts';
import { AutoModelMenu } from '../../../workbench/AutoModelMenu.tsx';
import { firstLine } from '../../../workbench/conversationOutline.ts';
import { DecisionDocument } from '../../../workbench/DecisionDocument.tsx';
import { useReason } from '../../../workbench/HandoffRow.tsx';
import { hasUnsentInput, refreshHandoffs } from '../../../workbench/meetingHandoffs.ts';
import { useMeetingPeople } from '../../../workbench/meetingPeople.ts';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
} from '../../../workbench/modelChoice.ts';
import { PermissionModePicker } from '../../../workbench/PermissionModePicker.tsx';
import { type ProfileInfo, useModelProfiles } from '../../../workbench/useModels.ts';
import type { MeetingLanes } from './boardModel.ts';
import { semibold } from './DecisionCards.tsx';
import { decidedLines, noting } from './DecisionPanel.tsx';
import {
  activeDecision,
  type CriteriaEdit,
  editedCriteria,
  type HandoffBase,
  handoffBases,
  handoffContent,
  ruledCriteria,
  sameContent,
  undecidedLines,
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
  lanes,
  mode,
  open,
  onOpen,
  onChange,
  minutesDisabled,
  onMinutes,
}: {
  session: WorkSession;
  view: MeetingView;
  lanes: MeetingLanes;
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
  const failureText = useFailureText();
  const format = useFormatter();
  const { meetings, meetingHandoffs: api, repository, harnesses } = useServices();
  const { nameOf } = useMeetingPeople(view.config);
  const profiles = useModelProfiles();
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
  const [advisorEdit, setAdvisor] = useState<{ modelProfile: string } | null>(null);
  const [advisorMenu, setAdvisorMenu] = useState(false);
  const [permissionEdit, setPermissionMode] = useState<MeetingHandoffRequest['permissionMode']>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refused, setRefused] = useState<MeetingHandoffReceipt | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(() => pending !== null);
  const adopting = useRef<{ key: string; commandId: string } | null>(null);
  const goalField = useRef<HTMLTextAreaElement>(null);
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

  const bases = handoffBases(view, session.title);
  const base = bases.find((item) => item.key === chosenBase) ?? bases[0];
  const { goal: goalEdit = null, criteria: criteriaEdit = null } = draftEdit;
  const edit = (change: DraftEdit) => setEdit((now) => ({ ...now, ...change }));
  const sent = pending
    ? view.decisions?.find((item) => item.versionId === pending.decisionVersionId)?.content
    : undefined;
  const goal = sent?.goal ?? goalEdit ?? base.goal;
  const written = sent ? sent.acceptanceCriteria.join('\n') : criteriaOf(criteriaEdit, base, view);
  const criteria = linesOf(written);
  const { goal: _goal, ...restLines } = base.rest;
  const restCount = linesIn(base.rest);
  const restKept = withoutRest !== base.key;
  const overLimit = planCriteriaLimit(criteria);
  const decided = decidedLines(lanes);
  const undecided = undecidedLines(view);
  const choice = pending?.execution.choice ?? modelChoiceFor(savedChoice, profiles);
  const menuProfiles = mode === 'mock' ? SIMULATED : (profiles ?? []);
  const modelBlocked =
    modelNotReady(choice, profiles, mode) ||
    reasoningUnsupported(choice, profiles, mode) ||
    (advisor !== null && modelNotReady(advisor, profiles, mode));
  const locked = busy || pending !== null;
  const blocked = locked || !goal.trim() || overLimit !== null || modelBlocked;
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
    if (receipt.state !== 'uncertain' && receipt.state !== 'starting') savePending(null);
    refreshHandoffs();
    await onChange();
    if (receipt.state === 'refused') return setRefused(receipt);
    if (receipt.state === 'uncertain' || receipt.state === 'starting') return;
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
  const attempt = async (work: () => Promise<void>) => {
    if (!api || busy) return;
    setBusy(true);
    setError('');
    setRefused(null);
    try {
      await work();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const decisionFor = async () => {
    const now = (await meetings.view(sessionId)) ?? view;
    const latest = handoffBases(now, session.title).find((item) => item.key === base.key) ?? base;
    const lines = linesOf(criteriaOf(criteriaEdit, latest, now));
    if (planCriteriaLimit(lines)) {
      await onChange();
      return null;
    }
    const adoption = handoffContent(
      now,
      restKept ? latest : { ...latest, rest: { ...latest.rest, ...emptied(restLines) } },
      goalEdit ?? latest.goal,
      lines,
    );
    const active = activeDecision(now);
    if (active && sameContent(active.content, adoption.content)) return active.versionId;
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
    attempt(async () => {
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
    attempt(async () => {
      if (!api) return;
      const { handoff } = await api.receipt(sessionId, request.commandId);
      if (handoff && !['starting', 'uncertain'].includes(handoff.state)) return accept(handoff);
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
        initialFocus={goalField}
        data-handoff-sheet
        className="flex flex-col gap-0 overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{tb('handOff')}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4 text-body">
          {pending ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="min-w-0 flex-1 basis-60">
                {t('pending')}
              </p>
              <Button variant="tertiary" disabled={busy} onClick={() => void retry(pending)}>
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
            <div className="grid gap-1">
              <div className="flex min-h-7 items-center gap-2">
                <label htmlFor="handoff-goal" className="flex-1 text-caption text-muted-foreground">
                  {t('goal')}
                </label>
                {bases.length > 1 ? (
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
              </div>
              <Textarea
                id="handoff-goal"
                ref={goalField}
                rows={2}
                maxLength={4000}
                value={goal}
                onChange={(event) => edit({ goal: event.target.value })}
              />
            </div>
            {!sent && decided.length ? (
              <Lines id="decided" title={tb('lanes.settled')}>
                {decided.map(({ id, text }) => (
                  <Line key={id} icon={<Check className="size-4 text-success" />} text={text} />
                ))}
              </Lines>
            ) : null}
            {!sent && undecided.length ? (
              <Lines id="undecided" title={t('undecided')}>
                {undecided.map(({ id, text }) => (
                  <Line
                    key={id}
                    quiet
                    icon={<CircleHelp className="size-4 text-muted-foreground" />}
                    text={text}
                  />
                ))}
              </Lines>
            ) : null}
            <div className="grid gap-1">
              <label htmlFor="handoff-criteria" className="text-caption text-muted-foreground">
                {t('criteria')}
              </label>
              <Textarea
                id="handoff-criteria"
                rows={Math.min(6, Math.max(3, criteria.length + 1))}
                placeholder={t('criteriaPlaceholder')}
                value={written}
                aria-invalid={overLimit ? true : undefined}
                onChange={(event) =>
                  edit({ criteria: { text: event.target.value, ruled: ruledCriteria(view) } })
                }
              />
              {overLimit ? (
                <p role="alert" className="text-caption text-warning">
                  {t('criteriaLimit')}
                </p>
              ) : null}
            </div>
            {sent ? (
              <details data-draft-rest className="min-w-0">
                <summary className="text-caption text-muted-foreground">
                  {t('rest', { count: linesIn({ ...sent, acceptanceCriteria: [] }) })}
                </summary>
                <div className="mt-2">
                  <DecisionDocument content={{ ...sent, acceptanceCriteria: [] }} />
                </div>
              </details>
            ) : restCount ? (
              <details data-draft-rest className="min-w-0">
                <summary className="text-caption text-muted-foreground">
                  {t(restKept ? 'rest' : 'restLeftOut', { count: restCount })}
                </summary>
                <div className="mt-2 grid gap-2">
                  {restKept ? <DecisionDocument content={base.rest} /> : null}
                  <div>
                    <Button
                      type="button"
                      variant="tertiary"
                      size="compact"
                      onClick={() => setWithoutRest(restKept ? base.key : null)}
                    >
                      {t(restKept ? 'leaveOutRest' : 'keepRest')}
                    </Button>
                  </div>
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
                      showReasoning={false}
                      missingName={tc('advisor.unavailable')}
                      disabled={locked}
                      open={advisorMenu}
                      onOpenChange={setAdvisorMenu}
                      onChange={(next) => setAdvisor({ modelProfile: next.modelProfile })}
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
          {modelBlocked ? (
            <p role="status" className="text-warning">
              {t('modelUnavailable')}
            </p>
          ) : null}
          {error || why ? (
            <p role="alert" className="text-danger wrap-anywhere">
              {error || why}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter className="mt-4 items-center">
          <div className="me-auto min-w-0">
            <AutoModelMenu
              value={choice}
              profiles={menuProfiles}
              showReasoning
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
            data-handoff-start
            disabled={blocked}
            loading={busy}
            onClick={() => void send('start')}
          >
            {t('start')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const linesIn = ({ goal: _goal, ...lines }: MeetingDecisionContent) =>
  Object.values(lines).reduce((sum, field) => sum + field.length, 0);

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const criteriaOf = (edit: CriteriaEdit | null, base: HandoffBase, view: MeetingView) =>
  edit ? editedCriteria(edit, view) : base.criteria.join('\n');

const emptied = <T extends Record<string, readonly string[]>>(lines: T) =>
  Object.fromEntries(Object.keys(lines).map((field) => [field, []]));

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

function Line({ icon, text, quiet }: { icon: ReactNode; text: string; quiet?: boolean }) {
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

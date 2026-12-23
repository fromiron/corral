import { ApiError } from '@corral/client';
import {
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  type MeetingView,
  type ModelChoice,
  TERMINAL_WORK_PHASES,
} from '@corral/contracts';
import {
  activeMeetingDecision,
  handoffSpeakers,
  meetingDecisionCriteria,
  planCriteriaLimit,
  type WorkSession,
} from '@corral/core';
import { failureSentence, useFailureText } from '@corral/react';
import {
  AgentAvatar,
  Button,
  cn,
  focusRing,
  fontWeights,
  Input,
  Select,
  Switch,
  usePresenceWord,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { AutoModelMenu } from './AutoModelMenu.tsx';
import { MeetingDiagnostics } from './MeetingDiagnostics.tsx';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
  sessionRunMode,
} from './modelChoice.ts';
import { PermissionModePicker } from './PermissionModePicker.tsx';
import { PlanOptionsPanel, type PlanState } from './plan/PlanOptionsPanel.tsx';
import { watchRefresh } from './refresh.ts';
import { reveal } from './reviewNavigation.ts';
import { readComposerDraft, serializeComposerDraft } from './sessionDraft.ts';
import { type ProfileInfo, useModelProfiles } from './useModels.ts';

const changed = 'corral:meeting-handoffs-changed';
export const refreshHandoffs = () => window.dispatchEvent(new Event(changed));
const pendingKey = (sessionId: string, versionId: string) =>
  `corral:meeting-handoff:${sessionId}:${versionId}`;
function loadPending(key: string) {
  try {
    return (
      MeetingHandoffRequest.safeParse(JSON.parse(window.localStorage.getItem(key) ?? 'null'))
        .data ?? null
    );
  } catch {
    return null;
  }
}
function hasUnsentInput(sessionId: string) {
  try {
    // Refused storage cannot establish that the target composer is empty.
    void window.localStorage.length;
    return serializeComposerDraft(readComposerDraft(sessionId)) !== null;
  } catch {
    return true;
  }
}
/**
 * The project's conversations by title; titles that occur more than once (every untitled
 * conversation is "New conversation") add their last activity's date and time to the minute, so
 * they read apart.
 */
function targetOptions(targets: WorkSession[], lastActive: (iso: string) => string) {
  const seen = new Map<string, number>();
  for (const item of targets) seen.set(item.title, (seen.get(item.title) ?? 0) + 1);
  return targets.map((item) => ({
    value: item.sessionId,
    label:
      (seen.get(item.title) ?? 0) > 1
        ? `${item.title} · ${lastActive(item.updatedAt)}`
        : item.title,
  }));
}
export function MeetingHandoff({
  session,
  decision,
  onChange,
  lead = false,
  beside,
  startOpen = false,
  onClose,
}: {
  session: WorkSession;
  decision: NonNullable<MeetingView['decisions']>[number];
  onChange(): Promise<void>;
  lead?: boolean;
  beside?: ReactNode;
  startOpen?: boolean;
  onClose?: (() => void) | undefined;
}) {
  const t = useTranslations('MeetingsHandoff');
  const failureText = useFailureText();
  const tc = useTranslations('Composer');
  const tplan = useTranslations('PlanPanel');
  const services = useServices();
  const api = services.meetingHandoffs;
  const profiles = useModelProfiles();
  const key = pendingKey(session.sessionId, decision.versionId);
  const [pending, setPending] = useState(() => loadPending(key));
  const [permissionMode, setPermissionMode] = useState(pending?.permissionMode);
  const [open, setOpen] = useState(!!pending || startOpen);
  const [targets, setTargets] = useState<WorkSession[]>([]);
  const format = useFormatter();
  const lastActive = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'short', timeStyle: 'short' });
  const [loaded, setLoaded] = useState(false);
  const [target, setTarget] = useState(
    pending?.target.kind === 'existing' ? pending.target.sessionId : 'new',
  );
  const [title, setTitle] = useState(
    pending?.target.kind === 'new' ? pending.target.title : decision.content.goal.slice(0, 120),
  );
  const [savedChoice, setChoice] = useState<ModelChoice | null>(pending?.execution.choice ?? null);
  const choice = modelChoiceFor(savedChoice, profiles);
  const mode = sessionRunMode(services.mode, services.live);
  const [modelMenu, setModelMenu] = useState(false);
  const [outrider, setOutrider] = useState<{ modelProfile: string } | null>(
    pending?.execution.advisor ?? null,
  );
  const [outriderMenu, setOutriderMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<MeetingHandoffReceipt | null>(null);
  const [planShown, setPlanShown] = useState(Boolean(pending?.planOptions));
  const [scenarios, setScenarios] = useState<{ id: string; name: string }[]>([]);
  const criteria = useMemo(() => meetingDecisionCriteria(decision), [decision]);
  const planForced = Boolean(planCriteriaLimit(criteria.map((c) => c.text)));
  const planned = planShown || planForced;
  // Opened from its button, the form comes into view with focus on its first field. A handoff
  // reopened from a saved command takes no focus.
  const form = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const bringForm = useRef(startOpen && !pending);
  useEffect(() => {
    if (!open || !bringForm.current) return;
    bringForm.current = false;
    reveal(form.current);
    form.current
      ?.querySelector<HTMLElement>(
        'button:not(:disabled), select:not(:disabled), input:not(:disabled)',
      )
      ?.focus({ preventScroll: true });
  }, [open]);
  // Mock runs use the simulated profiles, whatever the connected models are.
  const menuProfiles = useMemo<ProfileInfo[]>(
    () =>
      mode === 'mock'
        ? ['model-a', 'model-b'].map((profileId) => ({
            profileId,
            label: profileId,
            available: true,
            reasoningCapabilities: { providerDefault: true, levels: ['medium', 'high'] },
          }))
        : (profiles ?? []),
    [mode, profiles],
  );
  const modelBlocked =
    modelNotReady(choice, profiles, mode) ||
    reasoningUnsupported(choice, profiles, mode) ||
    (outrider !== null && modelNotReady(outrider, profiles, mode));
  useEffect(() => {
    if (!open || !api) return;
    let active = true;
    void services.harnesses?.projectTools(session.projectId).then(
      (config) => {
        if (active)
          setScenarios(
            (config?.visualScenarios ?? []).map((s) => ({ id: s.scenarioId, name: s.name })),
          );
      },
      () => {},
    );
    void services.repository.listSessions(session.projectId).then(
      (sessions) => {
        if (!active) return;
        setTargets(
          sessions.filter(
            (item) => item.projectId === session.projectId && !item.meeting && !item.archivedAt,
          ),
        );
        setLoaded(true);
      },
      (failure) => {
        if (active) setError(failureText(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [api, open, services.repository, services.harnesses, session.projectId, failureText]);
  const savePending = (request: MeetingHandoffRequest | null) => {
    setPending(request);
    try {
      if (request) window.localStorage.setItem(key, JSON.stringify(request));
      else window.localStorage.removeItem(key);
    } catch {
      /* In-memory identity remains locked until the receipt is resolved. */
    }
  };
  const accept = async (next: MeetingHandoffReceipt) => {
    setReceipt(next);
    if (next.state !== 'uncertain' && next.state !== 'starting') savePending(null);
    if (next.state === 'started') {
      setOpen(false);
      toggle.current?.focus();
      onClose?.();
    }
    window.dispatchEvent(new Event(changed));
    await onChange();
  };
  const send = async (action: 'draft' | 'start', plan: PlanState | null = null) => {
    if (!api || busy) return;
    const request: MeetingHandoffRequest = pending ?? {
      commandId: newCommandId(),
      decisionVersionId: decision.versionId,
      target:
        target === 'new'
          ? { kind: 'new', title: title.trim() }
          : { kind: 'existing', sessionId: target },
      action,
      execution: {
        choice,
        ...(outrider ? { advisor: outrider } : {}),
      },
      ...(plan ? { planOptions: plan.options } : {}),
      mode,
      ...(permissionMode ? { permissionMode } : {}),
      targetHasDraft: target !== 'new' && hasUnsentInput(target),
    };
    setBusy(true);
    setError('');
    savePending(request);
    try {
      if (pending) {
        const found = await api.receipt(session.sessionId, request.commandId);
        if (found.handoff && !['starting', 'uncertain'].includes(found.handoff.state)) {
          await accept(found.handoff);
          return;
        }
        const targetId =
          found.handoff?.targetSessionId ??
          (request.target.kind === 'existing' ? request.target.sessionId : null);
        if (
          request.action === 'start' &&
          !request.targetHasDraft &&
          targetId &&
          hasUnsentInput(targetId)
        ) {
          setError(t('draftChanged'));
          return;
        }
      }
      try {
        await accept((await api.send(session.sessionId, request)).handoff);
      } catch (failure) {
        // A failed HTTP response can still mean the command was accepted.
        const found = await api.receipt(session.sessionId, request.commandId);
        if (found.handoff) await accept(found.handoff);
        else {
          if (failure instanceof ApiError && [400, 404, 422].includes(failure.status))
            savePending(null);
          setError(failureText(failure));
        }
      }
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (!api) return <p className="text-muted-foreground">{t('serverRequired')}</p>;
  const permissionPicker = (
    <PermissionModePicker
      variant="field"
      projectId={session.projectId}
      harnesses={services.harnesses}
      value={permissionMode}
      onChange={setPermissionMode}
      disabled={busy || !!pending}
    />
  );
  const blocked = (plan: PlanState | null) =>
    busy ||
    !loaded ||
    (target === 'new' && !title.trim()) ||
    modelBlocked ||
    (plan !== null && !plan.launchable);
  const footer = (plan: PlanState | null) => (
    <>
      {target !== 'new' && <p className="text-muted-foreground">{t('draftHint')}</p>}
      {modelBlocked ? (
        <p className="text-warning" role="status">
          {t('modelUnavailable')}
        </p>
      ) : null}
      {pending ? (
        <div>
          <p role="status">{t('pending')}</p>
          <Button variant="tertiary" disabled={busy} onClick={() => void send(pending.action)}>
            {t('retry')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="tertiary"
            disabled={blocked(plan)}
            onClick={() => void send('draft', plan)}
          >
            {t('draft')}
          </Button>
          <Button disabled={blocked(plan)} onClick={() => void send('start', plan)}>
            {t('start')}
          </Button>
        </div>
      )}
      {error ? (
        <p className="text-danger wrap-anywhere" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          variant={lead && !open ? 'primary' : 'tertiary'}
          ref={toggle}
          onClick={() => {
            bringForm.current = !open;
            setOpen(!open);
            if (!open) return;
            // Closing returns focus here from the form it removes.
            toggle.current?.focus();
            onClose?.();
          }}
          aria-expanded={open}
        >
          {t('open')}
        </Button>
        {beside}
      </div>
      {open ? (
        <div ref={form} className="flex min-w-0 flex-col gap-3">
          <p className="text-muted-foreground">{t('scopeHint')}</p>
          <fieldset disabled={busy || !!pending} className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1">
              <span>{t('target')}</span>
              <Select
                label={t('target')}
                value={target}
                disabled={busy || !!pending}
                onValueChange={setTarget}
                options={[
                  { value: 'new', label: t('newSession') },
                  ...targetOptions(targets, lastActive),
                ]}
              />
            </div>
            {target === 'new' ? (
              <label className="flex flex-col gap-1">
                {t('title')}
                <Input
                  maxLength={120}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
            ) : null}
            <AutoModelMenu
              value={choice}
              profiles={menuProfiles}
              showReasoning
              disabled={busy || !!pending}
              open={modelMenu}
              onOpenChange={setModelMenu}
              onChange={setChoice}
            />
            <div data-slot="handoff-outrider" className="flex min-w-0 flex-wrap items-center gap-2">
              <Switch
                label={tc('advisor.name')}
                checked={outrider !== null}
                disabled={busy || !!pending}
                onToggle={() =>
                  setOutrider(outrider ? null : { modelProfile: choice.modelProfile })
                }
              />
              {outrider ? (
                <AutoModelMenu
                  value={outrider}
                  profiles={menuProfiles}
                  showReasoning={false}
                  missingName={tc('advisor.unavailable')}
                  disabled={busy || !!pending}
                  open={outriderMenu}
                  onOpenChange={setOutriderMenu}
                  onChange={(next) => setOutrider({ modelProfile: next.modelProfile })}
                />
              ) : null}
            </div>
            {!planForced ? (
              <div>
                <Button
                  variant="tertiary"
                  aria-expanded={planned}
                  disabled={busy || !!pending}
                  onClick={() => setPlanShown(!planShown)}
                >
                  {tplan('heading')}
                </Button>
              </div>
            ) : null}
          </fieldset>
          {planned ? (
            <PlanOptionsPanel
              criteria={criteria}
              initial={pending?.planOptions}
              scenarios={scenarios}
              disabled={busy || !!pending}
              permission={permissionPicker}
            >
              {(plan) => footer(plan)}
            </PlanOptionsPanel>
          ) : (
            <>
              {permissionPicker}
              {footer(null)}
            </>
          )}
        </div>
      ) : null}
      {receipt ? (
        <p role="status">
          {t(`state.${receipt.state}`)}{' '}
          {receipt.targetDeleted ? (
            <span>
              {t('deletedSession', {
                title: receipt.targetTitle || t('untitledSession'),
              })}
            </span>
          ) : (
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: receipt.targetSessionId }}
              className="underline"
            >
              {t('targetLink')}
            </Link>
          )}
        </p>
      ) : null}
    </div>
  );
}

/** Both ends read the same receipt; work sessions keep a source link even for draft-only handoff. */
export function MeetingHandoffLinks({
  sessionId,
  onRediscuss,
  meeting,
  focus,
  onRead,
}: {
  sessionId: string;
  meeting?: MeetingView;
  focus?: { key: string; commandId: string } | undefined;
  onRead?: ((handoffs: MeetingHandoffReceipt[] | null) => void) | undefined;
  onRediscuss?(): Promise<void>;
}) {
  const services = useServices();
  const api = services.meetingHandoffs;
  const t = useTranslations('MeetingsHandoff');
  const failureText = useFailureText();
  const status = usePresenceWord();
  const phase = useTranslations('WorkResult');
  const [receipts, setReceipts] = useState<MeetingHandoffReceipt[]>([]);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const retryRead = useRef(() => {});
  const focused = useRef<string | null>(null);
  const bring = (commandId: string) => (node: HTMLElement | null) => {
    if (!node || focus?.commandId !== commandId || focused.current === focus.key) return;
    focused.current = focus.key;
    reveal(node);
    node.focus({ preventScroll: true });
  };
  const told = useRef(onRead);
  told.current = onRead;
  const [busy, setBusy] = useState(false);
  const [actionCommands, setActionCommands] = useState<
    Record<string, { commandId: string; targetHasDraft: boolean }>
  >({});
  useEffect(() => {
    if (!api) return;
    const watcher = watchRefresh(
      async (current) => {
        try {
          const result = await api.list(sessionId);
          if (!current()) return;
          setReceipts(result.handoffs);
          setReadError('');
          told.current?.(result.handoffs);
        } catch (failure) {
          if (!current()) return;
          setReadError(failureSentence(failure) === 'session' ? '' : failureText(failure));
          told.current?.(null);
        }
      },
      3000,
      [changed],
    );
    retryRead.current = watcher.refresh;
    return watcher.dispose;
  }, [api, sessionId, failureText]);
  const speakersOf = (receipt: MeetingHandoffReceipt) =>
    meeting
      ? handoffSpeakers(receipt, meeting).flatMap(
          ({ participantId }) =>
            meeting.config.participants.find((p) => p.participantId === participantId) ?? [],
        )
      : [];
  const actOn = async (
    receipt: MeetingHandoffReceipt,
    action: 'cancel' | 'rediscuss' | 'start',
    askedId?: string,
  ) => {
    if (!api || busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'cancel') await api.cancel(receipt.sourceSessionId, receipt.commandId);
      else {
        const actionKey = `${action}:${receipt.commandId}:${askedId ?? ''}`;
        const command = actionCommands[actionKey] ?? {
          commandId: newCommandId(),
          targetHasDraft: hasUnsentInput(receipt.targetSessionId),
        };
        setActionCommands((current) => ({ ...current, [actionKey]: command }));
        if (action === 'start') {
          const found = await api.receipt(receipt.sourceSessionId, receipt.commandId);
          if (found.handoff && ['drafted', 'starting', 'uncertain'].includes(found.handoff.state)) {
            if (!command.targetHasDraft && hasUnsentInput(receipt.targetSessionId)) {
              setError(t('draftChanged'));
              return;
            }
            const next = await api.start(receipt.sourceSessionId, receipt.commandId, command);
            window.dispatchEvent(new Event(changed));
            if (['starting', 'uncertain'].includes(next.handoff.state)) return;
          }
        } else {
          const result = await api.rediscuss(receipt.sourceSessionId, receipt.commandId, {
            commandId: command.commandId,
            mode: sessionRunMode(services.mode, services.live),
            ...(askedId ? { ask: { participantId: askedId, question: t('askQuestion') } } : {}),
          });
          if (!result.ok) {
            setError(result.message);
            return;
          }
          await onRediscuss?.();
        }
        setActionCommands((current) => {
          const next = { ...current };
          delete next[actionKey];
          return next;
        });
      }
      window.dispatchEvent(new Event(changed));
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (!api || (!receipts.length && !error && !readError)) return null;
  return (
    <section className="flex min-w-0 flex-col gap-3 text-body" aria-label={t('history')}>
      <h2 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('history')}
      </h2>
      {receipts.map((receipt) => (
        <article
          key={receipt.commandId}
          ref={bring(receipt.commandId)}
          data-handoff={receipt.commandId}
          tabIndex={-1}
          className={cn('flex min-w-0 flex-col gap-2 fill-group p-3', focusRing)}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span style={{ fontVariationSettings: fontWeights.semibold }}>
              {t(`state.${receipt.state}`)}
            </span>
          </div>
          {receipt.detail ? <p className="wrap-anywhere">{receipt.detail}</p> : null}
          <div className="flex flex-wrap gap-3">
            {receipt.sourceSessionId === sessionId ? (
              receipt.targetDeleted ? (
                <span>
                  {t('deletedSession', { title: receipt.targetTitle || t('untitledSession') })}
                </span>
              ) : (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: receipt.targetSessionId }}
                  className="underline"
                >
                  {t('targetLink')}
                </Link>
              )
            ) : receipt.sourceDeleted ? (
              <span>
                {t('deletedSession', { title: receipt.sourceTitle || t('untitledSession') })}
              </span>
            ) : (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: receipt.sourceSessionId }}
                className="underline"
              >
                {t('sourceLink')}
              </Link>
            )}
            {receipt.runId && !receipt.targetDeleted ? (
              <Link
                to="/runs/$runId"
                params={{ runId: receipt.result?.runId ?? receipt.runId }}
                className="underline"
              >
                {t('runLink')}
                {receipt.result
                  ? ` · ${receipt.result.phase === 'working' ? status(receipt.result.status) : phase(receipt.result.phase)}`
                  : ''}
              </Link>
            ) : null}
            {receipt.runId && !receipt.targetDeleted && receipt.result?.artifactVersionId ? (
              <Link
                to="/runs/$runId"
                params={{ runId: receipt.result.runId }}
                search={{ view: 'results', result: receipt.result.artifactVersionId }}
                className="underline"
              >
                {t('resultLink')}
              </Link>
            ) : null}
          </div>
          {!receipt.sourceDeleted &&
          !receipt.targetDeleted &&
          ['drafted', 'starting', 'uncertain'].includes(receipt.state) &&
          (!meeting || activeMeetingDecision(meeting, receipt.decisionVersionId)) ? (
            <div>
              <Button
                variant="tertiary"
                disabled={busy}
                onClick={() => void actOn(receipt, 'start')}
              >
                {t(receipt.state === 'drafted' ? 'startDraft' : 'retry')}
              </Button>
            </div>
          ) : null}
          {!receipt.sourceDeleted &&
          !receipt.targetDeleted &&
          receipt.sourceSessionId === sessionId &&
          receipt.result &&
          TERMINAL_WORK_PHASES.has(receipt.result.phase) ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              <Button
                variant="tertiary"
                disabled={busy}
                onClick={() => void actOn(receipt, 'rediscuss')}
              >
                {t('rediscuss')}
              </Button>
              {speakersOf(receipt).map((person) => (
                <Button
                  key={person.participantId}
                  variant="tertiary"
                  className="max-w-full min-w-0 gap-2 px-2.5"
                  disabled={busy}
                  onClick={() => void actOn(receipt, 'rediscuss', person.participantId)}
                >
                  <AgentAvatar name={person.name} face={person.face} size={20} />
                  <span className="truncate">{t('askAgain', { name: person.name })}</span>
                </Button>
              ))}
            </div>
          ) : null}
          {!receipt.sourceDeleted &&
          !receipt.targetDeleted &&
          (['starting', 'uncertain'].includes(receipt.state) ||
            (receipt.state === 'started' &&
              (!receipt.result || !TERMINAL_WORK_PHASES.has(receipt.result.phase)))) ? (
            <div>
              <Button
                variant="ghost"
                tone="destructive"
                disabled={busy}
                onClick={() => void actOn(receipt, 'cancel')}
              >
                {t('cancel')}
              </Button>
            </div>
          ) : null}
          <MeetingDiagnostics
            text={[
              t('decisionVersion') + ' · ' + receipt.decisionVersionId,
              t('execution') + ' · ' + receipt.execution.choice.modelProfile,
            ].join('\n')}
          />
        </article>
      ))}
      {readError ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-danger wrap-anywhere">
            {readError}
          </p>
          <Button variant="ghost" onClick={() => retryRead.current()}>
            {t('reload')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger wrap-anywhere">
          {error}
        </p>
      ) : null}
    </section>
  );
}

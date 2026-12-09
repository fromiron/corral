import type { RunProjection } from '@corral/core';
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { keepInput, keptInput } from '../keptInputs.ts';
import { taskRestartable } from '../run/executionControl.ts';
import type { RunSessionStore } from '../run/session.ts';
import { CommandReceipts } from './CommandReceipts.tsx';
import { CancelExecutionButton } from './ExecutionCancel.tsx';
import { ExecutionSteering } from './ExecutionSteering.tsx';
import { Badge, Button, cn, fontWeights, Textarea } from './index.ts';
import { RestartTaskFields } from './RestartTask.tsx';
import { SettingsPatchPanel } from './SettingsPatchPanel.tsx';
import { TermHint } from './TermHint.tsx';

export interface SteerTarget {
  executionId: string;
  nodeLabel: string;
  /** Finished targets stay visible read-only so undelivered instructions are not hidden. */
  finished: boolean;
}

/**
 * Steering one execution: the Reins area, titled by the name and its target. The header always
 * says who receives the instruction, when it takes effect and how far it reaches. Directive badges
 * change only on committed events.
 */
function TargetLine({
  projection,
  executionId,
}: {
  projection: RunProjection | null;
  executionId: string;
}) {
  const t = useTranslations('Reins');
  const run = useTranslations('Run');
  const number = (projection?.executionOrder.indexOf(executionId) ?? -1) + 1;
  const attemptNo = projection?.executions[executionId]?.attemptNo ?? 1;
  return (
    <p className="text-body">
      {number ? t('executionNumber', { number }) : executionId}
      {attemptNo > 1 ? ` · ${run('attempt', { no: attemptNo })}` : null}
    </p>
  );
}

interface Draft {
  runId: string | null;
  executionId: string;
  nodeLabel: string;
  text: string;
  commandId?: string;
}
const draftKey = (runId: string | null, executionId: string) =>
  `reins:${runId ?? ''}:${executionId}`;

/**
 * The areas on screen, told when a draft sent from one of them is settled by its answer: an area
 * opened again for that execution before the answer starts from the same kept draft, and takes
 * what the answer leaves (nothing, or the draft with its lost command).
 */
const settledDrafts = new Set<(sent: Draft, next: Draft | null) => void>();

export function ReinsPanel({
  session,
  target,
  compact = false,
}: {
  session: RunSessionStore;
  target: SteerTarget | null;
  compact?: boolean;
}) {
  const t = useTranslations('Reins');
  const name = useTranslations('Terms');
  const inputId = useId();
  const [draft, setDraftState] = useState<Draft | null>(() =>
    target
      ? (keptInput<Draft>(draftKey(session.getState().runId, target.executionId)) ?? null)
      : null,
  );
  // An unsent instruction is kept for its execution after this area goes, until a reload: opening
  // 지시하기 for that execution again has it (features/session-panel.md 닫기와 패널 여닫기).
  // The kept entry is written beside the state, never inside an updater: an answer that arrives
  // after the area went still settles what is kept.
  const current = useRef(draft);
  current.current = draft;
  const setDraft = useCallback((next: Draft | null) => {
    const before = current.current;
    if (before) keepInput(draftKey(before.runId, before.executionId), null);
    if (next) keepInput(draftKey(next.runId, next.executionId), next);
    current.current = next;
    setDraftState(next);
  }, []);
  /** Settles a draft sent earlier: what is kept for it, and the area if it still shows it. */
  const settle = useCallback((sent: Draft, next: Draft | null) => {
    const key = draftKey(sent.runId, sent.executionId);
    if (keptInput<Draft>(key) === sent) keepInput(key, next);
    for (const area of [...settledDrafts]) area(sent, next);
  }, []);
  useEffect(() => {
    const take = (sent: Draft, next: Draft | null) => {
      if (current.current === sent) current.current = next;
      setDraftState((shown) => (shown === sent ? next : shown));
    };
    settledDrafts.add(take);
    return () => {
      settledDrafts.delete(take);
    };
  }, []);
  const runId = useStore(session, (s) => s.runId);
  const steer = useStore(session, (s) => s.steer);
  const pending = useStore(session, (s) => s.pendingCommandIds.length > 0);
  const projection = useStore(session, (s) => s.projection);
  const recovered = useStore(session, (s) =>
    draft?.commandId ? s.receipts[draft.commandId] : undefined,
  );
  const text = draft?.text ?? '';
  const area = useRef<HTMLElement>(null);
  const [restarted, setRestarted] = useState<string | null>(null);
  const targetKey = target ? draftKey(runId, target.executionId) : null;
  useEffect(() => {
    if (!targetKey) return;
    const kept = keptInput<Draft>(targetKey);
    if (kept) setDraftState((current) => current ?? kept);
  }, [targetKey]);
  useEffect(() => {
    const shown = current.current;
    if (recovered && recovered.status !== 'rejected' && shown?.commandId === recovered.commandId)
      settle(shown, null);
  }, [recovered, settle]);

  // The area's name, Reins, with its explanation right after the title, beside it rather than in
  // it, so the heading names only the area (glossary.md, features/term-hints.md). A long role name
  // wraps the title: the row takes the heading's line height and the icon centres on one such
  // line from the top, so it stands on the first line, where it stands on a one-line title.
  const title = (role: string | null) => (
    <div className="flex min-w-0 flex-nowrap items-start gap-0.5 text-subtitle">
      <h2
        id={`${inputId}-heading`}
        className="min-w-0 text-subtitle"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {role === null ? (
          name('reins.name')
        ) : (
          <>
            {name('reins.name')} · <span>{role}</span>
          </>
        )}
      </h2>
      <TermHint term="reins" firstLine />
    </div>
  );

  if (!target) {
    return (
      <section aria-labelledby={`${inputId}-heading`} className="flex flex-col gap-2">
        {title(null)}
        <p className="text-body text-muted-foreground">{t('noTarget')}</p>
        {compact ? null : <SettingsPatchPanel key={projection?.runId} session={session} />}
      </section>
    );
  }

  const draftMatches =
    !draft || (draft.runId === runId && draft.executionId === target.executionId);

  const send = async () => {
    const instruction = text.trim();
    if (!instruction || pending || !draftMatches || target.finished) return;
    // The view may have moved to another run since this render.
    if (draft && session.getState().runId !== draft.runId) return;
    // A draft whose answer was lost goes again as that same command, never under a new id.
    const lost = draft?.commandId
      ? session.getState().unconfirmedCommands[draft.commandId]
      : undefined;
    if (draft && lost) {
      try {
        const receipt = await session.getState().retryCommand(lost.command.commandId);
        if (receipt.status !== 'rejected') settle(draft, null);
      } catch {
        // Still lost: the draft keeps its command for the next try.
      }
      return;
    }
    try {
      const receipt = await steer(target.executionId, instruction);
      if (receipt.status !== 'rejected' && draft) settle(draft, null);
    } catch {
      const pending = Object.values(session.getState().unconfirmedCommands).find(
        ({ command }) =>
          command.runId === draft?.runId &&
          command.type === 'steer' &&
          command.payload.targetExecutionId === draft.executionId &&
          command.payload.text === instruction,
      );
      if (pending && draft) settle(draft, { ...draft, commandId: pending.command.commandId });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    // IME: the Enter that confirms a Korean/Japanese composition must not send.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void send();
  };

  const execution = projection?.executions?.[target.executionId];
  const taskLabel = execution ? projection?.tasks?.[execution.taskId]?.label : null;
  const restartable = taskRestartable(projection, target.executionId);
  const ended = target.finished && !restartable;
  const focusHeld = () => {
    const active = document.activeElement;
    return !active || active === document.body || Boolean(area.current?.contains(active));
  };
  const followsRestart =
    restarted !== null &&
    restarted !== target.executionId &&
    projection?.executions?.[restarted]?.taskId === execution?.taskId &&
    focusHeld();
  const onRestarted = () => {
    const field = document.getElementById(inputId);
    if (field && focusHeld()) field.focus();
    else setRestarted(target.executionId);
  };

  const compose =
    !target.finished || draft ? (
      <div
        data-reins-compose
        className={cn(
          'mt-2.5 flex flex-col gap-1 border-t border-border py-2.5',
          // Inside the full panel's activity card it takes the card's inset; the compact form
          // stands in the page, its field flush with the heading and the lines around it.
          compact ? null : 'pr-3 pl-3.5',
        )}
      >
        {/* The heading above already says what this field is; the label stays its name. */}
        <label htmlFor={inputId} className="sr-only">
          {t('instruction')}
        </label>
        <Textarea
          id={inputId}
          value={text}
          onChange={(event) =>
            setDraft(
              event.target.value
                ? {
                    runId: draft?.runId ?? runId,
                    executionId: draft?.executionId ?? target.executionId,
                    nodeLabel: draft?.nodeLabel ?? target.nodeLabel,
                    text: event.target.value,
                  }
                : null,
            )
          }
          onKeyDown={onKeyDown}
          rows={3}
          autoFocus={followsRestart}
        />
        {!draftMatches && draft ? (
          <>
            <p role="status" className="text-caption text-warning">
              {t('draftTargetChanged', {
                target: `${draft.nodeLabel} · ${draft.executionId}`,
              })}
            </p>
            <Button
              type="button"
              disabled={pending || target.finished}
              variant="tertiary"
              onClick={() =>
                setDraft({
                  ...draft,
                  commandId: undefined,
                  runId,
                  executionId: target.executionId,
                  nodeLabel: target.nodeLabel,
                })
              }
            >
              {t('useDraftHere')}
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          onClick={() => void send()}
          disabled={pending || text.trim() === '' || !draftMatches || target.finished}
          variant="primary"
          className="self-end"
        >
          {pending ? t('sending') : t('send')}
        </Button>
      </div>
    ) : null;

  const heading = title(target.nodeLabel);
  return (
    <section ref={area} aria-labelledby={`${inputId}-heading`} className="flex flex-col gap-3">
      {compact ? (
        // When the instruction arrives and what it reaches sit beside the heading as chips.
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {heading}
          {restartable
            ? null
            : (
                [
                  ['delivery', 'deliveryValue'],
                  ['scope', 'scopeValue'],
                ] as const
              ).map(([name, value]) => (
                <Badge key={name} data-reins-chip>
                  <span className="sr-only">{t(name)}: </span>
                  {t(value)}
                </Badge>
              ))}
        </div>
      ) : (
        heading
      )}
      {compact ? (
        <>
          <TargetLine projection={projection} executionId={target.executionId} />
          {compose}
          {ended ? <p className="text-body text-muted-foreground">{t('finished')}</p> : null}
          {(projection?.directiveOrder ?? []).some(
            (id) => projection?.directives[id]?.targetExecutionId === target.executionId,
          ) ? (
            <details>
              <summary>{t('history')}</summary>
              <ExecutionSteering session={session} target={target} compose={null} planSlot={null} />
            </details>
          ) : null}
        </>
      ) : (
        <ExecutionSteering session={session} target={target} compose={compose}>
          <div className="px-3.5 pb-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
              <dt className="text-muted-foreground">{t('target')}</dt>
              <dd>
                {target.nodeLabel} · execution {target.executionId}
              </dd>
              {restartable ? null : (
                <>
                  <dt className="text-muted-foreground">{t('delivery')}</dt>
                  <dd>{t('deliveryValue')}</dd>
                  <dt className="text-muted-foreground">{t('scope')}</dt>
                  <dd>{t('scopeValue')}</dd>
                </>
              )}
            </dl>

            {ended ? <p className="text-caption text-muted-foreground">{t('finished')}</p> : null}
          </div>
        </ExecutionSteering>
      )}

      {target.finished ? null : (
        <CancelExecutionButton
          session={session}
          executionId={target.executionId}
          name={[target.nodeLabel, taskLabel].filter(Boolean).join(' · ')}
          className="self-start"
        />
      )}
      <RestartTaskFields
        session={session}
        executionId={target.executionId}
        onRestarted={onRestarted}
      />
      <CommandReceipts session={session} target={`execution:${target.executionId}`} />
      <SettingsPatchPanel
        key={`${projection?.runId}:${execution?.nodeId}`}
        session={session}
        nodeId={execution?.nodeId}
      />
    </section>
  );
}

import {
  MeetingHandoffReason,
  type MeetingHandoffReceipt,
  type MeetingView,
  TERMINAL_WORK_PHASES,
  type WorkPhase,
} from '@corral/contracts';
import { activeMeetingDecision, handoffSpeakers } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  AgentAvatar,
  type AgentStatus,
  AgentStatusIcon,
  Button,
  Collapse,
  cn,
  DisclosureChevron,
  focusRing,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Tooltip,
  usePresenceWord,
} from '@corral/react/components';
import { Ellipsis } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type Ref, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { DecisionDocument } from './DecisionDocument.tsx';
import { useHandoffChecks } from './handoffChecks.ts';
import { MeetingDiagnostics } from './MeetingDiagnostics.tsx';
import { faceIn } from './meetingBots.ts';
import { useSessionAge } from './useSessionAge.ts';

const PHASE_ICON: Partial<Record<WorkPhase, AgentStatus>> = {
  awaiting_approval: 'waiting',
  completed: 'done',
  cancelled: 'stopped',
  failed: 'failed',
  rejected: 'failed',
  needs_revision: 'failed',
  unverified: 'failed',
};
const STATE_ICON: Record<MeetingHandoffReceipt['state'], AgentStatus> = {
  drafted: 'queued',
  starting: 'running',
  started: 'running',
  refused: 'failed',
  cancelled: 'stopped',
  uncertain: 'waiting',
};
const UNFINISHED = new Set<MeetingHandoffReceipt['state']>(['drafted', 'starting', 'uncertain']);
const NO_CHECKS_EXPECTED = new Set<WorkPhase>(['failed', 'cancelled']);

export type HandoffAction = 'cancel' | 'rediscuss' | 'start';

function useOutcome(receipt: MeetingHandoffReceipt, outgoing: boolean) {
  const t = useTranslations('MeetingsHandoff');
  const phases = useTranslations('WorkResult');
  const status = usePresenceWord();
  const { result } = receipt;
  const phase = result?.phase;
  const ended = Boolean(phase && TERMINAL_WORK_PHASES.has(phase));
  const read = useHandoffChecks(
    receipt.targetSessionId,
    outgoing && ended && !receipt.targetDeleted ? (result?.runId ?? null) : null,
    phase ?? receipt.state,
  );
  const checks = read.value ?? null;
  const words: { key: string; text: string; alarm?: boolean }[] = [
    {
      key: 'state',
      text: !result
        ? t(`state.${receipt.state}`)
        : result.phase === 'working'
          ? status(result.status)
          : phases(result.phase),
    },
  ];
  if (outgoing && ended && phase && !receipt.targetDeleted) {
    if (checks?.kind === 'evaluated') {
      const failed = checks.total - checks.passed;
      words.push({
        key: 'checks',
        text: failed
          ? t('checksFailed', { count: checks.total, failed })
          : t('checksPassed', { count: checks.total }),
        alarm: failed > 0,
      });
      if (checks.files !== 'same')
        words.push({
          key: 'files',
          text: t(checks.files === 'changed' ? 'filesChanged' : 'filesUnknown'),
          alarm: checks.files === 'changed',
        });
    } else if (checks?.kind === 'running') words.push({ key: 'checks', text: t('checksRunning') });
    else if (checks?.kind === 'waiting') words.push({ key: 'checks', text: t('checksWaiting') });
    else if (read.state === 'failed') words.push({ key: 'checks', text: t('checksUnread') });
    else if (checks?.kind === 'none' && !NO_CHECKS_EXPECTED.has(phase))
      words.push({ key: 'checks', text: t('checksNone') });
  }
  return {
    ended,
    words,
    rows: checks?.kind === 'evaluated' ? checks.rows : [],
    icon: result ? (PHASE_ICON[result.phase] ?? 'running') : STATE_ICON[receipt.state],
  };
}

export function useReason(receipt: MeetingHandoffReceipt | null) {
  const t = useTranslations('MeetingsHandoff');
  const failure = useFailureText();
  if (!receipt) return null;
  const { reason, detail, state } = receipt;
  if (state === 'cancelled') return null;
  const known = MeetingHandoffReason.safeParse(reason);
  if (known.success) return t(`reason.${known.data}`);
  return reason ? failure({ code: reason }, detail ?? undefined) : detail;
}

export function HandoffRow({
  receipt,
  outgoing,
  meeting,
  namesDecision,
  busy,
  rowRef,
  focusItem,
  itemRef,
  onAct,
}: {
  receipt: MeetingHandoffReceipt;
  outgoing: boolean;
  meeting?: MeetingView | undefined;
  namesDecision: boolean;
  busy: boolean;
  rowRef?: Ref<HTMLLIElement> | undefined;
  focusItem?: string | undefined;
  itemRef?: ((node: HTMLLIElement | null) => void) | undefined;
  onAct: (action: HandoffAction, askedId?: string) => void;
}) {
  const t = useTranslations('MeetingsHandoff');
  const verdicts = useTranslations('WorkResult.verdict');
  const age = useSessionAge();
  const details = useId();
  const [open, setOpen] = useState(false);
  const [shownFor, setShownFor] = useState<string>();
  if (focusItem !== shownFor) {
    setShownFor(focusItem);
    if (focusItem) setOpen(true);
  }
  const { ended, words, rows, icon } = useOutcome(receipt, outgoing);
  const gone = outgoing ? receipt.targetDeleted : receipt.sourceDeleted;
  const intact = !receipt.sourceDeleted && !receipt.targetDeleted;
  const other = (outgoing ? receipt.targetTitle : receipt.sourceTitle) || t('untitledSession');
  const decision = meeting?.decisions?.find((item) => item.versionId === receipt.decisionVersionId);
  const goal = namesDecision ? decision?.content.goal : undefined;
  const subject = gone ? t('deletedSession', { title: other }) : other;
  const why = useReason(receipt);
  const criteria = receipt.criteria ?? [];
  const leftOut = receipt.leftOutCriteria ?? [];
  const runId = receipt.targetDeleted ? null : (receipt.result?.runId ?? receipt.runId);
  const artifact = runId ? receipt.result?.artifactVersionId : null;
  const askable = intact && outgoing && ended;
  const speakers =
    askable && meeting
      ? handoffSpeakers(receipt, meeting).flatMap(
          ({ participantId }) =>
            meeting.config.participants.find((p) => p.participantId === participantId) ?? [],
        )
      : [];
  const [first, ...rest] = speakers;
  const startable =
    intact &&
    UNFINISHED.has(receipt.state) &&
    (!meeting || activeMeetingDecision(meeting, receipt.decisionVersionId));
  const stoppable =
    intact &&
    (receipt.state === 'starting' ||
      receipt.state === 'uncertain' ||
      (receipt.state === 'started' && !ended));
  return (
    <li
      ref={rowRef}
      data-handoff={receipt.commandId}
      tabIndex={-1}
      className={cn(
        'flex min-w-0 flex-col gap-2 py-3 pr-2.5 pl-4 first:rounded-t-xl last:rounded-b-xl',
        focusRing,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
        <div
          className={cn(
            'flex flex-1 items-start gap-2.5',
            startable || stoppable || askable ? 'min-w-48' : 'min-w-0',
          )}
        >
          <span className="grid h-5 shrink-0 place-items-center">
            <AgentStatusIcon status={icon} />
          </span>
          <div className="grid min-w-0 gap-0.5">
            {gone ? (
              <span
                className="line-clamp-2 wrap-anywhere"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {subject}
              </span>
            ) : (
              <Link
                to="/sessions/$sessionId"
                params={{ sessionId: outgoing ? receipt.targetSessionId : receipt.sourceSessionId }}
                title={t(outgoing ? 'targetLink' : 'sourceLink')}
                className={cn('line-clamp-2 rounded-sm wrap-anywhere hover:underline', focusRing)}
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {subject}
              </Link>
            )}
            <p className="flex min-w-0 flex-wrap gap-x-1.5 text-caption text-muted-foreground">
              {[
                ...(goal && goal !== other ? [{ key: 'goal', text: goal }] : []),
                ...words,
                { key: 'age', text: age(receipt.createdAt) },
              ].map(({ key, text, ...word }, index, all) => (
                <span key={key} className="flex min-w-0 gap-1.5">
                  <span
                    data-outcome={key}
                    className={cn(
                      'min-w-0 wrap-anywhere',
                      'alarm' in word && word.alarm && 'text-warning',
                    )}
                  >
                    {text}
                  </span>
                  {index < all.length - 1 ? <span aria-hidden>·</span> : null}
                </span>
              ))}
            </p>
            {why ? <p className="text-caption wrap-anywhere">{why}</p> : null}
          </div>
        </div>
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1">
          {startable ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={busy}
              onClick={() => onAct('start')}
            >
              {t(receipt.state === 'drafted' ? 'startDraft' : 'retry')}
            </Button>
          ) : null}
          {stoppable ? (
            <Button
              variant="ghost"
              tone="destructive"
              size="compact"
              disabled={busy}
              onClick={() => onAct('cancel')}
            >
              {t('cancel')}
            </Button>
          ) : null}
          {first && meeting ? (
            <Button
              variant="tertiary"
              size="compact"
              className="max-w-56 min-w-0 gap-1.5"
              disabled={busy}
              onClick={() => onAct('rediscuss', first.participantId)}
            >
              <AgentAvatar
                name={first.name}
                face={faceIn(meeting.config, first.participantId)}
                size={18}
                round
              />
              <span className="truncate">{t('askAgain', { name: first.name })}</span>
            </Button>
          ) : askable ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={busy}
              onClick={() => onAct('rediscuss')}
            >
              {t('rediscuss')}
            </Button>
          ) : null}
          {runId || first ? (
            <Menu>
              <Tooltip content={t('more')}>
                <MenuTrigger
                  render={<Button variant="ghost" size="icon-compact" aria-label={t('more')} />}
                >
                  <Ellipsis />
                </MenuTrigger>
              </Tooltip>
              <MenuPopup align="end">
                {rest.map((person) => (
                  <MenuItem
                    key={person.participantId}
                    disabled={busy}
                    onClick={() => onAct('rediscuss', person.participantId)}
                  >
                    {t('askAgain', { name: person.name })}
                  </MenuItem>
                ))}
                {first ? (
                  <MenuItem disabled={busy} onClick={() => onAct('rediscuss')}>
                    {t('rediscuss')}
                  </MenuItem>
                ) : null}
                {first && runId ? <MenuSeparator /> : null}
                {runId && artifact ? (
                  <MenuItem
                    render={
                      <Link
                        to="/runs/$runId"
                        params={{ runId }}
                        search={{ view: 'results', result: artifact }}
                      />
                    }
                  >
                    {t('resultLink')}
                  </MenuItem>
                ) : null}
                {runId ? (
                  <MenuItem render={<Link to="/runs/$runId" params={{ runId }} />}>
                    {t('runLink')}
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
          <Tooltip content={t('details')}>
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={t('details')}
              aria-expanded={open}
              aria-controls={details}
              onClick={() => setOpen(!open)}
            >
              <DisclosureChevron open={open} />
            </Button>
          </Tooltip>
        </div>
      </div>
      <Collapse open={open} id={details}>
        <div className="flex flex-col gap-3 pt-1 pl-6">
          {decision ? (
            <DecisionDocument
              content={decision.content}
              items={decision.itemMetadata ?? []}
              focusItem={focusItem}
              lineRef={itemRef}
            />
          ) : criteria.length ? (
            <section className="grid gap-1">
              <h3 className="text-caption text-muted-foreground">{t('criteria')}</h3>
              <ol className="list-decimal pl-5 marker:text-muted-foreground">
                {criteria.map((text) => (
                  <li key={text} className="wrap-anywhere">
                    {text}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
          {leftOut.length ? (
            <section className="grid gap-1">
              <h3 className="text-caption text-muted-foreground">{t('leftOut')}</h3>
              <ul className="list-disc pl-5 text-muted-foreground marker:text-muted-foreground">
                {leftOut.map(({ text }) => (
                  <li key={text} className="wrap-anywhere">
                    {text}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {rows.length ? (
            <section className="grid gap-1">
              <h3 className="text-caption text-muted-foreground">{t('checks')}</h3>
              <ul className="grid gap-1">
                {rows.map((check) => (
                  <li key={check.verificationId} className="flex min-w-0 items-center gap-2">
                    <AgentStatusIcon status={check.verdict === 'pass' ? 'done' : 'failed'} />
                    <span className="min-w-0 wrap-anywhere">{check.name}</span>
                    <span className="text-caption text-muted-foreground">
                      {verdicts(check.verdict === 'pass' ? 'pass' : 'fail')}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <MeetingDiagnostics
            text={[
              `${t('decisionVersion')} · ${receipt.decisionVersionId}`,
              `${t('execution')} · ${receipt.execution.choice.modelProfile}`,
            ].join('\n')}
          />
        </div>
      </Collapse>
    </li>
  );
}

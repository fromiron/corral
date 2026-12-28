import {
  MeetingHandoffReason,
  type MeetingHandoffReceipt,
  type MeetingParticipant,
  type MeetingView,
  type MeetingWorkResult,
  TERMINAL_WORK_PHASES,
  VerificationReason,
  type WorkPhase,
} from '@corral/contracts';
import { activeMeetingDecision, handoffSpeakers } from '@corral/core';
import { useFailureText } from '@corral/react';
import {
  AgentAvatar,
  type AgentStatus,
  AgentStatusIcon,
  Button,
  cn,
  type UnconfirmedCheckDescription,
  usePresenceWord,
  useUnconfirmedChecks,
} from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useHandoffChecks } from './handoffChecks.ts';
import { faceIn } from './meetingBots.ts';
import type { CheckAdvisory } from './runResult.ts';

const PHASE_ICON: Partial<Record<WorkPhase, AgentStatus>> = {
  awaiting_approval: 'waiting',
  completed: 'done',
  cancelled: 'stopped',
  failed: 'failed',
  rejected: 'failed',
  needs_revision: 'failed',
  unverified: 'queued',
};
const STATE_ICON: Record<MeetingHandoffReceipt['state'], AgentStatus> = {
  drafted: 'queued',
  starting: 'running',
  started: 'running',
  refused: 'failed',
  cancelled: 'stopped',
  uncertain: 'waiting',
};
const ADVISORIES = [
  ['baseline_unavailable', 'checksNoBaseline'],
  ['already_failing', 'checksAlreadyFailing'],
] as const;
const NO_CHECKS_EXPECTED = new Set<WorkPhase>(['failed', 'cancelled']);
const NAMES_SHOWN = 3;

export type HandoffAction = 'cancel' | 'rediscuss' | 'start';

export interface HandoffMove {
  label: 'start' | 'retry' | 'cancel';
  action: HandoffAction;
}

const cancelling = ({ state, reason }: MeetingHandoffReceipt) =>
  state === 'uncertain' && reason === 'cancelling';

export function handoffMoves(
  receipt: MeetingHandoffReceipt,
  ended: boolean,
  meeting: MeetingView | undefined,
): HandoffMove[] {
  const { state } = receipt;
  if (receipt.sourceDeleted || receipt.targetDeleted) return [];
  if (cancelling(receipt)) return [{ label: 'retry', action: 'cancel' }];
  const moves: HandoffMove[] = [];
  if (
    (state === 'drafted' || state === 'uncertain') &&
    (!meeting || activeMeetingDecision(meeting, receipt.decisionVersionId))
  )
    moves.push({ label: state === 'drafted' ? 'start' : 'retry', action: 'start' });
  if (state === 'starting' || state === 'uncertain' || (state === 'started' && !ended))
    moves.push({ label: 'cancel', action: 'cancel' });
  return moves;
}

export function HandoffMoves({
  moves,
  busy,
  onAct,
}: {
  moves: readonly HandoffMove[];
  busy: boolean;
  onAct: (action: HandoffAction) => void;
}) {
  const t = useTranslations('MeetingsHandoff');
  return moves.map(({ label, action }) => (
    <Button
      key={label}
      variant={label === 'cancel' ? 'ghost' : 'tertiary'}
      size="compact"
      disabled={busy}
      onClick={() => onAct(action)}
    >
      {t(label)}
    </Button>
  ));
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

function receiptIcon(receipt: MeetingHandoffReceipt, why: string | null): AgentStatus {
  if (receipt.result) return phaseIcon(receipt.result.phase);
  if (cancelling(receipt)) return 'running';
  return receipt.state === 'drafted' && why ? 'waiting' : STATE_ICON[receipt.state];
}

export interface OutcomeWord {
  key: string;
  text: string;
  alarm?: boolean;
}

export const phaseIcon = (phase: WorkPhase): AgentStatus => PHASE_ICON[phase] ?? 'running';

export function useWorkWords() {
  const t = useTranslations('MeetingsHandoff');
  const phases = useTranslations('WorkResult');
  const status = usePresenceWord();
  const unconfirmedChecks = useUnconfirmedChecks();
  const result = ({ phase, status: run }: Pick<MeetingWorkResult, 'phase' | 'status'>) =>
    phase === 'working' ? status(run) : phases(phase);
  const named = (text: string, names: readonly string[], count = names.length) => {
    const more = count - Math.min(names.length, NAMES_SHOWN);
    const shown = names.slice(0, NAMES_SHOWN).join(', ');
    return shown ? `${text}: ${shown}${more > 0 ? ` +${more}` : ''}` : text;
  };
  const unjudged = (count: number, names: readonly string[], required = false): OutcomeWord[] =>
    count
      ? [
          {
            key: 'unjudged',
            text: named(
              t(required ? 'requiredChecksUnjudged' : 'checksUnjudged', { count }),
              names,
              count,
            ),
          },
        ]
      : [];
  return {
    result,
    unjudged,
    advised: (
      checks: readonly { name?: string | undefined; advisory: CheckAdvisory }[],
    ): OutcomeWord[] => {
      const of = (kind: CheckAdvisory) => checks.filter(({ advisory }) => advisory === kind);
      const names = (kind: CheckAdvisory) => of(kind).flatMap(({ name }) => name ?? []);
      return [
        ...ADVISORIES.flatMap(([kind, key]) =>
          of(kind).length
            ? [
                {
                  key: kind,
                  text: named(t(key), names(kind), of(kind).length),
                  alarm: kind !== 'already_failing',
                },
              ]
            : [],
        ),
        ...unjudged(of('unavailable').length, names('unavailable')),
      ];
    },
    receipt: (receipt: MeetingHandoffReceipt) =>
      receipt.preparingCopy
        ? t('preparingCopy')
        : receipt.result
          ? result(receipt.result)
          : t(`state.${receipt.state}`),
    checks: (
      total: number,
      failed: number,
      names: readonly string[],
      required = false,
    ): OutcomeWord[] =>
      total
        ? [
            {
              key: 'checks',
              text: failed
                ? named(
                    t(required ? 'requiredChecksFailed' : 'checksFailed', { count: total, failed }),
                    names,
                  )
                : t(required ? 'requiredChecksPassed' : 'checksPassed', { count: total }),
              alarm: failed > 0,
            },
          ]
        : [],
    unconfirmed: (
      checks: readonly UnconfirmedCheckDescription[],
      additional = false,
    ): OutcomeWord[] =>
      checks.length
        ? [
            {
              key: 'unconfirmed',
              alarm: true,
              text: t(additional ? 'additionalChecksUnconfirmed' : 'checksUnconfirmed', {
                count: checks.length,
                detail: unconfirmedChecks.detail(checks),
              }),
            },
          ]
        : [],
    fixes: (count: number): OutcomeWord[] =>
      count > 0 ? [{ key: 'fixes', text: t('automaticFixes', { count }) }] : [],
  };
}

export function useHandoffOutcome(receipt: MeetingHandoffReceipt, outgoing: boolean) {
  const t = useTranslations('MeetingsHandoff');
  const say = useWorkWords();
  const { result } = receipt;
  const phase = result?.phase;
  const ended = Boolean(phase && TERMINAL_WORK_PHASES.has(phase));
  const readable = outgoing && ended && !receipt.targetDeleted;
  const read = useHandoffChecks(
    receipt.targetSessionId,
    readable ? (result?.runId ?? null) : null,
    phase ?? receipt.state,
  );
  const checks = read.value ?? null;
  const why = useReason(receipt);
  const words: OutcomeWord[] =
    receipt.state === 'uncertain' && why ? [] : [{ key: 'state', text: say.receipt(receipt) }];
  if (readable && phase) {
    const unconfirmed = checks?.unconfirmed ?? [];
    const advised = checks?.advised ?? [];
    if (checks?.kind === 'evaluated') {
      words.push(
        ...say.checks(
          checks.total,
          checks.total - checks.passed,
          checks.rows.flatMap((row) => (row.verdict === 'pass' ? [] : [row.name])),
        ),
      );
      if (checks.files !== 'same')
        words.push({
          key: 'files',
          text: t(checks.files === 'changed' ? 'filesChanged' : 'filesUnknown'),
          alarm: checks.files === 'changed',
        });
    } else if (checks?.kind === 'running') words.push({ key: 'checks', text: t('checksRunning') });
    else if (checks?.kind === 'waiting') words.push({ key: 'checks', text: t('checksWaiting') });
    else if (read.state === 'failed') words.push({ key: 'checks', text: t('checksUnread') });
    else if (
      checks?.kind === 'none' &&
      !advised.length &&
      !unconfirmed.length &&
      !NO_CHECKS_EXPECTED.has(phase)
    )
      words.push({ key: 'checks', text: t('checksNone') });
    words.push(
      ...say.advised(advised),
      ...say.unconfirmed(unconfirmed),
      ...say.fixes(result.repairCount),
    );
  }
  return {
    ended,
    words,
    why,
    rows: [
      ...(checks?.kind === 'evaluated' ? checks.rows : []).map(
        ({ verificationId, name, verdict }): CheckRow => ({
          key: verificationId,
          name,
          verdict: verdict === 'pass' ? 'pass' : 'fail',
        }),
      ),
      ...(checks?.advised ?? []).map(
        ({ commandId, name, advisory }): CheckRow => ({ key: commandId, name, verdict: advisory }),
      ),
      ...(checks?.unconfirmed ?? []).map(
        (entry): CheckRow => ({
          key: entry.commandId,
          name: entry.name,
          verdict: 'unavailable',
          unconfirmed: entry,
        }),
      ),
    ],
    icon: receiptIcon(receipt, why),
  };
}

export function OutcomeWords({ words }: { words: readonly OutcomeWord[] }) {
  return words.map(({ key, text, alarm }, index) => (
    <span key={key} className="min-w-0 wrap-anywhere">
      <span data-outcome={key} className={cn(alarm && 'text-warning')}>
        {text}
      </span>
      {index < words.length - 1 ? (
        <span aria-hidden className="ms-1.5">
          ·
        </span>
      ) : null}
    </span>
  ));
}

export interface CheckRow {
  key: string;
  name: string;
  verdict: 'pass' | 'fail' | CheckAdvisory;
  unconfirmed?: UnconfirmedCheckDescription;
  additional?: boolean;
}

export function unambiguousCheckReason(reason: string | undefined) {
  if (reason === 'checked_earlier_tree') return reason;
  const known = VerificationReason.safeParse(reason).data;
  return known === 'target_changed' ? undefined : known;
}

export function useCheckVerdict() {
  const t = useTranslations('MeetingsHandoff');
  const verdicts = useTranslations('WorkResult.verdict');
  return (verdict: CheckRow['verdict']) => {
    const advisory = ADVISORIES.find(([kind]) => kind === verdict);
    return advisory ? t(advisory[1]) : verdicts(verdict === 'unavailable' ? 'unverified' : verdict);
  };
}

export function CheckRows({ rows }: { rows: readonly CheckRow[] }) {
  const t = useTranslations('MeetingsHandoff');
  const word = useCheckVerdict();
  const { reason } = useUnconfirmedChecks();
  return rows.length ? (
    <section className="grid gap-1">
      <h3 className="text-caption text-muted-foreground">{t('checks')}</h3>
      <ul className="grid gap-1">
        {rows.map(({ key, name, verdict, unconfirmed, additional }) => {
          const caption = (unconfirmed && reason(unconfirmed)) ?? word(verdict);
          return (
            <li key={key} className="flex min-w-0 items-center gap-2">
              <AgentStatusIcon
                status={verdict === 'pass' ? 'done' : verdict === 'fail' ? 'failed' : 'queued'}
              />
              <span className="min-w-0 wrap-anywhere">{name}</span>
              <span className="min-w-24 flex-1 text-caption text-muted-foreground">
                {additional ? t('additionalCheck', { reason: caption }) : caption}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
}

export function resultSpeakers(
  receipt: MeetingHandoffReceipt,
  meeting: MeetingView,
): MeetingParticipant[] {
  return handoffSpeakers(receipt, meeting).flatMap(
    ({ participantId }) =>
      meeting.config.participants.find((p) => p.participantId === participantId) ?? [],
  );
}

export function AskAgainButton({
  speaker,
  meeting,
  busy,
  onAsk,
}: {
  speaker: MeetingParticipant | undefined;
  meeting: MeetingView | undefined;
  busy: boolean;
  onAsk: (participantId?: string) => void;
}) {
  const t = useTranslations('MeetingsHandoff');
  return speaker && meeting ? (
    <Button
      variant="tertiary"
      size="compact"
      className="max-w-56 min-w-0 gap-1.5"
      disabled={busy}
      onClick={() => onAsk(speaker.participantId)}
    >
      <AgentAvatar
        name={speaker.name}
        face={faceIn(meeting.config, speaker.participantId)}
        size={18}
        round
      />
      <span className="truncate">{t('askAgain', { name: speaker.name })}</span>
    </Button>
  ) : (
    <Button variant="tertiary" size="compact" disabled={busy} onClick={() => onAsk()}>
      {t('rediscuss')}
    </Button>
  );
}

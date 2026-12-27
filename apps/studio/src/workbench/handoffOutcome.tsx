import {
  type MeetingHandoffReceipt,
  type MeetingParticipant,
  type MeetingView,
  TERMINAL_WORK_PHASES,
  type WorkPhase,
} from '@corral/contracts';
import { handoffSpeakers } from '@corral/core';
import {
  AgentAvatar,
  type AgentStatus,
  Button,
  cn,
  usePresenceWord,
} from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useHandoffChecks } from './handoffChecks.ts';
import { faceIn } from './meetingBots.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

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
const NO_CHECKS_EXPECTED = new Set<WorkPhase>(['failed', 'cancelled']);
const FAILED_NAMES = 3;

export interface OutcomeWord {
  key: string;
  text: string;
  alarm?: boolean;
}

function useAutomaticFixCount(receipt: MeetingHandoffReceipt, ended: boolean) {
  const { transport } = useServices();
  const requestId = ended ? receipt.requestId : undefined;
  const read = useWorkspaceReading(
    ['handoff-round', requestId ?? ''],
    receipt.result?.runId ?? '',
    async () => (requestId ? ((await transport?.getWorkRequest(requestId))?.round ?? null) : null),
  );
  return Math.max(0, (read.value ?? 1) - 1);
}

export function useHandoffOutcome(receipt: MeetingHandoffReceipt, outgoing: boolean) {
  const t = useTranslations('MeetingsHandoff');
  const phases = useTranslations('WorkResult');
  const status = usePresenceWord();
  const { result } = receipt;
  const phase = result?.phase;
  const ended = Boolean(phase && TERMINAL_WORK_PHASES.has(phase));
  const readable = outgoing && ended && !receipt.targetDeleted;
  const read = useHandoffChecks(
    receipt.targetSessionId,
    readable ? (result?.runId ?? null) : null,
    phase ?? receipt.state,
  );
  const fixes = useAutomaticFixCount(receipt, readable);
  const checks = read.value ?? null;
  const words: OutcomeWord[] = [
    {
      key: 'state',
      text: receipt.preparingCopy
        ? t('preparingCopy')
        : !result
          ? t(`state.${receipt.state}`)
          : result.phase === 'working'
            ? status(result.status)
            : phases(result.phase),
    },
  ];
  if (readable && phase) {
    if (checks?.kind === 'evaluated') {
      const failed = checks.total - checks.passed;
      const names = checks.rows.flatMap((row) => (row.verdict === 'pass' ? [] : [row.name]));
      const more = names.length - FAILED_NAMES;
      words.push({
        key: 'checks',
        text: failed
          ? [
              t('checksFailed', { count: checks.total, failed }),
              names.slice(0, FAILED_NAMES).join(', ') + (more > 0 ? ` +${more}` : ''),
            ]
              .filter(Boolean)
              .join(': ')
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
    if (fixes) words.push({ key: 'fixes', text: t('automaticFixes', { count: fixes }) });
  }
  return {
    ended,
    words,
    rows: checks?.kind === 'evaluated' ? checks.rows : [],
    icon: result ? (PHASE_ICON[result.phase] ?? 'running') : STATE_ICON[receipt.state],
  };
}

export function OutcomeWords({ words }: { words: readonly OutcomeWord[] }) {
  return words.map(({ key, text, alarm }, index) => (
    <span key={key} className="flex min-w-0 gap-1.5">
      <span data-outcome={key} className={cn('min-w-0 wrap-anywhere', alarm && 'text-warning')}>
        {text}
      </span>
      {index < words.length - 1 ? <span aria-hidden>·</span> : null}
    </span>
  ));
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

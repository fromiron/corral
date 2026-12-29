import type { MeetingView } from '@corral/contracts';
import { useSimulatedText } from '@corral/react';
import { useMemo } from 'react';

function mapText<T>(value: T, say: (text: string) => string): T {
  if (typeof value === 'string') return say(value) as T;
  if (Array.isArray(value)) return value.map((item) => mapText(item, say)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapText(item, say)]),
    ) as T;
  return value;
}

export function useShownMeeting(view: MeetingView, mode: 'mock' | 'live'): MeetingView {
  const say = useSimulatedText(mode);
  return useMemo(() => (mode === 'mock' ? mapText(view, say) : view), [view, say, mode]);
}

// A passage of a translated reply is not in the record, so the whole recorded reply is pinned.
export function recordedPassage(
  recorded: MeetingView,
  shown: MeetingView,
  source: { roundId: string; participantId: string },
  text: string,
): string {
  const replyIn = (view: MeetingView) =>
    view.rounds
      .find((round) => round.roundId === source.roundId)
      ?.answers.find((answer) => answer.participantId === source.participantId)?.text;
  const reply = replyIn(recorded);
  return reply && reply !== replyIn(shown) ? reply : text;
}

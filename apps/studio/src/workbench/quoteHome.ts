import type { TextAttachment, TextAttachmentProvenance } from '@corral/contracts';
import { useNavigate } from '@tanstack/react-router';
import { type StudioServices, useServices } from '../services.tsx';
import { type RevealResult, revealOnArrival } from './ReplySelection.tsx';

type MeetingAnswerSource = Extract<TextAttachmentProvenance, { kind: 'meeting_answer' }>;

let arrival: { source: MeetingAnswerSource; text: string } | null = null;

export function takeMeetingArrival(sessionId: string) {
  if (arrival?.source.sessionId !== sessionId) return null;
  const taken = arrival;
  arrival = null;
  return taken;
}

export async function quoteHome(
  { transport, repository }: Pick<StudioServices, 'transport' | 'repository'>,
  item: TextAttachment,
) {
  const source = item.provenance;
  if (source?.kind === 'meeting_answer') {
    const session = await repository.getSession(source.sessionId);
    const round = session?.meeting?.rounds.find((found) => found.roundId === source.roundId);
    return round?.answers.some((answer) => answer.participantId === source.participantId)
      ? source.sessionId
      : null;
  }
  if (source?.kind !== 'reply') return null;
  const run = (await transport.listRuns()).find((found) => found.runId === source.runId);
  const session = run?.sessionId ? await repository.getSession(run.sessionId) : null;
  return session?.sessionId ?? null;
}

export function useQuoteHome() {
  const services = useServices();
  const navigate = useNavigate();
  return async (item: TextAttachment): Promise<RevealResult> => {
    const sessionId = await quoteHome(services, item).catch(() => null);
    if (!sessionId) return 'missing';
    const source = item.provenance;
    if (source?.kind === 'meeting_answer') {
      arrival = { source, text: item.text };
      await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
      return 'found';
    }
    const reached = revealOnArrival(sessionId, item);
    await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
    return reached;
  };
}

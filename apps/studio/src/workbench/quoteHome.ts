import type { TextAttachment } from '@corral/contracts';
import { useNavigate } from '@tanstack/react-router';
import { type StudioServices, useServices } from '../services.tsx';
import { type RevealResult, revealOnArrival } from './ReplySelection.tsx';

export async function quoteHome(
  { transport, repository }: Pick<StudioServices, 'transport' | 'repository'>,
  item: TextAttachment,
) {
  const source = item.provenance;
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
    const reached = revealOnArrival(sessionId, item);
    await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
    return reached;
  };
}

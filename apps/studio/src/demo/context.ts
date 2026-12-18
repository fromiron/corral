import type { CorralRepository, WorkStartContext } from '@corral/core';

export async function demoContext(
  repository: Pick<CorralRepository, 'getSession'> | undefined,
  sessionId: string | undefined,
): Promise<WorkStartContext> {
  const session = sessionId ? await repository?.getSession(sessionId) : null;
  return {
    ...(session?.criteria?.length ? { sessionCriteria: session.criteria } : {}),
    ...(session?.advisor ? { sessionAdvisor: session.advisor } : {}),
  };
}

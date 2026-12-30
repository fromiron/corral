import { notFound } from '@tanstack/react-router';
import type { StudioServices } from './services.tsx';
import { prepareBriefReader } from './workbench/briefReading.ts';

export async function loadBriefReview(
  services: Pick<StudioServices, 'repository' | 'workspaces'>,
  sessionId: string,
  locale?: 'en' | 'ko',
) {
  const { repository, workspaces } = services;
  const [session, worktree] = await Promise.all([
    repository.getSession(sessionId),
    workspaces?.worktree(sessionId).then(
      (copy) => Boolean(copy && !copy.missing),
      () => true,
    ) ?? false,
  ]);
  if (!session) throw notFound();
  const prepared =
    locale && worktree && workspaces
      ? prepareBriefReader(workspaces, sessionId, locale)
      : undefined;
  return { session, worktree, prepared };
}

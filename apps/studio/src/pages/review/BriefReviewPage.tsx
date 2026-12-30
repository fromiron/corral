import type { WorkSession } from '@corral/core';
import { Button, EmptyView, Page } from '@corral/react/components';
import { ChevronLeft } from '@corral/react/icons';
import { Link, notFound, useLoaderData } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import type { StudioServices } from '../../services.tsx';
import { type PreparedReader, prepareBriefReader } from '../../workbench/briefReading.ts';
import { TopbarActions, TopbarCrumb } from '../../workbench/TopbarSlot.tsx';
import { ProofBriefPanel } from '../changes/ReviewPage.tsx';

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

const focusTitle = (heading: HTMLHeadingElement | null) => heading?.focus({ preventScroll: true });

export function BriefReview({
  session,
  worktree,
  prepared,
}: {
  session: WorkSession;
  worktree: boolean;
  prepared?: PreparedReader | undefined;
}) {
  const t = useTranslations('ProofBrief');
  const conversationLink = (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: session.sessionId }}
      search={worktree ? { panel: 'changes', brief: true } : {}}
    />
  );
  return (
    <Page title={t('tab')} titleRef={focusTitle} width="narrow">
      <TopbarCrumb>
        <span aria-hidden="true" className="text-muted-foreground">
          /
        </span>
        <span data-testid="review-session-title" className="min-w-0 truncate px-2 text-foreground">
          {session.title}
        </span>
      </TopbarCrumb>
      <TopbarActions>
        <Button variant="ghost" size="compact" render={conversationLink}>
          <ChevronLeft aria-hidden />
          {t(worktree ? 'backToChanges' : 'openConversation')}
        </Button>
      </TopbarActions>
      {worktree ? (
        <ProofBriefPanel session={session} frame="page" prepared={prepared} />
      ) : (
        <EmptyView
          title={t('noWorktree')}
          action={{ label: t('openConversation'), render: conversationLink }}
        />
      )}
    </Page>
  );
}

export function BriefReviewPage() {
  const reading = useLoaderData({ from: '/review/$sessionId' });
  return <BriefReview {...reading} />;
}

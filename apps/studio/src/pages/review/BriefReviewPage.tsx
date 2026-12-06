import type { WorkSession } from '@corral/core';
import { Button, EmptyState, Page } from '@corral/react/components';
import { Link, notFound, useLoaderData } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import type { StudioServices } from '../../services.tsx';
import { TopbarActions, TopbarCrumb } from '../../workbench/TopbarSlot.tsx';
import { ProofBriefPanel } from '../changes/ReviewPage.tsx';

export async function loadBriefReview(
  services: Pick<StudioServices, 'repository' | 'workspaces'>,
  sessionId: string,
) {
  const session = await services.repository.getSession(sessionId);
  if (!session) throw notFound();
  const worktree = services.workspaces
    ? await services.workspaces.worktree(sessionId).then(
        (copy) => Boolean(copy && !copy.missing),
        () => true,
      )
    : false;
  return { session, worktree };
}

export function BriefReview({ session, worktree }: { session: WorkSession; worktree: boolean }) {
  const t = useTranslations('ProofBrief');
  const conversationLink = (
    <Link to="/sessions/$sessionId" params={{ sessionId: session.sessionId }} />
  );
  return (
    <Page title={t('tab')} width="narrow">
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
          {t('openConversation')}
        </Button>
      </TopbarActions>
      {worktree ? (
        <ProofBriefPanel session={session} frame="page" />
      ) : (
        <EmptyState
          title={t('noWorktree')}
          action={<Button render={conversationLink}>{t('openConversation')}</Button>}
        />
      )}
    </Page>
  );
}

export function BriefReviewPage() {
  const { session, worktree } = useLoaderData({ from: '/review/$sessionId' });
  return <BriefReview session={session} worktree={worktree} />;
}

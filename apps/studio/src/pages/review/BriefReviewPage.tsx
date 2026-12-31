import type { WorkSession } from '@corral/core';
import { Button, EmptyView, Page } from '@corral/react/components';
import { ChevronLeft } from '@corral/react/icons';
import { Link, useLoaderData } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import type { PreparedReader } from '../../workbench/briefReading.ts';
import { TopbarActions, TopbarCrumb } from '../../workbench/TopbarSlot.tsx';
import { ProofBriefPanel } from '../changes/ReviewPage.tsx';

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
    <main className="brief-reader flex h-full min-h-0 flex-col">
      <Page title={t('tab')} titleRef={focusTitle} width="wide">
        <TopbarCrumb>
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
          <span
            data-testid="review-session-title"
            className="min-w-0 truncate px-2 text-foreground"
          >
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
          <div className="mx-auto w-full max-w-[42rem] has-[[data-primary=composition]]:max-w-none">
            <ProofBriefPanel session={session} frame="page" prepared={prepared} />
          </div>
        ) : (
          <EmptyView
            title={t('noWorktree')}
            action={{ label: t('openConversation'), render: conversationLink }}
          />
        )}
      </Page>
    </main>
  );
}

export function BriefReviewPage() {
  const reading = useLoaderData({ from: '/review/$sessionId' });
  return <BriefReview {...reading} />;
}

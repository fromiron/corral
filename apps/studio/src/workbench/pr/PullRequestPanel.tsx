import type { FileDocument, PullRequestCheckLog } from '@corral/contracts';
import type { RunSummary, WorkSession } from '@corral/core';
import {
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { ProofBriefPanel } from '../../pages/changes/ReviewPage.tsx';
import { useServices } from '../../services.tsx';
import type { PrView, SessionSearch } from '../panels/routes.ts';
import { useReading } from '../reading.ts';
import { serverResult } from '../workspaceReading.ts';
import { useCheckRerun } from './checkRerun.ts';
import { comparisonOf } from './comparison.ts';
import { PullRequestBriefSyncBar } from './PullRequestBriefSyncBar.tsx';
import { PullRequestChecksTab } from './PullRequestChecksTab.tsx';
import { PullRequestCodeTab } from './PullRequestCodeTab.tsx';
import { PullRequestPanelHeader } from './PullRequestPanelHeader.tsx';
import { PullRequestSummaryTab } from './PullRequestSummaryTab.tsx';
import { PullRequestTimelineTab } from './PullRequestTimelineTab.tsx';
import { ReadError } from './ReadError.tsx';

interface Props {
  session: WorkSession;
  repository: string;
  number: number;
  visible: boolean;
  runs: RunSummary[];
  search: SessionSearch;
  onView(view: PrView, file?: string): void;
  onDocument(doc: FileDocument): void;
  onReviewRefresh?: () => void;
}
const views = ['brief', 'summary', 'checks', 'timeline', 'code'] as const;
export function PullRequestPanel(props: Props) {
  const [viewed, setViewed] = useState(new Set<string>());
  const [round, setRound] = useState(0);
  const [logs] = useState(() => new Map<string, PullRequestCheckLog>());
  const reload = () => setRound((v) => v + 1);
  const checks = useCheckRerun(props.session.sessionId, reload);
  return props.visible ? (
    <ActivePanel
      {...props}
      viewed={viewed}
      onViewed={setViewed}
      round={round}
      reload={reload}
      logs={logs}
      checks={checks}
    />
  ) : null;
}
function ActivePanel({
  session,
  repository,
  number,
  search,
  onView,
  onDocument,
  onReviewRefresh,
  runs,
  viewed,
  onViewed,
  round,
  reload,
  logs,
  checks,
}: Props & {
  viewed: Set<string>;
  onViewed(value: Set<string>): void;
  round: number;
  reload(): void;
  logs: Map<string, PullRequestCheckLog>;
  checks: ReturnType<typeof useCheckRerun>;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('PrPanel');
  const read = useReading(JSON.stringify([session.sessionId, repository, number, round]), '', () =>
    serverResult(
      workspaces?.pullRequestDetail(session.sessionId, { expectedRepository: repository, number }),
    ),
  );
  if (read.state === 'loading')
    return (
      <p role="status" className="p-3 text-caption">
        {t('loading')}
      </p>
    );
  if (
    read.state === 'failed' ||
    read.value.repository.toLowerCase() !== repository ||
    read.value.number !== number ||
    read.value.pr.number !== number
  )
    return <ReadError reload={reload} />;
  const detail = checks.shown(read.value);
  const context = comparisonOf(detail, session);
  const view = search.prView ?? (context.linked ? 'brief' : 'summary');
  const shared = { detail, session, context, reload };
  const select = (file?: string) => onView('code', file);
  return (
    <Tabs
      value={view}
      onValueChange={(v) => onView(v as PrView)}
      className="h-full min-w-0 overflow-y-auto break-words bg-surface-2"
    >
      <div className="z-10 border-b border-border bg-surface-2 px-3 pt-2 pb-1 [@media(min-height:640px)]:sticky [@media(min-height:640px)]:top-0">
        <PullRequestPanelHeader
          {...shared}
          onReviewRefresh={onReviewRefresh ?? reload}
          onChecks={() => onView('checks')}
        />
        <TabsList className={tabStripList} aria-label={t('views')}>
          {views.map((v) => (
            <TabItem key={v} value={v} className={tabStripItem} label={t(v)} />
          ))}
        </TabsList>
      </div>
      <TabPanel value={view} key={view} className="min-w-0">
        {view === 'brief' || view === 'summary' ? <PullRequestBriefSyncBar {...shared} /> : null}
        {view === 'brief' ? (
          context.linked ? (
            <ProofBriefPanel
              session={session}
              fileLink={(path) => (
                <button type="button" aria-label={path} onClick={() => select(path)} />
              )}
            />
          ) : (
            <p className="p-3 text-caption">{t('unlinked')}</p>
          )
        ) : null}
        {view === 'summary' ? (
          <PullRequestSummaryTab
            {...shared}
            onDocument={onDocument}
            onBrief={() => onView('brief')}
          />
        ) : null}
        {view === 'checks' ? (
          <PullRequestChecksTab
            detail={detail}
            session={session}
            logs={logs}
            rerun={checks.rerun}
            reload={reload}
          />
        ) : null}
        {view === 'timeline' ? (
          <PullRequestTimelineTab {...shared} onDocument={onDocument} />
        ) : null}
        {view === 'code' ? (
          <PullRequestCodeTab
            {...shared}
            runs={runs}
            selected={search.prFile}
            select={select}
            viewed={viewed}
            onViewed={onViewed}
          />
        ) : null}
      </TabPanel>
    </Tabs>
  );
}

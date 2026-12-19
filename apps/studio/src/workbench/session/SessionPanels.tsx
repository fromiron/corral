import { ApiError } from '@corral/client';
import type { TextAttachment } from '@corral/contracts';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { canReadArtifactBody, type RunSummary, type WorkSession } from '@corral/core';
import { runResults } from '@corral/react';
import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  SectionLabel,
} from '@corral/react/components';
import { Check, ChevronDown, FileText } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { Checks } from '../../pages/changes/ReviewPage.tsx';
import { useBinding } from '../../pages/FilesViews.tsx';
import { RunDetail } from '../../pages/run/RunPage.tsx';
import { useServices } from '../../services.tsx';
import type { AttachmentCapture } from '../context/bridge.ts';
import type { SessionSearch } from '../panels/routes.ts';
import { summary } from '../runIdentity.ts';

// Side panes of a session: the run detail, its results and its checks.
function requestNames(runs: readonly RunSummary[], entries: WorkSession['entries']) {
  const titles = new Map(
    entries.flatMap((entry) =>
      entry.runId && entry.intent !== 'steer' ? [[entry.runId, summary(entry.text)] as const] : [],
    ),
  );
  const byRequest = new Map<string, string>();
  for (const run of runs) {
    const title = titles.get(run.runId);
    if (title) byRequest.set(run.requestId, title);
  }
  return (run: RunSummary) => titles.get(run.runId) || byRequest.get(run.requestId);
}

export function RunPanel({
  runId,
  runs,
  active,
  entries,
  search,
  setSearch,
  operable,
  selected = true,
  followRun = false,
  onFollowRun,
  onSelectRequest,
  trace = false,
  onOpenTrace,
}: {
  runId: string;
  trace?: boolean;
  onOpenTrace?: (() => void) | undefined;
  runs: RunSummary[];
  /** The session's run still going, as the composer reads it; null when none goes. */
  active: RunSummary | null;
  /** The session's turns: the request that started a run is its title. */
  entries: WorkSession['entries'];
  /** This tab's own views: the address's while it is selected. */
  search: SessionSearch;
  setSearch: (patch: Partial<SessionSearch>, options?: { replace?: boolean }) => void;
  /**
   * The conversation beside the panel can be operated (beside, closed, withdrawn); false while
   * the panel covers it (maximized, a drawer).
   */
  operable: boolean;
  selected?: boolean;
  followRun?: boolean;
  onFollowRun: (runId: string) => void;
  onSelectRequest: (runId: string) => void;
}) {
  const t = useTranslations('SessionPanel');
  const shown = runs.find((run) => run.runId === runId);
  const current = active ?? runs.at(-1);
  const elsewhere = selected && !followRun && current?.runId !== runId ? current : null;
  const format = useFormatter();
  const time = (run: RunSummary) =>
    format.dateTime(new Date(run.startedAt), { dateStyle: 'short', timeStyle: 'medium' });
  const name = requestNames(runs, entries);
  const round = (run: RunSummary) =>
    run.round > 1 ? t('revisionRound', { round: run.round }) : null;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {runs.length > 1 ? (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 px-3 py-1 text-caption">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="compact"
                  className="min-w-0 max-w-full"
                  data-trace-requests=""
                />
              }
            >
              <span className="shrink-0">{t('requests')}</span>
              {shown ? (
                <bdi className="min-w-0 truncate text-muted-foreground">
                  {operable ? name(shown) || time(shown) : time(shown)}
                </bdi>
              ) : null}
              {shown && round(shown) ? <span className="shrink-0">{round(shown)}</span> : null}
              <ChevronDown aria-hidden />
            </MenuTrigger>
            <MenuPopup
              align="start"
              aria-label={t('requests')}
              className="max-h-[min(360px,var(--available-height))] w-[min(440px,var(--available-width))] overflow-y-auto"
            >
              {[...runs].reverse().map((run) => {
                const title = name(run) ?? t('untitledRequest');
                const revision = round(run);
                const started = time(run);
                return (
                  <MenuItem
                    key={run.runId}
                    label={[title, revision, started].filter(Boolean).join(' ')}
                    aria-current={run.runId === runId ? true : undefined}
                    onClick={() => onSelectRequest(run.runId)}
                  >
                    <span
                      data-run-history-row=""
                      className="flex w-full min-w-0 items-center gap-2"
                    >
                      <span className="w-4 shrink-0">
                        {run.runId === runId ? <Check aria-hidden className="size-4" /> : null}
                      </span>
                      <bdi className="min-w-0 flex-1 truncate">{title}</bdi>
                      {revision ? <span className="shrink-0 text-caption">{revision}</span> : null}
                      <time
                        dateTime={run.startedAt}
                        className="shrink-0 text-caption text-muted-foreground tabular-nums"
                      >
                        {started}
                      </time>
                    </span>
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
          {elsewhere ? (
            <Button
              data-testid="run-active-elsewhere"
              variant="tertiary"
              size="compact"
              onClick={() => onFollowRun(elsewhere.runId)}
            >
              {t(active ? 'viewCurrentRun' : 'viewLatest')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <RunDetail
          key={runId}
          sessionId={shown?.sessionId ?? null}
          conversationOperable={operable}
          tabSelected={selected}
          trace={trace}
          onOpenTrace={onOpenTrace}
          runId={runId}
          request={
            entries.find((entry) => entry.runId === runId && entry.intent !== 'steer')?.text ?? null
          }
          embedded
          search={{
            atSeq: search.atSeq,
            followRun: followRun ? true : undefined,
            compare: search.compare,
            event: search.event,
            execution: search.execution,
            artifact: search.artifact,
            view: search.view ?? (search.result ? 'results' : 'run'),
            result: search.result,
            // A request to respond goes to the conversation's needed-now tray, never here.
          }}
          setSearch={(patch, options) => setSearch(patch, options)}
        />
      </div>
    </div>
  );
}

/**
 * Results use the same final/partial classification as the conversation, grouped by the run that
 * made them. A result whose text is no longer kept, a final one a later run replaced included, is
 * named, says so where an open one says its kind, and is not offered to open.
 */
export function ArtifactsPanel({
  runs,
  onOpen,
  entries = [],
}: {
  runs: RunSummary[];
  onOpen: (runId: string, artifactVersionId: string) => void;
  entries?: WorkSession['entries'];
}) {
  const tw = useTranslations('Workbench');
  const format = useFormatter();
  const name = requestNames(runs, entries);
  const tr = useTranslations('Results');
  const td = useTranslations('Desktop');
  const ta = useTranslations('Artifact');
  const tv = useTranslations('RunMonitor.resultVersions');
  const { transport } = useServices();
  type Item = {
    runId: string;
    id: string;
    label: string;
    role: string | null;
    execution: string | null;
    kind: 'final' | 'partial' | 'intermediate';
    /** The run still keeps the text (api-contract.md, 산출물 본문 수명). */
    kept: boolean;
  };
  const [items, setItems] = useState<Item[]>([]);
  const [count, setCount] = useState(10);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const ended = [...runs].reverse().filter((run) => TERMINAL_RUN_STATUSES.has(run.status));
  const key = ended
    .slice(0, count)
    .map((run) => run.runId)
    .join(',');
  useEffect(() => {
    void retry;
    let live = true;
    setLoading(true);
    setFailed(false);
    void (async () => {
      const found: Item[] = [];
      for (const runId of key ? key.split(',') : []) {
        const snapshot = await transport.getSnapshot(runId).catch((failure: unknown) => {
          // a run the server no longer opens (it used Ultra) has no results to list.
          if (failure instanceof ApiError && failure.code === 'TARGET_NOT_FOUND') return null;
          throw failure;
        });
        if (!live) return;
        if (!snapshot) continue;
        const results = runResults(snapshot.projection);
        for (const artifact of [
          ...results.final,
          ...results.intermediate.map((group) => group.latest),
        ]) {
          if (
            artifact.name === 'answer' &&
            !artifact.media &&
            results.kind === 'final' &&
            results.final.includes(artifact)
          )
            continue;
          found.push({
            runId,
            id: artifact.artifactVersionId,
            label: `${artifact.name} v${artifact.version}`,
            role: snapshot.projection.executions[artifact.authorExecutionId]?.name ?? null,
            execution: artifact.authorExecutionNumber
              ? tr('authorExecution', { number: artifact.authorExecutionNumber })
              : null,
            kind: results.final.includes(artifact)
              ? 'final'
              : results.kind === 'partial'
                ? 'partial'
                : 'intermediate',
            kept: canReadArtifactBody(snapshot.projection, artifact.artifactVersionId),
          });
        }
      }
      if (live) setItems(found);
    })()
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [transport, key, retry, tr]);
  if (loading)
    return (
      <p role="status" className="text-caption text-muted-foreground">
        {ta('loading')}
      </p>
    );
  if (failed)
    return (
      <div role="alert" className="space-y-2 text-caption text-danger">
        <p>{td('resultUnavailable')}</p>
        <Button variant="tertiary" onClick={() => setRetry((value) => value + 1)}>
          {td('retryResult')}
        </Button>
      </div>
    );
  const groups = ended.flatMap((run) => {
    const made = items.filter((item) => item.runId === run.runId);
    return made.length
      ? [
          {
            runId: run.runId,
            heading:
              name(run) ??
              format.dateTime(new Date(run.startedAt), { dateStyle: 'short', timeStyle: 'medium' }),
            made,
          },
        ]
      : [];
  });
  return (
    <div className="space-y-3">
      {groups.length === 0 ? (
        <p className="text-caption text-muted-foreground">{tw('artifactsEmpty')}</p>
      ) : (
        groups.map((group) => (
          <section key={group.runId} aria-label={group.heading} className="flex flex-col gap-1">
            <SectionLabel>
              <span className="block truncate">{group.heading}</span>
            </SectionLabel>
            <ul className="flex flex-col gap-0.5">
              {group.made.map((item) => {
                const row = (
                  <>
                    <FileText className="shrink-0 text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.label}</span>
                      {item.role || item.execution ? (
                        <span className="flex min-w-0 text-micro text-muted-foreground">
                          {item.role ? <span className="truncate">{item.role}</span> : null}
                          {item.execution ? (
                            <span className="shrink-0 whitespace-pre">
                              {item.role ? ` · ${item.execution}` : item.execution}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-caption text-muted-foreground">
                      {item.kept ? tr(item.kind) : tv('notKept')}
                    </span>
                  </>
                );
                return (
                  <li key={item.id}>
                    {item.kept ? (
                      <Button
                        variant="ghost"
                        className="h-auto w-full justify-start gap-2.5 py-1.5 text-left text-foreground"
                        aria-label={[
                          `${tr(item.kind)} ${item.label}`,
                          group.heading,
                          item.role,
                          item.execution,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        onClick={() => onOpen(item.runId, item.id)}
                      >
                        {row}
                      </Button>
                    ) : (
                      <div
                        data-result-released=""
                        className="flex min-h-9 w-full items-center gap-2.5 px-4 py-1.5 text-left text-body text-muted-foreground [&_svg]:size-4"
                      >
                        {row}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {ended.length > count ? (
        <Button variant="ghost" onClick={() => setCount((value) => value + 10)}>
          {td('moreResults', { count: ended.length - count })}
        </Button>
      ) : null}
    </div>
  );
}

/** Checks: the agreed commands and their results, as on the review screen. */
export function ChecksPanel({
  session,
  onAttach,
}: {
  session: WorkSession;
  onAttach: (attachment: TextAttachment, capture: AttachmentCapture) => void;
}) {
  const tw = useTranslations('Workbench');
  const { workspaces } = useServices();
  const { binding, failed } = useBinding(session.projectId);
  if (!workspaces) return <p className="text-caption text-muted-foreground">{tw('serverOnly')}</p>;
  return (
    <>
      <Checks
        sessionId={session.sessionId}
        projectId={session.projectId}
        binding={binding}
        folderFailed={failed}
        changed={0}
        onAttach={onAttach}
      />
      <Button
        variant="tertiary"
        className="self-start"
        render={<Link to="/sessions/$sessionId/review" params={{ sessionId: session.sessionId }} />}
      >
        {tw('expandReview')}
      </Button>
    </>
  );
}

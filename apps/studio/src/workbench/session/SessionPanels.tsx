import { ApiError } from '@corral/client';
import type { TextAttachment } from '@corral/contracts';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { canReadArtifactBody, type RunSummary, type WorkSession } from '@corral/core';
import { runResults } from '@corral/react';
import { Button, SectionLabel, Tooltip } from '@corral/react/components';
import { FileText, PanelRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Checks } from '../../pages/changes/ReviewPage.tsx';
import { useBinding } from '../../pages/FilesViews.tsx';
import { RunDetail } from '../../pages/run/RunPage.tsx';
import { useServices } from '../../services.tsx';
import type { AttachmentCapture } from '../context/bridge.ts';
import type { SessionSearch } from '../panels/routes.ts';
import { summary } from '../runIdentity.ts';

// Side panes of a session: the run detail, its results and its checks.

/**
 * A run tab's content (features/session-panel.md): one run's record, which never changes run.
 * The selected tab's views follow the address; an unselected one keeps its own until chosen
 * again.
 */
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
}) {
  const t = useTranslations('SessionPanel');
  const shown = runs.find((run) => run.runId === runId);
  const elsewhere = selected && !followRun && active?.runId !== runId ? active : null;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {elsewhere && shown ? (
        <div
          data-testid="run-active-elsewhere"
          className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 px-3 text-caption"
        >
          <span className="text-muted-foreground">
            {t('viewingRun', { number: runs.findIndex((run) => run.runId === runId) + 1 })}
          </span>
          <Button variant="tertiary" size="compact" onClick={() => onFollowRun(elsewhere.runId)}>
            {t('viewCurrentRun', {
              number: runs.findIndex((run) => run.runId === elsewhere.runId) + 1,
            })}
          </Button>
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
 * Each run's name in the run history: the summary of the request that started it, else the name
 * of the team it ran as, read from its pinned definition (never the team's current revision).
 */
export function useRunNames(runs: readonly RunSummary[], entries: WorkSession['entries']) {
  const { transport } = useServices();
  const requested = new Map(
    entries.flatMap((entry) =>
      entry.runId && entry.intent !== 'steer' ? [[entry.runId, summary(entry.text)] as const] : [],
    ),
  );
  const missing = runs
    .filter((run) => !requested.get(run.runId))
    .map((run) => run.runId)
    .join(',');
  const [teams, setTeams] = useState<Record<string, string | null>>({});
  // A pinned definition does not change: each run's is read once while the conversation is open.
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    mounted.current = true;
    for (const runId of missing ? missing.split(',') : []) {
      if (asked.current.has(runId)) continue;
      asked.current.add(runId);
      void transport.getRunDefinition(runId).then(
        (definition) => {
          if (mounted.current)
            setTeams((known) => ({ ...known, [runId]: summary(definition?.name) }));
        },
        () => {},
      );
    }
  }, [transport, missing]);
  return Object.fromEntries(
    runs.map((run) => [run.runId, requested.get(run.runId) ?? teams[run.runId] ?? null]),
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
  onOpenRun,
}: {
  runs: RunSummary[];
  onOpen: (runId: string, artifactVersionId: string) => void;
  onOpenRun: (runId: string) => void;
}) {
  const tw = useTranslations('Workbench');
  const ts = useTranslations('Sessions');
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
        const definition = await transport.getRunDefinition(runId);
        if (!live) return;
        const results = runResults(snapshot.projection);
        for (const artifact of [
          ...results.final,
          ...results.intermediate.map((group) => group.latest),
        ]) {
          found.push({
            runId,
            id: artifact.artifactVersionId,
            label: `${artifact.name} v${artifact.version}`,
            role:
              definition?.nodes.find(
                (node) =>
                  node.id === snapshot.projection.executions[artifact.authorExecutionId]?.nodeId,
              )?.label ?? null,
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
      ? [{ runId: run.runId, heading: tw('runNumber', { number: runs.indexOf(run) + 1 }), made }]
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
              <Tooltip content={ts('openRun')}>
                <Button variant="ghost" className="px-4" onClick={() => onOpenRun(group.runId)}>
                  <PanelRight />
                  {group.heading}
                </Button>
              </Tooltip>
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

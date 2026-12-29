import {
  type CompareReturnEnvelope,
  type ComparisonExternalAgent,
  type RunResultBundle,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  modelNameAlone,
  type RunSnapshot,
  type RunSummary,
  type RuntimeSnapshot,
} from '@corral/core';
import { checkLinesOf, comparisonSlots, externalAttemptModel } from '@corral/react';
import {
  Button,
  type ComparedRun,
  type ComparedRunEvidence,
  type ComparisonView,
  EmptyView,
  focusRingOutside,
  linkClass,
  RunComparison,
  ThinkingIndicator,
} from '@corral/react/components';
import { ChevronRight, FileDiff } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { comparisonRunIds } from '../../compareEntry.ts';
import { useModelPrices } from '../../prices.ts';
import { compareRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { AttemptRounds, latestAttempts, updatingAttempts } from '../../workbench/AttemptRounds.tsx';
import { attemptMemberModel } from '../../workbench/attemptMemberModel.ts';
import { ComparedContinuation } from '../../workbench/ComparedContinuation.tsx';
import { type ReviewSearch, reviewSessionSearch } from '../../workbench/panels/routes.ts';
import { useReading } from '../../workbench/reading.ts';
import { runIdentity } from '../../workbench/runIdentity.ts';
import { holdReview, reviewFromAnswer } from '../../workbench/runReview.ts';
import {
  comparedView,
  compareInspectionLink,
  comparisonDestination,
  comparisonSource,
  inspectionLinkState,
  inspectionTarget,
  rememberInspection,
  restoreInspection,
  sameTabClick,
} from '../../workbench/traceInspection.ts';
import { type ProfileInfo, useModelProfiles } from '../../workbench/useModels.ts';

import { type ComparedRead, compareAccessDenied, watchComparedRun } from './watchComparedRun.ts';

type Compared = ComparedRun & { sessionId: string | null; projectId: string | null };
type Read =
  | { state: 'loading' }
  | { state: 'ready'; runs: Compared[]; stale: string[] }
  | { state: 'refused'; missing: string[]; failed: boolean };

function evidenceOf(
  bundle: RunResultBundle | null,
  registered: readonly { id: string; name: string }[],
): ComparedRunEvidence {
  if (!bundle) return { changes: null, checks: null };
  const { changes } = bundle;
  return {
    changes: changes.kind === 'snapshot' ? changes.files : null,
    checks: checkLinesOf(registered, bundle),
  };
}

function modelsOf(run: Compared, profiles: ProfileInfo[] | null): string {
  if (run.externalModel) return run.externalModel.name;
  const names = Object.values(run.projection.modelProfiles ?? {}).map(
    (model) =>
      modelNameAlone(
        profiles?.find(
          (profile) => profile.provider === model.provider && profile.modelId === model.modelId,
        ) ?? { modelId: model.modelId ?? undefined },
      ) ?? model.profile,
  );
  return [...new Set(names)].sort().join(', ');
}

function externalModelOf(
  snapshot: RunSnapshot | null,
  selected: ComparisonExternalAgent | undefined,
) {
  const agentId = snapshot?.main.externalAgentId;
  if (!agentId) return;
  return externalAttemptModel([
    {
      ...(selected?.agentId === agentId ? selected : {}),
      agentId,
      modelId: snapshot.main.externalAgentConfig?.model.value ?? null,
    },
  ]);
}

const resultLink = `inline-flex min-h-7 items-center gap-1 rounded-full text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 ${focusRingOutside}`;

function ApplyLink({
  bundle,
  compare,
}: {
  bundle: RunResultBundle;
  compare: CompareReturnEnvelope;
}) {
  const t = useTranslations('Compare');
  const { workspaces } = useServices();
  const navigate = compareRoute.useNavigate();
  const [reading, setReading] = useState(false);
  const { sessionId, runId } = bundle;
  const anchor = inspectionTarget('review', sessionId, 'apply', runId);
  const to = { to: '/sessions/$sessionId' as const, params: { sessionId } };
  const applied = bundle.integrations.length > 0 || Boolean(bundle.sessionReview?.integration);
  const open = async (link: HTMLAnchorElement) => {
    if (!workspaces || reading) return;
    link.focus({ preventScroll: true });
    setReading(true);
    const [search, opening] = await reviewFromAnswer(workspaces, bundle);
    setReading(false);
    if (!link.isConnected || document.activeElement !== link) return;
    rememberInspection(inspectionTarget('review', sessionId), anchor, link, compare);
    await navigate({
      ...to,
      search: reviewSessionSearch({ ...search, compare }),
      state: (previous) => ({ ...inspectionLinkState(previous), ...holdReview(opening) }),
    });
  };
  return (
    <Link
      {...to}
      search={reviewSessionSearch({ scope: 'session', compare })}
      ref={(el) => restoreInspection(anchor, el)}
      aria-busy={reading || undefined}
      onClick={(event) => {
        if (!sameTabClick(event)) return;
        event.preventDefault();
        void open(event.currentTarget);
      }}
      className={`${resultLink} aria-busy:cursor-progress`}
    >
      {t(applied ? 'viewApplied' : 'reviewToApply')}
      <ChevronRight aria-hidden="true" className="size-3.5" />
    </Link>
  );
}

/** `/compare?runs=`: runs side by side. Reads only; nothing is started. */
export function ComparePage() {
  const t = useTranslations('Compare');
  const resultText = useTranslations('RunResult');
  const identityText = useTranslations('RunIdentity');
  const search = compareRoute.useSearch();
  const navigate = compareRoute.useNavigate();
  const { transport, repository, workspaces } = useServices();
  const { group: opened, projectId } = compareRoute.useLoaderData();
  const owner = search.session ?? opened?.members[0]?.sessionId;
  const watch = !!opened && !!owner && updatingAttempts(opened);
  const current = useReading(
    `${owner}/${opened?.groupId}`,
    String(watch),
    async () => {
      if (!watch || !owner || !workspaces?.attemptGroups) return opened;
      return (
        (await workspaces.attemptGroups(owner)).find((item) => item.groupId === opened?.groupId) ??
        null
      );
    },
    watch ? updatingAttempts : undefined,
    opened,
  );
  const active = watch ? current.value : opened;
  const group = active ? latestAttempts(active) : null;
  const groupMissing =
    (search.group !== undefined || (search.session !== undefined && !search.runs)) && !group;
  const ids = group
    ? group.members.flatMap(({ runId }) => runId ?? [])
    : comparisonRunIds(search.runs);
  const asked = ids.join(',');
  const viewKey = JSON.stringify([search.session, search.group, asked, search.compare]);
  const [preferences, setPreferences] = useState(() => ({
    for: viewKey,
    view: comparedView(search.compare),
  }));
  if (preferences.for !== viewKey)
    setPreferences({ for: viewKey, view: comparedView(search.compare) });
  const ts = useTranslations('ReviewScope');
  const ta = useTranslations('Attempts');
  const prices = useModelPrices();
  const profiles = useModelProfiles();
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const retry = useRef<() => void>(undefined);
  const incomplete = groupMissing || (group?.members.length ?? ids.length) < 2;

  useEffect(() => {
    if (incomplete) return;
    let summaries: Promise<RunSummary[]> | undefined;
    const list = () =>
      (summaries ??= transport.listRuns().catch((err) => {
        summaries = undefined;
        throw err;
      }));
    const evidence = async (
      sessionId: string,
      runId: string,
      project: string | null,
    ): Promise<Pick<Compared, 'bundle' | 'evidence'>> => {
      if (!workspaces?.runResultBundle) return {};
      try {
        const [bundle, binding] = await Promise.all([
          workspaces.runResultBundle(sessionId, runId),
          project ? workspaces.binding(project) : null,
        ]);
        return { bundle, evidence: evidenceOf(bundle, binding?.verifyCommands ?? []) };
      } catch (error) {
        if (compareAccessDenied(error)) throw error;
        return { bundle: null, evidence: { changes: null, checks: null, readFailed: true } };
      }
    };
    const load = async ({ projection }: RuntimeSnapshot): Promise<Compared> => {
      const { runId } = projection;
      const outputId = projection.output?.artifactVersionIds[0];
      const released = !!outputId && projection.artifacts[outputId]?.bodyAvailable === false;
      const [output, snapshot, all] = await Promise.all([
        outputId && !released
          ? transport.getArtifactText(runId, outputId)
          : released && transport.getConversationTurn
            ? transport.getConversationTurn(runId).then((turn) => turn?.answer ?? null)
            : Promise.resolve(null),
        transport.getRunSnapshot(runId),
        list(),
      ]);
      const summary = all.find((item) => item.runId === runId) ?? {
        runId,
        status: projection.status,
        requestId: projection.requestId ?? snapshot?.requestId ?? runId,
        round: projection.round,
        startedAt: projection.startedAt ?? '',
        sessionId: null,
        projectId: null,
      };
      const [session, left] = await Promise.all([
        summary.sessionId ? repository.getSession(summary.sessionId) : null,
        summary.sessionId && workspaces?.runResultBundle
          ? TERMINAL_RUN_STATUSES.has(projection.status)
            ? evidence(summary.sessionId, runId, summary.projectId)
            : { evidence: evidenceOf(null, []) }
          : {},
      ]);
      const identity = runIdentity(summary, all, session ? [session] : [], snapshot, true);
      const inConversation = identity.sessionName !== null;
      return {
        projection,
        output,
        released: released && output === null,
        snapshot,
        externalModel: externalModelOf(snapshot, session?.comparisonOrigin?.externalAgent),
        ...left,
        sessionId: summary.sessionId,
        projectId: summary.projectId ?? null,
        request: inConversation
          ? session?.entries
              .find((entry) => entry.runId === runId && entry.intent !== 'steer')
              ?.text.trim() ||
            snapshot?.input.brief.trim() ||
            null
          : null,
        name: inConversation
          ? [
              identity.sessionName,
              identity.number ? identityText('number', { number: identity.number }) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : (identity.name ?? identityText('unnamed')),
      };
    };
    const ids = asked.split(',').filter(Boolean);
    const results = new Map<string, ComparedRead<Compared>>();
    setRead(ids.length ? { state: 'loading' } : { state: 'ready', runs: [], stale: [] });
    const watchers = ids.map((id) =>
      watchComparedRun(
        transport,
        id,
        load,
        async (run) =>
          run.sessionId ? { ...run, ...(await evidence(run.sessionId, id, run.projectId)) } : run,
        (result) => {
          results.set(id, result);
          if (results.size !== ids.length) return;
          const outcomes = ids.flatMap((key) => results.get(key) ?? []);
          const runs = outcomes.flatMap((item) => ('run' in item ? [item.run] : []));
          if (runs.length === outcomes.length) {
            const stale = outcomes.flatMap((item) =>
              'run' in item && item.stale ? [item.run.name || item.run.projection.runId] : [],
            );
            return setRead({ state: 'ready', runs, stale });
          }
          setRead({
            state: 'refused',
            missing: outcomes.flatMap((item) => ('missing' in item ? [item.missing] : [])),
            failed: outcomes.some((item) => 'failed' in item),
          });
        },
      ),
    );
    retry.current = () => {
      ids.forEach((id, i) => {
        const result = results.get(id);
        if (
          result &&
          ('failed' in result ||
            ('run' in result && (result.stale || result.run.evidence?.readFailed)))
        )
          watchers[i]?.retry();
      });
    };
    return () => {
      retry.current = undefined;
      for (const watcher of watchers) watcher.dispose();
    };
  }, [asked, incomplete, transport, repository, workspaces, identityText]);
  const readOf = (run: ComparedRun) =>
    read.state === 'ready'
      ? (read.runs.find((item) => item.projection.runId === run.projection.runId) ?? null)
      : null;
  const sessionOf = (run: ComparedRun) => readOf(run)?.sessionId ?? null;
  const envelopeFor = (view: ComparisonView): CompareReturnEnvelope => ({
    ...(search.session ? { originSessionId: search.session } : {}),
    ...(search.group ? { groupId: search.group } : { sourceRunIds: ids }),
    pickedRunIds:
      read.state === 'ready'
        ? comparisonSlots(read.runs, view.picked).map((run) => run.projection.runId)
        : [...view.picked],
    diffMode: view.diff,
    filterQuery: view.table?.query ?? '',
  });
  const compare = envelopeFor(preferences.view);
  const reviewLink = (sessionId: string, range: ReviewSearch) => ({
    to: '/sessions/$sessionId' as const,
    params: { sessionId },
    search: reviewSessionSearch({ ...range, compare }),
    ...compareInspectionLink(
      inspectionTarget('review', sessionId),
      inspectionTarget(
        'review',
        sessionId,
        range.scope ?? '',
        range.runId ?? '',
        range.otherRunId ?? '',
        range.file ?? '',
      ),
      compare,
    ),
  });
  const fileCompare = (first: ComparedRun, second: ComparedRun) => {
    const [a, b] = [readOf(first), readOf(second)];
    if (!a?.sessionId || !b?.sessionId) return null;
    const reason =
      a.projectId !== b.projectId
        ? 'other_project'
        : a.bundle?.changes.kind !== 'snapshot' || b.bundle?.changes.kind !== 'snapshot'
          ? 'no_end_snapshot'
          : null;
    return reason ? (
      <span className="text-caption text-muted-foreground">
        {ts('noFileCompare', { reason: ts(`reason.${reason}`) })}
      </span>
    ) : (
      <Button
        variant="secondary"
        size="compact"
        render={
          <Link
            {...reviewLink(a.sessionId, {
              scope: 'runs',
              runId: a.projection.runId,
              otherRunId: b.projection.runId,
            })}
          />
        }
      >
        <FileDiff />
        {ta('compareFiles')}
      </Button>
    );
  };
  const home = projectId
    ? { to: '/projects/$projectId' as const, params: { projectId } }
    : { to: '/projects' as const };
  const homeWay = { label: t(projectId ? 'back' : 'chooseProject'), render: <Link {...home} /> };
  const sessionWay = search.session
    ? {
        label: ta('backToConversation'),
        render: <Link to="/sessions/$sessionId" params={{ sessionId: search.session }} />,
      }
    : null;

  return (
    <main className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-6 px-[min(1.5rem,7.5%)] py-6">
      <h2 className="sr-only">{t('heading')}</h2>
      {incomplete ? null : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {sessionWay ? (
            <Button variant="tertiary" size="compact" render={sessionWay.render}>
              {sessionWay.label}
            </Button>
          ) : null}
          <Button variant="tertiary" size="compact" render={homeWay.render}>
            {homeWay.label}
          </Button>
        </div>
      )}
      {incomplete ? (
        <EmptyView
          title={t(groupMissing ? 'groupNotFound' : 'empty')}
          action={sessionWay ?? homeWay}
        />
      ) : read.state === 'refused' ? (
        <div className="flex flex-col items-start gap-3 text-body">
          <div role="alert" className="flex flex-col gap-1 text-destructive">
            {read.missing.map((runId) => (
              <p key={runId} className="m-0">
                {t('notFound', { runId })}
              </p>
            ))}
            {read.failed ? <p className="m-0">{t('readFailed')}</p> : null}
          </div>
          {read.failed ? (
            <Button variant="secondary" onClick={() => retry.current?.()}>
              {t('retry')}
            </Button>
          ) : null}
        </div>
      ) : read.state === 'ready' ? (
        <>
          {read.stale.length || read.runs.some((run) => run.evidence?.readFailed) ? (
            <div className="flex flex-wrap items-center gap-2 text-caption">
              {read.stale.length ? (
                <span role="status">{t('lastKnown', { runs: read.stale.join(', ') })}</span>
              ) : null}
              {read.runs.some((run) => run.evidence?.readFailed) ? (
                <span role="alert">{t('evidenceReadFailed')}</span>
              ) : null}
              <Button variant="secondary" onClick={() => retry.current?.()}>
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <RunComparison
            view={preferences.view}
            onViewChange={(view) => {
              setPreferences({ for: viewKey, view });
              const next = envelopeFor(view);
              void navigate({
                search: comparisonDestination(next),
                replace: true,
                resetScroll: false,
                state: (previous) => ({
                  ...previous,
                  corralComparisonOpen: {
                    source: comparisonSource(next),
                    ids: view.table?.open ?? [],
                  },
                }),
              });
            }}
            members={group?.members.map((member) => {
              const model = attemptMemberModel(member, profiles);
              return {
                id: member.runId ?? `not-started:${member.index}`,
                runId: member.runId,
                phase: member.phase,
                rounds: <AttemptRounds member={member} />,
                model: model?.name ?? null,
                modelKey: model?.key ?? null,
                error: member.error?.message ?? null,
              };
            })}
            runs={read.runs.map((run) => ({ ...run, model: modelsOf(run, profiles) || null }))}
            prices={prices}
            continuationAs={(id) => {
              const run = read.runs.find((item) => item.projection.runId === id);
              return run?.sessionId ? (
                <ComparedContinuation
                  sessionId={run.sessionId}
                  sourceRunId={id}
                  projection={run.projection}
                  compare={compare}
                />
              ) : null;
            }}
            filesAction={fileCompare}
            fileLink={(run, file) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  {...reviewLink(sessionId, { scope: 'run', runId: run.projection.runId, file })}
                />
              ) : undefined;
            }}
            nameAs={(run, name) => {
              const sessionId = sessionOf(run);
              const runId = run.projection.runId;
              if (!sessionId)
                return (
                  <Link to="/runs/$runId" params={{ runId }} className={linkClass}>
                    {name}
                  </Link>
                );
              const target = inspectionTarget('trace', sessionId, runId);
              return (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'run', run: runId, trace: true, compare }}
                  {...compareInspectionLink(target, target, compare)}
                  className={linkClass}
                >
                  {name}
                </Link>
              );
            }}
            changesAction={(run) => {
              const sessionId = sessionOf(run);
              const bundle = readOf(run)?.bundle;
              return sessionId ? (
                <>
                  <Link
                    {...reviewLink(sessionId, { scope: 'run', runId: run.projection.runId })}
                    className={resultLink}
                  >
                    {t('viewChanges')}
                    <ChevronRight aria-hidden="true" className="size-3.5" />
                  </Link>
                  {bundle?.source === 'worktree' ? (
                    <ApplyLink bundle={bundle} compare={compare} />
                  ) : null}
                </>
              ) : null;
            }}
            briefAction={(run) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'changes', brief: true, compare }}
                  {...compareInspectionLink(
                    inspectionTarget('brief', sessionId),
                    inspectionTarget('brief', sessionId, run.projection.runId),
                    compare,
                  )}
                  className={resultLink}
                >
                  {resultText('openBrief')}
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </Link>
              ) : null;
            }}
            checkAs={(run, verdict, label, id) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'checks', compare }}
                  {...compareInspectionLink(
                    inspectionTarget('checks', sessionId),
                    inspectionTarget('checks', sessionId, run.projection.runId, id),
                    compare,
                  )}
                  aria-label={label}
                  className={`inline-flex min-h-7 items-center gap-1 rounded-full pointer-coarse:min-h-11 ${focusRingOutside}`}
                >
                  {verdict}
                  <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Link>
              ) : (
                verdict
              );
            }}
          />
        </>
      ) : (
        <ThinkingIndicator labels={{ status: t('loading'), words: [t('loading')] }} />
      )}
    </main>
  );
}

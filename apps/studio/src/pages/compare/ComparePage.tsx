import { runCheckLines } from '@corral/react';
import {
  Button,
  type ComparedRun,
  EmptyState,
  focusRing,
  fontWeights,
  RunComparison,
  type RunEvidence,
  ThinkingIndicator,
} from '@corral/react/components';
import { ChevronRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useModelPrices } from '../../prices.ts';
import { currentProject } from '../../projects.ts';
import { compareRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { DefinitionProposals } from '../../workbench/HarnessActions.tsx';
import { changedInstructions, parentRunOf } from '../../workbench/harnessProposal.ts';
import { runIdentity } from '../../workbench/runIdentity.ts';
import { type ProfileInfo, useModelProfiles } from '../../workbench/useModels.ts';

type Compared = ComparedRun & { sessionId: string | null };
type Read =
  | { state: 'loading' }
  | { state: 'ready'; runs: [Compared, Compared] }
  | { state: 'refused'; missing: string[]; failed: boolean };

function modelsOf(run: Compared, profiles: ProfileInfo[] | null): string {
  const names = Object.values(run.projection.modelProfiles ?? {}).map(
    (model) =>
      profiles?.find(
        (profile) => profile.provider === model.provider && profile.modelId === model.modelId,
      )?.modelName ??
      model.modelId ??
      model.profile,
  );
  return [...new Set(names)].sort().join(', ');
}

function withModels(runs: [Compared, Compared], profiles: ProfileInfo[] | null) {
  const models = runs.map((run) => modelsOf(run, profiles));
  if (!models[0] || !models[1] || models[0] === models[1]) return runs;
  return runs.map((run, index) => ({
    ...run,
    name: [run.name, models[index]].filter(Boolean).join(' · '),
  })) as [Compared, Compared];
}

function CompareProposals({ runs }: { runs: readonly [Compared, Compared] }) {
  const [first, second] = runs;
  const derived =
    parentRunOf(second.projection) === first.projection.runId
      ? second
      : parentRunOf(first.projection) === second.projection.runId
        ? first
        : null;
  if (!derived?.sessionId) return null;
  const original = derived === second ? first : second;
  const definition = derived.definition ?? null;
  return (
    <DefinitionProposals
      sessionId={derived.sessionId}
      runId={derived.projection.runId}
      roles={changedInstructions(original.definition ?? null, definition)}
      definition={definition}
    />
  );
}

/** `/compare?a=&b=`: two runs side by side. Reads only; nothing is started. */
export function ComparePage() {
  const t = useTranslations('Compare');
  const identityText = useTranslations('RunIdentity');
  const { a, b } = compareRoute.useSearch();
  const { transport, repository, workspaces } = useServices();
  const prices = useModelPrices();
  const profiles = useModelProfiles();
  const [read, setRead] = useState<Read>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const incomplete = !a?.trim() || !b?.trim();
  const projectId = currentProject();

  useEffect(() => {
    void attempt;
    if (incomplete) return;
    let active = true;
    const summaries = transport.listRuns().catch(() => []);
    const evidence = async (
      sessionId: string,
      runId: string,
      project: string | null,
    ): Promise<RunEvidence | undefined> => {
      if (!workspaces) return undefined;
      const [changes, snapshots, records, binding] = await Promise.all([
        workspaces.changes(sessionId, { kind: 'run', runId }).catch(() => null),
        workspaces.runSnapshots(sessionId).catch(() => null),
        workspaces.verifications(sessionId).catch(() => null),
        project ? workspaces.binding(project).catch(() => null) : null,
      ]);
      const end = snapshots?.find((item) => item.runId === runId && item.phase === 'end')?.tree;
      return {
        changes:
          changes && !changes.unavailable
            ? changes.files.map(({ path, status }) => ({ path, status }))
            : null,
        checks: end && records ? runCheckLines(binding?.verifyCommands ?? [], records, end) : null,
      };
    };
    const load = async (runId: string): Promise<Compared> => {
      const { projection } = await transport.getSnapshot(runId);
      const outputId = projection.output?.artifactVersionIds[0];
      const released = !!outputId && projection.artifacts[outputId]?.bodyAvailable === false;
      const [output, definition, all] = await Promise.all([
        outputId && !released ? transport.getArtifactText(runId, outputId) : Promise.resolve(null),
        transport.getRunDefinition(runId).catch(() => null),
        summaries,
      ]);
      const summary = all.find((item) => item.runId === runId) ?? {
        runId,
        status: projection.status,
        corralId: projection.corralId ?? '',
        startedAt: projection.startedAt ?? '',
        sessionId: null,
        projectId: null,
      };
      const [session, left] = await Promise.all([
        summary.sessionId ? repository.getSession(summary.sessionId).catch(() => null) : null,
        summary.sessionId ? evidence(summary.sessionId, runId, summary.projectId) : undefined,
      ]);
      const identity = runIdentity(summary, all, session ? [session] : [], definition);
      const inConversation = identity.sessionName !== null;
      return {
        projection,
        output,
        released,
        definition,
        evidence: left,
        sessionId: summary.sessionId,
        request: inConversation
          ? session?.entries
              .find((entry) => entry.runId === runId && entry.intent !== 'steer')
              ?.text.trim() ||
            definition?.input.brief.trim() ||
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
    const outcome = (
      runId: string,
    ): Promise<{ run: Compared } | { missing: string } | { failed: true }> =>
      load(runId).then(
        (run) => ({ run }),
        async () => {
          const definition = await transport.getRunDefinition(runId).catch(() => undefined);
          return definition === null ? { missing: runId } : { failed: true };
        },
      );
    setRead({ state: 'loading' });
    void Promise.all([outcome(a ?? ''), outcome(b ?? '')]).then(([first, second]) => {
      if (!active) return;
      if ('run' in first && 'run' in second)
        return setRead({ state: 'ready', runs: [first.run, second.run] });
      setRead({
        state: 'refused',
        missing: [first, second].flatMap((item) => ('missing' in item ? [item.missing] : [])),
        failed: [first, second].some((item) => 'failed' in item),
      });
    });
    return () => {
      active = false;
    };
  }, [a, b, incomplete, transport, repository, workspaces, identityText, attempt]);
  const sessionOf = (run: ComparedRun) =>
    read.state === 'ready'
      ? (read.runs.find((item) => item.projection.runId === run.projection.runId)?.sessionId ??
        null)
      : null;
  const shown = read.state === 'ready' ? withModels(read.runs, profiles) : null;
  const chooseRuns = (
    <Link to="/projects/$projectId" params={{ projectId }} hash="runs" className="underline">
      {t('chooseRuns')}
    </Link>
  );

  return (
    <main className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-title" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('heading')}
        </h2>
        <Link to="/projects/$projectId" params={{ projectId }} className="text-caption underline">
          {t('back')}
        </Link>
      </div>
      {incomplete ? (
        <EmptyState
          title={t('empty')}
          action={
            <Button render={<Link to="/projects/$projectId" params={{ projectId }} hash="runs" />}>
              {t('chooseRuns')}
            </Button>
          }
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
          <div className="flex flex-wrap items-center gap-3">
            {read.failed ? (
              <Button variant="secondary" onClick={() => setAttempt((count) => count + 1)}>
                {t('retry')}
              </Button>
            ) : null}
            {chooseRuns}
          </div>
        </div>
      ) : read.state === 'ready' ? (
        <>
          <RunComparison
            a={shown?.[0] ?? read.runs[0]}
            b={shown?.[1] ?? read.runs[1]}
            prices={prices}
            nameAs={(run, name) => (
              <Link
                to="/runs/$runId"
                params={{ runId: run.projection.runId }}
                className="underline"
              >
                {name}
              </Link>
            )}
            changesAction={(run) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId/review"
                  params={{ sessionId }}
                  search={{ scope: 'run', runId: run.projection.runId }}
                  className={`inline-flex min-h-7 items-center gap-1 rounded-full text-caption text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 ${focusRing}`}
                >
                  {t('viewChanges')}
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </Link>
              ) : null;
            }}
            checkAs={(run, verdict, label) => {
              const sessionId = sessionOf(run);
              return sessionId ? (
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'checks' }}
                  aria-label={label}
                  className={`inline-flex min-h-7 items-center gap-1 rounded-full pointer-coarse:min-h-11 ${focusRing}`}
                >
                  {verdict}
                  <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Link>
              ) : (
                verdict
              );
            }}
          />
          <CompareProposals runs={read.runs} />
        </>
      ) : (
        <ThinkingIndicator labels={{ status: t('loading'), words: [t('loading')] }} />
      )}
    </main>
  );
}

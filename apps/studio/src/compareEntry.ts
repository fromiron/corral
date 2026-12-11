import { ApiError } from '@corral/client';
import type { AttemptGroup, CompareReturnEnvelope } from '@corral/contracts';
import { currentProject } from './projects.ts';
import type { StudioServices } from './services.tsx';
import { comparisonReturn } from './workbench/traceInspection.ts';

export interface CompareSearch {
  session?: string;
  group?: string;
  runs?: string;
  compare?: CompareReturnEnvelope;
}

export function compareSearch(search: Record<string, unknown>): CompareSearch {
  const source: CompareSearch = {
    ...(typeof search.session === 'string' ? { session: search.session } : {}),
    ...(typeof search.group === 'string'
      ? { group: search.group }
      : typeof search.runs === 'string'
        ? { runs: search.runs }
        : {}),
  };
  const { compare } = comparisonReturn(search.compare);
  if (!compare || source.session !== compare.originSessionId || source.group !== compare.groupId)
    return source;
  if (!source.group && comparisonRunIds(source.runs).join(',') !== compare.sourceRunIds?.join(','))
    return source;
  return { ...source, compare };
}

export const comparisonRunIds = (runs?: string) => [
  ...new Set((runs ?? '').split(',').flatMap((id) => id.trim() || [])),
];

export async function loadCompareEntry(
  {
    repository,
    transport,
    workspaces,
  }: Pick<StudioServices, 'repository' | 'transport' | 'workspaces'>,
  search: CompareSearch,
): Promise<{ group: AttemptGroup | null; projectId: string | null }> {
  if (search.group !== undefined || (search.session !== undefined && !search.runs)) {
    const { session, group: id } = search;
    const group =
      session && id
        ? ((
            await workspaces?.attemptGroups?.(session).catch((error: unknown) => {
              if (error instanceof ApiError && error.status === 404) return [];
              throw error;
            })
          )?.find((item) => item.groupId === id) ?? null)
        : null;
    const owner = group && session ? await repository.getSession(session).catch(() => null) : null;
    return { group, projectId: owner?.projectId ?? null };
  }
  const ids = comparisonRunIds(search.runs);
  if (ids.length < 2) return { group: null, projectId: currentProject() };
  const summaries = await transport.listRuns().catch(() => []);
  const byId = new Map(summaries.map((run) => [run.runId, run]));
  const selected = ids.map((id) => byId.get(id));
  let teams: ReturnType<typeof repository.list> | undefined;
  const projects = await Promise.all(
    selected.map(async (run) => {
      if (!run) return null;
      if (run.projectId) return run.projectId;
      if (run.sessionId) {
        const session = await repository.getSession(run.sessionId).catch(() => null);
        if (session) return session.projectId;
      }
      teams ??= repository.list().catch(() => []);
      return (await teams).find((team) => team.corralId === run.corralId)?.projectId ?? null;
    }),
  );
  const [first] = projects;
  return { group: null, projectId: first && projects.every((id) => id === first) ? first : null };
}

export const newConversationTarget = (projectId: string | null | undefined) =>
  projectId
    ? { to: '/projects/$projectId' as const, params: { projectId }, search: { newSession: true } }
    : { to: '/projects' as const };

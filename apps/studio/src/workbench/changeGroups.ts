import type { ChangeSetView, FileChangeView } from '@corral/client';

export interface ChangeGroup {
  runId: string | null;
  files: FileChangeView[];
}

export function changeGroups(
  changes: ChangeSetView | null,
  folded: (file: FileChangeView) => boolean,
): ChangeGroup[] | null {
  if (!changes?.runs || changes.unavailable) return null;
  const byRun = new Map<string, FileChangeView[]>();
  const outside: FileChangeView[] = [];
  for (const file of changes.files) {
    if (folded(file)) continue;
    if (!file.runs?.length && !file.outsideRuns) return null;
    if (file.outsideRuns) outside.push(file);
    for (const runId of new Set(file.runs)) {
      const group = byRun.get(runId);
      if (group) group.push(file);
      else byRun.set(runId, [file]);
    }
  }
  const groups = [
    ...changes.runs.toReversed().map((runId) => ({
      runId,
      files: byRun.get(runId) ?? [],
    })),
    { runId: null, files: outside },
  ].filter((group) => group.files.length > 0);
  return groups.length > 1 ? groups : null;
}

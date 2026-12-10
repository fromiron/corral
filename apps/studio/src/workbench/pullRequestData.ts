import { ApiError } from '@corral/client';
import type { ProjectPullRequestFilter, PullRequestView } from '@corral/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useServices } from '../services.tsx';
import { isLive } from './terminals/creation.ts';
import { type TerminalStore, terminalAcceptsInput, terminalStore } from './terminals/store.ts';
import { readWorkspaceAgain } from './workspaceEvents.ts';
import { serverResult, useWorkspaceReading } from './workspaceReading.ts';

export function pullRequestReadFailure(
  error: unknown,
): 'gh_missing' | 'gh_signed_out' | 'read_failed' | null {
  if (!(error instanceof ApiError) || error.code !== 'PULL_REQUEST_READ_FAILED') return null;
  return error.reason === 'gh_missing' || error.reason === 'gh_signed_out'
    ? error.reason
    : 'read_failed';
}
export function useProjectPullRequests(
  projectId: string,
  filter: ProjectPullRequestFilter,
  revision: string | number = 0,
) {
  const { automation } = useServices();
  return useWorkspaceReading(
    ['project-prs', projectId, filter],
    revision,
    () => serverResult(automation?.listProjectPullRequests(projectId, filter)),
    (list) => list.kind === 'gh_signed_out',
  );
}
export function useSessionPullRequest(
  sessionId: string | null,
  mode: 'passive' | 'local' | 'remote',
  revision: string | number = 0,
) {
  const { workspaces } = useServices();
  return useWorkspaceReading(['session-pr', sessionId ?? '', mode], revision, () =>
    sessionId === null
      ? Promise.resolve(null)
      : serverResult(
          mode === 'passive'
            ? workspaces?.pullRequestPassive(sessionId)
            : workspaces?.pullRequest(sessionId, mode === 'remote'),
        ),
  );
}

export async function openGitHubLogin(
  store: TerminalStore,
  sessionId: string,
  openTerminal: (id: string) => void | Promise<void>,
  read: () => Promise<PullRequestView['kind']>,
  onFinished?: () => void,
): Promise<string | null> {
  await store.refresh(sessionId);
  const session = store.getState().sessions[sessionId];
  const shell = session?.list?.shells[0];
  if (session?.error || !shell) return null;
  const id = await store.create(sessionId, shell.id);
  if (!id) return null;

  let staged = false;
  let submitted = false;
  let busy = false;
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    active = false;
    clearTimeout(timer);
    unsubscribe();
  };
  const check = async () => {
    const foreground = await store.readForeground(id);
    if (!active) return;
    if (foreground === 'busy') busy = true;
    else {
      const kind = await read().catch(() => 'read_failed');
      if (!active) return;
      if (
        (busy && foreground === 'idle') ||
        kind === 'open' ||
        kind === 'none' ||
        kind === 'hidden'
      ) {
        stop();
        onFinished?.();
        return;
      }
    }
    timer = setTimeout(check, 2500);
  };
  const observe = () => {
    const buffer = store.getState().terminals[id];
    if (
      !buffer ||
      !isLive(buffer.terminal) ||
      buffer.connection === 'unavailable' ||
      buffer.inputUnknown
    ) {
      stop();
      if (submitted && buffer && !isLive(buffer.terminal)) {
        void read()
          .catch(() => {})
          .finally(onFinished);
      }
      return;
    }
    if (!staged && terminalAcceptsInput(buffer)) {
      staged = true;
      store.sendInput(id, 'gh auth login');
    }
    if (staged && !submitted && buffer.submittedLines) {
      submitted = true;
      timer = setTimeout(check, 1000);
    }
  };
  const unsubscribe = store.subscribe(observe);
  try {
    await openTerminal(id);
    observe();
  } catch (error) {
    stop();
    throw error;
  }
  return id;
}

export function useGitHubTerminalLogin(sessionId: string) {
  const { terminals, workspaces } = useServices();
  const navigate = useNavigate();
  return () =>
    terminals && workspaces
      ? openGitHubLogin(
          terminalStore(terminals),
          sessionId,
          (id) =>
            navigate({
              to: '/sessions/$sessionId',
              params: { sessionId },
              search: { panel: 'terminal', terminal: id },
            }),
          async () => (await workspaces.pullRequest(sessionId, true)).kind,
          readWorkspaceAgain,
        )
      : Promise.resolve(null);
}

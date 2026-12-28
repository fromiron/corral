import type { WorkspaceBindingView } from '@corral/client';
import { useServices } from '../services.tsx';
import { appendCheck } from './checkDraft.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

export function useCheckCandidates(
  projectId: string | undefined,
  binding: WorkspaceBindingView | null | undefined,
) {
  const { workspaces, mode } = useServices();
  const asked =
    mode === 'server' && projectId && binding && !binding.verifyCommands.length ? projectId : '';
  const { value } = useWorkspaceReading(['check-candidates', asked], '', async () =>
    asked ? ((await workspaces?.checkCandidates?.(asked)) ?? null) : null,
  );
  return asked && value && value.bindingId === binding?.bindingId
    ? value.candidates.filter((candidate) => appendCheck('', candidate).ok)
    : [];
}

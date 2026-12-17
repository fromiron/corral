import { ApiError, PermissionSettingsApi } from '@corral/client';
import type { ConversationGrant, PermissionMode } from '@corral/contracts';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useConversationGrants } from './conversationPermissions.ts';
import { usePermissionSetting } from './usePermissionSetting.ts';
import { useServerApi } from './useServerApi.ts';
import { serverResult } from './workspaceReading.ts';

export type ConversationPermission = ReturnType<typeof useConversationPermission>;

export function useConversationPermission(
  sessionId: string,
  { plannedWorktree, simulated }: { plannedWorktree: boolean; simulated: boolean },
) {
  const setting = usePermissionSetting(
    simulated
      ? { kind: 'conversation', sessionId, simulated: true }
      : plannedWorktree
        ? { kind: 'conversation', sessionId, target: 'worktree' }
        : { kind: 'conversation', sessionId },
  );
  const [pending, setPending] = useState<{ mode: PermissionMode | null } | null>(null);
  const [failure, setFailure] = useState<typeof pending>(null);
  const inflight = useRef<Promise<PermissionMode | null | undefined> | null>(null);
  const { save, value } = setting;
  const choose = (mode: PermissionMode | null) => {
    setPending({ mode });
    setFailure(null);
    const expected = mode ?? value?.default.mode;
    const saved = (inflight.current ?? Promise.resolve())
      .then(() => save(mode))
      .catch(() => null)
      .then((view) => {
        if (inflight.current !== saved) return undefined;
        if (view?.permissionMode === mode && view.effective.mode === expected) return mode;
        setFailure({ mode });
        return undefined;
      })
      .finally(() => {
        if (inflight.current !== saved) return;
        inflight.current = null;
        setPending(null);
      });
    inflight.current = saved;
  };
  const remembered = async () => inflight.current ?? value?.permissionMode;
  return {
    sessionId,
    effective: value?.effective ?? null,
    default: value?.default ?? null,
    mode: pending?.mode ?? (pending ? value?.default : value?.effective)?.mode ?? null,
    chosen: pending ? pending.mode !== null : value ? value.permissionMode !== null : false,
    saving: pending !== null,
    unread: !value && setting.error !== null,
    failed: failure !== null,
    retry: () => {
      if (failure) choose(failure.mode);
    },
    dismissFailure: () => setFailure(null),
    reload: setting.reload,
    choose,
    remembered,
  };
}

type GrantRefusal = 'missing' | 'busy' | 'storage' | 'failed';

const refusalOf = (code: string | null): GrantRefusal =>
  code === 'TARGET_NOT_FOUND'
    ? 'missing'
    : code === 'LIMIT_REACHED'
      ? 'busy'
      : code === 'STORAGE_UNAVAILABLE'
        ? 'storage'
        : 'failed';

const grantKey = (grant: ConversationGrant) => `${grant.originRunId}/${grant.approvalId}`;

const unheld = (sessionId: string) => ({
  sessionId,
  reads: 0,
  withdrawn: [] as string[],
  refused: {} as Record<string, Exclude<GrantRefusal, 'missing'>>,
  revoking: null as string | null,
});

export function useGrantList(sessionId: string) {
  const api = useServerApi(PermissionSettingsApi);
  const [held, setHeld] = useState(() => unheld(sessionId));
  const state = held.sessionId === sessionId ? held : unheld(sessionId);
  const read = useConversationGrants(sessionId, state.reads);
  const change = (next: (now: typeof state) => typeof state) =>
    setHeld((now) => next(now.sessionId === sessionId ? now : unheld(sessionId)));
  const load = () => change((now) => ({ ...now, reads: now.reads + 1 }));
  const revoke = async (grant: ConversationGrant) => {
    const key = grantKey(grant);
    change((now) => ({ ...now, revoking: key }));
    let refusal: GrantRefusal | null = null;
    try {
      await serverResult(api?.revokeGrant(sessionId, grant.originRunId, grant.approvalId));
    } catch (error) {
      refusal = refusalOf(error instanceof ApiError ? error.code : null);
    }
    const kept = refusal && refusal !== 'missing' ? refusal : null;
    flushSync(() =>
      change((now) =>
        kept
          ? { ...now, revoking: null, refused: { ...now.refused, [key]: kept } }
          : { ...now, revoking: null, reads: now.reads + 1, withdrawn: [...now.withdrawn, key] },
      ),
    );
    return !kept;
  };
  const listed = read.state === 'failed' ? null : (read.value?.grants ?? null);
  return {
    grants: listed?.filter((grant) => !state.withdrawn.includes(grantKey(grant))) ?? null,
    unread: read.state === 'failed',
    refused: state.refused,
    revoking: state.revoking,
    load,
    revoke,
    keyOf: grantKey,
  };
}

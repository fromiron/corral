import { Http } from '@corral/client';
import { ConversationGrant, type PermissionMode } from '@corral/contracts';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { sessionFetch } from '../sessionConnection.ts';
import { usePermissionSetting } from './usePermissionSetting.ts';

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
  const [failed, setFailed] = useState(false);
  const inflight = useRef<Promise<PermissionMode | null | undefined> | null>(null);
  const { save, value } = setting;
  const choose = (mode: PermissionMode | null) => {
    setPending({ mode });
    setFailed(false);
    const saved = (inflight.current ?? Promise.resolve())
      .then(() => save(mode))
      .then(
        (view) => view.permissionMode,
        () => {
          setFailed(true);
          return undefined;
        },
      )
      .finally(() => {
        if (inflight.current !== saved) return;
        inflight.current = null;
        setPending(null);
      });
    inflight.current = saved;
  };
  const remembered = async () => {
    const saved = inflight.current ? await inflight.current : undefined;
    return saved === undefined ? (value?.permissionMode ?? null) : saved;
  };
  return {
    sessionId,
    effective: value?.effective ?? null,
    default: value?.default ?? null,
    mode: pending?.mode ?? value?.effective.mode ?? null,
    chosen: pending ? pending.mode !== null : value ? value.permissionMode !== null : false,
    saving: pending !== null,
    unread: !value && setting.error !== null,
    failed,
    dismissFailure: () => setFailed(false),
    reload: setting.reload,
    choose,
    remembered,
  };
}

const Grants = z.strictObject({ grants: z.array(ConversationGrant) });
const Refusal = z.object({ error: z.object({ code: z.string() }) });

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

export function useConversationGrants(sessionId: string) {
  const [state, setState] = useState<{
    sessionId: string;
    grants: ConversationGrant[] | null;
    unread: boolean;
    refused: Record<string, Exclude<GrantRefusal, 'missing'>>;
    revoking: string | null;
  }>({ sessionId, grants: null, unread: false, refused: {}, revoking: null });
  const own = state.sessionId === sessionId;
  const path = `/sessions/${encodeURIComponent(sessionId)}/permission-grants`;
  const http = () => new Http({ baseUrl: '', fetch: sessionFetch });
  const sequence = useRef(0);
  const load = async () => {
    const seq = ++sequence.current;
    try {
      const { grants } = Grants.parse(await http().json(path));
      if (seq === sequence.current)
        setState((now) => ({
          sessionId,
          grants,
          unread: false,
          refused: now.sessionId === sessionId ? now.refused : {},
          revoking: null,
        }));
    } catch {
      if (seq === sequence.current)
        setState({ sessionId, grants: null, unread: true, refused: {}, revoking: null });
    }
  };
  const revoke = async (grant: ConversationGrant) => {
    const key = grantKey(grant);
    setState((now) => ({ ...now, revoking: key }));
    let refusal: GrantRefusal | null = null;
    try {
      const response = await http().request(
        `${path}/${encodeURIComponent(grant.originRunId)}/${encodeURIComponent(grant.approvalId)}`,
        { method: 'DELETE' },
      );
      if (!response.ok) {
        const body = Refusal.safeParse(await response.json().catch(() => null));
        refusal = refusalOf(body.success ? body.data.error.code : null);
      }
    } catch {
      refusal = 'failed';
    }
    if (!refusal || refusal === 'missing') return load();
    const kept = refusal;
    setState((now) => ({ ...now, revoking: null, refused: { ...now.refused, [key]: kept } }));
  };
  return {
    grants: own ? state.grants : null,
    unread: own && state.unread,
    refused: own ? state.refused : {},
    revoking: own ? state.revoking : null,
    load,
    revoke,
    keyOf: grantKey,
  };
}

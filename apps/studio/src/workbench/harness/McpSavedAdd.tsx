import { ApiError, type HarnessApi, type McpProbeResult } from '@corral/client';
import type {
  ProjectMcpAddReceipt,
  ProjectMcpAddRequest,
  RegisteredMcpServer,
} from '@corral/contracts';
import { Button } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useProjectMcpAdd } from '../mcpAddData.ts';
import { useSettingsNavigation } from '../navigation.ts';
import { useSettingsCommand, useSettingsTask } from '../SettingsLifecycle.tsx';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { HarnessRefusal } from './HarnessRefusal.tsx';
import { McpAddRecord } from './McpAddRecord.tsx';
import { McpConnection } from './McpConnection.tsx';
import { mcpDraft } from './McpEditor.tsx';
import { useMcpSession } from './ProjectMcpAdd.tsx';
import { operationId } from './Target.tsx';

export function McpSavedAdd({
  projectId,
  api,
  server,
  receipts,
  current,
  busy,
  onSaved,
  onEdit,
  onRoles,
  onProbe,
  onTrusted,
}: {
  projectId: string;
  api: HarnessApi;
  server: RegisteredMcpServer;
  receipts: ProjectMcpAddReceipt[];
  current: ProjectMcpAddReceipt | null;
  busy: boolean;
  onSaved(value: ProjectMcpAddReceipt): void;
  onEdit(): void;
  onRoles(value: ProjectMcpAddReceipt): void;
  onProbe(result: McpProbeResult | null): void;
  onTrusted(revoke: (() => void) | null): void;
}) {
  const t = useTranslations('ProjectMcpAdd');
  const navigation = useSettingsNavigation();
  const origin = useMcpSession(projectId),
    sessionId = origin.value ?? undefined,
    add = useProjectMcpAdd(projectId);
  const action = useSettingsTask('mcp-continue:' + projectId + ':' + server.id);
  const command = useSettingsCommand<ProjectMcpAddRequest>(
    'mcp-continue:' +
      projectId +
      ':' +
      server.id +
      ':' +
      (current?.commandId ?? '') +
      ':' +
      (origin.value ?? ''),
  );
  const [sending, setSending] = useState(false),
    lock = useRef(false);
  const [error, setError] = useState<'retry' | 'failed' | 'conflict' | 'folder' | null>(
    command.current ? 'retry' : null,
  );
  const [trustTouched, setTrustTouched] = useState(false);
  const [inspectionId] = useState(operationId);
  const availability = useWorkspaceReading(
    [
      'saved-mcp-availability',
      projectId,
      server.id,
      current?.commandId ?? '',
      origin.state,
      sessionId ?? '',
    ],
    0,
    async () => {
      if (
        origin.state !== 'ready' ||
        !current ||
        !(
          current.reason === 'workspace_unavailable' ||
          (current.reason === 'needs_sign_in' &&
            server.transport === 'http' &&
            server.auth.kind !== 'none')
        )
      )
        return null;
      return add.preview({
        commandId: inspectionId,
        resumeOperationId: current.commandId,
        draft: { ...mcpDraft(server), enabled: true },
        roles: current.roles.map(({ target }) => ({ target, allowTrustedNative: true })),
        ...(sessionId ? { sessionId } : {}),
      });
    },
    () => false,
  );
  const resolved = Boolean(
    availability.value &&
      ((current?.reason === 'workspace_unavailable' &&
        availability.value.workspace !== 'unavailable') ||
        (current?.reason === 'needs_sign_in' && !availability.value.needsSignIn)),
  );
  async function complete(receipt: ProjectMcpAddReceipt) {
    if (lock.current) return;
    lock.current = true;
    setSending(true);
    setError(null);
    try {
      const result = await action(async () => {
        if (!command.current) {
          const request = {
            commandId: operationId(),
            resumeOperationId: receipt.commandId,
            draft: { ...mcpDraft(server), enabled: true },
            roles: receipt.roles.map(({ target }) => ({ target, allowTrustedNative: true })),
            ...(sessionId ? { sessionId } : {}),
          };
          const before = await add.preview(request);
          command.current = { ...request, expectedState: before.stateHash };
        }
        return add.add(command.current);
      });
      command.current = null;
      onSaved(result);
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) {
        command.current = null;
        setError(
          e.code === 'REPOSITORY_TRUST_REQUIRED'
            ? 'folder'
            : e.code === 'REVISION_CONFLICT' || e.code === 'IDEMPOTENCY_CONFLICT'
              ? 'conflict'
              : 'failed',
        );
      } else setError(command.current ? 'retry' : 'failed');
    } finally {
      lock.current = false;
      setSending(false);
    }
  }
  function recover(receipt: ProjectMcpAddReceipt) {
    if ((error === 'retry' && command.current) || resolved) return complete(receipt);
    setError(null);
    if (receipt.reason === 'no_eligible_role' || error === 'conflict') return onRoles(receipt);
    if (receipt.reason === 'needs_sign_in') return onEdit();
    return complete(receipt);
  }
  const auth =
    !resolved &&
    current?.reason === 'needs_sign_in' &&
    server.transport === 'http' &&
    server.auth.kind !== 'none';
  const connection = (
    <McpConnection
      api={api}
      projectId={projectId}
      server={server}
      recorded
      contextSession={sessionId}
      authentication={Boolean(auth)}
      disabled={busy || sending}
      onProbe={onProbe}
      onTrusted={onTrusted}
      onTrustChange={() => setTrustTouched(true)}
      onAuthenticated={() => {
        if (current) void complete(current);
      }}
    />
  );
  const folder =
    current?.reason === 'workspace_unavailable' && !resolved && !error ? (
      <Button
        size="compact"
        variant="tertiary"
        render={<Link {...navigation.link('project', projectId, 'row:folder')} />}
      >
        {t('action.workspace_unavailable')}
      </Button>
    ) : undefined;
  return (
    <>
      <McpAddRecord
        receipts={receipts}
        current={trustTouched ? null : current}
        busy={busy || sending || origin.state !== 'ready'}
        onRecover={(receipt) => void recover(receipt)}
        {...(error === 'retry'
          ? { actionLabel: t('tryAgain') }
          : resolved
            ? { actionLabel: t('action.discovery_failed') }
            : {})}
        {...(folder ? { next: folder } : auth && !error ? { next: connection } : {})}
      />
      {!(auth && !error) ? connection : null}
      {error === 'folder' ? (
        <HarnessRefusal refusal={{ text: t('folder'), recovery: 'review_repository_trust' }} />
      ) : error ? (
        <p role="alert" className="text-caption text-destructive">
          {t(error)}
        </p>
      ) : null}
    </>
  );
}

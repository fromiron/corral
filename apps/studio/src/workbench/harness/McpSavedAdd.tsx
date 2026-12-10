import { ApiError, type HarnessApi, type McpProbeResult } from '@corral/client';
import type {
  ProjectMcpAddReceipt,
  ProjectMcpAddRequest,
  RegisteredMcpServer,
  SharedConfigStatus,
} from '@corral/contracts';
import { Button, Select } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { SharedConfigReview } from '../../pages/settings/SettingsPage.tsx';
import { useServices } from '../../services.tsx';
import { useProjectMcpAdd } from '../mcpAddData.ts';
import { useSettingsNavigation } from '../navigation.ts';
import { useSettingsCommand, useSettingsTask } from '../SettingsLifecycle.tsx';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { HarnessRefusal } from './HarnessRefusal.tsx';
import { McpAddRecord } from './McpAddRecord.tsx';
import { McpConnection } from './McpConnection.tsx';
import { McpContentReview } from './McpContentReview.tsx';
import { mcpDraft } from './McpEditor.tsx';
import { useMcpSession } from './ProjectMcpAdd.tsx';
import { operationId } from './Target.tsx';

function ReviewConversation({
  projectId,
  onSelect,
}: {
  projectId: string;
  onSelect(id: string): void;
}) {
  const t = useTranslations('Workspace.environment'),
    ss = useTranslations('Sessions'),
    m = useTranslations('ProjectMcpAdd');
  const { repository } = useServices();
  const [version, reread] = useState(0);
  const sessions = useWorkspaceReading(['mcp-review-conversation', projectId], version, () =>
    repository.listSessions(projectId),
  );
  if (sessions.state === 'failed')
    return (
      <Button variant="tertiary" size="compact" onClick={() => reread((n) => n + 1)}>
        {m('tryAgain')}
      </Button>
    );
  if (sessions.state === 'ready' && !sessions.value.length)
    return (
      <p role="status" className="text-caption">
        {ss('emptyTitle')}
      </p>
    );
  return (
    <Select
      label={t('session')}
      value=""
      disabled={sessions.state !== 'ready'}
      options={[
        { value: '', label: t('session') },
        ...(sessions.value ?? []).map((session) => ({
          value: session.sessionId,
          label: session.title,
        })),
      ]}
      onValueChange={(id) => {
        if (sessions.value?.some((s) => s.sessionId === id)) onSelect(id);
      }}
    />
  );
}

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
}) {
  const t = useTranslations('ProjectMcpAdd'),
    s = useTranslations('SharedConfig.dialog');
  const { automation } = useServices(),
    navigation = useSettingsNavigation();
  const [chosen, setChosen] = useState<string | null>(null),
    [choosing, setChoosing] = useState(false);
  const origin = useMcpSession(projectId),
    sessionId = origin.value ?? chosen ?? undefined,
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
  const [ref, setRef] = useState<string | null>(null);
  const [standing, setStanding] = useState<SharedConfigStatus | null>(null);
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
  const readScope = () =>
    sessionId ? automation?.reviewSharedConfig(sessionId) : automation?.sharedConfig(projectId);
  async function complete(receipt: ProjectMcpAddReceipt, scopeId = sessionId) {
    if (lock.current) return;
    lock.current = true;
    setSending(true);
    setError(null);
    setRef(null);
    try {
      const result = await action(async () => {
        if (!command.current) {
          const request = {
            commandId: operationId(),
            resumeOperationId: receipt.commandId,
            draft: { ...mcpDraft(server), enabled: true },
            roles: receipt.roles.map(({ target }) => ({ target, allowTrustedNative: true })),
            ...(scopeId ? { sessionId: scopeId } : {}),
          };
          const before = await add.preview(request);
          command.current = { ...request, expectedState: before.stateHash };
        }
        return add.add(command.current);
      });
      command.current = null;
      onSaved(result);
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.code === 'REPOSITORY_TRUST_REQUIRED' &&
        e.reviewRef &&
        command.current?.sessionId
      ) {
        setRef(e.reviewRef);
      } else if (e instanceof ApiError && e.status < 500) {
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
  async function recover(receipt: ProjectMcpAddReceipt) {
    if ((error === 'retry' && command.current) || resolved) return complete(receipt);
    setError(null);
    if (receipt.reason === 'no_eligible_role' || error === 'conflict') return onRoles(receipt);
    if (receipt.reason === 'needs_sign_in') return onEdit();
    if (receipt.reason !== 'needs_content_review') return complete(receipt);
    try {
      const status = await readScope();
      const entry = status?.entries?.['mcp:' + server.id];
      if (!status?.diskHash || !entry?.valid) {
        setError('failed');
        return;
      }
      if (entry.dynamic && !sessionId) {
        setChoosing(true);
        return;
      }
      if (entry.dynamic || status.trustedHash === status.diskHash) return complete(receipt);
      setStanding(status);
    } catch {
      setError('failed');
    }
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
        render={<Link {...navigation.link('workspace', projectId, 'row:folder')} />}
      >
        {t('action.workspace_unavailable')}
      </Button>
    ) : undefined;
  return (
    <>
      <McpAddRecord
        projectId={projectId}
        receipts={receipts}
        current={trustTouched ? null : current}
        busy={busy || sending || origin.state !== 'ready'}
        onRecover={(receipt) => void recover(receipt)}
        {...(error === 'retry'
          ? { actionLabel: t('tryAgain') }
          : resolved
            ? { actionLabel: t('action.discovery_failed') }
            : {})}
        {...(choosing && current
          ? {
              next: (
                <ReviewConversation
                  projectId={projectId}
                  onSelect={(id) => {
                    setChosen(id);
                    setChoosing(false);
                    void complete(current, id);
                  }}
                />
              ),
            }
          : folder
            ? { next: folder }
            : auth && !error
              ? { next: connection }
              : {})}
      />
      {!(auth && !error) ? connection : null}
      {error === 'folder' ? (
        <HarnessRefusal refusal={{ text: t('folder'), recovery: 'review_repository_trust' }} />
      ) : error ? (
        <p role="alert" className="text-caption text-danger">
          {t(error)}
        </p>
      ) : null}
      {standing && current ? (
        <SharedConfigReview
          status={standing}
          onClose={() => setStanding(null)}
          onMoved={() =>
            void readScope()
              ?.then((value) => setStanding(value))
              .catch(() => setError('failed'))
          }
          onTrust={async (hash) => {
            if (!automation) throw new Error(s('moved'));
            try {
              if (sessionId) await automation.trustReviewSharedConfig(sessionId, hash);
              else await automation.trustSharedConfig(projectId, hash);
            } catch (e) {
              if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') return 'moved';
              throw e;
            }
            setStanding(null);
            void complete(current);
            return 'trusted';
          }}
        />
      ) : null}
      {ref && command.current?.sessionId && current ? (
        <McpContentReview
          sessionId={command.current.sessionId}
          serverId={server.id}
          reviewRef={ref}
          onClose={() => setRef(null)}
          onApproved={() => void complete(current)}
        />
      ) : null}
    </>
  );
}

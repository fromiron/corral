import { ApiError } from '@corral/client';
import type {
  McpServerDraft,
  ProjectMcpAddReceipt,
  ProjectMcpAddRequest,
  RegisteredMcpServer,
} from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  Switch,
} from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useProjectMcpAdd } from '../mcpAddData.ts';
import { useSettingsNavigation } from '../navigation.ts';
import { useSettingsCommand, useSettingsTask } from '../SettingsLifecycle.tsx';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { HarnessRefusal } from './HarnessRefusal.tsx';
import { mcpDraft } from './McpEditor.tsx';
import { assistant, parseMcpAddInput } from './mcpAddInput.ts';
import { operationId } from './Target.tsx';

export function useMcpSession(projectId: string, version = 0) {
  const { returnTo } = useSettingsNavigation(),
    { repository } = useServices();
  const segment = /^\/sessions\/([^/?#]+)(?:[/?#]|$)/.exec(returnTo ?? '')?.[1];
  return useWorkspaceReading(
    ['project-mcp-origin', projectId, segment ?? ''],
    version,
    async () => {
      if (!segment) return null;
      const session = await repository.getSession(decodeURIComponent(segment));
      return session?.projectId === projectId ? session.sessionId : null;
    },
  );
}
export type McpResume = { server: RegisteredMcpServer; receipt: ProjectMcpAddReceipt };
interface Pending {
  request: ProjectMcpAddRequest;
  text: string;
}
export function ProjectMcpAdd({
  projectId,
  resume,
  onClose,
  onSaved,
}: {
  projectId: string;
  resume?: McpResume;
  onClose(): void;
  onSaved(receipt: ProjectMcpAddReceipt): void;
}) {
  const r = useTranslations('Resources'),
    h = useTranslations('Harness'),
    t = useTranslations('ProjectMcpAdd'),
    c = useTranslations('CliImport.role');
  const [originVersion, readOrigin] = useState(0);
  const origin = useMcpSession(projectId, originVersion);
  const sessionId = origin.value ?? undefined;
  const api = useProjectMcpAdd(projectId);
  const run = useSettingsTask('mcp-add:' + projectId);
  const pending = useSettingsCommand<Pending>(
    'mcp-add:' + projectId + ':' + (resume?.receipt.commandId ?? 'new') + ':' + (sessionId ?? ''),
  );
  const [text, setText] = useState(pending.current?.text ?? '');
  const [enabled, setEnabled] = useState(() =>
    Boolean((pending.current?.request.roles ?? resume?.receipt.roles ?? [assistant]).length),
  );
  const lineId = useId();
  const [id, setId] = useState(() => pending.current?.request.commandId ?? operationId());
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [retry, setRetry] = useState(Boolean(pending.current));
  const [line, setLine] = useState<'conflict' | 'failed' | 'retry' | 'folder' | null>(
    pending.current ? 'retry' : null,
  );
  const parsed = resume
    ? { draft: { ...mcpDraft(resume.server), enabled: true } as McpServerDraft }
    : parseMcpAddInput(text);
  const draft = 'draft' in parsed ? parsed.draft : null;
  const request = draft
    ? {
        commandId: id,
        draft,
        roles: enabled ? [{ target: assistant, allowTrustedNative: true }] : [],
        ...(sessionId ? { sessionId } : {}),
        ...(resume ? { resumeOperationId: resume.receipt.commandId } : {}),
      }
    : null;
  const preview = useWorkspaceReading(
    ['mcp-add-preview', projectId, id, origin.state, sessionId ?? ''],
    0,
    async () => (request && !retry && origin.state === 'ready' ? api.preview(request) : null),
  );
  const row = preview.value?.roles[0];
  const folder =
    (preview.state === 'failed' && preview.error?.code === 'REPOSITORY_TRUST_REQUIRED') ||
    line === 'folder';
  const canSave =
    retry || Boolean(request && preview.state === 'ready' && preview.value && !folder);
  function changed() {
    setLine(null);
    setId(operationId());
  }
  async function submit() {
    if (sending.current || !canSave) return;
    const command =
      pending.current?.request ??
      (request && preview.value ? { ...request, expectedState: preview.value.stateHash } : null);
    if (!command) return;
    sending.current = true;
    setBusy(true);
    setLine(null);
    pending.current = { request: command, text };
    try {
      const receipt = await run(() => api.add(command));
      pending.current = null;
      onSaved(receipt);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) {
        pending.current = null;
        setRetry(false);
        if (error.code === 'REVISION_CONFLICT' || error.code === 'IDEMPOTENCY_CONFLICT') {
          setId(operationId());
          setLine('conflict');
        } else setLine(error.code === 'REPOSITORY_TRUST_REQUIRED' ? 'folder' : 'failed');
      } else {
        setRetry(true);
        setLine('retry');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose();
      }}
    >
      <DialogContent className="max-w-lg p-6" aria-describedby={undefined}>
        <DialogTitle>{r('addMcp')}</DialogTitle>
        <form
          className="mt-4 flex max-h-[65vh] flex-col gap-3 overflow-y-auto"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
          }}
        >
          {resume ? (
            <p className="text-body">{resume.server.name}</p>
          ) : (
            <Input
              autoFocus
              aria-label={t('input')}
              placeholder={t('input')}
              value={text}
              disabled={busy || retry}
              onChange={(e) => {
                setText(e.currentTarget.value);
                changed();
              }}
            />
          )}
          {text && 'problem' in parsed ? (
            <p role="alert" className="text-caption text-destructive">
              {t(parsed.problem)}
            </p>
          ) : null}
          <Switch
            label={c('assistant')}
            disabled={busy || retry}
            checked={enabled}
            aria-describedby={row ? lineId : undefined}
            onToggle={() => {
              setEnabled(!enabled);
              changed();
            }}
          />
          {row ? (
            <p id={lineId} className="break-words text-caption text-muted-foreground">
              {row.reason
                ? t('block.' + row.reason)
                : row.policyBefore !== row.policyAfter
                  ? `${h(row.policyBefore)} → ${h(row.policyAfter)}`
                  : h(row.policyAfter)}
            </p>
          ) : null}
          {folder ? (
            <HarnessRefusal refusal={{ text: t('folder'), recovery: 'review_repository_trust' }} />
          ) : line ? (
            <p role="alert" className="text-caption text-destructive">
              {t(line)}
            </p>
          ) : preview.state === 'failed' || origin.state === 'failed' ? (
            <div role="alert" className="flex items-center gap-1 text-caption text-destructive">
              {t('failed')}
              <Button
                type="button"
                variant="tertiary"
                size="compact"
                onClick={() => {
                  if (origin.state === 'failed') readOrigin((v) => v + 1);
                  changed();
                }}
              >
                {t('tryAgain')}
              </Button>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="submit" disabled={busy || !canSave}>
              {retry ? t('tryAgain') : enabled ? r('add') : t('saveOnly')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

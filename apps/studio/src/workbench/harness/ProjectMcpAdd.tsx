import { ApiError } from '@corral/client';
import type {
  McpServerDraft,
  ProjectMcpAddReceipt,
  ProjectMcpAddRequest,
  RegisteredMcpServer,
} from '@corral/contracts';
import {
  Button,
  CheckboxGroup,
  CheckboxItem,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
} from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useProjectMcpAdd } from '../mcpAddData.ts';
import { useSettingsNavigation } from '../navigation.ts';
import { useSettingsCommand, useSettingsTask } from '../SettingsLifecycle.tsx';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { HarnessRefusal } from './HarnessRefusal.tsx';
import { McpContentReview } from './McpContentReview.tsx';
import { mcpDraft } from './McpEditor.tsx';
import { assistant, parseMcpAddInput, type RoleTarget, roleKey } from './mcpAddInput.ts';
import { operationId } from './Target.tsx';

export function useMcpRoles(projectId: string) {
  const { repository } = useServices();
  const t = useTranslations('CliImport.role');
  const read = useWorkspaceReading(['project-mcp-roles', projectId], 0, async () => {
    const teams = (await repository.list()).filter((team) => team.projectId === projectId);
    const records = await Promise.all(teams.map((team) => repository.get(team.corralId)));
    return records.flatMap((team) =>
      team?.projectId === projectId
        ? team.definition.roles.map((role) => ({
            target: { kind: 'team_role', corralId: team.corralId, roleId: role.id } as const,
            label: team.name + ' · ' + role.name,
          }))
        : [],
    );
  });
  const choices: { target: RoleTarget; label: string }[] = [
    { target: assistant, label: t('assistant') },
    ...(read.value ?? []),
  ];
  const name = (target: RoleTarget) =>
    choices.find((row) => roleKey(row.target) === roleKey(target))?.label ??
    (target.kind === 'team_role' ? target.corralId + ' · ' + target.roleId : t('assistant'));
  return { choices, name, failed: read.state === 'failed' };
}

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
    c = useTranslations('Composer');
  const [originVersion, readOrigin] = useState(0);
  const origin = useMcpSession(projectId, originVersion);
  const sessionId = origin.value ?? undefined;
  const api = useProjectMcpAdd(projectId);
  const run = useSettingsTask('mcp-add:' + projectId);
  const pending = useSettingsCommand<Pending>(
    'mcp-add:' + projectId + ':' + (resume?.receipt.commandId ?? 'new') + ':' + (sessionId ?? ''),
  );
  const [text, setText] = useState(pending.current?.text ?? '');
  const [targets, setTargets] = useState<RoleTarget[]>(
    () =>
      pending.current?.request.roles.map((row) => row.target) ??
      resume?.receipt.roles.map((row) => row.target) ?? [assistant],
  );
  const rolesId = useId();
  const [reviewRef, setReviewRef] = useState<string | null>(null);
  const [id, setId] = useState(() => pending.current?.request.commandId ?? operationId());
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [retry, setRetry] = useState(Boolean(pending.current));
  const [line, setLine] = useState<'conflict' | 'failed' | 'retry' | 'folder' | null>(
    pending.current ? 'retry' : null,
  );
  const roles = useMcpRoles(projectId);
  const choices = [
    ...roles.choices,
    ...targets
      .filter(
        (target) => !roles.choices.some((choice) => roleKey(choice.target) === roleKey(target)),
      )
      .map((target) => ({ target, label: roles.name(target) })),
  ];
  const parsed = resume
    ? { draft: { ...mcpDraft(resume.server), enabled: true } as McpServerDraft }
    : parseMcpAddInput(text);
  const draft = 'draft' in parsed ? parsed.draft : null;
  const request = draft
    ? {
        commandId: id,
        draft,
        roles: targets.map((target) => ({ target, allowTrustedNative: true })),
        ...(sessionId ? { sessionId } : {}),
        ...(resume ? { resumeOperationId: resume.receipt.commandId } : {}),
      }
    : null;
  const preview = useWorkspaceReading(
    ['mcp-add-preview', projectId, id, origin.state, sessionId ?? ''],
    0,
    async () => (request && !retry && origin.state === 'ready' ? api.preview(request) : null),
  );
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
      if (
        error instanceof ApiError &&
        error.code === 'REPOSITORY_TRUST_REQUIRED' &&
        error.reviewRef &&
        sessionId &&
        resume
      ) {
        setReviewRef(error.reviewRef);
        setRetry(true);
      } else if (error instanceof ApiError && error.status < 500) {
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
  if (reviewRef && sessionId && resume)
    return (
      <McpContentReview
        sessionId={sessionId}
        serverId={resume.server.id}
        reviewRef={reviewRef}
        onClose={() => {
          setReviewRef(null);
          setRetry(true);
          setLine(null);
        }}
        onApproved={() => {
          setReviewRef(null);
          void submit();
        }}
      />
    );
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
            <p role="alert" className="text-caption text-danger">
              {t(parsed.problem)}
            </p>
          ) : null}
          <div className="flex min-w-0 flex-col gap-1">
            <span id={rolesId} className="text-caption text-muted-foreground">
              {c('teamUseRoles')}
            </span>
            <CheckboxGroup
              aria-labelledby={rolesId}
              className="w-full"
              checkedIndices={
                new Set(
                  choices.flatMap((choice, index) =>
                    targets.some((target) => roleKey(target) === roleKey(choice.target))
                      ? [index]
                      : [],
                  ),
                )
              }
            >
              {choices.map((choice, index) => {
                const key = roleKey(choice.target),
                  selected = targets.some((target) => roleKey(target) === key);
                const row = preview.value?.roles.find((item) => roleKey(item.target) === key);
                const lineId = `${rolesId}-${index}`;
                const line = row?.reason ? (
                  <p id={lineId} className="break-words pl-9 text-caption text-muted-foreground">
                    {t('block.' + row.reason)}
                  </p>
                ) : row && row.policyBefore !== row.policyAfter ? (
                  <p id={lineId} className="break-words pl-9 text-caption">
                    {h(row.policyBefore)} → {h(row.policyAfter)}
                  </p>
                ) : null;
                return (
                  <div key={key} className="relative min-w-0">
                    <CheckboxItem
                      index={index}
                      label={choice.label}
                      checked={selected}
                      disabled={busy || retry}
                      aria-describedby={line ? lineId : undefined}
                      onToggle={() => {
                        setTargets(
                          selected
                            ? targets.filter((target) => roleKey(target) !== key)
                            : [...targets, choice.target],
                        );
                        changed();
                      }}
                    />
                    {line}
                  </div>
                );
              })}
            </CheckboxGroup>
          </div>
          {roles.failed ? (
            <p role="alert" className="text-caption text-danger">
              {t('rolesFailed')}
            </p>
          ) : null}
          {folder ? (
            <HarnessRefusal refusal={{ text: t('folder'), recovery: 'review_repository_trust' }} />
          ) : line ? (
            <p role="alert" className="text-caption text-danger">
              {t(line)}
            </p>
          ) : preview.state === 'failed' || origin.state === 'failed' ? (
            <div role="alert" className="flex items-center gap-1 text-caption text-danger">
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
              {retry ? t('tryAgain') : targets.length ? r('add') : t('saveOnly')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

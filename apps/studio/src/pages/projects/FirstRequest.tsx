import type { WorkspaceBindingView } from '@corral/client';
import type { ModelChoice, TextAttachment } from '@corral/contracts';
import { REQUEST_TEXT_MAX } from '@corral/core';
import {
  Button,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import { BookOpen, MessagesSquare, Paperclip, Plus, Shield } from '@corral/react/icons';
import { useRouter } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { prepareSessionScreen } from '../../sessionPageEntry.ts';
import { AutoModelMenu } from '../../workbench/AutoModelMenu.tsx';
import {
  beginFirstSend,
  firstCreation,
  firstDraftKey,
  forgetFirstCreation,
  transferFirstDraft,
} from '../../workbench/firstRequest.ts';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
  sessionRunMode,
} from '../../workbench/modelChoice.ts';
import { usePreferences } from '../../workbench/preferences.ts';
import { ComposerCard } from '../../workbench/session/composer/ComposerCard.tsx';
import { usePlaybookPicker } from '../../workbench/session/composer/PlaybookPicker.tsx';
import { parseComposerDraft, serializeComposerDraft } from '../../workbench/sessionDraft.ts';
import { TextAttachmentPicker } from '../../workbench/TextAttachments.tsx';
import type { ProfileInfo } from '../../workbench/useModels.ts';
import { usePermissionSetting } from '../../workbench/usePermissionSetting.ts';
import { useRemembered } from '../Workbench.tsx';

export function FirstRequest({
  projectId,
  profiles,
  binding,
  focus,
}: {
  projectId: string;
  profiles: ProfileInfo[] | null;
  binding: WorkspaceBindingView | null | undefined;
  focus: boolean;
}) {
  const services = useServices();
  const router = useRouter();
  const t = useTranslations('FirstRequest');
  const tc = useTranslations('Composer');
  const tp = useTranslations('Playbooks');
  const ts = useTranslations('Sessions');
  const policy = useTranslations('Composer.permissionMode');
  const { sendKey } = usePreferences();
  const { repository, mode, live } = services;
  const [raw, remember] = useRemembered<string | null>(firstDraftKey(services, projectId), null);
  const draft = useMemo(() => parseComposerDraft(typeof raw === 'string' ? raw : null), [raw]);
  const { text, attachments = [] } = draft;
  const [selected, choose] = useState<ModelChoice | null>(null);
  const [picking, pick] = useState(false);
  const [reading, read] = useState(false);
  const [stage, working] = useState<'busy' | 'savingModel' | 'opening' | null>(null);
  const busy = stage !== null;
  const creation = useRef<ReturnType<typeof firstCreation> | null>(null);
  const [failure, fail] = useState<string | null>(null);
  const sending = useRef(false);
  const present = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const permission = usePermissionSetting(
    mode === 'browser'
      ? { kind: 'conversation', simulated: true, sessionId: `new:${projectId}` }
      : { kind: 'project', projectId },
  );
  const level = permission.value
    ? 'effective' in permission.value
      ? permission.value.effective.mode
      : (permission.value.permissionMode ?? permission.value.inherited.mode)
    : null;
  const runMode = sessionRunMode(mode, live);
  const choice = modelChoiceFor(selected, profiles);
  const profile = profiles?.find((p) => p.profileId === choice.modelProfile);
  const blocked =
    modelNotReady(choice, profiles, runMode) || reasoningUnsupported(choice, profiles, runMode);
  const command = text.trimStart().startsWith('/');
  const tooLong = text.length > REQUEST_TEXT_MAX;
  const disabled = busy || reading;
  const playbook = usePlaybookPicker({
    projectId,
    transport: services.transport,
    context: {
      profiles,
      external: !!choice.externalAgent,
      loadSkills: services.harnesses?.entries ? () => services.harnesses!.entries() : undefined,
    },
    ...(services.harnesses
      ? {
          loadChecks: async () => (await services.harnesses?.projectTools(projectId))?.checks ?? [],
        }
      : {}),
    draft: draft.playbook,
    pinned: null,
    disabled,
    error: failure,
    returnTo: input,
    setDraft: (value) => {
      const next = { ...draft };
      if (value) next.playbook = value;
      else delete next.playbook;
      remember(serializeComposerDraft(next));
    },
    onChoose: () => fail(null),
  });
  const canSend =
    !disabled && text.trim().length > 0 && !tooLong && !blocked && binding !== undefined && !!level;
  const attached = useCallback(
    (node: HTMLDivElement | null) => {
      present.current = node !== null;
      if (node && focus && document.activeElement === document.body)
        input.current?.focus({ preventScroll: true });
    },
    [focus],
  );
  const edit = (body: string, files: TextAttachment[]) => {
    if (sending.current) return;
    prepareSessionScreen();
    fail(null);
    remember(
      serializeComposerDraft({
        ...(draft.playbook ? { playbook: draft.playbook } : {}),
        text: body,
        attachments: files,
        intent: null,
        target: null,
        targetLabel: null,
        references: [],
      }),
    );
  };
  const open = async (deliver: boolean) => {
    if (sending.current || disabled || (!text.trim() && !attachments.length)) return;
    if (deliver && !canSend) {
      if (blocked && profiles) {
        fail(t('model'));
        input.current
          ?.closest('[data-slot="empty-state"]')
          ?.querySelector<HTMLAnchorElement>('a[data-connect-model]')
          ?.focus();
      }
      return;
    }
    const origin = router.state.location.href;
    const current = () =>
      present.current &&
      router.state.location.href === origin &&
      !router.state.location.search.settings;
    sending.current = true;
    working('busy');
    fail(null);
    let cancel: (() => void) | undefined;
    try {
      creation.current ??= firstCreation(services, projectId, ts('new'));
      const request = creation.current;
      const result = await repository.createSession(request);
      const forget = () => {
        forgetFirstCreation(services, projectId, request.operationId);
        creation.current = null;
      };
      if (!result.ok) {
        if (result.error !== 'storage_unavailable') forget();
        throw new Error();
      }
      let session = result.session;
      if (session.revision !== 1 || session.entries.length || session.projectId !== projectId) {
        forget();
        if (current()) fail(t('hold'));
        return;
      }
      if (selected && current()) {
        working('savingModel');
        const saved = await repository.updateSession(session.sessionId, {
          choice: selected,
          expectedRevision: session.revision,
        });
        if (!saved.ok) throw new Error();
        session = saved.session;
      }
      if (!transferFirstDraft(services, session, draft)) {
        if (current()) fail(t('storage'));
        return;
      }
      forget();
      if (!current()) {
        projectsChanged();
        return;
      }
      working('opening');
      if (deliver && !command)
        cancel = beginFirstSend(router, session, {
          model: choice,
          playbook: playbook.current,
          profile,
          permission: level,
          text,
          attachments,
          folder: {
            bindingId: binding?.bindingId ?? null,
            git: binding?.isGit ?? false,
            missing: binding?.missing ?? false,
            setupRevision: binding?.setupRevision ?? null,
          },
        });
      await router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: session.sessionId },
      });
      if (router.state.location.pathname !== `/sessions/${session.sessionId}`) cancel?.();
      projectsChanged();
    } catch {
      cancel?.();
      if (current()) fail(t('failed'));
    } finally {
      sending.current = false;
      if (present.current) working(null);
    }
  };
  const problem =
    failure ??
    (tooLong ? t('over', { max: REQUEST_TEXT_MAX }) : permission.error ? t('permissions') : null);
  return (
    <div
      ref={attached}
      data-testid="project-request"
      className="mx-auto grid w-full min-w-0 max-w-2xl gap-3 text-left"
    >
      <div
        className="mb-2 text-balance text-center text-title text-foreground sm:text-display"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('heading')}
      </div>
      {playbook.dialog}
      <fieldset disabled={busy} className="min-w-0">
        <ComposerCard
          label={t('label')}
          placeholder={t('placeholder')}
          inputRef={input}
          text={text}
          onText={(next) => edit(next, attachments)}
          sendKey={sendKey}
          sendLabel={command ? t('check') : ts('send')}
          target={{
            badge: null,
            menu: null,
            meaning: command ? t('check') : ts('send'),
            sendDisabled: !canSend,
            send: (role) => {
              if (role === 'send') void open(true);
            },
          }}
          pending={busy}
          menus={null}
          above={
            <div className="px-3 pt-3 text-left [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:[overflow-wrap:anywhere]">
              {playbook.chip}
              <TextAttachmentPicker
                enabled
                disabled={busy}
                inputRef={picker}
                value={attachments}
                onChange={(next) => edit(text, next)}
                onLoading={read}
              />
            </div>
          }
          attach={
            <Menu>
              <Tooltip content={tc('attachmentActions')}>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-compact"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={tc('attachmentActions')}
                    />
                  }
                >
                  <Plus />
                </MenuTrigger>
              </Tooltip>
              <MenuPopup align="start">
                <MenuItem icon={Paperclip} onClick={() => picker.current?.click()}>
                  {tc('attachText')}
                </MenuItem>
                <MenuItem icon={BookOpen} onClick={playbook.open}>
                  {tp('title')}
                </MenuItem>
              </MenuPopup>
            </Menu>
          }
          beforeTarget={
            <Tooltip content={t('openHint')}>
              <Button
                size="icon-compact"
                variant="ghost"
                disabled={disabled || (!text.trim() && !attachments.length)}
                aria-label={t('open')}
                onClick={() => void open(false)}
              >
                <MessagesSquare aria-hidden="true" />
              </Button>
            </Tooltip>
          }
          settings={
            <>
              {profiles?.length ? (
                <AutoModelMenu
                  limitShortcut
                  value={choice}
                  profiles={profiles}
                  showReasoning
                  disabled={busy}
                  open={picking}
                  onOpenChange={pick}
                  onChange={choose}
                />
              ) : runMode === 'mock' ? (
                <span className="text-caption text-muted-foreground">{tc('modelPicker.demo')}</span>
              ) : null}
              {level ? (
                <Tooltip content={policy(`${level}Hint`)}>
                  <span className="inline-flex items-center gap-1 whitespace-nowrap px-1 text-caption text-muted-foreground">
                    <Shield className="size-3.5" aria-hidden="true" />
                    {policy(level)}
                  </span>
                </Tooltip>
              ) : null}
            </>
          }
        />
      </fieldset>
      {stage ? (
        <p role="status" className="text-center text-caption text-muted-foreground">
          {t(stage)}
        </p>
      ) : null}
      {problem ? (
        <div role="alert" className="text-center text-body text-destructive">
          {problem}
        </div>
      ) : null}
      {binding && !binding.missing ? (
        <div className="text-center text-caption text-muted-foreground">
          {t('solo')} · {t(binding.isGit ? 'worktree' : 'source')}
        </div>
      ) : null}
    </div>
  );
}

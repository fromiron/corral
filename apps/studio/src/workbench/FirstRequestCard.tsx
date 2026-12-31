import type { WorkspaceBindingView } from '@corral/client';
import type { TextAttachment } from '@corral/contracts';
import { REQUEST_TEXT_MAX, requestMode } from '@corral/core';
import {
  Button,
  cn,
  fontWeights,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  Tooltip,
  useSize,
} from '@corral/react/components';
import {
  ArrowRight,
  CircleCheck,
  CircleHelp,
  Inbox,
  MessagesSquare,
  Paperclip,
  Plus,
  Shield,
} from '@corral/react/icons';
import { Link, useRouter } from '@tanstack/react-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRemembered } from '../pages/Workbench.tsx';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { prepareSessionScreen } from '../sessionPageEntry.ts';
import { AutoModelMenu } from './AutoModelMenu.tsx';
import { useExternalAgents } from './automation.ts';
import { ComposerSurface } from './ComposerSurface.tsx';
import { FirstRequestSetup } from './FirstRequestSetup.tsx';
import {
  beginFirstSend,
  firstChoice,
  firstChoiceKey,
  firstCreation,
  firstDraftKey,
  forgetFirstChoice,
  forgetFirstCreation,
  transferFirstDraft,
} from './firstRequest.ts';
import { choiceUnread, modelReadProblem, NO_MODEL, useImplicitChoice } from './implicitChoice.ts';
import { ModelReadNotice } from './ModelReadNotice.tsx';
import { useFirstExternalChoice } from './meetingModels.tsx';
import {
  modelChoiceFor,
  modelNotReady,
  reasoningUnsupported,
  sessionRunMode,
} from './modelChoice.ts';
import { useSettingsNavigation } from './navigation.ts';
import { usePreferences } from './preferences.ts';
import { ComposerCard } from './session/composer/ComposerCard.tsx';
import { OutgoingBubble } from './session/OutgoingMessage.tsx';
import { parseComposerDraft, serializeComposerDraft } from './sessionDraft.ts';
import { TextAttachmentPicker } from './TextAttachments.tsx';
import { useModelProfiles } from './useModels.ts';
import { usePermissionSetting } from './usePermissionSetting.ts';

const FIRST_WORDS = [{ key: 'canDo', icon: CircleHelp }] as const;
const WORDS = [
  { key: 'today', icon: Inbox },
  { key: 'finished', icon: CircleCheck },
  ...FIRST_WORDS,
] as const;

export function FirstRequest({
  projectId,
  binding,
  focus,
  assistant,
}: {
  projectId: string;
  binding: WorkspaceBindingView | null | undefined;
  focus: boolean;
  assistant?: { first: boolean };
}) {
  const services = useServices();
  const router = useRouter();
  const t = useTranslations('FirstRequest');
  const td = useTranslations('Desktop');
  const size = useSize();
  const ta = useTranslations('Assistant');
  const navigation = useSettingsNavigation();
  const tc = useTranslations('Composer');
  const ts = useTranslations('Sessions');
  const policy = useTranslations('Composer.permissionMode');
  const { sendKey, newAdvisor } = usePreferences();
  const profileRead = useModelProfiles(true);
  const profiles = profileRead === 'failed' ? null : profileRead;
  const implicit = useImplicitChoice(Boolean(assistant));
  const { repository, mode, live } = services;
  const [raw, remember] = useRemembered<string | null>(firstDraftKey(services, projectId), null);
  const draft = useMemo(() => parseComposerDraft(typeof raw === 'string' ? raw : null), [raw]);
  const { text, attachments = [] } = draft;
  const [picked, choose] = useRemembered<unknown>(firstChoiceKey(services, projectId), null);
  const selected = useMemo(() => firstChoice(picked), [picked]);
  const [asked, ask] = useState(false);
  const [picking, pick] = useState(false);
  const [reading, read] = useState(false);
  const [stage, working] = useState<'busy' | 'savingModel' | 'opening' | null>(null);
  const [delivering, setDelivering] = useState(false);
  const busy = stage !== null;
  const outgoing = delivering && stage;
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
  const managed = !profiles || profiles.some((entry) => entry.available);
  const needsModel =
    !assistant &&
    runMode === 'live' &&
    !managed &&
    !(selected ?? implicit.choice)?.externalAgent &&
    (selected !== null || implicit.state === 'ready');
  const external = useExternalAgents(needsModel);
  const agents = mode === 'server' ? (external.value?.agents ?? []) : [];
  const spare = useFirstExternalChoice(assistant && !managed ? agents : []);
  const chosen = selected ?? implicit.choice ?? (implicit.state === 'ready' ? spare : null);
  const reads = { live: runMode === 'live', explicit: selected, implicit, profileRead };
  const unread = choiceUnread(reads);
  const readProblem = modelReadProblem(reads);
  const advisor =
    !assistant &&
    newAdvisor &&
    profiles?.some((p) => p.profileId === newAdvisor.modelProfile && p.available)
      ? newAdvisor
      : null;
  const choice = modelChoiceFor(chosen, profiles);
  const profile = profiles?.find((p) => p.profileId === choice.modelProfile);
  const notReady = modelNotReady(choice, profiles, runMode);
  const reasoning = !notReady && reasoningUnsupported(choice, profiles, runMode);
  const advisorReasoningBlocked = !!advisor && reasoningUnsupported(advisor, profiles, runMode);
  const blocked = notReady || reasoning || advisorReasoningBlocked;
  const unconnected =
    Boolean(assistant) && runMode === 'live' && !managed && !chosen?.externalAgent;
  const command = text.trimStart().startsWith('/') && !requestMode(text);
  const tooLong = text.length > REQUEST_TEXT_MAX;
  const disabled = busy || reading;
  const canSend =
    !disabled &&
    text.trim().length > 0 &&
    !tooLong &&
    !blocked &&
    !unread &&
    (selected !== null || implicit.state !== 'loading') &&
    binding !== undefined &&
    !!level;
  const [focusOnArrival] = useState(focus);
  const attached = useCallback(
    (node: HTMLDivElement | null) => {
      present.current = node !== null;
      if (node && focusOnArrival && document.activeElement === document.body)
        input.current?.focus({ preventScroll: true });
    },
    [focusOnArrival],
  );
  const edit = (body: string, files: TextAttachment[]) => {
    if (sending.current) return;
    prepareSessionScreen();
    fail(null);
    remember(
      serializeComposerDraft({
        text: body,
        attachments: files,
        references: [],
      }),
    );
  };
  const open = async (deliver: boolean) => {
    if (sending.current || disabled || (!text.trim() && !attachments.length)) return;
    if (deliver && !canSend) {
      if (notReady && profiles) {
        ask(true);
        input.current
          ?.closest('[data-slot="empty-state"], [data-testid="project-request"]')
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
    setDelivering(deliver && !command);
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
      if (chosen || advisor) {
        if (present.current) working('savingModel');
        const saved = await repository.updateSession(session.sessionId, {
          ...(chosen ? { choice: chosen } : {}),
          ...(advisor ? { advisor } : {}),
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
      if (selected) forgetFirstChoice(services, projectId, selected);
      if (!current()) {
        projectsChanged();
        return;
      }
      working('opening');
      if (deliver && !command)
        cancel = beginFirstSend(router, session, {
          model: choice,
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
    (tooLong
      ? t('over', { max: REQUEST_TEXT_MAX })
      : permission.error
        ? t('permissions')
        : reasoning
          ? tc('reasoningUnsupportedHint')
          : notReady && profiles && chosen && managed
            ? ts('modelNotReady', { model: profile?.label ?? choice.modelProfile })
            : notReady && profiles && asked
              ? t('model')
              : null);
  const said = (
    <>
      {stage && !outgoing ? (
        <p role="status" className="text-center text-caption text-muted-foreground">
          {t(stage)}
        </p>
      ) : null}
      {problem ? (
        <div role="alert" className="text-center text-body text-destructive">
          {problem}
        </div>
      ) : null}
    </>
  );
  return (
    <div
      ref={attached}
      data-testid="project-request"
      className="mx-auto grid w-full min-w-0 max-w-2xl gap-3 text-left"
    >
      {outgoing ? (
        <OutgoingBubble
          message={{ kind: 'next', text: text.trim(), attachments }}
          label={t(outgoing)}
        />
      ) : assistant ? null : (
        <h3
          className={cn(size.type.display, 'mb-2 text-balance text-center text-foreground')}
          style={{ fontVariationSettings: fontWeights.bold }}
        >
          {td('homeTitle')}
        </h3>
      )}
      <fieldset disabled={busy} className="min-w-0">
        <ComposerCard
          label={assistant ? ta('label') : t('label')}
          placeholder={assistant ? ta(assistant.first ? 'askFirst' : 'ask') : t('placeholder')}
          inputRef={input}
          text={outgoing ? '' : text}
          onText={(next) => edit(next, attachments)}
          sendKey={sendKey}
          sendLabel={command ? t('check') : ts('send')}
          target={{
            badge: null,
            menu: unconnected ? (
              <Button
                size="compact"
                render={<Link data-connect-model="" {...navigation.link('models')} />}
              >
                {ta('connect')}
                <ArrowRight aria-hidden />
              </Button>
            ) : null,
            hideSend: unconnected,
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
              <Tooltip content={tc('attachmentActions')} side="left">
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
              </MenuPopup>
            </Menu>
          }
          beforeTarget={
            assistant ? null : (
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
            )
          }
          settings={
            <>
              {unconnected ? null : profiles?.length || agents.length || chosen ? (
                <AutoModelMenu
                  limitShortcut
                  readOnly={Boolean(assistant)}
                  showEnvironmentCredential={!assistant}
                  value={unread ? NO_MODEL : choice}
                  profiles={profiles ?? []}
                  agents={agents}
                  simulation={runMode === 'mock' && !chosen ? 'server' : null}
                  {...(unread
                    ? { missingName: ts('autoModel') }
                    : !chosen && !profile
                      ? { missingName: tc('modelPicker.unavailable') }
                      : {})}
                  showReasoning={!unread && (!!profile || !!choice.externalAgent)}
                  disabled={busy}
                  open={picking}
                  onOpenChange={pick}
                  onChange={(next) => {
                    fail(null);
                    choose(next);
                  }}
                />
              ) : runMode === 'mock' ? (
                <span className="text-caption text-muted-foreground">{tc('modelPicker.demo')}</span>
              ) : null}
              {level && !assistant ? (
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
      {advisorReasoningBlocked ? (
        <ComposerSurface.Notice
          role="alert"
          status="warning"
          contrast="high"
          title={tc('advisor.reasoningUnsupported')}
        >
          <Button render={<Link {...navigation.link('models')} />}>{tc('models.settings')}</Button>
        </ComposerSurface.Notice>
      ) : null}
      {readProblem && readProblem !== 'assistant' ? (
        <ModelReadNotice
          problem={readProblem}
          implicit={implicit}
          onRead={() => input.current?.focus()}
        />
      ) : null}
      {assistant ? (
        <div className="flex min-h-8 flex-wrap items-center justify-center gap-1">
          {problem || stage || text.trim() ? null : (
            <>
              {(assistant.first ? FIRST_WORDS : WORDS).map(({ key, icon: Icon }) => (
                <Button
                  key={key}
                  variant="ghost"
                  size="compact"
                  className="text-muted-foreground"
                  disabled={busy}
                  onClick={() => {
                    edit(ta(`suggest.${key}`), attachments);
                    input.current?.focus();
                  }}
                >
                  <Icon aria-hidden />
                  {ta(`suggest.${key}`)}
                </Button>
              ))}
              {unconnected ? (
                <Button
                  variant="ghost"
                  size="compact"
                  className="text-muted-foreground"
                  onClick={() => window.location.assign('/demo')}
                >
                  {ta('demo')}
                  <ArrowRight aria-hidden />
                </Button>
              ) : null}
            </>
          )}
          {said}
        </div>
      ) : (
        said
      )}
      {!assistant && !busy ? (
        <FirstRequestSetup
          projectId={projectId}
          binding={binding}
          needsModel={needsModel}
          presets={external.state === 'ready' ? external.value.presets : []}
          agents={agents}
          input={input}
          onChoose={(next) => {
            fail(null);
            choose(next);
          }}
        />
      ) : null}
      {binding && !binding.missing ? (
        <div className="text-center text-caption text-muted-foreground">
          {t('solo')} · {t(binding.isGit ? 'worktree' : 'source')}
        </div>
      ) : null}
    </div>
  );
}

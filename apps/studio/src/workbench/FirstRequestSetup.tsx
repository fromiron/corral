import { ApiError, type WorkspaceBindingView } from '@corral/client';
import type { ExternalAgentList, ModelChoice } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ModelSelect,
} from '@corral/react/components';
import { Brain, ChevronDown, FolderOpen, Terminal } from '@corral/react/icons';
import { Link, useRouter } from '@tanstack/react-router';
import { type FormEvent, type ReactNode, type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { EXAMPLE_FOLDER_PATH } from '../demo/examples.ts';
import { desktop } from '../desktop.tsx';
import { AgentRegisterFace } from '../pages/models/ModelSettingsPage.tsx';
import { useServices } from '../services.tsx';
import { touchTarget } from './CheckPreparation.tsx';
import { useExternalModelOptions } from './externalModelOptions.ts';
import { useFolderRefusal } from './folderRefusal.ts';
import { useSettingsNavigation } from './navigation.ts';
import { useSettingsTask } from './SettingsLifecycle.tsx';
import { readExternalAgentsAgain, readWorkspaceAgain } from './workspaceEvents.ts';

type Preset = ExternalAgentList['presets'][number];
type Action = { target: 'folder' | Preset; opener: HTMLElement | null; href: string };
const chip = {
  size: 'row-compact',
  variant: 'tertiary',
  className: `max-w-full justify-center rounded-full px-3 wrap-anywhere ${touchTarget}`,
} as const;

export function FirstRequestSetup({
  projectId,
  binding,
  needsModel,
  presets,
  agents,
  input,
  onChoose,
}: {
  projectId: string;
  binding: WorkspaceBindingView | null | undefined;
  needsModel: boolean;
  presets: Preset[];
  agents: ExternalAgentList['agents'];
  input: RefObject<HTMLTextAreaElement | null>;
  onChoose: (choice: ModelChoice) => void;
}) {
  const t = useTranslations('FirstRequest');
  const tf = useTranslations('Files');
  const ts = useTranslations('Sessions');
  const { workspaces, automation } = useServices();
  const router = useRouter();
  const navigation = useSettingsNavigation();
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const after = useRef<HTMLElement | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const needsFolder = workspaces && (binding === null || binding?.missing);
  const detected = needsModel && automation ? presets.filter((item) => item.onPath) : [];
  const open = (target: Action['target'], opener: HTMLElement | null) => {
    after.current = null;
    setAction({ target, opener, href: router.state.location.href });
  };
  const finish = (next: string) => {
    after.current = row.current?.querySelector<HTMLElement>(next) ?? input.current;
    setAction(null);
  };
  if (action && navigation.overlay) setAction(null);
  if (!needsFolder && !needsModel && !action) return null;
  const connect = (
    <Button
      {...chip}
      render={
        <Link
          data-connect-model=""
          data-first-connection=""
          {...navigation.link('models', projectId, 'row:models:connections', 'first-request')}
        />
      }
    >
      <Brain aria-hidden />
      {t('connect')}
    </Button>
  );
  return (
    <div
      ref={row}
      data-first-setup=""
      className="flex min-w-0 flex-wrap items-center justify-center gap-2"
    >
      {needsFolder ? (
        binding?.missing ? (
          <Button
            {...chip}
            data-first-folder=""
            render={<Link {...navigation.link('project', projectId, 'row:folder')} />}
          >
            <FolderOpen aria-hidden />
            {ts('checkFolder')}
          </Button>
        ) : (
          <Button
            {...chip}
            data-first-folder=""
            onClick={(event) => open('folder', event.currentTarget)}
          >
            <FolderOpen aria-hidden />
            {tf('link')}
          </Button>
        )
      ) : null}
      {detected.slice(0, 2).map((item) => (
        <Button
          key={item.preset}
          {...chip}
          data-first-agent=""
          onClick={(event) => open(item, event.currentTarget)}
        >
          <Terminal aria-hidden />
          {t('useAgent', { name: item.name })}
        </Button>
      ))}
      {detected.length > 2 ? (
        <Menu>
          <MenuTrigger ref={more} render={<Button {...chip} />}>
            {t('more')}
            <ChevronDown aria-hidden />
          </MenuTrigger>
          <MenuPopup>
            {detected.slice(2).map((item) => (
              <MenuItem key={item.preset} icon={Terminal} onClick={() => open(item, more.current)}>
                {t('useAgent', { name: item.name })}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
      {needsModel ? connect : null}
      {action && !navigation.overlay ? (
        <Dialog open onOpenChange={(next) => !next && setAction(null)}>
          <DialogContent
            finalFocus={() => {
              if (router.state.location.href !== action.href) return false;
              if (after.current?.isConnected) return after.current;
              if (action.opener?.isConnected) return action.opener;
              return (
                row.current?.querySelector<HTMLElement>('button:enabled, a') ??
                input.current ??
                false
              );
            }}
          >
            {action.target === 'folder' ? (
              <LinkFolder
                projectId={projectId}
                onClose={() => setAction(null)}
                onLinked={() => finish('[data-first-agent], [data-connect-model]')}
              />
            ) : (
              <UseAgent
                preset={action.target}
                agents={agents}
                connect={connect}
                onClose={() => setAction(null)}
                onChoose={(choice) => {
                  if (router.state.location.href !== action.href) return;
                  onChoose(choice);
                  finish('[data-first-folder]');
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function LinkFolder({
  projectId,
  onClose,
  onLinked,
}: {
  projectId: string;
  onClose: () => void;
  onLinked: () => void;
}) {
  const t = useTranslations('Files');
  const tp = useTranslations('Projects');
  const first = useTranslations('FirstRequest');
  const { workspaces, mode } = useServices();
  const demo = mode === 'browser';
  const refusal = useFolderRefusal();
  const run = useSettingsTask(`work-folder:${projectId}`);
  const [path, setPath] = useState('');
  const folder = demo ? EXAMPLE_FOLDER_PATH : path.trim();
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [linking, setLinking] = useState(false);
  const pending = useRef(false);
  const change = (value: string) => {
    setPath(value);
    setError(null);
  };
  const pick = async () => {
    if (demo || !desktop || pending.current) return;
    pending.current = true;
    setPicking(true);
    setError(null);
    try {
      const chosen = await desktop.pickFolder();
      if (chosen) change(chosen);
    } catch {
      setError(first('pickFailed'));
    } finally {
      pending.current = false;
      setPicking(false);
    }
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!workspaces || pending.current || !folder) return;
    const form = event.currentTarget;
    pending.current = true;
    setLinking(true);
    setError(null);
    try {
      await run(() => workspaces.bind(projectId, folder));
      readWorkspaceAgain();
      if (form.isConnected) onLinked();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'REVISION_CONFLICT') readWorkspaceAgain();
      setError(refusal(failure));
    } finally {
      pending.current = false;
      setLinking(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)}>
      <DialogHeader>
        <DialogTitle className="pr-6 wrap-anywhere">{t('folderHeading')}</DialogTitle>
        <DialogDescription>
          {demo ? t('demoFolder', { folder }) : t('linkObservesOnly')}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="grid min-w-0 gap-3">
        {!demo && desktop ? (
          <Button
            type="button"
            variant="tertiary"
            className={`justify-self-start ${touchTarget}`}
            disabled={linking}
            loading={picking}
            onClick={() => void pick()}
          >
            {t('chooseFolder')}
          </Button>
        ) : null}
        {!demo ? (
          <Input
            aria-label={t('pathLabel')}
            placeholder={t('pathLabel')}
            value={path}
            onChange={(event) => change(event.target.value)}
            disabled={picking || linking}
            spellCheck={false}
            className="w-full min-w-0 font-mono"
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-body text-destructive wrap-anywhere">
            {error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter className="flex-wrap">
        <Button
          type="button"
          className={touchTarget}
          variant="tertiary"
          disabled={linking}
          onClick={onClose}
        >
          {tp('cancel')}
        </Button>
        <Button
          type="submit"
          className={touchTarget}
          disabled={picking || !folder}
          loading={linking}
        >
          {demo ? t('linkExample') : t('link')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function UseAgent({
  preset,
  agents,
  connect,
  onClose,
  onChoose,
}: {
  preset: Preset;
  agents: ExternalAgentList['agents'];
  connect: ReactNode;
  onClose: () => void;
  onChoose: (choice: ModelChoice) => void;
}) {
  const { automation } = useServices();
  const t = useTranslations('FirstRequest');
  const te = useTranslations('ExternalAgents');
  const tp = useTranslations('Projects');
  const ts = useTranslations('Sessions');
  const run = useSettingsTask('external-agents');
  const panel = useRef<HTMLDivElement>(null);
  const existing = agents.filter((agent) => agent.preset === preset.preset);
  const { options } = useExternalModelOptions(existing);
  const cancel = (
    <Button type="button" className={touchTarget} variant="tertiary" onClick={onClose}>
      {tp('cancel')}
    </Button>
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 wrap-anywhere">
          {t('useAgent', { name: preset.name })}
        </DialogTitle>
      </DialogHeader>
      <DialogPanel ref={panel}>
        {existing.length ? (
          <div className="grid min-w-0 gap-3">
            <p className="text-caption text-muted-foreground">
              {te('hostPolicy')} {te('scope')}
            </p>
            {options.some(({ option }) => !option.disabled) ? (
              <ModelSelect
                label={ts('autoModel')}
                placeholder={ts('autoModel')}
                value=""
                options={options.map(({ option }) => option)}
                onValueChange={(id) => {
                  const entry = options.find(({ option }) => option.id === id && !option.disabled);
                  if (entry)
                    onChoose({ modelProfile: entry.choice.agentId, externalAgent: entry.choice });
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body">{te('unavailable')}</span>
                {connect}
              </div>
            )}
            <div className="justify-self-end">{cancel}</div>
          </div>
        ) : (
          <AgentRegisterFace
            preset={preset.preset}
            presets={[preset]}
            back={cancel}
            onTyped={() => {}}
            submitLabel={t('addAndUse')}
            onRegister={async (request) => {
              if (!automation) return;
              try {
                const { agentId } = await run(() => automation.registerExternalAgent(request));
                if (panel.current) onChoose({ modelProfile: agentId, externalAgent: { agentId } });
              } catch {
                throw new Error(t('agentFailed'));
              } finally {
                readExternalAgentsAgain();
              }
            }}
          />
        )}
      </DialogPanel>
    </>
  );
}

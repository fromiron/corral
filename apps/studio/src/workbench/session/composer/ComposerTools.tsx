import type { ModelChoice } from '@corral/contracts';
import type { SessionIntent } from '@corral/core';

import {
  Button,
  formatClock,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
  ModelPicker,
  Select,
  Tooltip,
} from '@corral/react/components';
import { Archive, AtSign, BookOpen, FolderOpen, Plus } from '@corral/react/icons';
import type { ComponentProps } from 'react';
import { useTranslations } from 'use-intl';
import { stashKeyLabel } from '../../../shortcuts.ts';
import { AutoModelMenu } from '../../AutoModelMenu.tsx';
import { useExternalAgents } from '../../automation.ts';
import type { ConversationPermission } from '../../conversationPermission.ts';
import { GitBranchPicker } from '../../GitBranchPicker.tsx';
import { PermissionChip } from '../../PermissionModePicker.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { FolderAccessNotice, type FolderState } from '../../WorkFolderNotice.tsx';

/** Puts an `@` at the caret, which opens the reference list. */
export function insertMentionTrigger(
  box: HTMLTextAreaElement | null,
  text: string,
  write: (value: string) => void,
) {
  const at = box?.selectionStart ?? text.length;
  const before = text.slice(0, at);
  const head = `${before}${before && !/\s$/.test(before) ? ' ' : ''}@`;
  write(`${head}${text.slice(at)}`);
  requestAnimationFrame(() => {
    box?.focus();
    box?.setSelectionRange(head.length, head.length);
  });
}

/** The "+" menu: a reference, images, text files and project materials. */
export function AttachMenu({
  onAddReference,
  onPlaybook,
  onRequestTools,
  playbookDisabled,
  serverMode,
  imagesDisabled,
  textDisabled,
  onAttachImages,
  onAttachText,
  onPasteInline,
  onAttachMaterials,
  onStash,
  stashDisabled = true,
}: {
  onAddReference: () => void;
  onPlaybook: () => void;
  onRequestTools?: (() => void) | undefined;
  playbookDisabled: boolean;
  serverMode: boolean;
  imagesDisabled: boolean;
  textDisabled: boolean;
  onAttachImages: () => void;
  onAttachText: () => void;
  onPasteInline?: () => void;
  onAttachMaterials: () => void;
  onStash?: () => void;
  stashDisabled?: boolean;
}) {
  const tc = useTranslations('Composer');
  const tp = useTranslations('Playbooks');
  const tools = useTranslations('RequestTools');
  const materialMessages = useTranslations('Materials');
  return (
    <Menu>
      <Tooltip content={tc('attachmentActions')}>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label={tc('attachmentActions')}
              // Icon buttons on the tool line keep their square; a long name gives way instead.
              className="shrink-0"
            />
          }
        >
          <Plus />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup align="start">
        <MenuItem icon={AtSign} onClick={onAddReference}>
          {tc('addReference')}
        </MenuItem>
        <MenuItem icon={BookOpen} disabled={playbookDisabled} onClick={onPlaybook}>
          {tp('title')}
          <MenuShortcut>/playbook</MenuShortcut>
        </MenuItem>
        {onRequestTools ? (
          <MenuItem disabled={playbookDisabled} onClick={onRequestTools}>
            {tools('title')}
          </MenuItem>
        ) : null}
        <MenuSeparator />
        {serverMode ? (
          <MenuItem disabled={imagesDisabled} onClick={onAttachImages}>
            {tc('attachImages')}
          </MenuItem>
        ) : null}
        <MenuItem disabled={textDisabled} onClick={onAttachText}>
          {tc('attachText')}
        </MenuItem>
        {onPasteInline ? (
          <MenuItem onClick={onPasteInline}>{tc('paste.inlineAction')}</MenuItem>
        ) : null}
        {serverMode ? (
          <MenuItem disabled={textDisabled} onClick={onAttachMaterials}>
            {materialMessages('attachPlaceholder')}
          </MenuItem>
        ) : null}
        {onStash ? (
          <>
            <MenuSeparator />
            <MenuItem
              icon={Archive}
              label={tc('stash.save')}
              disabled={stashDisabled}
              onClick={onStash}
            >
              <span className="flex w-full items-center gap-6">
                {tc('stash.save')}
                <MenuShortcut>{stashKeyLabel()}</MenuShortcut>
              </span>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export type WorkPlace = 'worktree' | 'direct';

export function WorkPlaceChoice({
  value,
  git,
  setup,
  disabled,
  onChange,
}: {
  value: WorkPlace;
  git: boolean;
  setup: FolderState['setup'];
  disabled: boolean;
  onChange: (value: WorkPlace) => void;
}) {
  const tc = useTranslations('Composer');
  const setupNote = !setup
    ? null
    : setup.lastMs === null
      ? tc('workPlace.setup')
      : `${tc('workPlace.setup')} · ${tc('workPlace.lastTime', { duration: formatClock(setup.lastMs) })}`;
  return (
    <Select
      variant="chip"
      label={tc('workPlace.label')}
      value={git ? value : 'direct'}
      disabled={disabled}
      onValueChange={onChange}
      options={[
        {
          value: 'worktree',
          label: tc('workPlace.worktree'),
          disabled: !git,
          hint: git ? (
            <>
              <span className="block">{tc('workPlace.worktreeHint')}</span>
              {setupNote ? <span className="block">{setupNote}</span> : null}
            </>
          ) : (
            tc('workPlace.needsRepo')
          ),
        },
        { value: 'direct', label: tc('workPlace.direct'), hint: tc('workPlace.directHint') },
      ]}
    />
  );
}

/** Whether the agent can work with files, or the entry to set up a work folder. */
export function WorkFolderEntry({
  folder,
  place,
  placeDisabled,
  baseChoice,
  onPlace,
  onAction,
  onWorkFolder,
}: {
  folder: FolderState;
  place: WorkPlace;
  placeDisabled: boolean;
  baseChoice?: { projectId: string; ref: string; onChange(ref: string): void } | undefined;
  onPlace: (value: WorkPlace) => void;
  onAction: (() => void) | undefined;
  onWorkFolder: (() => void) | undefined;
}) {
  const td = useTranslations('Desktop');
  if (folder.access === 'direct')
    return (
      <>
        <WorkPlaceChoice
          value={place}
          git={folder.git}
          setup={folder.setup}
          disabled={placeDisabled}
          onChange={onPlace}
        />
        {folder.git && place === 'worktree' && baseChoice ? (
          <GitBranchPicker
            key={baseChoice.projectId}
            scope={{ kind: 'project', id: baseChoice.projectId }}
            value={baseChoice.ref}
            onChange={baseChoice.onChange}
            original
            disabled={placeDisabled}
          />
        ) : null}
      </>
    );
  if (folder.access !== 'unknown')
    return <FolderAccessNotice access={folder.access} onAction={onAction} />;
  if (!onWorkFolder) return null;
  return (
    <Tooltip content={td('workFolder')}>
      <Button
        variant="ghost"
        size="icon-compact"
        aria-label={td('workFolder')}
        onClick={onWorkFolder}
        className="shrink-0"
      >
        <FolderOpen />
      </Button>
    </Tooltip>
  );
}

function ExternalAgentModelMenu(props: ComponentProps<typeof AutoModelMenu>) {
  const agents = useExternalAgents().value?.agents;
  return <AutoModelMenu {...props} {...(agents ? { agents } : {})} />;
}

/** The request's settings: the model chip and the permission mode. */
export function RequestTools({
  intent,
  browserMode,
  externalAgents,
  choice,
  profiles,
  busy,
  modelOpen,
  onModelOpenChange,
  onChoiceChange,
  permission,
  grantCount,
  onPermissionOpen,
  onOpenGrants,
  projectId,
  harnesses,
}: {
  intent: SessionIntent;
  browserMode: boolean;
  externalAgents: boolean;
  choice: ModelChoice;
  profiles: ProfileInfo[] | null;
  busy: boolean;
  modelOpen: boolean;
  onModelOpenChange: (open: boolean) => void;
  onChoiceChange: (value: ModelChoice) => void;
  projectId: string;
  harnesses: import('@corral/client').HarnessApi | null;
  permission: ConversationPermission;
  grantCount: number;
  onPermissionOpen: () => void;
  onOpenGrants?: (from: HTMLElement | null) => void;
}) {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Composer');
  const ModelMenu = externalAgents ? ExternalAgentModelMenu : AutoModelMenu;
  return (
    <>
      {(intent === 'next' || intent === 'queue') && (profiles || browserMode) ? (
        profiles ? (
          <ModelMenu
            limitShortcut
            value={choice}
            profiles={profiles}
            showReasoning={intent === 'next' || intent === 'queue'}
            disabled={busy}
            open={modelOpen}
            onOpenChange={onModelOpenChange}
            onChange={onChoiceChange}
          />
        ) : (
          <ModelPicker
            models={[]}
            value=""
            placeholder={tc('modelPicker.demo')}
            reasoning={null}
            disabled={busy}
            open={modelOpen}
            onOpenChange={onModelOpenChange}
            side="top"
            align="end"
            labels={{
              model: t('autoModel'),
              settings: tc('modelPicker.settings'),
              trigger: (name) => (name ? t('autoModelNamed', { name }) : t('autoModel')),
              empty: tc('modelPicker.demoEmpty'),
            }}
          />
        )
      ) : null}
      {intent === 'next' || intent === 'queue' ? (
        <PermissionChip
          permission={permission}
          grantCount={grantCount}
          onOpen={onPermissionOpen}
          {...(onOpenGrants ? { onOpenGrants } : {})}
          projectId={projectId}
          harnesses={harnesses}
          disabled={busy}
        />
      ) : null}
    </>
  );
}

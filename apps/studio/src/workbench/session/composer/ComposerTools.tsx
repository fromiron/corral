import type { AutoModelChoice } from '@corral/contracts';
import type { CorralSummary, SessionIntent } from '@corral/core';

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
  TermTooltip,
  Tooltip,
} from '@corral/react/components';
import { Archive, AtSign, FolderOpen, Plus, Users } from '@corral/react/icons';
import { useNavigate, useRouter } from '@tanstack/react-router';
import type { ComponentProps } from 'react';
import { useTranslations } from 'use-intl';
import { stashKeyLabel } from '../../../shortcuts.ts';
import { AutoModelMenu } from '../../AutoModelMenu.tsx';
import { useExternalAgents } from '../../automation.ts';
import { FOLD_CHIP, FOLD_MARK } from '../../chipFold.ts';
import type { ConversationPermission } from '../../conversationPermission.ts';
import { GitBranchPicker } from '../../GitBranchPicker.tsx';
import { PermissionChip } from '../../PermissionModePicker.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { FolderAccessNotice, type FolderState } from '../../WorkFolderNotice.tsx';

/** The kit home's start suggestions: a saved team picks the team chip, never a prompt. */
export function StartSuggestions({
  corrals,
  disabled,
  onTeam,
}: {
  corrals: CorralSummary[];
  disabled: boolean;
  onTeam: (corralId: string) => void;
}) {
  const t = useTranslations('Sessions');
  return (
    <ul aria-label={t('startSuggestions')} className="mt-4 flex flex-wrap justify-center gap-2">
      {corrals.slice(0, 4).map((corral) => (
        <li key={corral.corralId}>
          <Button variant="tertiary" disabled={disabled} onClick={() => onTeam(corral.corralId)}>
            {t('startWithTeam', { team: corral.name })}
          </Button>
        </li>
      ))}
    </ul>
  );
}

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

/** No team, the automatic team, or a saved Corral; "manage" opens the library. */
export function TeamChoice({
  projectId,
  team,
  teamMode,
  corrals,
  isAuto,
  policyChosen,
  disabled,
  open,
  onOpenChange,
  onTeamMode,
  onTeam,
}: {
  projectId: string;
  team: CorralSummary | null;
  teamMode: 'none' | 'auto';
  corrals: CorralSummary[];
  isAuto: boolean;
  policyChosen: boolean;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTeamMode: (mode: 'none' | 'auto') => void;
  onTeam: (corralId: string) => void;
}) {
  const tc = useTranslations('Composer');
  const router = useRouter();
  const navigate = useNavigate();
  const folds = policyChosen && !team && teamMode === 'none';
  return (
    // A saved team's name shares the tool line's squeeze with the model chip and ends in an
    // ellipsis: the kit Select's field wrapper (its direct child) may shrink with it. The short
    // choices (none, automatic) keep their size.
    <span className={team ? 'flex min-w-0 *:min-w-0' : 'flex'}>
      <Select
        variant="chip"
        label={tc('teamLabel')}
        value={team ? `corral:${team.corralId}` : teamMode}
        disabled={disabled}
        open={open}
        onOpenChange={onOpenChange}
        {...(folds
          ? {
              icon: (
                <Users
                  data-team-mark=""
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className={FOLD_MARK}
                />
              ),
              className: FOLD_CHIP,
            }
          : {})}
        // The choice explains Crew in its tooltip (glossary.md); its open menu speaks for itself.
        // A saved team's whole name is the tooltip's state, beside the term (a cut name stays
        // readable); the chip's own name stays.
        trigger={(control) => (
          <TermTooltip
            term="corral"
            closed={open}
            {...(team ? { state: team.name } : folds ? { state: tc('teamNone') } : {})}
          >
            {control}
          </TermTooltip>
        )}
        onValueChange={(value) => {
          const choice = String(value);
          if (choice === 'manage')
            void navigate({
              to: '/library/teams',
              search: {
                project: projectId,
                returnTo: router.state.location.href,
              },
            });
          else if (choice.startsWith('corral:')) onTeam(choice.slice(7));
          else {
            onTeamMode(choice === 'auto' ? 'auto' : 'none');
            if (!isAuto) onTeam('');
          }
        }}
        options={[
          { value: 'none', label: tc('teamNone'), hint: tc('teamNoneHint') },
          {
            value: 'auto',
            label: tc('teamAuto'),
            hint: tc('teamAutoHint'),
          },
          // Each saved team names its revision, so the selected one says which it runs.
          ...corrals.map((corral, index) => ({
            value: `corral:${corral.corralId}`,
            label: corral.name,
            hint: `r${corral.definitionRevision} · ${tc('teamCorralHint')}`,
            separatorBefore: index === 0,
          })),
          { value: 'manage', label: tc('manageCorrals'), separatorBefore: true },
        ]}
      />
    </span>
  );
}

export function TeamUse({
  value,
  disabled,
  onChange,
}: {
  value: 'roles' | 'flow';
  disabled: boolean;
  onChange: (value: 'roles' | 'flow') => void;
}) {
  const tc = useTranslations('Composer');
  return (
    <Select
      variant="chip"
      label={tc('teamUseLabel')}
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next === 'flow' ? 'flow' : 'roles')}
      options={[
        { value: 'roles', label: tc('teamUseRoles'), hint: tc('teamUseRolesHint') },
        { value: 'flow', label: tc('teamUseFlow'), hint: tc('teamUseFlowHint') },
      ]}
    />
  );
}

function ExternalAgentModelMenu(props: ComponentProps<typeof AutoModelMenu>) {
  const agents = useExternalAgents().value?.agents;
  return <AutoModelMenu {...props} {...(agents ? { agents } : {})} />;
}

/** The request's settings: the model chip and the permission mode. */
export function RequestTools({
  intent,
  showModel,
  browserMode,
  externalAgents,
  autoChoice,
  profiles,
  busy,
  modelOpen,
  onModelOpenChange,
  onAutoChange,
  permission,
  grantCount,
  onPermissionOpen,
  onOpenGrants,
  projectId,
  harnesses,
}: {
  intent: SessionIntent;
  /** The session runs auto or with a saved team. */
  showModel: boolean;
  browserMode: boolean;
  externalAgents: boolean;
  autoChoice: AutoModelChoice;
  profiles: ProfileInfo[] | null;
  busy: boolean;
  modelOpen: boolean;
  onModelOpenChange: (open: boolean) => void;
  onAutoChange: (value: AutoModelChoice) => void;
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
      {showModel && (intent === 'next' || intent === 'queue') && (profiles || browserMode) ? (
        profiles ? (
          <ModelMenu
            value={autoChoice}
            profiles={profiles}
            showReasoning={intent === 'next' || intent === 'queue'}
            disabled={busy}
            open={modelOpen}
            onOpenChange={onModelOpenChange}
            onChange={onAutoChange}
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

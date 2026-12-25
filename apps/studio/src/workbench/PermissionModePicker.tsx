import type { HarnessApi } from '@corral/client';
import type { PermissionMode } from '@corral/contracts';
import { Select, Tooltip } from '@corral/react/components';
import { Shield } from '@corral/react/icons';
import { cloneElement, type ReactElement, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { FOLD_CHIP, FOLD_CHIP_EARLY, FOLD_MARK, FOLD_MARK_EARLY } from './chipFold.ts';
import type { ConversationPermission } from './conversationPermission.ts';

const MODES = ['legacy', 'ask', 'accept_edits', 'accept_checks', 'auto'] as const;

export async function hasUsableCheck(harnesses: HarnessApi, projectId: string) {
  const config = await harnesses.projectTools(projectId);
  if (config?.previewServices?.length) return true;
  for (const check of config?.checks ?? [])
    if ((await harnesses.inspectProjectTool(projectId, 'check', check.id)).trustedAt) return true;
  return false;
}

function useModeOptions(projectId: string | undefined, harnesses: HarnessApi | null | undefined) {
  const t = useTranslations('Composer.permissionMode');
  const [emptyProject, setEmptyProject] = useState<string | null>(null);
  const generation = useRef(0);
  const inspect = async (open: boolean) => {
    const request = ++generation.current;
    if (!open || !projectId) return;
    setEmptyProject(null);
    try {
      if (harnesses && (await hasUsableCheck(harnesses, projectId))) return;
      if (request === generation.current) setEmptyProject(projectId);
    } catch {
      if (request === generation.current) setEmptyProject(null);
    }
  };
  const modes = MODES.map((mode) => ({
    value: mode,
    label: t(mode),
    hint:
      mode === 'accept_checks' && projectId && emptyProject === projectId
        ? t('emptyHint')
        : t(`${mode}Hint`),
    separatorBefore: mode === 'legacy',
  }));
  return { inspect, modes };
}

const folded = (tip: string, mark = FOLD_MARK, chip = FOLD_CHIP) => ({
  icon: <Shield data-policy-mark="" aria-hidden="true" strokeWidth={1.5} className={mark} />,
  className: chip,
  trigger: (control: ReactElement<{ 'aria-describedby'?: string }>) => (
    <Tooltip content={tip}>
      {cloneElement(control, { 'data-folds': '' } as Record<string, string>)}
    </Tooltip>
  ),
});

/** A request choice, never a mutation of a running task's approval policy. */
export function PermissionModePicker({
  value,
  onChange,
  disabled = false,
  variant = 'chip',
  labelClassName,
  projectId,
  harnesses,
}: {
  value: PermissionMode | undefined;
  onChange: (mode: PermissionMode | undefined) => void;
  disabled?: boolean;
  variant?: 'chip' | 'field';
  labelClassName?: string;
  projectId?: string;
  harnesses?: HarnessApi | null;
}) {
  const t = useTranslations('Composer.permissionMode');
  const { inspect, modes } = useModeOptions(projectId, harnesses);
  const control = (
    <Select
      variant={variant === 'chip' ? 'chip' : 'outline'}
      label={t(variant === 'field' ? 'fieldLabel' : 'label')}
      onOpenChange={(open) => void inspect(open)}
      value={value ?? 'default'}
      disabled={disabled}
      onValueChange={(mode) => onChange(mode === 'default' ? undefined : mode)}
      options={[
        { value: 'default' as const, label: t('default'), hint: t('defaultHint') },
        ...modes,
      ]}
      {...(value === undefined && variant === 'chip'
        ? folded(t('tip', { value: t('default') }))
        : {})}
    />
  );
  return variant === 'field' ? (
    <div className="flex flex-col gap-1">
      <span className={labelClassName}>{t('fieldLabel')}</span>
      {control}
    </div>
  ) : (
    control
  );
}

export function PermissionChip({
  permission,
  grantCount,
  onOpen,
  onOpenGrants,
  disabled = false,
  projectId,
  harnesses,
}: {
  permission: ConversationPermission;
  grantCount: number;
  onOpen: () => void;
  onOpenGrants?: (from: HTMLElement | null) => void;
  disabled?: boolean;
  projectId: string;
  harnesses: HarnessApi | null;
}) {
  const t = useTranslations('Composer.permissionMode');
  const opener = useRef<HTMLElement | null>(null);
  const { inspect, modes } = useModeOptions(projectId, harnesses);
  const { mode, chosen } = permission;
  const name = mode ? t(mode) : null;
  const defaults = permission.default;
  const followed = defaults ? `${t(defaults.mode)} · ${t(`source.${defaults.source}`)}` : null;
  const row = (label: string, end: string | null) => (
    <span className="flex w-full min-w-0 items-baseline justify-between gap-6">
      <span>{label}</span>
      {end ? <span className="shrink-0 text-muted-foreground">{end}</span> : null}
    </span>
  );
  return (
    <Select
      variant="chip"
      label={t('chipLabel')}
      placeholder={t('fieldLabel')}
      side="top"
      whole
      value={mode === null ? null : chosen ? mode : 'default'}
      disabled={disabled}
      onOpenChange={(open) => {
        void inspect(open);
        if (open) {
          opener.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
          onOpen();
        }
      }}
      onValueChange={(next) => {
        if (next === 'reload') void permission.reload();
        else if (next === 'grants') onOpenGrants?.(opener.current);
        else permission.choose(next === 'default' ? null : next);
      }}
      options={
        permission.unread
          ? [{ value: 'reload' as const, label: t('reload'), hint: t('unread') }]
          : [
              {
                value: 'default' as const,
                label: row(t('follow'), followed),
                ...(name && !chosen ? { triggerLabel: name } : {}),
              },
              ...modes,
              ...(onOpenGrants
                ? [
                    {
                      value: 'grants' as const,
                      label: row(t('grants'), grantCount ? String(grantCount) : null),
                      separatorBefore: true,
                    },
                  ]
                : []),
            ]
      }
      {...(chosen
        ? { className: 'bg-muted' }
        : folded(
            name ? t('chipTip', { value: name }) : t('chipLabel'),
            FOLD_MARK_EARLY,
            FOLD_CHIP_EARLY,
          ))}
    />
  );
}

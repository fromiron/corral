import type { HarnessApi } from '@corral/client';
import type { PermissionMode } from '@corral/contracts';
import { Select, Tooltip } from '@corral/react/components';
import { Shield } from '@corral/react/icons';
import { cloneElement, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { FOLD_CHIP, FOLD_MARK } from './chipFold.ts';

/** A request choice, never a mutation of a running task's approval policy. */
export function PermissionModePicker({
  value,
  onChange,
  disabled = false,
  variant = 'chip',
  projectId,
  harnesses,
}: {
  value: PermissionMode | undefined;
  onChange: (mode: PermissionMode | undefined) => void;
  disabled?: boolean;
  variant?: 'chip' | 'field';
  projectId?: string;
  harnesses?: HarnessApi | null;
}) {
  const t = useTranslations('Composer.permissionMode');
  const folds = value === undefined && variant === 'chip';
  const [emptyProject, setEmptyProject] = useState<string | null>(null);
  const generation = useRef(0);
  const inspect = async (open: boolean) => {
    const request = ++generation.current;
    if (!open || !projectId) return;
    setEmptyProject(null);
    try {
      if (harnesses) {
        const config = await harnesses.projectTools(projectId);
        if (config?.previewServices?.length) return;
        for (const check of config?.checks ?? []) {
          if (request !== generation.current) return;
          if ((await harnesses.inspectProjectTool(projectId, 'check', check.id)).trustedAt) return;
        }
      }
      if (request === generation.current) setEmptyProject(projectId);
    } catch {
      if (request === generation.current) setEmptyProject(null);
    }
  };
  const control = (
    <Select
      variant={variant === 'chip' ? 'chip' : 'outline'}
      label={t(variant === 'field' ? 'fieldLabel' : 'label')}
      onOpenChange={(open) => void inspect(open)}
      value={value ?? 'legacy'}
      disabled={disabled}
      onValueChange={(mode) => onChange(mode === 'legacy' ? undefined : mode)}
      options={(['legacy', 'ask', 'accept_edits', 'accept_checks', 'auto'] as const).map(
        (mode) => ({
          value: mode,
          label: t(mode),
          hint:
            mode === 'accept_checks' && projectId && emptyProject === projectId
              ? t('emptyHint')
              : t(`${mode}Hint`),
          separatorBefore: mode === 'ask',
        }),
      )}
      {...(folds
        ? {
            icon: (
              <Shield
                data-policy-mark=""
                aria-hidden="true"
                strokeWidth={1.5}
                className={FOLD_MARK}
              />
            ),
            className: FOLD_CHIP,
            trigger: (control) => (
              <Tooltip content={t('defaultTip')}>
                {cloneElement(control, { 'data-folds': '' } as Record<string, string>)}
              </Tooltip>
            ),
          }
        : {})}
    />
  );
  return variant === 'field' ? (
    <div className="flex flex-col gap-1">
      <span>{t('fieldLabel')}</span>
      {control}
    </div>
  ) : (
    control
  );
}

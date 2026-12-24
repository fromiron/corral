'use client';

import { cn } from '../../lib/utils.ts';
import { CheckboxGroup, CheckboxItem } from './checkbox-group.tsx';

/**
 * One kit CheckboxItem in its own CheckboxGroup, for a single confirmation or an item that sits
 * beside other content (a diff, a table row). A flat list of choices composes CheckboxGroup
 * directly, sharing the same disabled state and keyboard behavior.
 */
export function Checkbox({
  label,
  checked,
  onToggle,
  disabled = false,
  iconOnly = false,
  className,
  'aria-describedby': describedBy,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
  iconOnly?: boolean;
  className?: string;
  'aria-describedby'?: string | undefined;
}) {
  return (
    <CheckboxGroup
      checkedIndices={new Set(checked ? [0] : [])}
      className={cn('w-fit min-w-0', className)}
    >
      <CheckboxItem
        index={0}
        label={label}
        checked={checked}
        onToggle={onToggle}
        disabled={disabled}
        iconOnly={iconOnly}
        aria-describedby={describedBy}
      />
    </CheckboxGroup>
  );
}

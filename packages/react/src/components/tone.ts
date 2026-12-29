export type Tone = 'neutral' | 'active' | 'success' | 'warning' | 'danger';

export const toneDotClass = {
  neutral: 'bg-muted-foreground/60',
  active: 'bg-emphasis pulse-soft',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
} as const satisfies Record<Tone, string>;

export const toneTextClass = {
  neutral: 'text-muted-foreground',
  active: 'text-emphasis',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
} as const satisfies Record<Tone, string>;

export const toneBadgeColor = {
  neutral: 'gray',
  active: 'blue',
  success: 'green',
  warning: 'amber',
  danger: 'red',
} as const satisfies Record<Tone, string>;

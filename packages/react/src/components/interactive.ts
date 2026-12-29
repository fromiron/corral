import { focusRingInset } from '../lib/focus.ts';

export const rowClass = `cursor-pointer text-left transition-colors duration-(--duration-fast) hover:bg-hover aria-pressed:bg-active ${focusRingInset}`;

export const linkClass = 'rounded-xs underline underline-offset-2';

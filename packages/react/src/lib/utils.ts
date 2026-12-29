import { type ClassValue, clsx } from 'clsx';
import type { Ref } from 'react';
import { extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge reads an unknown text-<word> as a color and an unknown shadow-<word> as a shadow
// color, so cn("text-body", "text-muted-foreground") would silently drop the size.
const typeRoles = ['display', 'title', 'subtitle', 'body', 'caption', 'micro'];
const twMerge = extendTailwindMerge<'focus-ring'>({
  extend: {
    classGroups: {
      'font-size': [
        ...typeRoles.flatMap((role) => [`text-${role}`, `text-${role}-compact`]),
        'text-field-touch',
        'text-chat',
        'text-reader',
      ],
      'focus-ring': ['focus-ring', 'focus-ring-outside'],
      shadow: [1, 2, 3, 4, 5, 6, 7, 8].map((level) => `shadow-surface-${level}`),
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Points a ref (callback or object) at `value`; for merging a forwarded ref
 *  with a local one. */
export function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as { current: T | null }).current = value;
}

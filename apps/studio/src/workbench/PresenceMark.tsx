import type { Presence } from '@corral/react';
import { AgentStatusIcon, cn, presenceTextClass } from '@corral/react/components';
import { useTranslations } from 'use-intl';

/**
 * A state as the kit's mark alone: its shape from the glyph, its colour from the tone, and its
 * name for assistive technology only. Where the body already says the state in words (sidebar
 * rows, the path's menus), this keeps the name to once a screen (docs/specs/features/presence.md).
 * The slot keeps its size without a mark, so a line never shifts with the state.
 */
export function PresenceMark({
  presence,
  name,
  named = true,
}: {
  presence: Presence | null | undefined;
  /** The accessible name when it says more than the state (its detail beside it). */
  name?: string;
  named?: boolean;
}) {
  const t = useTranslations('Presence');
  const glyph = presence?.glyph;
  const label = presence ? (name ?? t(presence.labelKey)) : undefined;
  return (
    <span className="inline-flex size-3 shrink-0 items-center justify-center align-middle">
      {presence && glyph ? (
        <span
          {...(named
            ? // The shape alone cannot tell a pause from a cancel: hovering names it, as a dot did.
              { role: 'img', 'aria-label': label, title: label }
            : { 'aria-hidden': true })}
          data-presence={presence.kind}
          className={cn('inline-flex', presenceTextClass(presence.tone))}
        >
          <AgentStatusIcon status={glyph} size={12} colored={false} />
        </span>
      ) : null}
    </span>
  );
}

import type { VerificationReason } from '@corral/contracts';
import type { UnconfirmedCheck } from '@corral/core';
import { useTranslations } from 'use-intl';

export type UnconfirmedCheckDescription = {
  name: string;
  reason: UnconfirmedCheck['reason'] | 'checked_earlier_tree';
  missingCommand?: string | undefined;
};

export function useUnconfirmedChecks() {
  const t = useTranslations('CheckQueue');
  const reason = ({ missingCommand, reason }: UnconfirmedCheckDescription) =>
    missingCommand
      ? t('commandMissing', { command: missingCommand })
      : reason
        ? t(`reason.${reason}`)
        : null;
  const said = (check: UnconfirmedCheckDescription) =>
    [check.name, reason(check)].filter(Boolean).join(': ');
  return {
    reason,
    next: (reason: VerificationReason | undefined) => (reason ? t(`next.${reason}`) : null),
    said,
    detail: ([first, ...rest]: readonly UnconfirmedCheckDescription[]) =>
      first ? `${said(first)}${rest.length ? ` +${rest.length}` : ''}` : '',
  };
}

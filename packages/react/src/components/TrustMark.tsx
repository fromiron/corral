import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { History, ShieldCheck, ShieldOff } from '../icons.ts';
import { cn } from '../lib/utils.ts';
import { dashedOutline, Mark, shortTree, transparentFill } from './Provenance.tsx';
import { Badge } from './ui/badge.tsx';

export type TrustState =
  | { state: 'untrusted' }
  | { state: 'trusted'; hash: string }
  | { state: 'changed' }
  | { state: 'unreadable' };

const mono = (chunks: ReactNode) => <span className="font-mono">{chunks}</span>;

export function TrustMark({
  trust,
  className,
}: {
  trust: TrustState;
  className?: string | undefined;
}) {
  const t = useTranslations('SharedConfig.state');
  if (trust.state === 'untrusted')
    return (
      <Badge
        color="gray"
        data-trust="untrusted"
        className={cn(dashedOutline, className)}
        style={transparentFill}
      >
        <Mark icon={ShieldOff}>
          <span>{t('untrusted')}</span>
        </Mark>
      </Badge>
    );
  if (trust.state === 'trusted')
    return (
      <Badge color="gray" data-trust="trusted" className={className}>
        <Mark icon={ShieldCheck}>
          <span>{t.rich('trusted', { hash: shortTree(trust.hash), mono })}</span>
        </Mark>
      </Badge>
    );
  if (trust.state === 'changed')
    return (
      <Badge color="amber" data-trust="changed" className={className}>
        <Mark icon={History}>
          <span>{t('changed')}</span>
        </Mark>
      </Badge>
    );
  return (
    <span data-trust="unreadable" className={cn('text-caption text-destructive', className)}>
      {t('unreadable')}
    </span>
  );
}

import { useTranslations } from 'use-intl';
import { Eye, type LucideIcon, ShieldCheck, ShieldOff } from '../icons.ts';
import { Mark } from './Provenance.tsx';
import { Badge } from './ui/badge.tsx';

export type ExternalAccessLevel = 'read_only' | 'brokered_write' | 'write_denied';

const LEVELS: Record<
  ExternalAccessLevel,
  { icon: LucideIcon; color: 'gray' | 'amber'; label: 'read' | 'write' | 'denied' }
> = {
  read_only: { icon: Eye, color: 'gray', label: 'read' },
  brokered_write: { icon: ShieldCheck, color: 'gray', label: 'write' },
  write_denied: { icon: ShieldOff, color: 'amber', label: 'denied' },
};

export function ExternalAccess({
  level,
  className,
}: {
  level: ExternalAccessLevel;
  className?: string | undefined;
}) {
  const t = useTranslations('ExternalAgents.access');
  const { icon, color, label } = LEVELS[level];
  return (
    <Badge color={color} data-access={level} className={className}>
      <Mark icon={icon}>
        <span>{t(label)}</span>
      </Mark>
    </Badge>
  );
}

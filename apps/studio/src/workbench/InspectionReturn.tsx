import { Button } from '@corral/react/components';
import { ChevronLeft } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { returnFromInspection } from './traceInspection.ts';

export function InspectionReturn({ target, to }: { target: string; to: 'trace' | 'comparison' }) {
  const t = useTranslations('ReviewScope');
  const travel = returnFromInspection(target);
  if (!travel) return null;
  return (
    <Button ref={travel.arrived} variant="tertiary" size="compact" onClick={travel.back}>
      <ChevronLeft aria-hidden="true" className="size-3.5" />
      {t(to === 'trace' ? 'backToTrace' : 'backToComparison')}
    </Button>
  );
}

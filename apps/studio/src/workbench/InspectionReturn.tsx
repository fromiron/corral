import type { CompareReturnEnvelope } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { ChevronLeft } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { comparisonDestination, returnFromInspection, sameTabClick } from './traceInspection.ts';

export function InspectionReturn({
  target,
  to,
  compare,
}: {
  target: string;
  to: 'trace' | 'comparison';
  compare?: CompareReturnEnvelope | undefined;
}) {
  const t = useTranslations('ReviewScope');
  const travel = returnFromInspection(target, compare);
  if (to === 'comparison' && compare) {
    return (
      <Button
        variant="tertiary"
        size="compact"
        className="pointer-coarse:min-h-11"
        render={
          <Link
            to="/compare"
            search={comparisonDestination(compare)}
            ref={travel?.arrived}
            onClick={(event) => {
              if (travel && sameTabClick(event)) {
                event.preventDefault();
                travel.back();
              }
            }}
          />
        }
      >
        <ChevronLeft aria-hidden="true" className="size-3.5" />
        {t('backToComparison')}
      </Button>
    );
  }
  if (!travel) return null;
  return (
    <Button
      ref={travel.arrived}
      variant="tertiary"
      size="compact"
      className="pointer-coarse:min-h-11"
      onClick={travel.back}
    >
      <ChevronLeft aria-hidden="true" className="size-3.5" />
      {t(to === 'trace' ? 'backToTrace' : 'backToComparison')}
    </Button>
  );
}

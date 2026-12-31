import type { ProofProvenance } from '@corral/contracts';
import { type ReactNode, useId, useState } from 'react';
import { Provenance } from '../../components/Provenance.tsx';
import { Button } from '../../components/ui/button.tsx';
import { fontWeights } from '../../lib/font-weight.ts';
import type { VisualBlockLabels } from './labels.ts';
import { CHART_HEIGHT } from './series.ts';
import { UnavailableNotice } from './UnavailableNotice.tsx';

export type ChartView = 'picture' | 'table';

export interface ChartFrameProps {
  title: string;
  wrapTitle?: boolean;
  provenance: ProofProvenance;
  labels: VisualBlockLabels;
  empty?: boolean;
  picture?: ReactNode;
  summary?: string;
  height?: number;
  table?: ReactNode;
  defaultView?: ChartView;
  legend?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}

export function ChartFrame({
  title,
  wrapTitle = false,
  provenance,
  labels,
  empty = false,
  picture,
  summary,
  height = CHART_HEIGHT,
  table,
  defaultView = 'picture',
  legend,
  note,
  children,
}: ChartFrameProps) {
  const titleId = useId();
  const [view, setView] = useState<ChartView>(defaultView);
  const unavailable = provenance.kind === 'unavailable';
  const switchable = !unavailable && !empty && picture !== undefined && table !== undefined;
  const shown: ChartView = switchable ? view : picture !== undefined ? 'picture' : 'table';

  let body: ReactNode = children;
  if (unavailable) body = <UnavailableNotice provenance={provenance} labels={labels} />;
  else if (empty) body = <p className="text-caption text-muted-foreground">{labels.noValues}</p>;
  else if (shown === 'table' && table !== undefined)
    body = (
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the table scrolls and must be reachable by keyboard
        tabIndex={0}
        className="max-h-60 overflow-auto rounded-lg bg-card px-2 py-1"
      >
        {table}
      </div>
    );
  else if (picture !== undefined)
    body = (
      <>
        <div
          role="img"
          aria-label={summary ?? title}
          className="min-w-0 rounded-lg bg-card py-2 pr-2"
          style={{ height }}
        >
          {picture}
        </div>
        {legend}
        {note ? <p className="text-caption text-muted-foreground">{note}</p> : null}
      </>
    );

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2 fill-group p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3
          id={titleId}
          className={
            wrapTitle
              ? 'min-w-0 flex-1 basis-32 text-subtitle wrap-anywhere'
              : 'min-w-0 flex-1 truncate text-subtitle'
          }
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </h3>
        {unavailable ? null : (
          <Provenance
            provenance={provenance}
            labels={labels}
            className={
              wrapTitle
                ? 'h-auto min-h-6 min-w-0 max-w-full py-0.5 whitespace-normal wrap-anywhere [&>span]:[text-box:normal]'
                : undefined
            }
          />
        )}
        {switchable ? (
          <Button
            variant="ghost"
            size="compact"
            onClick={() => setView(shown === 'table' ? 'picture' : 'table')}
          >
            {shown === 'table' ? labels.viewAsChart : labels.viewAsTable}
          </Button>
        ) : null}
      </div>
      {body}
    </section>
  );
}

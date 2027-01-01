import { Minus, Plus } from '../icons.ts';
import { fontWeights } from '../lib/font-weight.ts';
import { cn } from '../lib/utils.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };
const SIZE = { small: 'text-body', medium: 'text-subtitle', large: 'text-title' };
export function ValueChange({
  before,
  after,
  labels,
  size = 'medium',
  mono = false,
  claimed = false,
  className,
}: {
  before?: string | undefined;
  after?: string | undefined;
  labels: { before: string; after: string; added: string; removed: string };
  size?: keyof typeof SIZE;
  mono?: boolean;
  claimed?: boolean;
  className?: string;
}) {
  const long = Math.max(before?.length ?? 0, after?.length ?? 0) > 12;
  const both = before !== undefined && after !== undefined;
  const sides = [
    { key: 'before', value: before, label: both ? labels.before : labels.removed },
    { key: 'after', value: after, label: both ? labels.after : labels.added },
  ].filter(({ value }) => value !== undefined);
  return (
    <dl
      data-claimed={claimed || undefined}
      className={cn(
        'm-0 grid min-w-0 gap-2',
        both &&
          (long
            ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))]'
            : 'grid-cols-[repeat(auto-fit,minmax(min(100%,4rem),1fr))]'),
        className,
      )}
    >
      {sides.map(({ key, value, label }) => (
        <div
          key={key}
          className={cn(
            'min-w-0 rounded-lg border px-3 py-2',
            claimed
              ? 'border-dashed border-border'
              : key === 'after'
                ? 'border-transparent bg-success/10'
                : 'border-transparent bg-muted',
          )}
        >
          <dt className="flex items-center gap-1 text-caption text-muted-foreground">
            {both ? null : key === 'after' ? (
              <Plus aria-hidden className="size-3.5" />
            ) : (
              <Minus aria-hidden className="size-3.5" />
            )}
            {label}
          </dt>
          <dd
            dir="auto"
            className={cn(
              'm-0 tabular-nums whitespace-pre-line wrap-anywhere',
              mono && 'font-mono',
              SIZE[size],
            )}
            style={semibold}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

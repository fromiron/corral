import { cn, fontWeights, SizeScope } from '@corral/react/components';
import { type ReactNode, useId } from 'react';

export function SettingsGroup({
  title,
  count,
  aside,
  bare = false,
  className,
  children,
  ...props
}: {
  title: string;
  count?: number | undefined;
  aside?: ReactNode;
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section
      {...props}
      aria-labelledby={heading}
      className={cn('flex min-w-0 flex-col gap-2', className)}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <h2
          id={heading}
          className="text-body text-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </h2>
        {count === undefined ? null : (
          <span className="text-caption text-muted-foreground tabular-nums">{count}</span>
        )}
        {aside ? (
          <SizeScope size="compact">
            <div className="ml-auto flex flex-wrap items-center gap-2">{aside}</div>
          </SizeScope>
        ) : null}
      </div>
      {bare ? children : <div className="settings-box">{children}</div>}
    </section>
  );
}

export function SettingsEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="settings-box">
      <p className="px-4 py-3 text-body text-muted-foreground">{children}</p>
    </div>
  );
}

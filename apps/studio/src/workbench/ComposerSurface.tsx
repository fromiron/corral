import { Banner, BannerActions, BannerTitle, cn, useShape } from '@corral/react/components';
import type { ComponentProps, ReactNode } from 'react';

function Shell({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="composer-shell"
      className={cn(
        '@container/composer-surface group/composer-surface relative isolate mx-auto w-full max-w-(--chat-content-max-width)',
        className,
      )}
      {...props}
    />
  );
}

function Host({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="composer-host"
      className={cn(
        'relative z-10 w-full rounded-[var(--shape-panel-radius)] bg-surface-2 shadow-composer transition-colors has-[textarea:focus-visible]:ring-1 has-[textarea:focus-visible]:ring-focus-ring',
        className,
      )}
      {...props}
    />
  );
}

function Notice({
  title,
  details,
  children,
  ...props
}: Pick<ComponentProps<typeof Banner>, 'status' | 'contrast' | 'role'> & {
  title: string;
  details?: ReactNode;
  children: ReactNode;
}) {
  const shape = useShape();
  return (
    <Banner
      {...props}
      size="compact"
      className={cn(shape.item, 'items-start wrap-anywhere break-keep')}
    >
      <div className="col-start-2 row-start-1 min-w-0 space-y-1 text-caption">
        <BannerTitle>{title}</BannerTitle>
        {details}
      </div>
      <BannerActions className="self-center empty:hidden @max-lg/banner:col-start-2 @max-lg/banner:row-start-3 @max-lg/banner:m-0 @max-lg/banner:mt-2">
        {children}
      </BannerActions>
    </Banner>
  );
}

function ContextStrip({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="composer-context-strip"
      className={cn(
        'relative mx-auto flex w-[calc(100%-2rem)] items-center gap-2 rounded-b-xl bg-card px-3 py-1.5 text-caption text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export const ComposerSurface = { Shell, Host, Notice, ContextStrip };

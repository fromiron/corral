import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../../lib/utils.ts';

const skeletonVariants = cva('bg-tint pulse-soft', {
  variants: {
    shape: {
      block: 'rounded-lg',
      card: 'rounded-xl',
      pill: 'rounded-full',
    },
  },
  defaultVariants: { shape: 'block' },
});

function Skeleton({
  className,
  shape,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof skeletonVariants>) {
  return (
    <div className={cn(skeletonVariants({ shape }), className)} data-slot="skeleton" {...props} />
  );
}

export { Skeleton };

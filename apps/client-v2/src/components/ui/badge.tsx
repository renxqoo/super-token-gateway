import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const badgeVariants = cva(
  'inline-flex min-h-6 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs leading-5 font-semibold',
  {
    variants: {
      variant: {
        default: 'bg-savings-surface text-savings-foreground',
        savings: 'bg-savings-surface text-savings-foreground font-mono-tabular',
        savingsSolid:
          'bg-savings-bright text-white font-mono-tabular shadow-xs dark:text-primary-foreground',
        sky: 'bg-secondary-container text-on-secondary-container',
        amber: 'bg-warning-surface text-warning',
        obsidian: 'bg-obsidian text-white dark:bg-surface-container dark:text-foreground',
        tonal: 'bg-surface-container text-on-surface-variant',
        destructive: 'bg-destructive-surface text-destructive',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

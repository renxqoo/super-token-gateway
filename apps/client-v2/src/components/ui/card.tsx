import type { ComponentProps } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const cardVariants = cva('min-w-0 text-card-foreground', {
  variants: {
    variant: {
      elevated: 'rounded-[22px] bg-card ambient-card',
      sheet: 'rounded-[28px] bg-card ambient-shadow',
      tonal: 'rounded-2xl bg-surface-low text-foreground',
      obsidian: 'rounded-[22px] bg-obsidian text-white ambient-card',
      glass:
        'rounded-[28px] bg-surface-lowest/85 backdrop-blur-2xl shadow-dock dark:bg-obsidian-elevated/85',
    },
  },
  defaultVariants: { variant: 'elevated' },
});

export function Card({
  className,
  variant,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof cardVariants>) {
  return <div data-slot="card" className={cn(cardVariants({ variant }), className)} {...props} />;
}
